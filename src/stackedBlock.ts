import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { RetinaBlock } from "./retinaBlock";
import type { Triple } from "./volumeScene";

/** 0 cuts across the B-scans, 1 cuts by depth (en face) and 2 separates the B-scans. */
export type Direction = 0 | 1 | 2;

/** Depth is stretched so that the thin layers on the cut sides can be seen. */
export const DEPTH_STRETCH = 2.5;
const PIECES: Triple = [12, 6, 12];

const vertexShader = `
  in vec3 source;
  in vec3 kind;
  uniform vec3 gap;
  out vec3 positionInScene;
  out vec3 volumePoint;
  out vec3 surfaceNormal;
  flat out vec2 part;
  void main() {
    // kind.z counts the pieces from the middle of the block, so the middle stays in place.
    positionInScene = position + kind.z * gap;
    volumePoint = source;
    surfaceNormal = normal;
    part = kind.xy;
    gl_Position = projectionMatrix * viewMatrix * vec4(positionInScene, 1.0);
  }
`;

const fragmentShader = (sampling: string) => `
  precision highp float;
  precision highp sampler3D;
  ${sampling}
  uniform sampler2D surface;
  in vec3 positionInScene;
  in vec3 volumePoint;
  in vec3 surfaceNormal;
  flat in vec2 part;
  out vec4 color;
  void main() {
    // part.x: 0 tissue surface, 1 cut side, 2 underside, 3 top of a deeper layer.
    if (part.x > 0.5 && part.x < 2.5) {
      float base = part.x > 1.5 ? 0.12 : 0.14 + 0.86 * tissue(volumePoint);
      color = vec4(displayColor(base) * part.y, 1.0);
      return;
    }
    vec3 towardsViewer = normalize(cameraPosition - positionInScene);
    vec3 light = normalize(towardsViewer + vec3(-0.5, -0.9, 0.35));
    float relief = mix(0.45, 1.12, abs(dot(normalize(surfaceNormal), light)));
    float value = part.x > 2.5 ? 0.14 + 0.86 * tissue(volumePoint)
      : textureLod(surface, volumePoint.xz, smoothing * 0.6).r;
    color = vec4(min(vec3(1.0), displayColor(value) * relief), 1.0);
  }
`;

interface Piece {
  /** First and last grid column, grid row, and share of the tissue depth. */
  columns: [number, number];
  rows: [number, number];
  depth: [number, number];
  /** How many gaps the piece lies from the middle of the block. */
  steps: number;
}

