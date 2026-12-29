from unittest import TestCase

from pydicom.dataset import Dataset
from pydicom.multival import MultiValue

from backend.main import recorded_time


def dataset(**fields):
    result = Dataset()
    for keyword, value in fields.items():
        setattr(result, keyword, value)
    return result


class Fields(dict):
    """Header values as pydicom returns them for damaged exports."""


class CaptureTimeTests(TestCase):
    def test_combined_field(self):
        for value in ("20250304154525", "20250304154525.123456", "20250304154525+0530"):
            self.assertEqual(
                recorded_time(dataset(AcquisitionDateTime=value), "AcquisitionDateTime"), "2025-03-04 15:45:25",
            )

    def test_separate_date_and_time(self):
        source = dataset(AcquisitionDate="20250304", AcquisitionTime="154525.5")
        self.assertEqual(recorded_time(source, "AcquisitionDate", "AcquisitionTime"), "2025-03-04 15:45:25")

    def test_bytes_after_a_null_are_ignored(self):
        self.assertEqual(
            recorded_time(Fields(AcquisitionDateTime="20250304154525\0\x95u"), "AcquisitionDateTime"),
            "2025-03-04 15:45:25",
        )
        source = Fields(AcquisitionDate="20250304\0", AcquisitionTime=MultiValue(str, ["154525\0\0P", "\x0cw"]))
        self.assertEqual(recorded_time(source, "AcquisitionDate", "AcquisitionTime"), "2025-03-04 15:45:25")

    def test_missing_partial_or_impossible_times_are_unavailable(self):
        for source in (
            Fields(), Fields(AcquisitionDate="20250304"), Fields(AcquisitionTime="154525"),
            Fields(AcquisitionDate="20251304", AcquisitionTime="154525"),
            Fields(AcquisitionDate="20250304", AcquisitionTime="1545"),
        ):
            self.assertIsNone(recorded_time(source, "AcquisitionDate", "AcquisitionTime"))
