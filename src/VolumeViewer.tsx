import { createPortal } from "react-dom";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { CaptureView } from "./SaveImage";
import { ImageControls } from "./ImageControls";
import { DEPTH_STRETCH, type Direction } from "./stackedBlock";
import { createVolumeScene, VOLUME_ZOOM, type Triple, type VolumeData } from "./volumeScene";

function readTriple(header: string | null): Triple {
  const parts = header?.split(",").map(Number);
  if (parts?.length !== 3 || parts.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error("The volume response is missing valid geometry.");
  }
  return [parts[0], parts[1], parts[2]];
}

const planeNames = ["orthogonal", "en-face", "b-scan"];
const STACK = -3;
const DEPTH_STEPS = 100;

export default function VolumeViewer({ source, toolbar, capture }: {
  source: string; toolbar?: HTMLDivElement | null; capture?: Ref<CaptureView>;
}) {
  const [data, setData] = useState<VolumeData>();
  const [error, setError] = useState("");
  const [axis, setAxis] = useState(-2);
  const [slice, setSlice] = useState(0);
  const [noSurface, setNoSurface] = useState(false);
  const [split, setSplit] = useState<Direction>();
  const [marked, setMarked] = useState<Direction | undefined>(2);
  const [gap, setGap] = useState(100);
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [reduceNoise, setReduceNoise] = useState(true);
  const [outline, setOutline] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createVolumeScene>>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await fetch(source, { signal: controller.signal });
        if (!result.ok) {
          const detail = await result.json();
          throw new Error(detail.detail ?? "Could not build the volume.");
        }
        const dimensions = readTriple(result.headers.get("X-Volume-Dimensions"));
        const size = readTriple(result.headers.get("X-Volume-Size-Mm"));
        const pixels = new Uint8Array(await result.arrayBuffer());
        if (pixels.length !== dimensions[0] * dimensions[1] * dimensions[2]) {
          throw new Error("The volume response has an unexpected size.");
        }
        if (!controller.signal.aborted) {
          setData({ pixels, dimensions, size, geometry: result.headers.get("X-Volume-Geometry") ?? "" });
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : "Could not build the volume.");
        }
      }
    })();
    return () => controller.abort();
  }, [source]);

  useEffect(() => {
    if (!data || !container.current) return;
    try {
      const view = createVolumeScene(container.current, data);
      scene.current = view;
      view.onZoom((level) => setZoom(Math.round(level * 10) / 10));
      return () => {
        scene.current = undefined;
        view.dispose();
      };
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not start the 3D renderer.");
    }
  }, [data]);

  // The number of positions for the slider: scans in a plane, or steps through the tissue for en face.
  const sliderAxis = axis === STACK ? marked ?? -1 : axis;
  const sliceCount = !data || sliderAxis < 0 ? 0
    : axis === STACK && marked === 1 ? DEPTH_STEPS : data.dimensions[sliderAxis];

  useEffect(() => {
    if (axis === STACK) {
      setNoSurface(scene.current?.showStack(split, marked, (slice + 0.5) / Math.max(1, sliceCount), gap / 100) === false);
    } else {
      setNoSurface(false);
      scene.current?.show(axis, slice);
    }
  }, [data, axis, slice, split, marked, sliceCount, gap]);
  useEffect(() => { scene.current?.reduceNoise(reduceNoise); }, [data, reduceNoise]);
  useEffect(() => { scene.current?.showOutline(outline); }, [data, outline]);
  useEffect(() => { scene.current?.adjust(brightness, contrast); }, [data, brightness, contrast]);

  useImperativeHandle(capture, () => () => {
    const canvas = scene.current?.capture();
    return canvas && { canvas, view: axis === STACK ? marked === undefined ? "3d-stack" : `3d-stack-${planeNames[marked]}-${slice + 1}` : axis === -2 ? "3d" : axis === -1 ? "3d-projection" : `3d-${planeNames[axis]}-${slice + 1}` };
  });

  const controls = data && (
    <div className="volume-toolbar">
      <label className="volume-view-picker">View <select value={axis} onChange={(event) => {
        const next = Number(event.target.value);
        setAxis(next);
        setMarked((current) => current === undefined ? undefined : 2);
        setSlice(next === -1 || next === -2 ? 0 : Math.floor(data.dimensions[next === STACK ? 2 : next] / 2));
      }}>
        <option value={-2}>Solid volume</option>
        <option value={STACK}>Stacked slices with red line</option>
        <option value={-1}>Volume projection</option>
        <option value={2}>B-scan plane</option>
        <option value={0}>Orthogonal plane</option>
        <option value={1}>En face plane</option>
      </select></label>
      {axis === STACK && <>
        <label className="volume-view-picker">Split into <select value={split ?? ""} onChange={(event) => {
          setSplit(event.target.value === "" ? undefined : Number(event.target.value) as Direction);
        }}>
          <option value="">One block</option>
          <option value={2}>B-scans</option>
          <option value={0}>Orthogonal slices</option>
          <option value={1}>En face layers</option>
        </select></label>
        <label className="volume-view-picker">Red line <select value={marked ?? ""} onChange={(event) => {
          if (event.target.value === "") { setMarked(undefined); return; }
          const next = Number(event.target.value) as Direction;
          setMarked(next);
          setSlice(Math.floor((next === 1 ? DEPTH_STEPS : data.dimensions[next]) / 2));
        }}>
          <option value="">Off</option>
          <option value={2}>B-scan</option>
          <option value={0}>Orthogonal</option>
          <option value={1}>En face</option>
        </select></label>
      </>}
      <button onClick={() => scene.current?.zoom(0.8)}>Zoom in</button>
      <button onClick={() => scene.current?.zoom(1.25)}>Zoom out</button>
      <button onClick={() => scene.current?.reset()}>Reset view</button>
    </div>
  );

  return (
    <div className="volume-viewer">
      {!data && !error && <p role="status">Building 3D preview…</p>}
      {error && <p role="alert">{error}</p>}
      {data && !error && <>
        {toolbar ? createPortal(controls, toolbar) : controls}
        <ImageControls zoom={zoom} zoomRange={VOLUME_ZOOM} brightness={brightness} contrast={contrast}
          gap={axis === STACK ? { value: gap, disabled: split === undefined, onChange: setGap } : undefined}
          switches={[
            { label: "Noise reduction", on: reduceNoise, onChange: setReduceNoise },
            // The stacked view draws the tissue on its own, without the cube around the scan.
            ...(axis === STACK ? [] : [{ label: "Cube outline", on: outline, onChange: setOutline }]),
          ]}
          onZoom={(level) => scene.current?.zoomTo(level)} onBrightness={setBrightness} onContrast={setContrast} />
        <div ref={container} className="volume-viewport" role="img" aria-label="Interactive OCT volume" />
        {noSurface && <p role="alert">No clear tissue surface was found in this scan. Choose another view.</p>}
        {sliceCount > 0 && <div className="frame-controls">
          <label htmlFor="volume-slice">{axis !== STACK || marked === undefined ? "Slice" : `Red line: ${["orthogonal", "tissue depth", "B-scan"][marked]}`}</label>
          <input id="volume-slice" type="range" min={1} max={sliceCount} value={slice + 1}
            onChange={(event) => setSlice(Number(event.target.value) - 1)} />
          <span>{axis === STACK && marked === 1 ? `${slice + 1}%` : `${slice + 1} / ${sliceCount}`}</span>
        </div>}
        <p>Drag to rotate. Scroll to zoom.{axis === STACK && ` Depth is stretched ${DEPTH_STRETCH} times in this view.`}</p>
        <p>{data.geometry}. Preview grid {data.dimensions.join(" × ")} voxels.</p>
      </>}
    </div>
  );
}