export function createStackedBlock(
  shape: RetinaBlock, dimensions: Triple, size: THREE.Vector3, sampling: string, uniforms: Record<string, THREE.IUniform>,
) {
  const { columns, rows, across, along, top, bottom } = shape;
  const middle = top.reduce((sum, value, index) => sum + (value + bottom[index]) / 2, 0) / top.length;
  const centre = [(across[0] + across[columns - 1]) / 2, middle, (along[0] + along[rows - 1]) / 2];
  const lift = size.length() * 0.0015;
  let pieces: Piece[] = [];
  /** Gap between neighbouring pieces at 100%, and the gap in use. */
  const usualGap = new THREE.Vector3();
  const gap = new THREE.Vector3();
  let lineWanted = true;

  const surface = new THREE.DataTexture(shape.surface, dimensions[0], dimensions[2], THREE.RedFormat);
  surface.minFilter = THREE.LinearMipmapLinearFilter;
  surface.magFilter = THREE.LinearFilter;
  surface.generateMipmaps = true;
  surface.needsUpdate = true;
  const material = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, surface: { value: surface }, gap: { value: gap } }, vertexShader, fragmentShader: fragmentShader(sampling),
    side: THREE.DoubleSide, glslVersion: THREE.GLSL3, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  const lineMaterial = new LineMaterial({ color: "#ff2b2b", linewidth: 3 });
  const line = new LineSegments2(new LineSegmentsGeometry(), lineMaterial);
  for (const item of [mesh, line]) item.frustumCulled = false;

  /** Position inside the scan, from 0 to 1, for any point of the tissue. */
  function locate(column: number, row: number, depth: number): Triple {
    const c = Math.min(columns - 2, Math.floor(column));
    const r = Math.min(rows - 2, Math.floor(row));
    const blend = (map: Float32Array) => {
      const at = r * columns + c;
      const near = map[at] + (map[at + 1] - map[at]) * (column - c);
      const far = map[at + columns] + (map[at + columns + 1] - map[at + columns]) * (column - c);
      return near + (far - near) * (row - r);
    };
    const upper = blend(top);
    return [
      across[c] + (across[c + 1] - across[c]) * (column - c),
      upper + (blend(bottom) - upper) * depth,
      along[r] + (along[r + 1] - along[r]) * (row - r),
    ];
  }

  function place(point: Triple): Triple {
    return [
      (point[0] - centre[0]) * size.x,
      (point[1] - centre[1]) * size.y * DEPTH_STRETCH,
      (point[2] - centre[2]) * size.z,
    ];
  }

  function rebuild() {
    const positions: number[] = [];
    const sources: number[] = [];
    const kinds: number[] = [];
    const indices: number[] = [];
    const grid = (across: number, down: number, kind: number, shade: number, steps: number, at: (i: number, j: number) => Triple) => {
      const first = positions.length / 3;
      for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
        const point = at(i, j);
        sources.push(...point);
        positions.push(...place(point));
        kinds.push(kind, shade, steps);
      }
      for (let j = 0; j < down - 1; j++) for (let i = 0; i < across - 1; i++) {
        const corner = first + j * across + i;
        indices.push(corner, corner + 1, corner + across, corner + 1, corner + across + 1, corner + across);
      }
    };
    for (const { columns: [c0, c1], rows: [r0, r1], depth: [d0, d1], steps } of pieces) {
      const wide = c1 - c0 + 1;
      const long = r1 - r0 + 1;
      grid(wide, long, d0 === 0 ? 0 : 3, 1, steps, (i, j) => locate(c0 + i, r0 + j, d0));
      grid(wide, long, 2, 1, steps, (i, j) => locate(c0 + i, r0 + j, d1));
      for (const row of [r0, r1]) grid(wide, 2, 1, 1, steps, (i, j) => locate(c0 + i, row, j ? d1 : d0));
      for (const column of [c0, c1]) grid(long, 2, 1, 0.85, steps, (i, j) => locate(column, r0 + i, j ? d1 : d0));
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("source", new THREE.Float32BufferAttribute(sources, 3));
    geometry.setAttribute("kind", new THREE.Float32BufferAttribute(kinds, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    mesh.geometry.dispose();
    mesh.geometry = geometry;
  }

  /** Grid position of a share (0 to 1) of the whole scan. */
  function gridPosition(steps: Float32Array, share: number) {
    const target = THREE.MathUtils.clamp(share, steps[0], steps[steps.length - 1]);
    let index = 0;
    while (index < steps.length - 2 && steps[index + 1] < target) index++;
    return index + (target - steps[index]) / (steps[index + 1] - steps[index]);
  }

  return {
    objects: [mesh, line],
    /** Separate the block into pieces, or keep it whole. */
    split(direction?: Direction) {
      const whole: Piece = { columns: [0, columns - 1], rows: [0, rows - 1], depth: [0, 1], steps: 0 };
      pieces = [whole];
      usualGap.set(0, 0, 0);
      if (direction !== undefined) {
        const last = [columns - 1, 1, rows - 1][direction];
        const count = direction === 1 ? PIECES[1] : Math.min(PIECES[direction], Math.max(2, Math.floor(last / 3)));
        usualGap.setComponent(direction, direction === 1 ? size.length() * 0.045 : 0.7 * size.getComponent(direction) / count);
        pieces = Array.from({ length: count }, (_, index) => {
          const range = [index, index + 1].map((edge) => direction === 1 ? edge / count : Math.round(edge * last / count)) as [number, number];
          return { ...whole, [["columns", "depth", "rows"][direction]]: range, steps: index - (count - 1) / 2 };
        });
      }
      rebuild();
    },
    /** Move the pieces apart. 0 closes the block and 1 is the usual gap. */
    spread(amount: number) { gap.copy(usualGap).multiplyScalar(amount); },
    /** Draw the red line around one scan, after the pieces are in place. The share is its position from 0 to 1 in that direction. No direction hides the line. */
    mark(direction: Direction | undefined, share: number) {
      lineWanted = direction !== undefined;
      if (direction === undefined) return;
      const position = direction === 1 ? share : gridPosition(direction === 0 ? across : along, share);
      const segments: number[] = [];
      for (const { columns: [c0, c1], rows: [r0, r1], depth: [d0, d1], steps: away } of pieces) {
        const [from, to] = [[c0, c1], [d0, d1], [r0, r1]][direction];
        const end = [columns - 1, 1, rows - 1][direction];
        if (position < from || position > to || (position === to && to !== end)) continue;
        const corners: Triple[] = direction === 0 ? [[position, r0, d0], [position, r1, d0], [position, r1, d1], [position, r0, d1]]
          : direction === 1 ? [[c0, r0, position], [c1, r0, position], [c1, r1, position], [c0, r1, position]]
          : [[c0, position, d0], [c1, position, d0], [c1, position, d1], [c0, position, d1]];
        const path: Triple[] = [];
        corners.forEach((corner, index) => {
          const next = corners[(index + 1) % corners.length];
          const steps = Math.max(1, Math.ceil(Math.max(Math.abs(next[0] - corner[0]), Math.abs(next[1] - corner[1]))));
          for (let step = 0; step <= steps; step++) {
            const at = corner.map((value, axis) => value + (next[axis] - value) * step / steps) as Triple;
            const point = place(locate(...at)).map((value, axis) => value + away * gap.getComponent(axis)) as Triple;
            // Move the line just outside the tissue so that it is not hidden by it.
            if (at[0] === c0) point[0] -= lift; else if (at[0] === c1) point[0] += lift;
            if (at[1] === r0) point[2] -= lift; else if (at[1] === r1) point[2] += lift;
            if (at[2] === d0) point[1] -= lift; else if (at[2] === d1) point[1] += lift;
            path.push(point);
          }
        });
        for (let index = 0; index < path.length - 1; index++) segments.push(...path[index], ...path[index + 1]);
      }
      line.geometry.dispose();
      line.geometry = new LineSegmentsGeometry().setPositions(segments);
    },
    show(visible: boolean) {
      mesh.visible = visible;
      line.visible = visible && lineWanted;
    },
    dispose() {
      for (const item of [mesh.geometry, material, surface, line.geometry, lineMaterial]) item.dispose();
    },
  };
}
