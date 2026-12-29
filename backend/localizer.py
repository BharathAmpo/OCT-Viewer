from io import BytesIO
from math import isfinite

from pydicom import dcmread
from pydantic import BaseModel


class ScanLocation(BaseModel):
    image: int
    frame: int
    width: int
    height: int
    points: list[tuple[float, float]]


def scan_locations(sources: list[bytes], image: int) -> list[ScanLocation | None]:
    datasets = [dcmread(BytesIO(source), stop_before_pixels=True) for source in sources]
    oct_image = datasets[image]
    references = {
        (dataset.get("SOPClassUID"), dataset.get("SOPInstanceUID")): (index, dataset)
        for index, dataset in enumerate(datasets) if index != image and dataset.get("SOPInstanceUID")
    }
    groups = oct_image.get("PerFrameFunctionalGroupsSequence", ())
    shared = oct_image.get("SharedFunctionalGroupsSequence", ())
    default = shared[0].get("OphthalmicFrameLocationSequence", ()) if shared else ()
    frames = int(oct_image.get("NumberOfFrames", 1))
    result = []
    for index in range(frames):
        locations = groups[index].get("OphthalmicFrameLocationSequence", default) if index < len(groups) else default
        result.append(next((
            resolved for location in locations
            if (resolved := resolve_location(location, references, oct_image.Columns)) is not None
        ), None))
    return result


def resolve_location(location, references, columns) -> ScanLocation | None:
    reference = references.get((location.get("ReferencedSOPClassUID"), location.get("ReferencedSOPInstanceUID")))
    orientation = location.get("OphthalmicImageOrientation")
    if reference is None or orientation not in {"LINEAR", "NONLINEAR"}:
        return None
    index, dataset = reference
    try:
        frame = int(location.get("ReferencedFrameNumber", 1)) - 1
        width, height = int(dataset.Columns), int(dataset.Rows)
        coordinates = [float(value) for value in location.get("ReferenceCoordinates", ())]
    except (AttributeError, TypeError, ValueError):
        return None
    expected = 4 if orientation == "LINEAR" else 2 * columns
    if len(coordinates) != expected or expected < 4:
        return None
    if not 0 <= frame < int(dataset.get("NumberOfFrames", 1)):
        return None
    # DICOM stores (row, column) pairs. SVG uses (x, y).
    points = list(zip(coordinates[1::2], coordinates[::2]))
    if not all(isfinite(x) and isfinite(y) and 0 <= x <= width and 0 <= y <= height for x, y in points):
        return None
    return ScanLocation(image=index, frame=frame, width=width, height=height, points=points)
