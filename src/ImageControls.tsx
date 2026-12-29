interface Switch { label: string; on: boolean; onChange: (on: boolean) => void }

interface ImageControlsProps {
  zoom: number;
  zoomRange: readonly [number, number];
  brightness: number;
  contrast: number;
  switches?: Switch[];
  /** Gap between the pieces of a split 3D block. */
  gap?: { value: number; disabled: boolean; onChange: (value: number) => void };
  onZoom: (value: number) => void;
  onBrightness: (value: number) => void;
  onContrast: (value: number) => void;
}

export function ImageControls({
  zoom, zoomRange: [smallest, largest], brightness, contrast, switches = [], gap, onZoom, onBrightness, onContrast,
}: ImageControlsProps) {
  return <div className="oct-image-controls">
    <label>Zoom <output>{zoom.toFixed(1)}×</output>
      <input type="range" min={smallest} max={largest} step={0.1} value={zoom}
        onChange={(event) => onZoom(Number(event.target.value))} />
    </label>
    <label>Brightness <output>{brightness}%</output>
      <input type="range" min={25} max={200} value={brightness}
        onChange={(event) => onBrightness(Number(event.target.value))} />
    </label>
    <label>Contrast <output>{contrast}%</output>
      <input type="range" min={25} max={200} value={contrast}
        onChange={(event) => onContrast(Number(event.target.value))} />
    </label>
    {gap && <label title={gap.disabled ? "Choose a direction in Split into first" : undefined}>Slice gap <output>{gap.value}%</output>
      <input type="range" min={0} max={300} step={5} value={gap.value} disabled={gap.disabled}
        onChange={(event) => gap.onChange(Number(event.target.value))} />
    </label>}
    {switches.map(({ label, on, onChange }) => <button key={label} type="button" role="switch" aria-checked={on}
      onClick={() => onChange(!on)}>
      {label}: {on ? "On" : "Off"}
    </button>)}
    <button type="button" onClick={() => {
      onZoom(1);
      onBrightness(100);
      onContrast(100);
      gap?.onChange(100);
    }}>Reset image</button>
  </div>;
}
