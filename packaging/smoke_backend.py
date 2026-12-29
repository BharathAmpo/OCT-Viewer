"""Exercise the packaged executable with a synthetic DICOM."""

from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from time import monotonic, sleep
from urllib.error import URLError
from urllib.request import Request, urlopen

from pydicom import dcmwrite
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, SecondaryCaptureImageStorage, generate_uid

BASE = "http://127.0.0.1:8000/api/v1"
ORIGIN = "https://bharathampo.github.io"


def synthetic_dicom() -> bytes:
    meta = FileMetaDataset()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.MediaStorageSOPClassUID = SecondaryCaptureImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta)
    ds.Rows = ds.Columns = 2
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 8
    ds.HighBit = 7
    ds.PixelRepresentation = 0
    ds.PixelData = bytes([20, 40, 60, 80])
    output = BytesIO()
    dcmwrite(output, ds, enforce_file_format=True)
    return output.getvalue()


def check(executable: Path):
    with subprocess.Popen([str(executable.resolve()), "--no-browser"]) as process:
        try:
            deadline = monotonic() + 45
            while monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError("The packaged backend stopped before it was ready.")
                try:
                    with urlopen(BASE + "/health", timeout=1) as response:
                        assert json.load(response) == {"status": "ok"}
                        break
                except (URLError, TimeoutError):
                    sleep(.25)
            else:
                raise RuntimeError("The packaged backend did not become ready.")

            headers = {"Origin": ORIGIN, "Content-Type": "application/octet-stream"}
            with urlopen(Request(BASE + "/import", data=synthetic_dicom(), headers=headers), timeout=10) as response:
                result = json.load(response)
                assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
                assert result["acquisitions"][0]["dimensions"] == {"width": 2, "height": 2, "frames": 1}
            frame_url = BASE + f"/import/{result['id']}/images/0/frames/0"
            with urlopen(Request(frame_url, headers={"Origin": ORIGIN}), timeout=10) as response:
                assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
                assert response.read().startswith(bytes.fromhex("89504e470d0a1a0a"))
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
    print("Packaged backend passed startup, DICOM import, CORS, and PNG rendering.")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
