import type { VolumeData } from "./volumeScene";

/** The tissue between its upper and lower surface, measured on a coarse grid of columns. */
export interface RetinaBlock {
  columns: number;
  rows: number;
  /** Position of each grid column and row across the volume, from 0 to 1. */
  across: Float32Array;
  along: Float32Array;
  /** Depth of the surfaces from 0 (top of the scan) to 1, stored row by row. */
  top: Float32Array;
  bottom: Float32Array;
  /** Brightness seen from above for every stored column, from 0 to 255. */
  surface: Uint8Array<ArrayBuffer>;
}

/** Tissue is at least this many levels thick. */
const RUN = 3;
/** How many neighbouring points on each side are averaged. */
const REACH = 2;
/** Share of the local tissue brightness at which the surface begins. */
const SURFACE_SHARE = 0.35;

function median(values: number[]) {
  values.sort((first, second) => first - second);
  return values[values.length >> 1];
}

/** Replace isolated errors, then smooth. Missing values (NaN) are filled from their neighbours. */
function clean(map: Float32Array, columns: number, rows: number, reach: number, passes: number) {
  let current = map;
  const filter = (radius: number, combine: (near: number[]) => number) => {
    const next = new Float32Array(current.length);
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      const near: number[] = [];
      for (let r = Math.max(0, row - radius); r <= Math.min(rows - 1, row + radius); r++) {
        for (let c = Math.max(0, column - radius); c <= Math.min(columns - 1, column + radius); c++) {
          const value = current[r * columns + c];
          if (!Number.isNaN(value)) near.push(value);
        }
      }
      next[row * columns + column] = near.length ? combine(near) : NaN;
    }
    current = next;
  };
  filter(reach, median);
  for (let guard = 0; guard < Math.max(columns, rows) && current.some(Number.isNaN); guard++) filter(2, median);
  for (let pass = 0; pass < passes; pass++) filter(1, (near) => near.reduce((sum, value) => sum + value, 0) / near.length);
  return current;
}

/**
 * Keep only connected pieces of tissue, so that specks floating above the retina are not taken for its surface.
 * A real bump stays, however tall it is, because it is attached. Pieces smaller than 5% of the largest are removed.
 */
function keepConnected(tissue: Uint8Array, levels: number, columns: number, rows: number) {
  const piece = new Int32Array(tissue.length);
  const queue = new Int32Array(tissue.length);
  const sizes = [0];
  const line = levels * columns;
  for (let seed = 0; seed < tissue.length; seed++) {
    if (!tissue[seed] || piece[seed]) continue;
    const name = sizes.length;
    let end = 0;
    const visit = (index: number) => { if (tissue[index] && !piece[index]) { piece[index] = name; queue[end++] = index; } };
    visit(seed);
    for (let next = 0; next < end; next++) {
      const index = queue[next];
      const level = index % levels;
      const column = Math.floor(index / levels) % columns;
      if (level > 0) visit(index - 1);
      if (level < levels - 1) visit(index + 1);
      if (column > 0) visit(index - levels);
      if (column < columns - 1) visit(index + levels);
      if (index >= line) visit(index - line);
      if (index < line * (rows - 1)) visit(index + line);
    }
    sizes.push(end);
  }
  const smallest = 0.05 * sizes.reduce((largest, size) => Math.max(largest, size), 0);
  for (let index = 0; index < tissue.length; index++) if (sizes[piece[index]] < smallest) tissue[index] = 0;
}

/** Longest stretch of rows or columns in which most positions contain tissue. */
function usableRange(filled: number[]): [number, number] | undefined {
  let best: [number, number] | undefined;
  let start = -1;
  for (let index = 0; index <= filled.length; index++) {
    if (index < filled.length && filled[index] > 0.3) { if (start < 0) start = index; continue; }
    if (start >= 0 && (!best || index - start > best[1] - best[0] + 1)) best = [start, index - 1];
    start = -1;
  }
  return best;
}

/**
 * Find the tissue block. Brightness runs from 0 to 1: `background` is the typical empty area,
 * and anything above `threshold` can be tissue.
 */
