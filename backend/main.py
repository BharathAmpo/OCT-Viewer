from contextlib import closing
from datetime import datetime
from io import BytesIO
from math import isfinite
from os import getenv
import re
from typing import BinaryIO, Iterator, Literal
from uuid import uuid4
from zipfile import BadZipFile, ZipFile, is_zipfile

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from .localizer import ScanLocation, scan_locations
from .render import render_frame
from pydantic import BaseModel, PositiveInt
from pydicom import dcmread
from pydicom.errors import InvalidDicomError
from pydicom.multival import MultiValue
from starlette.concurrency import run_in_threadpool

app = FastAPI(title="OCT Viewer", docs_url=None, redoc_url=None)
# Off by default. Set this only to use the backend from the published GitHub Pages site.
if pages_origin := getenv("OCT_PAGES_ORIGIN"):
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[pages_origin],
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
        expose_headers=["X-Volume-Dimensions", "X-Volume-Size-Mm", "X-Volume-Geometry"],
    )
MAX_BYTES = 1024 ** 3
MAX_ZIP_MEMBERS = 1000
MAX_FOLDER_FILES = 5000


class Dimensions(BaseModel):
    width: PositiveInt
    height: PositiveInt
    frames: PositiveInt


class Acquisition(BaseModel):
    format: Literal["DICOM"]
    dimensions: Dimensions
    modality_code: str | None
    captured_at: str | None = None
    eye: Literal["OD", "OS", "OU"] | None = None
    row_spacing_mm: float | None
    column_spacing_mm: float | None
    slice_thickness_mm: float | None
    spacing_between_slices_mm: float | None
    transfer_syntax: str | None
    private_element_count: int


def inspect_stream(stream: BinaryIO) -> Acquisition:
    return inspect_dataset(dcmread(stream, stop_before_pixels=True))


