import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useDicomFrame } from "./useDicomFrame";
import { FundusPanel } from "./FundusPanel";
import { ImageControls } from "./ImageControls";
import { captureImage, type CaptureView } from "./SaveImage";

interface ViewerProps {
  source: string | readonly string[];
  navigation?: { index: number; onChange: (index: number) => void };
  count: number;
  label: string;
  physicalAspect?: number;
  imageControls?: boolean;
  capture?: Ref<CaptureView>;
  fundus?: { source: string; image: number; open: boolean; close: () => void };
}

export function DicomViewer({ source, count, label, physicalAspect, imageControls, fundus, navigation, capture }: ViewerProps) {
  const calibrated = physicalAspect !== undefined && Number.isFinite(physicalAspect);
  const [localIndex, setLocalIndex] = useState(0);
  const index = navigation?.index ?? localIndex;
  const goTo = navigation?.onChange ?? setLocalIndex;
  const stepFrame = useEffectEvent((step: number) => {
    if (navigation) navigation.onChange(Math.min(count - 1, Math.max(0, navigation.index + step)));
    else setLocalIndex((current) => Math.min(count - 1, Math.max(0, current + step)));
  });
  const { display, error } = useDicomFrame(source, index);
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number }>(null);
  const frameElement = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);

  useImperativeHandle(capture, () => () => {
    if (!display || error || !picture.current || !viewport.current) return undefined;
    const canvas = captureImage(
      picture.current, viewport.current, calibrated, imageControls ? brightness : 100, imageControls ? contrast : 100,
    );
    return canvas && { canvas, view: count > 1 ? `slice-${display.index + 1}` : undefined };
  });

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let motion = 0;
    let horizontal = false;
    const scroll = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const useHorizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = useHorizontal ? event.deltaX : event.deltaY;
      if (!delta || (count < 2 && !useHorizontal)) return;
      event.preventDefault();
      if (count < 2) return;
      if (horizontal !== useHorizontal || Math.sign(motion) !== Math.sign(delta)) motion = 0;
      horizontal = useHorizontal;
      motion += event.deltaMode === 0 ? delta : Math.sign(delta) * 18;
      if (Math.abs(motion) < 18) return;
      const step = Math.sign(motion);
      motion = 0;
      stepFrame(step);
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => element.removeEventListener("wheel", scroll);
  }, [count]);

  function changeZoom(next: number) {
    setZoom(next);
    setPan({ x: 0, y: 0 });
  }

  return (
    <div className="dicom-viewer">
      {imageControls && <ImageControls zoom={zoom} zoomRange={[1, 5]} brightness={brightness} contrast={contrast}
        onZoom={changeZoom} onBrightness={setBrightness} onContrast={setContrast} />}
      <div className={fundus?.open ? "dicom-layout dicom-comparison" : "dicom-layout"}>
        <div className="dicom-image-column">
        <div className={`viewport dicom-viewport${zoom > 1 ? " pannable" : ""}`} ref={viewport} tabIndex={count > 1 ? 0 : undefined}
          aria-label={label}
          onPointerDown={(event) => {
            if (zoom <= 1 || event.button !== 0 || !display) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          }}
          onPointerMove={(event) => {
            const previous = drag.current;
            const frame = frameElement.current;
            if (!previous || previous.id !== event.pointerId || !frame || zoom <= 1) return;
            const dx = event.clientX - previous.x;
            const dy = event.clientY - previous.y;
            const maxX = frame.offsetWidth * (zoom - 1) / 2;
            const maxY = frame.offsetHeight * (zoom - 1) / 2;
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            setPan(({ x, y }) => ({
              x: Math.max(-maxX, Math.min(maxX, x + dx)),
              y: Math.max(-maxY, Math.min(maxY, y + dy)),
            }));
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={(event) => {
            const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1
              : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
            if (step && count > 1) {
              event.preventDefault();
              goTo(Math.min(count - 1, Math.max(0, index + step)));
            }
          }}>
          {display && !error && (
            <div ref={frameElement} className={calibrated ? "calibrated-frame" : "native-frame"}
              style={calibrated ? { aspectRatio: physicalAspect, width: `min(100%, calc(var(--oct-frame-height, 65vh) * ${physicalAspect}))` } : undefined}>
              <img ref={picture} src={display.url} draggable={false}
                style={imageControls ? {
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  filter: `brightness(${brightness}%) contrast(${contrast}%)`,
                } : undefined} alt={count > 1 ? `${label}, frame ${display.index + 1}` : label} />
            </div>
          )}
          {!display && !error && <p role="status">Loading image…</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        {count > 1 && <div className="frame-controls">
          <button type="button" disabled={index === 0} onClick={() => goTo(index - 1)}>Previous</button>
          <input aria-label={navigation ? "Slice" : "Frame"} type="range" min={1} max={count} value={index + 1}
            onChange={(event) => goTo(Number(event.target.value) - 1)} />
          <span>{(display?.index ?? index) + 1} / {count}</span>
          <button type="button" disabled={index === count - 1} onClick={() => goTo(index + 1)}>Next</button>
        </div>}
        </div>
        {fundus?.open && <FundusPanel source={fundus.source} image={fundus.image}
          frame={error ? undefined : display?.index} onNavigate={goTo} close={fundus.close} />}
      </div>
    </div>
  );
}
