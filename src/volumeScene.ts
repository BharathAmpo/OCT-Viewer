import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { findRetinaBlock } from "./retinaBlock";
import { createStackedBlock, type Direction } from "./stackedBlock";

export type Triple = [number, number, number];

export interface VolumeData {
  pixels: Uint8Array<ArrayBuffer>;
  dimensions: Triple;
  size: Triple;
  geometry: string;
}

const vertexShader = `
  out vec3 positionInScene;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    positionInScene = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const sampling = `
  uniform sampler3D voxels;
  uniform vec3 size;
  uniform float brightness;
  uniform float contrast;
  uniform float smoothing;
  uniform float noiseFloor;
  uniform float whiteLevel;
  // Smoothing reads averaged copies of the volume that the graphics card keeps next to the original.
  float tissue(vec3 point) {
    return clamp((textureLod(voxels, point, smoothing).r - noiseFloor) / (whiteLevel - noiseFloor), 0.0, 1.0);
  }
  vec3 displayColor(float value) {
    return vec3(clamp((min(value * brightness, 1.0) - 0.5) * contrast + 0.5, 0.0, 1.0));
  }
`;

const sliceShader = `
  precision highp float;
  precision highp sampler3D;
  ${sampling}
  in vec3 positionInScene;
  out vec4 color;
  void main() {
    color = vec4(displayColor(tissue(positionInScene / size + 0.5)), 1.0);
  }
`;

const projectionShader = `
  precision highp float;
  precision highp sampler3D;
  ${sampling}
  uniform bool solid;
  uniform vec3 voxelSize;
  uniform vec3 background;
  in vec3 positionInScene;
  out vec4 color;
  void main() {
    vec3 exitPoint = positionInScene / size + 0.5;
    vec3 ray = normalize((cameraPosition - positionInScene) / size);
    vec3 safeRay = mix(vec3(0.000001), ray, step(vec3(0.000001), abs(ray)));
    vec3 otherSide = mix(vec3(0.0), vec3(1.0), step(vec3(0.0), safeRay));
    vec3 distances = (otherSide - exitPoint) / safeRay;
    float lengthInside = min(distances.x, min(distances.y, distances.z));
    if (!solid) {
      float intensity = 0.0;
      for (int i = 0; i < 448; i++) {
        vec3 point = clamp(exitPoint + ray * lengthInside * (float(i) + 0.5) / 448.0, 0.0, 1.0);
        intensity = max(intensity, tissue(point));
      }
      color = vec4(max(displayColor(intensity), noiseFloor > 0.0 ? background : vec3(0.0)), 1.0);
      return;
    }
    // Build the picture from the viewer inwards, so tissue in front hides what is behind it.
    vec3 towardsViewer = normalize(cameraPosition - positionInScene);
    float stepLength = length(ray * lengthInside * size) / 448.0;
    vec3 total = vec3(0.0);
    float remaining = 1.0;
    for (int i = 447; i >= 0; i--) {
      vec3 point = clamp(exitPoint + ray * lengthInside * (float(i) + 0.5) / 448.0, 0.0, 1.0);
      float value = tissue(point);
      if (value <= 0.01) continue;
      float opacity = 1.0 - exp(-OPACITY * value * value * stepLength);
      vec3 reach = voxelSize * exp2(smoothing) * 1.5;
      vec3 slope = vec3(
        tissue(point + vec3(reach.x, 0.0, 0.0)) - tissue(point - vec3(reach.x, 0.0, 0.0)),
        tissue(point + vec3(0.0, reach.y, 0.0)) - tissue(point - vec3(0.0, reach.y, 0.0)),
        tissue(point + vec3(0.0, 0.0, reach.z)) - tissue(point - vec3(0.0, 0.0, reach.z))
      ) / (reach * size);
      float steepness = length(slope);
      float facing = steepness > 0.0001 ? abs(dot(slope / steepness, towardsViewer)) : 1.0;
      total += remaining * opacity * min(vec3(1.0), displayColor(value) * mix(0.7, 1.5, facing));
      remaining *= 1.0 - opacity;
      if (remaining < 0.02) break;
    }
    color = vec4(total + remaining * background, 1.0);
  }
