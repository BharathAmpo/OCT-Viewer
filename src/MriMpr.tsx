import { useEffect, useRef, useState } from "react";
import { createVolumeScene, type Triple } from "./volumeScene";

interface MriVolume {
  dimensions: Triple;
  extent: Triple;
  pixels: Uint8Array<ArrayBuffer>;
}

const markerColors = ["#efb479", "#92e6ca", "#9dbaff"] as const;

const planes = [
  { name: "Axial", horizontal: 0, vertical: 1, normal: 2, flip: false },
  { name: "Coronal", horizontal: 0, vertical: 2, normal: 1, flip: true },
  { name: "Sagittal", horizontal: 1, vertical: 2, normal: 0, flip: true },
] as const;

function readTriple(value: string | null): Triple {
  const parts = value?.split(",").map(Number);
  if (parts?.length !== 3 || parts.some((part) => !Number.isFinite(part) || part <= 0)) {
    throw new Error("The MRI volume is missing its dimensions or spacing.");
  }
  return [parts[0], parts[1], parts[2]];
}

function Plane({ plane, volume, point, onChange, placement, onPromote }: {
  plane: typeof planes[number];
  volume: MriVolume;
  point: Triple;
  onChange: (point: Triple) => void;
  placement: "primary" | "upper" | "lower";
  onPromote: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { horizontal, vertical, normal, flip } = plane;
  const width = volume.dimensions[horizontal];
  const height = volume.dimensions[vertical];
  const depth = volume.dimensions[normal];
  const { pixels } = volume;
  const [nx, ny] = volume.dimensions;

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(width, height);
    const coordinates: Triple = [...point];
    for (let row = 0; row < height; row++) {
      coordinates[vertical] = flip ? height - 1 - row : row;
      for (let column = 0; column < width; column++) {
        coordinates[horizontal] = column;
        const [x, y, z] = coordinates;
        const value = pixels[x + nx * (y + ny * z)];
        const offset = 4 * (column + row * width);
        image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = value;
        image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }, [point, width, height, horizontal, vertical, flip, pixels, nx, ny]);

  return (
    <figure className={`mri-plane mri-plane-${placement}`}>
      <figcaption>
        <button type="button" className="mri-plane-title" aria-pressed={placement === "primary"} onClick={onPromote}>
          <span className="mri-plane-key" style={{ background: markerColors[normal] }} aria-hidden="true" />
          {plane.name}
        </button>
      </figcaption>
      <button type="button" className="mri-plane-image" aria-label={`${plane.name} image. Click to move the other planes.`}
        style={{ aspectRatio: volume.extent[horizontal] / volume.extent[vertical] }}
        onClick={(event) => {
          if (event.detail === 0) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const x = Math.max(0, Math.min(width - 1, Math.floor((event.clientX - rect.left) * width / rect.width)));
          const y = Math.max(0, Math.min(height - 1, Math.floor((event.clientY - rect.top) * height / rect.height)));
          const next: Triple = [...point];
          next[horizontal] = x;
          next[vertical] = flip ? height - 1 - y : y;
          onChange(next);
        }}>
        <canvas ref={canvas} width={width} height={height} aria-hidden="true" />
        <span className="mri-crosshair" aria-hidden="true" style={{
          left: `${100 * (point[horizontal] + .5) / width}%`,
          top: `${100 * ((flip ? height - 1 - point[vertical] : point[vertical]) + .5) / height}%`,
        }} />
      </button>
      <div className="frame-controls">
        <input type="range" aria-label={`${plane.name} slice`} min={0} max={depth - 1} value={point[normal]}
          onChange={(event) => {
            const next: Triple = [...point];
            next[normal] = Number(event.target.value);
            onChange(next);
          }} />
        <span>{point[normal] + 1} / {depth}</span>
      </div>
    </figure>
  );
}

function MriVolumePreview({ volume, point }: { volume: MriVolume; point: Triple }) {
  const container = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createVolumeScene>>(undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!container.current) return;
    try {
      const view = createVolumeScene(container.current, {
        pixels: volume.pixels,
        dimensions: volume.dimensions,
        size: volume.extent,
        geometry: "Patient-aligned MRI",
      }, markerColors);
      scene.current = view;
      return () => {
        scene.current = undefined;
        view.dispose();
      };
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not start the 3D MRI renderer.");
    }
  }, [volume]);

  useEffect(() => { scene.current?.showMarkers(point); }, [volume, point]);

  return (
    <figure className="mri-plane mri-volume-panel">
      <figcaption>3D volume</figcaption>
      {error ? <p role="alert">{error}</p> : <>
        <div className="volume-viewport mri-volume-viewport" ref={container} role="img"
          aria-label="Rotatable MRI volume with three colored slice outlines" />
        <div className="volume-toolbar mri-volume-controls">
          <button type="button" onClick={() => scene.current?.zoom(.8)}>Zoom in</button>
          <button type="button" onClick={() => scene.current?.zoom(1.25)}>Zoom out</button>
          <button type="button" onClick={() => scene.current?.reset()}>Reset view</button>
        </div>
      </>}
    </figure>
  );
}

export default function MriMpr({ source }: { source: string }) {
  const [volume, setVolume] = useState<MriVolume>();
  const [primary, setPrimary] = useState<typeof planes[number]["name"]>("Axial");
  const [point, setPoint] = useState<Triple>([0, 0, 0]);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(source, { signal: controller.signal });
        if (!response.ok) {
          const details = await response.json();
          throw new Error(details.detail ?? "Could not open the multi-plane view.");
        }
        const dimensions = readTriple(response.headers.get("X-Volume-Dimensions"));
        const extent = readTriple(response.headers.get("X-Volume-Size-Mm"));
        const pixels = new Uint8Array(await response.arrayBuffer());
        if (!dimensions.every(Number.isInteger) || pixels.length !== dimensions[0] * dimensions[1] * dimensions[2]) {
          throw new Error("The MRI volume has an unexpected size.");
        }
        if (!controller.signal.aborted) {
          setPoint([Math.floor(dimensions[0] / 2), Math.floor(dimensions[1] / 2), Math.floor(dimensions[2] / 2)]);
          setVolume({ dimensions, extent, pixels });
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not open the multi-plane view.");
      }
    })();
    return () => controller.abort();
  }, [source]);

  if (error) return <p role="alert">{error} Use <strong>Slices</strong> to view the original images.</p>;
  if (!volume) return <p role="status">Preparing MRI planes…</p>;

  const orderedPlanes = [
    ...planes.filter((plane) => plane.name === primary),
    ...planes.filter((plane) => plane.name !== primary),
  ];
  const placements = ["primary", "upper", "lower"] as const;

  return (
    <div className="mri-mpr">
      <div className="mri-planes">
        {orderedPlanes.map((plane, index) => <Plane key={plane.name} plane={plane} volume={volume}
          point={point} onChange={setPoint} placement={placements[index]} onPromote={() => setPrimary(plane.name)} />)}
        <MriVolumePreview volume={volume} point={point} />
      </div>
      <p>Drag the volume to rotate and scroll to zoom. Click a slice to move the crosshairs and the matching outlines on the volume.</p>
    </div>
  );
}
