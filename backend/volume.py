from io import BytesIO

import numpy as np
from pydicom import dcmread
from pydicom.pixels import iter_pixels


class VolumeError(ValueError):
    pass


def item(dataset, name):
    sequence = dataset.get(name, ())
    return sequence[0] if sequence else None


def values(dataset, name, size):
    if dataset is None:
        return None
    try:
        array = np.asarray(dataset.get(name), dtype=float)
    except (TypeError, ValueError):
        return None
    return array if array.shape == (size,) and np.isfinite(array).all() else None


def spacing(dataset):
    shared = item(dataset, "SharedFunctionalGroupsSequence")
    measures = item(shared, "PixelMeasuresSequence") if shared is not None else None
    result = values(measures, "PixelSpacing", 2)
    if result is None:
        result = values(dataset, "PixelSpacing", 2)
    return result if result is not None and (result > 0).all() else None


def projected_positions(points, normal, tolerance):
    points = np.asarray(points)
    displacement = points - points[0]
    distance = displacement @ normal
    residual = displacement - distance[:, None] * normal
    if np.max(np.linalg.norm(residual, axis=1)) > tolerance:
        raise VolumeError("The recorded B-scans do not form a parallel stack.")
    return distance


def stack_geometry(dataset, references, frames):
    groups = dataset.get("PerFrameFunctionalGroupsSequence", ())
    calibration = spacing(dataset)
    if calibration is None or len(groups) != frames:
        raise VolumeError("3D requires in-plane spacing and recorded locations for every B-scan.")

    shared = item(dataset, "SharedFunctionalGroupsSequence")
    orientation = values(item(shared, "PlaneOrientationSequence"), "ImageOrientationPatient", 6) if shared is not None else None
    if orientation is None:
        orientation = values(dataset, "ImageOrientationPatient", 6)
    frame_spacing = []
    frame_orientation = []
    patient_points = []
    locations = []
    for group in groups:
        measures = item(group, "PixelMeasuresSequence")
        if measures is not None:
            frame_spacing.append(values(measures, "PixelSpacing", 2))
        plane = item(group, "PlaneOrientationSequence")
        if plane is not None:
            frame_orientation.append(values(plane, "ImageOrientationPatient", 6))
        patient_points.append(values(item(group, "PlanePositionSequence"), "ImagePositionPatient", 3))
        locations.append(item(group, "OphthalmicFrameLocationSequence"))

    if any(value is None or not np.allclose(value, calibration) for value in frame_spacing):
        raise VolumeError("The B-scans have inconsistent pixel spacing.")
    if orientation is None and frame_orientation and len(frame_orientation) == frames:
        orientation = frame_orientation[0]
    if frame_orientation and (orientation is None or any(
        value is None or not np.allclose(value, orientation, atol=1e-4) for value in frame_orientation
    )):
        raise VolumeError("The B-scans have inconsistent orientations.")

    if orientation is not None and all(point is not None for point in patient_points):
        normal = np.cross(orientation[:3], orientation[3:])
        length = np.linalg.norm(normal)
        if not np.isclose(length, 1, atol=1e-3):
            raise VolumeError("The recorded image orientation is invalid.")
        distance = projected_positions(patient_points, normal / length, 0.01)
        return distance, calibration, "DICOM patient-space frame positions"

    if any(location is None or location.get("OphthalmicImageOrientation") != "LINEAR" for location in locations):
        raise VolumeError("No complete linear B-scan locations were found.")
    reference_id = locations[0].get("ReferencedSOPInstanceUID")
    if not reference_id or any(location.get("ReferencedSOPInstanceUID") != reference_id for location in locations):
        raise VolumeError("The B-scans do not reference one common ophthalmic image.")
    reference = next((entry for entry in references if entry.get("SOPInstanceUID") == reference_id), None)
    reference_spacing = spacing(reference) if reference is not None else None
    if reference_spacing is None:
        raise VolumeError("The referenced ophthalmic image has no usable pixel spacing in this import.")

    coordinates = [values(location, "ReferenceCoordinates", 4) for location in locations]
    if any(point is None for point in coordinates):
        raise VolumeError("The referenced B-scan coordinates are incomplete.")
    points = np.asarray(coordinates).reshape(frames, 2, 2) * reference_spacing
    lines = points[:, 1] - points[:, 0]
    tolerance = 1.5 * max(reference_spacing)
    if np.linalg.norm(lines[0]) <= tolerance or np.max(np.linalg.norm(lines - lines[0], axis=1)) > tolerance:
        raise VolumeError("The reference coordinates do not describe parallel B-scans.")
    normal = np.array([-lines[0, 1], lines[0, 0]]) / np.linalg.norm(lines[0])
    distance = projected_positions(points.mean(axis=1), normal, tolerance)
    return distance, calibration, "Estimated from DICOM B-scan locations on the calibrated reference image"


def build_volume(source, other_images):
    dataset = dcmread(BytesIO(source), stop_before_pixels=True)
    frames = int(dataset.get("NumberOfFrames", 1))
    rows, columns = int(dataset.Rows), int(dataset.Columns)
    if frames < 2 or frames > 512 or rows * columns * frames > 160_000_000:
        raise VolumeError("This stack exceeds the supported 3D volume dimensions.")
    if dataset.get("PhotometricInterpretation") not in {"MONOCHROME1", "MONOCHROME2"}:
        raise VolumeError("3D requires a grayscale DICOM stack.")

    references = (dcmread(BytesIO(image), stop_before_pixels=True) for image in other_images)
    positions, calibration, provenance = stack_geometry(dataset, references, frames)
    order = np.argsort(positions)
    positions = positions[order]
    steps = np.diff(positions)
    if np.min(steps) <= 1e-6 or np.max(steps) > 1.5 * np.median(steps):
        raise VolumeError("The stack has duplicate locations or gaps too large for 3D resampling.")

    # Limit the preview grid while preserving the original physical field of view.
    height, width = min(rows, 384), min(columns, 384)
    rows_at = np.linspace(0, rows - 1, height).round().astype(int)
    cols_at = np.linspace(0, columns - 1, width).round().astype(int)
    sampled = np.empty((frames, height, width), dtype=np.uint8)
    bits = int(dataset.BitsStored)
    low = -(1 << (bits - 1)) if dataset.PixelRepresentation else 0
    for index, frame in enumerate(iter_pixels(BytesIO(source))):
        plane = frame[np.ix_(rows_at, cols_at)]
        mapped = np.clip((plane.astype(np.float32) - low) * (255 / ((1 << bits) - 1)), 0, 255).astype(np.uint8)
        sampled[index] = 255 - mapped if dataset.PhotometricInterpretation == "MONOCHROME1" else mapped

    distance = float(positions[-1] - positions[0])
    step = distance / (frames - 1)
    grid = np.linspace(positions[0], positions[-1], frames)
    result = np.empty_like(sampled)
    for index, position in enumerate(grid):
        upper = np.searchsorted(positions, position, side="right").clip(1, frames - 1)
        lower = upper - 1
        weight = (position - positions[lower]) / (positions[upper] - positions[lower])
        result[index] = np.rint(sampled[order[lower]] * (1 - weight) + sampled[order[upper]] * weight)

    dimensions = (width, height, frames)
    bounds = (columns * calibration[1], rows * calibration[0], distance + step)
    return result, dimensions, bounds, provenance
