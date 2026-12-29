import { useEffect, useMemo, useState } from "react";
import { nearestScan, scanStrip, svgPoints, type Point } from "./fundusNavigation";

interface ScanLocation {
  image: number;
  frame: number;
  width: number;
  height: number;
  points: Point[];
}

function FundusImage({ source, location, locations, onNavigate }: {
  source: string;
  location: ScanLocation;
  locations: (ScanLocation | null)[];
  onNavigate: (index: number) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const { image, frame, width, height } = location;
  const { scans, strips } = useMemo(() => {
    const matching = locations.flatMap((item, index) =>
      item?.image === image && item.frame === frame ? [{ index, points: item.points }] : []);
    const coverage = matching.slice(1).flatMap((scan, index) => {
      const previous = matching[index];
      return scan.index === previous.index + 1
        ? [{ index: scan.index, points: scanStrip(previous.points, scan.points) }] : [];
    });
    return { scans: matching, strips: coverage };
  }, [locations, image, frame]);
  const points = svgPoints(location.points);
  if (failed) return <p role="alert">The linked fundus image could not be decoded.</p>;
  return (
    <div className="fundus-image">
      <img src={source} alt="Fundus reference for this OCT scan"
        width={location.width} height={location.height}
        onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      {loaded && <svg viewBox={`0 0 ${location.width} ${location.height}`} aria-hidden="true"
        onClick={(event) => {
          const transform = event.currentTarget.getScreenCTM();
          if (!transform) return;
          const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
          const index = nearestScan([point.x, point.y], scans);
          if (index !== undefined) onNavigate(index);
        }}>
        {strips.map((strip) => <polygon key={strip.index} className="fundus-hit-area" points={strip.points} />)}
        <polyline className="fundus-line-outline" points={points}
          fill="none" vectorEffect="non-scaling-stroke" />
        <polyline className="fundus-line" points={points}
          fill="none" vectorEffect="non-scaling-stroke" />
      </svg>}
    </div>
  );
}

export function FundusPanel({ source, image, frame, close, onNavigate }: {
  source: string;
  image: number;
  frame: number | undefined;
  close: () => void;
  onNavigate: (index: number) => void;
}) {
  const [locations, setLocations] = useState<(ScanLocation | null)[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${source}/${image}/locations`, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail ?? "Scan locations could not be loaded.");
        if (!controller.signal.aborted) setLocations(data);
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : "Scan locations could not be loaded.");
        }
      }
    })();
    return () => controller.abort();
  }, [source, image]);

  const location = frame === undefined ? null : locations?.[frame];
  const reference = location && `${source}/${location.image}/frames/${location.frame}`;
  return (
    <aside id="fundus-panel" className="fundus-panel" aria-label="Fundus reference">
      <div className="fundus-heading">
        <h2>Fundus reference</h2>
        <button type="button" onClick={close}>Close</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!error && (!locations || frame === undefined) && <p role="status">Loading scan position…</p>}
      {locations && frame !== undefined && !location && <p>No linked fundus coordinates for this B-scan.</p>}
      {locations && location && reference && frame !== undefined && <>
        <FundusImage key={reference} source={reference} location={location} locations={locations} onNavigate={onNavigate} />
        <p>B-scan {frame + 1} · Recorded DICOM position</p>
        <p>Click within the scanned area to jump to a B-scan.</p>
      </>}
    </aside>
  );
}