export function findRetinaBlock({ pixels, dimensions: [width, height, depth] }: VolumeData, threshold: number, background: number): RetinaBlock | undefined {
  const stepX = Math.max(1, Math.round(width / 160));
  const stepZ = Math.max(1, Math.round(depth / 160));
  const stepY = 2;
  const allColumns = Math.floor(width / stepX);
  const allRows = Math.floor(depth / stepZ);
  const levels = Math.floor(height / stepY);
  const firstHit = new Float32Array(allColumns * allRows).fill(NaN);
  const lastHit = new Float32Array(allColumns * allRows).fill(NaN);
  const tissue = new Uint8Array(levels * allColumns * allRows);
  const brightness = new Float32Array(tissue.length);

  for (let row = 0; row < allRows; row++) for (let column = 0; column < allColumns; column++) {
    // Include the neighbouring points so that grain does not decide where the tissue starts.
    const x0 = Math.max(0, column * stepX - REACH);
    const x1 = Math.min(width, (column + 1) * stepX + REACH);
    const z0 = Math.max(0, row * stepZ - REACH);
    const z1 = Math.min(depth, (row + 1) * stepZ + REACH);
    const points = (x1 - x0) * (z1 - z0) * stepY;
    for (let level = 0; level < levels; level++) {
      let sum = 0;
      for (let z = z0; z < z1; z++) for (let y = level * stepY; y < (level + 1) * stepY; y++) {
        const start = width * (y + height * z);
        for (let x = x0; x < x1; x++) sum += pixels[start + x];
      }
      const index = level + levels * (column + allColumns * row);
      brightness[index] = sum / points / 255;
      tissue[index] = brightness[index] > threshold ? 1 : 0;
    }
    // Single bright grains are not tissue: it has to be bright over several levels in a row.
    const start = levels * (column + allColumns * row);
    for (let level = 0, run = 0; level <= levels; level++) {
      if (level < levels && tissue[start + level]) { run++; continue; }
      if (run < RUN) tissue.fill(0, start + level - run, start + level);
      run = 0;
    }
  }
  keepConnected(tissue, levels, allColumns, allRows);
  for (let index = 0; index < firstHit.length; index++) {
    const profile = tissue.subarray(index * levels, (index + 1) * levels);
    const first = profile.indexOf(1);
    if (first < 0) continue;
    // A faint membrane can lie just above the retina. It is far dimmer than the tissue below it, so
    // the surface is where the brightness first reaches a share of what this column has further down.
    const values = brightness.subarray(index * levels, (index + 1) * levels);
    const below = values.subarray(first, first + Math.round(levels / 6)).filter((_, level) => profile[first + level]);
    const local = below.reduce((sum, value) => sum + value, 0) / below.length;
    const cut = background + SURFACE_SHARE * (local - background);
    let surface = first;
    for (let run = 0; surface < levels && run < RUN; surface++) run = values[surface] > cut ? run + 1 : 0;
    firstHit[index] = Math.max(first, surface - RUN);
    lastHit[index] = profile.lastIndexOf(1) + 1;
  }

  const share = (count: number, other: number, at: (index: number, across: number) => number) =>
    Array.from({ length: count }, (_, index) => {
      let found = 0;
      for (let position = 0; position < other; position++) if (!Number.isNaN(firstHit[at(index, position)])) found++;
      return found / other;
    });
  const rowRange = usableRange(share(allRows, allColumns, (row, column) => row * allColumns + column));
  const columnRange = usableRange(share(allColumns, allRows, (column, row) => row * allColumns + column));
  if (!rowRange || !columnRange) return undefined;
  const columns = columnRange[1] - columnRange[0] + 1;
  const rows = rowRange[1] - rowRange[0] + 1;
  if (columns < 8 || rows < 8) return undefined;

  const crop = (map: Float32Array) => {
    const result = new Float32Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      const start = (row + rowRange[0]) * allColumns + columnRange[0];
      result.set(map.subarray(start, start + columns), row * columns);
    }
    return result;
  };
  const top = clean(crop(firstHit), columns, rows, 3, 2);
  const bottom = clean(crop(lastHit), columns, rows, 5, 12);
  for (let index = 0; index < top.length; index++) {
    top[index] = Math.min(top[index] / levels, 0.98);
    bottom[index] = Math.min(1, Math.max(bottom[index] / levels, top[index] + 0.05));
  }

  // From above, show the brightest thin layer under each point. Vessels cast shadows on it, so they appear dark.
  const surface = new Uint8Array(width * depth);
  const thickness = Math.max(3, Math.round(height / 45));
  const raw = new Float32Array(width * depth);
  for (let z = 0; z < depth; z++) for (let x = 0; x < width; x++) {
    const column = Math.min(columns - 1, Math.max(0, Math.floor(x / stepX) - columnRange[0]));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(z / stepZ) - rowRange[0]));
    const from = Math.floor(top[row * columns + column] * height);
    const to = Math.min(height, Math.ceil(bottom[row * columns + column] * height));
    let sum = 0;
    let brightest = 0;
    for (let y = from; y < to; y++) {
      sum += pixels[x + width * (y + height * z)];
      if (y - from >= thickness) sum -= pixels[x + width * (y - thickness + height * z)];
      if (y - from >= thickness - 1 && sum > brightest) brightest = sum;
    }
    raw[z * width + x] = brightest / thickness;
  }
  const sorted = Array.from({ length: 20_000 }, (_, index) => raw[Math.floor(index * raw.length / 20_000)]).sort((a, b) => a - b);
  const dark = sorted[Math.floor(sorted.length * 0.02)];
  const light = Math.max(dark + 1, sorted[Math.floor(sorted.length * 0.995)]);
  for (let index = 0; index < raw.length; index++) {
    surface[index] = Math.min(255, Math.max(0, 255 * (0.12 + 0.88 * (raw[index] - dark) / (light - dark))));
  }

  return {
    columns, rows, top, bottom, surface,
    across: Float32Array.from({ length: columns }, (_, column) =>
      column === 0 && columnRange[0] === 0 ? 0
        : column === columns - 1 && columnRange[1] === allColumns - 1 ? 1 : ((column + columnRange[0] + 0.5) * stepX) / width),
    along: Float32Array.from({ length: rows }, (_, row) =>
      row === 0 && rowRange[0] === 0 ? 0
        : row === rows - 1 && rowRange[1] === allRows - 1 ? 1 : ((row + rowRange[0] + 0.5) * stepZ) / depth),
  };
}