def optional_number(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if isfinite(number) else None


def recorded_time(dataset, *keywords: str) -> str | None:
    """Join date and time fields as recorded. DICOM times are local to the device, so none are converted."""
    text = "".join(recovered_identifier(dataset.get(keyword)) or "" for keyword in keywords)
    match = re.fullmatch(r"(\d{14})(?:\.\d{1,6})?(?:[+-]\d{4})?", text, re.ASCII)
    if match is None:
        return None
    try:
        return datetime.strptime(match[1], "%Y%m%d%H%M%S").isoformat(sep=" ")
    except ValueError:
        return None


def ophthalmic_eye(dataset) -> Literal["OD", "OS", "OU"] | None:
    mapping = {"R": "OD", "L": "OS", "B": "OU", "OD": "OD", "OS": "OS", "OU": "OU"}
    recorded = [dataset.get("ImageLaterality"), dataset.get("Laterality")]
    # Legacy ophthalmic exports may omit Modality but use explicit OD/OS.
    ophthalmic = dataset.get("Modality") in ("OPT", "OP", "OCT", "OCTA") or any(
        recovered_identifier(value) in ("OD", "OS", "OU") for value in recorded
    )
    if not ophthalmic:
        return None
    for sequence in ("SharedFunctionalGroupsSequence", "PerFrameFunctionalGroupsSequence"):
        for group in dataset.get(sequence, ()):
            for anatomy in group.get("FrameAnatomySequence", ()):
                recorded.append(anatomy.get("FrameLaterality"))
    eyes = {mapping[code] for value in recorded if (code := recovered_identifier(value)) in mapping}
    return next(iter(eyes)) if len(eyes) == 1 else None


def inspect_dataset(dataset) -> Acquisition:
    shared = dataset.get("SharedFunctionalGroupsSequence", [])
    measures = shared[0].get("PixelMeasuresSequence", []) if shared else []
    calibration = measures[0] if measures else dataset
    spacing = calibration.get("PixelSpacing")
    return Acquisition(
        format="DICOM",
        dimensions=Dimensions(
            width=dataset.Columns,
            height=dataset.Rows,
            frames=dataset.get("NumberOfFrames", 1),
        ),
        modality_code=dataset.get("Modality"),
        captured_at=recorded_time(dataset, "AcquisitionDateTime")
        or recorded_time(dataset, "AcquisitionDate", "AcquisitionTime"),
        eye=ophthalmic_eye(dataset),
        row_spacing_mm=optional_number(spacing[0]) if spacing is not None and len(spacing) == 2 else None,
        column_spacing_mm=optional_number(spacing[1]) if spacing is not None and len(spacing) == 2 else None,
        slice_thickness_mm=optional_number(calibration.get("SliceThickness")),
        spacing_between_slices_mm=optional_number(calibration.get("SpacingBetweenSlices")),
        transfer_syntax=dataset.file_meta.get("TransferSyntaxUID"),
        private_element_count=sum(element.tag.is_private for element in dataset.iterall()),
    )


def inspect(data: bytes) -> Acquisition:
    return inspect_stream(BytesIO(data))


def dicom_streams(data: bytearray, folder: bool = False) -> Iterator[BinaryIO]:
    if folder:
        offset = 0
        count = 0
        while offset < len(data):
            if len(data) - offset < 4:
                raise HTTPException(422, "Folder upload is incomplete.")
            size = int.from_bytes(data[offset:offset + 4], "little")
            offset += 4
            count += 1
            if count > MAX_FOLDER_FILES:
                raise HTTPException(413, "Folder imports are limited to 5,000 DICOM files.")
            if size < 132 or offset + size > len(data) or data[offset + 128:offset + 132] != b"DICM":
                raise HTTPException(422, "Folder upload contains an invalid DICOM entry.")
            with BytesIO(memoryview(data)[offset:offset + size]) as source:
                yield source
            offset += size
        return
    stream = BytesIO(data)
    archive = is_zipfile(stream)
    stream.seek(0)
    if not archive:
        yield stream
        return

    with ZipFile(stream) as bundle:
        members = [member for member in bundle.infolist() if not member.is_dir()]
        if len(members) > MAX_ZIP_MEMBERS or sum(m.file_size for m in members) > MAX_BYTES:
            raise HTTPException(413, "ZIP exceeds the 1,000-file or 1 GiB uncompressed size limit.")
        found = False
        for member in members:
            if member.flag_bits & 1:
                raise HTTPException(422, "Encrypted ZIP members are unsupported.")
            with bundle.open(member) as source:
                if source.read(132)[128:132] != b"DICM":
                    continue
                source.seek(0)
                found = True
                yield source
        if not found:
            raise HTTPException(422, "ZIP contains no DICOM Part 10 images.")



@app.get("/api/v1/health")
def health():
    return {"status": "ok"}


class PatientGroup(BaseModel):
    label: str
    patient_name: str | None = None
    images: list[int]
    raw_records: list[int] = []


class SeriesGroup(BaseModel):
    label: str
    images: list[int]


class ImportResult(BaseModel):
    id: str
    acquisitions: list[Acquisition]
    patient_groups: list[PatientGroup]
    skipped_images: int
    raw_records: list[dict[str, str]]
    series_groups: list[SeriesGroup]


# A single local workspace retains the most recently imported file in memory.
active_mri_series: tuple[str, list[SeriesGroup]] | None = None
active_import: tuple[str, list[tuple[Acquisition, bytes]]] | None = None
INVALID_IMPORT = (
    InvalidDicomError, AttributeError, IndexError, ValueError, TypeError,
    EOFError, BadZipFile, NotImplementedError, OSError, RuntimeError,
)


def inspect_import(data: bytearray) -> list[Acquisition]:
    return [inspect_stream(stream) for stream in dicom_streams(data)]


def identifier_text(value) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip(" ")
    return value if value and len(value) <= 64 and value.isprintable() else None


def grouping_key(dataset, index):
    patient = identifier_text(dataset.get("PatientID"))
    issuer_value = dataset.get("IssuerOfPatientID")
    issuer = identifier_text(issuer_value)
    if patient and (issuer or issuer_value in (None, "")):
        return ("patient", issuer, patient)
    study = identifier_text(dataset.get("StudyInstanceUID"))
    if study and re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+", study):
        return ("study", study)
    return ("unassigned", index)


def recovered_identifier(value):
    if isinstance(value, MultiValue):
        value = value[0] if value else None
    if isinstance(value, str):
        return identifier_text(value.split("\0", 1)[0])
    return None


def patient_display_name(value) -> str | None:
    if isinstance(value, MultiValue):
        return None
    text = str(value or "").split("\0", 1)[0]
    for representation in text.split("="):
        parts = [part.strip() for part in representation.split("^") if part.strip()]
        if parts and all(part.isprintable() for part in parts):
            return ", ".join(parts)
    return None


def patient_groups_for(keys, recovered, names):
    patient_studies = {}
    study_patients = {}
    damaged_pairs = set()
    clean_keys_by_study = {}
    for key, pair in zip(keys, recovered):
        if pair is None:
            continue
        patient, study = pair
        patient_studies.setdefault(patient, set()).add(study)
        study_patients.setdefault(study, set()).add(patient)
        if key[0] == "patient":
            clean_keys_by_study.setdefault(study, set()).add(key)
        else:
            damaged_pairs.add(pair)

    groups = {}
    counters = {"patient": 0, "recovered": 0, "study": 0, "unassigned": 0}
    for index, (key, pair) in enumerate(zip(keys, recovered)):
        if pair in damaged_pairs:
            patient, study = pair
            if (len(patient_studies[patient]) == len(study_patients[study]) == 1
                    and len(clean_keys_by_study.get(study, ())) <= 1):
                key = ("recovered", study)
        kind = key[0]
        if key not in groups:
            counters[kind] += 1
            number = counters[kind]
            label = {
                "patient": f"Patient {number}",
                "recovered": f"Recovered patient/study {number}",
                "study": f"Study {number} (patient unassigned)",
                "unassigned": f"Unassigned image {number}",
            }[kind]
            groups[key] = PatientGroup(label=label, images=[])
        groups[key].images.append(index)
    for group in groups.values():
        distinct = {names[index] for index in group.images if names[index]}
        if len(distinct) == 1:
            group.patient_name = distinct.pop()
    return list(groups.values())


def recovered_patient_study(dataset):
    patient = recovered_identifier(dataset.get("PatientID"))
    study = recovered_identifier(dataset.get("StudyInstanceUID"))
    if patient and study and re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+", study):
        return patient, study
    return None


def load_import(data: bytearray, folder: bool = False):
    archive = folder or is_zipfile(BytesIO(data))
    items = []
    keys = []
    recovered = []
    names = []
    skipped = 0
    raw_records = []
    raw_keys = []
    raw_pairs = []
    raw_names = []
    series = {}
    with closing(dicom_streams(data, folder)) as streams:
        for stream in streams:
            try:
                dataset = dcmread(stream, stop_before_pixels=True)
                if recovered_identifier(dataset.file_meta.get("MediaStorageSOPClassUID")) == "1.2.840.10008.5.1.4.1.1.66":
                    fields = {"Object type": "DICOM Raw Data Storage"}
                    name = patient_display_name(dataset.get("PatientName"))
                    if name:
                        fields["Patient name"] = name
                    for label, keyword in (
                        ("Study date", "StudyDate"), ("Study description", "StudyDescription"),
                        ("Series description", "SeriesDescription"), ("Protocol", "ProtocolName"),
                        ("Modality", "Modality"), ("Laterality", "Laterality"),
                        ("Manufacturer", "Manufacturer"), ("Model", "ManufacturerModelName"),
                    ):
                        value = recovered_identifier(dataset.get(keyword))
                        if value:
                            fields[label] = value
                    recorded = recorded_time(dataset, "ContentDate", "ContentTime")
                    if recorded:
                        fields["Recorded"] = recorded
                    fields["Transfer syntax"] = str(dataset.file_meta.get("TransferSyntaxUID", "Unavailable"))
                    fields["Private data fields"] = str(sum(element.tag.is_private for element in dataset.iterall()))
                    raw_keys.append(grouping_key(dataset, -1 - len(raw_records)))
                    raw_pairs.append(recovered_patient_study(dataset))
                    raw_names.append(name)
                    raw_records.append(fields)
                    continue
                metadata = inspect_dataset(dataset)
                stream.seek(0)
                source = stream.read()
                key = grouping_key(dataset, len(items))
                pair = recovered_patient_study(dataset)
            except INVALID_IMPORT:
                if not archive:
                    raise
                skipped += 1
                continue
            keys.append(key)
            recovered.append(pair)
            names.append(patient_display_name(dataset.get("PatientName")))
            if metadata.modality_code == "MR":
                study_uid = identifier_text(dataset.get("StudyInstanceUID"))
                series_uid = identifier_text(dataset.get("SeriesInstanceUID"))
                if study_uid and series_uid:
                    number = optional_number(dataset.get("SeriesNumber"))
                    instance = optional_number(dataset.get("InstanceNumber"))
                    description = recovered_identifier(dataset.get("SeriesDescription")) or "MRI series"
                    label = f"{number:g}. {description}" if number is not None else description
                    entry = series.setdefault((study_uid, series_uid), (label, number, []))
                    entry[2].append((instance if instance is not None else float("inf"), len(items)))
            items.append((metadata, source))
    if not items and not raw_records:
        raise HTTPException(422, "No DICOM images or raw data records with readable headers were found.")
    groups = patient_groups_for(keys + raw_keys, recovered + raw_pairs, names + raw_names)
    image_count = len(items)
    for group in groups:
        group.raw_records = [index - image_count for index in group.images if index >= image_count]
        group.images = [index for index in group.images if index < image_count]
    series_groups = [
        SeriesGroup(label=label, images=[index for _, index in sorted(entries)])
        for label, _, entries in sorted(series.values(), key=lambda item: (
            item[1] if item[1] is not None else float("inf"), item[0],
        ))
    ]
    return items, groups, skipped, raw_records, series_groups


async def read_upload(request: Request) -> bytearray:
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(415, "Send a DICOM file or ZIP as application/octet-stream.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Uploads are limited to 1 GiB.")
        data.extend(chunk)
    return data


@app.post("/api/v1/inspect", response_model=list[Acquisition])
async def inspect_file(request: Request):
    data = await read_upload(request)
    try:
        return await run_in_threadpool(inspect_import, data)
    except INVALID_IMPORT:
        raise HTTPException(422, "Expected a valid DICOM Part 10 image or ZIP.") from None


@app.post("/api/v1/import", response_model=ImportResult)
async def import_file(request: Request, response: Response, folder: bool = False):
    global active_import, active_mri_series
    data = await read_upload(request)
    try:
        items, groups, skipped, raw_records, series_groups = await run_in_threadpool(load_import, data, folder)
    except INVALID_IMPORT:
        raise HTTPException(422, "Expected a valid DICOM Part 10 image or ZIP.") from None
    identifier = uuid4().hex
    active_import = (identifier, items)
    active_mri_series = (identifier, series_groups)
    response.headers["Cache-Control"] = "no-store"
    return ImportResult(
        id=identifier, acquisitions=[metadata for metadata, _ in items],
        patient_groups=groups, skipped_images=skipped, raw_records=raw_records, series_groups=series_groups,
    )


@app.get("/api/v1/import/{identifier}/images/{image}/frames/{frame}")
def get_frame(identifier: str, image: int, frame: int):
    current = active_import
    if current is None or current[0] != identifier:
        raise HTTPException(404, "This import is no longer open. Select the file again.")
    items = current[1]
    if not 0 <= image < len(items):
        raise HTTPException(404, "Image index is outside the import.")
    metadata, source = items[image]
    if not 0 <= frame < metadata.dimensions.frames:
        raise HTTPException(404, "Frame index is outside the image.")
    if metadata.dimensions.width * metadata.dimensions.height > 16_000_000:
        raise HTTPException(413, "This frame exceeds the 16 megapixel preview limit.")
    try:
        png = render_frame(source, frame)
    except (ValueError, TypeError, AttributeError, RuntimeError, NotImplementedError, OSError):
        raise HTTPException(422, "Unable to decode this frame. The pixel data or transfer syntax may be unsupported.") from None
    return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/v1/import/{identifier}/images/{image}/volume")
def get_volume(identifier: str, image: int):
    from .volume import VolumeError, build_volume

    current = active_import
    if current is None or current[0] != identifier:
        raise HTTPException(404, "This import is no longer open. Select the file again.")
    items = current[1]
    if not 0 <= image < len(items):
        raise HTTPException(404, "Image index is outside the import.")
    try:
        metadata, source = items[image]
        voxels, dimensions, bounds, provenance = build_volume(
            source, (other for index, (_, other) in enumerate(items) if index != image),
        )
    except VolumeError as error:
        raise HTTPException(422, str(error)) from None
    except (ValueError, TypeError, AttributeError, RuntimeError, NotImplementedError, OSError, IndexError):
        raise HTTPException(422, "The DICOM stack could not be decoded into a volume.") from None
    return Response(voxels.tobytes(), media_type="application/octet-stream", headers={
        "Cache-Control": "no-store",
        "X-Volume-Dimensions": ",".join(map(str, dimensions)),
        "X-Volume-Size-Mm": ",".join(map(str, bounds)),
        "X-Volume-Geometry": provenance,
    })


@app.get("/api/v1/import/{identifier}/images/{image}/locations", response_model=list[ScanLocation | None])
def get_locations(identifier: str, image: int, response: Response):
    current = active_import
    if current is None or current[0] != identifier:
        raise HTTPException(404, "This import is no longer open. Select the file again.")
    items = current[1]
    if not 0 <= image < len(items):
        raise HTTPException(404, "Image index is outside the import.")
    response.headers["Cache-Control"] = "no-store"
    try:
        return scan_locations([source for _, source in items], image)
    except INVALID_IMPORT:
        raise HTTPException(422, "The DICOM scan locations could not be read.") from None

@app.get("/api/v1/import/{identifier}/series/{series}/mpr")
def get_mri_mpr(identifier: str, series: int):
    from .mri import MriGeometryError, build_mri_volume

    current, catalog = active_import, active_mri_series
    if current is None or catalog is None or current[0] != identifier or catalog[0] != identifier:
        raise HTTPException(404, "This import is no longer open. Select the files again.")
    if not 0 <= series < len(catalog[1]):
        raise HTTPException(404, "MRI series not found.")
    try:
        pixels, dimensions, extent = build_mri_volume([current[1][index][1] for index in catalog[1][series].images])
    except MriGeometryError as error:
        raise HTTPException(422, str(error)) from None
    except (AttributeError, ValueError, TypeError, RuntimeError, OSError, NotImplementedError):
        raise HTTPException(422, "The MRI series could not be decoded for multi-plane viewing.") from None
    return Response(pixels, media_type="application/octet-stream", headers={
        "Cache-Control": "no-store",
        "X-Volume-Dimensions": ",".join(map(str, dimensions)),
        "X-Volume-Size-Mm": ",".join(map(str, extent)),
    })
