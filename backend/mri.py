from io import BytesIO

import numpy as np
from pydicom import dcmread
from pydicom.pixels import apply_modality_lut
from scipy.ndimage import affine_transform


class MriGeometryError(ValueError):
    pass


def build_mri_volume(sources: list[bytes]):
    if not 3 <= len(sources) <= 512:
        raise MriGeometryError("Multi-plane view requires a series of 3–512 spatially positioned slices.")
    datasets = [dcmread(BytesIO(source), stop_before_pixels=True) for source in sources]
    first = datasets[0]
    rows, columns = int(first.Rows), int(first.Columns)
    if rows * columns * len(sources) > 64_000_000:
        raise MriGeometryError("This MRI series exceeds the multi-plane preview size limit.")
    if any(
        ds.get("Modality") != "MR" or int(ds.get("NumberOfFrames", 1)) != 1
        or (int(ds.Rows), int(ds.Columns)) != (rows, columns)
        for ds in datasets
    ):
        raise MriGeometryError("Multi-plane view requires matching single-frame MRI images.")

    try:
        orientations = np.asarray([ds.ImageOrientationPatient for ds in datasets], dtype=float)
        origins = np.asarray([ds.ImagePositionPatient for ds in datasets], dtype=float)
        spacings = np.asarray([ds.PixelSpacing for ds in datasets], dtype=float)
    except (AttributeError, ValueError, TypeError):
        raise MriGeometryError("The series lacks complete DICOM slice positions, orientations, or pixel spacing.") from None
    n = len(sources)
    if (
        orientations.shape != (n, 6) or origins.shape != (n, 3) or spacings.shape != (n, 2)
        or not all(np.isfinite(values).all() for values in (orientations, origins, spacings))
        or not np.allclose(orientations, orientations[0], atol=1e-4)
        or not np.allclose(spacings, spacings[0], atol=1e-5)
        or np.any(spacings <= 0)
    ):
        raise MriGeometryError("The series has inconsistent slice orientations or pixel spacing.")

    along_columns, along_rows = orientations[0].reshape(2, 3)
    normal = np.cross(along_columns, along_rows)
    basis = np.column_stack((normal, along_rows, along_columns))
    if not np.allclose(basis.T @ basis, np.eye(3), atol=1e-3):
        raise MriGeometryError("The recorded MRI orientation is invalid.")
    order = np.argsort(origins @ normal)
    positions = origins[order]
    differences = np.diff(positions @ normal)
    step = float(np.median(differences))
    if step <= 0 or not np.allclose(differences, step, rtol=.05, atol=.05):
        raise MriGeometryError("The series contains repeated locations, gaps, or uneven slice spacing.")
    displacement = positions - positions[0]
    if np.max(np.linalg.norm(displacement - (displacement @ normal)[:, None] * normal, axis=1)) > .1:
        raise MriGeometryError("The recorded MRI slices do not lie on a regular parallel grid.")

    data = np.empty((n, rows, columns), dtype=np.float32)
    for index, source_index in enumerate(order):
        dataset = dcmread(BytesIO(sources[source_index]))
        pixels = apply_modality_lut(dataset.pixel_array, dataset)
        if pixels.shape != (rows, columns):
            raise MriGeometryError("This MRI series requires grayscale slices.")
        data[index] = pixels

    sample = data[::max(1, n // 30), ::4, ::4]
    low, high = np.nanpercentile(sample, (1, 99.5))
    if not np.isfinite(low) or not np.isfinite(high) or high <= low:
        raise MriGeometryError("The MRI series has no usable intensity range.")
    data -= low
    data *= 255 / (high - low)
    np.clip(data, 0, 255, out=data)
    if first.get("PhotometricInterpretation") == "MONOCHROME1":
        np.subtract(255, data, out=data)

    # Source array axes are slice, row, column. Output axes follow DICOM
    # patient coordinates in Z, Y, X order: superior, posterior, left.
    native_spacing = np.array([step, *spacings[0]])
    voxel_to_patient = basis * native_spacing
    corners = np.array(np.meshgrid(*[[-.5, size - .5] for size in data.shape], indexing="ij")).reshape(3, -1)
    points = positions[0, :, None] + voxel_to_patient @ corners
    minimum, maximum = points.min(axis=1), points.max(axis=1)
    extent = maximum - minimum
    dimensions = np.clip(np.ceil(extent / min(native_spacing)), 1, 256).astype(int)
    spacing = extent / dimensions
    patient_to_voxel = np.linalg.inv(voxel_to_patient)
    output = affine_transform(
        data, matrix=(patient_to_voxel * spacing)[:, ::-1],
        offset=patient_to_voxel @ (minimum + spacing / 2 - positions[0]),
        output_shape=tuple(dimensions[::-1]), output=np.uint8, order=1,
        mode="grid-constant", cval=0, prefilter=False,
    )
    return output.tobytes(), dimensions, extent