`.replace("OPACITY", "60.0");

interface NoiseProfile { middle: number; stored: number; smoothed: number; bright: number }

/** Estimate the background noise and tissue brightness (0 to 1), as stored and after smoothing. */
function measureNoise({ pixels, dimensions: [width, height, depth] }: VolumeData): NoiseProfile {
  const [stored, smoothed] = [1, 2].map((block) => {
    const samples: number[] = [];
    for (let index = 0; index < 40_000; index++) {
      // A fixed pattern covers the volume evenly and gives the same answer every time.
      const x = Math.floor(((index * 0.8191725134) % 1) * Math.max(1, width - block));
      const y = Math.floor(((index * 0.6710436067) % 1) * Math.max(1, height - block));
      const z = Math.floor(((index * 0.5497004779) % 1) * Math.max(1, depth - block));
      let sum = 0;
      for (let k = 0; k < block; k++) for (let j = 0; j < block; j++) for (let i = 0; i < block; i++) {
        sum += pixels[x + i + width * (y + j + height * (z + k))];
      }
      if (sum > 0) samples.push(sum / block ** 3 / 255);
    }
    samples.sort((first, second) => first - second);
    const middle = samples[Math.floor(samples.length / 2)] ?? 0;
    // Tissue is bright, so the darker half describes the noise alone.
    const below = samples.filter((value) => value < middle);
    const spread = Math.sqrt(below.reduce((total, value) => total + (middle - value) ** 2, 0) / Math.max(1, below.length));
    return { middle, spread, bright: samples[Math.floor(samples.length * 0.998)] ?? 1 };
  });
  return {
    middle: smoothed.middle, stored: stored.spread, smoothed: smoothed.spread,
    bright: Math.max(smoothed.bright, smoothed.middle + 0.1),
  };
}

/** Smallest and largest zoom, relative to the starting view. */
export const VOLUME_ZOOM = [0.4, 3] as const;

export function createVolumeScene(container: HTMLDivElement, data: VolumeData, markerColors?: readonly [string, string, string]) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2");
  if (!context || Math.max(...data.dimensions) > context.getParameter(context.MAX_3D_TEXTURE_SIZE)) {
    throw new Error("This device does not support the WebGL 2 texture required for this volume.");
  }
  const renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  container.appendChild(canvas);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#080d13");
  const size = new THREE.Vector3(...data.size);
  const radius = size.length() / 2;
  const camera = new THREE.PerspectiveCamera(40, 1, radius / 100, radius * 50);
  camera.up.copy(markerColors ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, -1, 0));
  const initialView = markerColors ? new THREE.Vector3(0.85, -1, 0.72) : new THREE.Vector3(0.85, -0.72, -1);
  const startingDistance = radius * 3.4;
  camera.position.copy(initialView.normalize().multiplyScalar(startingDistance));

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minDistance = startingDistance / VOLUME_ZOOM[1];
  controls.maxDistance = startingDistance / VOLUME_ZOOM[0];
  controls.update();
  controls.saveState();

  const texture = new THREE.Data3DTexture(data.pixels, ...data.dimensions);
  texture.format = THREE.RedFormat;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const uniforms = {
    voxels: { value: texture }, size: { value: size }, brightness: { value: 1 }, contrast: { value: 1 },
    smoothing: { value: 0 }, noiseFloor: { value: 0 }, whiteLevel: { value: 1 }, solid: { value: false },
    voxelSize: { value: new THREE.Vector3(...data.dimensions.map((count) => 1 / count) as Triple) },
    background: { value: new THREE.Vector3(8, 13, 19).divideScalar(255) },
  };
  const sliceMaterial = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader: sliceShader, side: THREE.DoubleSide, glslVersion: THREE.GLSL3,
  });
  const projectionMaterial = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader: projectionShader, side: THREE.BackSide, glslVersion: THREE.GLSL3,
  });
  const box = new THREE.BoxGeometry(...data.size);
  const projection = new THREE.Mesh(box, projectionMaterial);
  scene.add(projection);

  const wireGeometry = new THREE.EdgesGeometry(box);
  const wireMaterial = new THREE.LineBasicMaterial({ color: "#79a9b5", transparent: true, opacity: 0.55 });
  const outline = new THREE.LineSegments(wireGeometry, wireMaterial);
  scene.add(outline);
  const slices = [
    new THREE.Mesh(new THREE.PlaneGeometry(size.z, size.y), sliceMaterial),
    new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.z), sliceMaterial),
    new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.y), sliceMaterial),
  ];
  slices[0].rotation.y = Math.PI / 2;
  slices[1].rotation.x = Math.PI / 2;
  slices.forEach((slice) => { slice.visible = false; });
  scene.add(...slices);
  const markers = markerColors?.map((color, axis) => {
    const geometry = new THREE.EdgesGeometry(slices[axis].geometry);
    const material = new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false });
    const marker = new THREE.LineSegments(geometry, material);
    marker.rotation.copy(slices[axis].rotation);
    marker.renderOrder = 2;
    marker.visible = false;
    scene.add(marker);
    return marker;
  });

  function positionOnAxis(axis: number, index: number) {
    return ((index + 0.5) / data.dimensions[axis] - 0.5) * size.getComponent(axis);
  }

  const draw = () => renderer.render(scene, camera);
  let noise: NoiseProfile | undefined;
  let reducing = false;
  let shownAxis = -1;
  let outlineWanted = true;

  function applyLevels() {
    noise ??= measureNoise(data);
    // The solid view always needs a cut-off: without one, noise in front would cover the tissue.
    const hideNoise = reducing || shownAxis === -2;
    uniforms.smoothing.value = reducing ? 1 : 0;
    uniforms.noiseFloor.value = hideNoise ? noise.middle + 3.5 * (reducing ? noise.smoothed : noise.stored) : 0;
    uniforms.whiteLevel.value = reducing || shownAxis < -1 ? Math.min(1, noise.bright * 1.1) : 1;
  }

  let block: ReturnType<typeof createStackedBlock> | undefined;
  let splitDirection: Direction | "whole" | undefined;

  function buildBlock() {
    noise ??= measureNoise(data);
    const shape = findRetinaBlock(data, noise.middle + Math.max(1.7 * noise.smoothed, 0.05 * (noise.bright - noise.middle)), noise.middle);
    if (!shape) return undefined;
    const built = createStackedBlock(shape, data.dimensions, size, sampling, uniforms);
    scene.add(...built.objects);
    return built;
  }

  let reportZoom = (_level: number) => {};
  controls.addEventListener("change", () => {
    draw();
    reportZoom(startingDistance / camera.position.length());
  });
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    draw();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);

  return {
    /** Axis 0 to 2 shows one plane, -1 the brightest-point projection and -2 the solid volume. */
    show(axis: number, index: number) {
      block?.show(false);
      outline.visible = outlineWanted;
      projection.visible = axis === -1 || axis === -2;
      uniforms.solid.value = axis === -2;
      shownAxis = axis;
      applyLevels();
      slices.forEach((slice, dimension) => {
        slice.visible = dimension === axis;
        if (slice.visible) {
          slice.position.setComponent(dimension, positionOnAxis(dimension, index));
        }
      });
      draw();
    },
    /**
     * Show the tissue as stacked slices, whole or split in one direction, with or without a red line around one scan.
     * The gap between the pieces is a share of the usual one.
     * Returns false if no clear tissue surface is found.
     */
    showStack(split: Direction | undefined, marked: Direction | undefined, share: number, gap: number) {
      block ??= buildBlock();
      if (block) {
        if (splitDirection !== (split ?? "whole")) block.split(split);
        splitDirection = split ?? "whole";
        block.spread(gap);
        block.mark(marked, share);
        block.show(true);
      }
      projection.visible = outline.visible = false;
      slices.forEach((slice) => { slice.visible = false; });
      shownAxis = -3;
      applyLevels();
      draw();
      return block !== undefined;
    },
    showMarkers(indices: Triple) {
      markers?.forEach((marker, axis) => {
        marker.visible = true;
        marker.position.setComponent(axis, positionOnAxis(axis, indices[axis]));
      });
      draw();
    },
    zoom(factor: number) {
      camera.position.setLength(THREE.MathUtils.clamp(camera.position.length() * factor, controls.minDistance, controls.maxDistance));
      controls.update();
      draw();
    },
    zoomTo(level: number) {
      camera.position.setLength(THREE.MathUtils.clamp(startingDistance / level, controls.minDistance, controls.maxDistance));
      controls.update();
      draw();
    },
    /** Report the zoom level whenever scrolling, pinching or a button changes it. */
    onZoom(listener: (level: number) => void) { reportZoom = listener; },
    /** Percentages, applied to the scan but not to the background or outline. */
    adjust(brightness: number, contrast: number) {
      uniforms.brightness.value = brightness / 100;
      uniforms.contrast.value = contrast / 100;
      draw();
    },
    /** Show or hide the cube around the scan. */
    showOutline(on: boolean) {
      outlineWanted = on;
      outline.visible = on && shownAxis !== -3;
      draw();
    },
    /** Off shows the stored values. On averages neighbouring points and hides the background noise. */
    reduceNoise(on: boolean) {
      reducing = on;
      applyLevels();
      draw();
    },
    reset: () => controls.reset(),
    /** Copy the current view, redrawn sharper than on screen. */
    capture() {
      const { clientWidth: width, clientHeight: height } = container;
      const copy = document.createElement("canvas");
      const target = copy.getContext("2d");
      if (!width || !height || !target) return undefined;
      const onScreen = renderer.getPixelRatio();
      renderer.setPixelRatio(Math.min(Math.max(window.devicePixelRatio, 2), 4096 / Math.max(width, height)));
      draw();
      copy.width = canvas.width;
      copy.height = canvas.height;
      target.drawImage(canvas, 0, 0);
      renderer.setPixelRatio(onScreen);
      draw();
      return copy;
    },
    dispose() {
      observer.disconnect();
      controls.dispose();
      block?.dispose();
      texture.dispose();
      sliceMaterial.dispose();
      projectionMaterial.dispose();
      markers?.forEach((marker) => {
        marker.geometry.dispose();
        marker.material.dispose();
      });
      box.dispose();
      wireGeometry.dispose();
      wireMaterial.dispose();
      slices.forEach((slice) => slice.geometry.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
