import { useEffect, useState, type RefObject } from "react";

export interface Capture { canvas: HTMLCanvasElement; view?: string }
export type CaptureView = () => Capture | undefined;

const LONGEST_SIDE = 4096;

/** Redraw the visible part of a 2D image at full detail, with the same zoom, position, brightness and contrast. */
export function captureImage(
  image: HTMLImageElement, viewport: HTMLElement, stretched: boolean, brightness: number, contrast: number,
): HTMLCanvasElement | undefined {
  const { naturalWidth, naturalHeight } = image;
  const box = image.getBoundingClientRect();
  const frame = viewport.getBoundingClientRect();
  if (!naturalWidth || !naturalHeight || !box.width || !box.height) return undefined;

  // Images without calibration keep their pixel proportions inside the element.
  const fit = Math.min(box.width / naturalWidth, box.height / naturalHeight);
  const width = stretched ? box.width : naturalWidth * fit;
  const height = stretched ? box.height : naturalHeight * fit;
  const left = box.left + (box.width - width) / 2;
  const top = box.top + (box.height - height) / 2;
  const visibleLeft = Math.max(left, frame.left);
  const visibleTop = Math.max(top, frame.top);
  const visibleWidth = Math.min(left + width, frame.right) - visibleLeft;
  const visibleHeight = Math.min(top + height, frame.bottom) - visibleTop;
  if (visibleWidth <= 0 || visibleHeight <= 0) return undefined;

  const scale = Math.min(
    Math.max(window.devicePixelRatio, naturalWidth / width, naturalHeight / height),
    LONGEST_SIDE / Math.max(visibleWidth, visibleHeight),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(visibleWidth * scale));
  canvas.height = Math.max(1, Math.round(visibleHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (left - visibleLeft) * scale, (top - visibleTop) * scale, width * scale, height * scale);

  if (brightness !== 100 || contrast !== 100) {
    // Matches the CSS filters on screen. Canvas filters are not available in every browser.
    const levels = Uint8ClampedArray.from({ length: 256 }, (_, value) => {
      const brightened = Math.min(255, value * brightness / 100);
      return (brightened - 127.5) * contrast / 100 + 127.5;
    });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < pixels.data.length; index += 4) {
      pixels.data[index] = levels[pixels.data[index]];
      pixels.data[index + 1] = levels[pixels.data[index + 1]];
      pixels.data[index + 2] = levels[pixels.data[index + 2]];
    }
    context.putImageData(pixels, 0, 0);
  }
  return canvas;
}

export function SaveImage({ capture, name }: { capture: RefObject<CaptureView | null>; name: string }) {
  const [format, setFormat] = useState<"png" | "jpg">("png");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);

  async function save() {
    const shot = capture.current?.();
    const blob = shot && await new Promise<Blob | null>((resolve) => {
      shot.canvas.toBlob(resolve, format === "png" ? "image/png" : "image/jpeg", 0.95);
    });
    if (!shot || !blob) {
      setMessage("The image is not ready yet. Try again.");
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${[name, shot.view].filter(Boolean).join("-")}.${format}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    setMessage(`Saved ${link.download}`);
  }

  return <div className="save-image">
    <button type="button" onClick={() => void save()}>Save image</button>
    <select aria-label="Image format" value={format} onChange={(event) => setFormat(event.target.value as "png" | "jpg")}>
      <option value="png">PNG</option>
      <option value="jpg">JPG</option>
    </select>
    <span role="status">{message}</span>
  </div>;
}
