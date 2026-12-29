from io import BytesIO

import numpy as np
from PIL import Image
from pydicom.pixels import apply_color_lut, apply_voi_lut, pixel_array
from pydicom.pixels.processing import apply_modality_lut
from pydicom.dataset import Dataset


def scale_pixels(pixels: np.ndarray, low: float, high: float) -> np.ndarray:
    if high <= low:
        return np.zeros(pixels.shape, dtype=np.uint8)
    return np.clip((pixels.astype(np.float32) - low) * (255 / (high - low)), 0, 255).astype(np.uint8)


def render_frame(source: bytes, index: int) -> bytes:
    attributes = Dataset()
    pixels = pixel_array(
        BytesIO(source),
        index=index,
        ds_out=attributes,
        specific_tags=[
            "WindowCenter", "WindowWidth", "VOILUTFunction", "VOILUTSequence",
            "RescaleSlope", "RescaleIntercept", "ModalityLUTSequence",
            "RedPaletteColorLookupTableDescriptor",
            "GreenPaletteColorLookupTableDescriptor",
            "BluePaletteColorLookupTableDescriptor",
            "RedPaletteColorLookupTableData",
            "GreenPaletteColorLookupTableData",
            "BluePaletteColorLookupTableData",
            "SegmentedRedPaletteColorLookupTableData",
            "SegmentedGreenPaletteColorLookupTableData",
            "SegmentedBluePaletteColorLookupTableData",
        ],
    )
    interpretation = attributes.PhotometricInterpretation
    if interpretation in {"MONOCHROME1", "MONOCHROME2"}:
        if "VOILUTSequence" in attributes or ("WindowCenter" in attributes and "WindowWidth" in attributes):
            pixels = apply_voi_lut(apply_modality_lut(pixels, attributes), attributes)
            if attributes.get("VOILUTSequence"):
                low, high = 0, (1 << attributes.VOILUTSequence[0].LUTDescriptor[2]) - 1
            else:
                bits = attributes.BitsStored
                signed = attributes.PixelRepresentation == 1
                low = -(1 << (bits - 1)) if signed else 0
                high = low + (1 << bits) - 1
                if "ModalityLUTSequence" in attributes:
                    low, high = 0, (1 << attributes.ModalityLUTSequence[0].LUTDescriptor[2]) - 1
                elif "RescaleSlope" in attributes and "RescaleIntercept" in attributes:
                    slope, intercept = attributes.RescaleSlope, attributes.RescaleIntercept
                    low, high = sorted((low * slope + intercept, high * slope + intercept))
        else:
            bits = attributes.BitsStored
            low = -(1 << (bits - 1)) if attributes.PixelRepresentation == 1 else 0
            high = low + (1 << bits) - 1
        pixels = scale_pixels(pixels, low, high)
        if interpretation == "MONOCHROME1":
            pixels = 255 - pixels
    elif interpretation == "PALETTE COLOR":
        pixels = apply_color_lut(pixels, attributes)
        if pixels.dtype != np.uint8:
            pixels = scale_pixels(pixels, 0, np.iinfo(pixels.dtype).max)
    elif pixels.ndim == 3 and pixels.shape[-1] == 3 and interpretation in {"RGB", "YBR_FULL", "YBR_FULL_422", "YBR_ICT", "YBR_RCT"}:
        # pydicom returns supported YBR data converted to RGB.
        if pixels.dtype != np.uint8:
            pixels = scale_pixels(pixels, 0, (1 << attributes.BitsStored) - 1)
    else:
        raise ValueError("Unsupported photometric interpretation.")

    result = BytesIO()
    Image.fromarray(pixels).save(result, format="PNG", compress_level=1)
    return result.getvalue()
