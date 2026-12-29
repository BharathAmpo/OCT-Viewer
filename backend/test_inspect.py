from io import BytesIO
from unittest import TestCase
from zipfile import ZipFile

from pydicom import dcmwrite
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.errors import InvalidDicomError
from pydicom.uid import ExplicitVRLittleEndian, SecondaryCaptureImageStorage, generate_uid

from backend.main import inspect, inspect_import


class InspectTests(TestCase):
    def test_geometry_fields_are_independent(self):
        meta = FileMetaDataset()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.MediaStorageSOPClassUID = SecondaryCaptureImageStorage
        meta.MediaStorageSOPInstanceUID = generate_uid()
        dataset = FileDataset(None, {}, file_meta=meta)
        dataset.Rows = 20
        dataset.Columns = 10
        dataset.NumberOfFrames = 4
        measures = Dataset()
        measures.PixelSpacing = [0.002, 0.013]
        measures.SliceThickness = 0.027
        shared = Dataset()
        shared.PixelMeasuresSequence = [measures]
        dataset.SharedFunctionalGroupsSequence = [shared]
        dataset.PatientName = "Synthetic^Fixture"

        source = BytesIO()
        dcmwrite(source, dataset, enforce_file_format=True)
        result = inspect(source.getvalue())

        self.assertEqual(result.dimensions.model_dump(), {"width": 10, "height": 20, "frames": 4})
        self.assertEqual(result.row_spacing_mm, 0.002)
        self.assertEqual(result.column_spacing_mm, 0.013)
        self.assertEqual(result.slice_thickness_mm, 0.027)
        self.assertIsNone(result.spacing_between_slices_mm)
        self.assertNotIn("Synthetic", result.model_dump_json())

        archive = BytesIO()
        with ZipFile(archive, "w") as bundle:
            bundle.writestr("scan", source.getvalue())
            bundle.writestr("notes.txt", "Synthetic fixture")
        self.assertEqual(inspect_import(bytearray(archive.getvalue())), [result])

    def test_rejects_non_dicom(self):
        with self.assertRaises(InvalidDicomError):
            inspect(b"not a DICOM file")
