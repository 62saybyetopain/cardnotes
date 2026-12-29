import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  AnatomyLayerId,
  AnatomySubLayerId,
  SKIN_BRONZE_SLIDER_VALUE,
  SKIN_FULL_SLIDER_VALUE,
} from './anatomyTypes';

export { SKIN_BRONZE_SLIDER_VALUE, SKIN_FULL_SLIDER_VALUE };
export const SKIN_BRONZE_LOOK = { colorHex: 0xb8863b, roughness: 0.34, metalness: 1.0 } as const;

const EYEBALL_INCLUDE_PATTERN =
  /\b(eyeball|eyeballs|cornea|lens|iris|retina|sclera|vitreous|pupil|choroid|ciliary|aqueous|bulbus oculi|anterior chamber|posterior chamber|optic disc|eye|eyes)\b/i;
const EYEBALL_EXCLUDE_PATTERN =
  /\b(nerve|ganglion|tract|artery|vein|muscle|orbicularis|rectus|oblique|levator|eyelid|eyelids|palpebr\w*|lacrimal|auditory|tympanic|cochlea|vestibule|semicircular|malleus|incus|stapes|tongue|olfactory|eye socket)\b/i;
const HAIR_MESH_PATTERN =
  /\b(hair|hairs|scalp hair|eyebrow|eyebrows|eyelash|eyelashes|beard|mustache|moustache|wig|braid|ponytail)\b/i;

export function isBronzeEyeballMeshName(
  layerId: AnatomyLayerId | undefined,
  meshName: string,
): boolean {
  if (layerId !== AnatomyLayerId.BRAIN_SENSE) {
    return false;
  }
  const text = meshName.trim();
  if (text.length === 0) {
    return false;
  }
  if (EYEBALL_EXCLUDE_PATTERN.test(text)) {
    return false;
  }
  return EYEBALL_INCLUDE_PATTERN.test(text);
}

export function isHairMeshName(meshName: string): boolean {
  const text = meshName.trim();
  if (text.length === 0) {
    return false;
  }
  return HAIR_MESH_PATTERN.test(text);
}

const CLOTH_COLOR_HEX = 0xb3202a;
// CONTRACT: skin_merged.glb 單位為公尺、Y 朝上、正面朝 +Z，下列高度依此模型實測。來源: skin_merged.glb（bbox）；守護: 無（此契約缺少守護）
const CLOTH_GAP_M = 0.008;
const CLOTH_LAYER_M = 0.002;
const BAND_TOP_Y = 0.955;
const BAND_HEIGHT_M = 0.032;
const FLAP_APEX_Y = 0.69;
const FLAP_HALF_WIDTH_M = 0.125;
const FLAP_TIP_HALF_WIDTH_M = 0.035;
const FLAP_ROWS = 24;
const FLAP_COLS = 20;
const TRUNK_HALF_WIDTH_M = 0.22;
const BAND_SEGMENTS = 96;
const BAND_SAMPLE_HEIGHTS = 5;

export function isSkinBronze(sliderValue: number): boolean {
  return sliderValue >= SKIN_BRONZE_SLIDER_VALUE;
}

export function toSkinOpacity(sliderValue: number): number {
  return Math.max(0, Math.min(1, sliderValue / SKIN_FULL_SLIDER_VALUE));
}

export function isSkinBronzeVisible(
  parentLayerVisibility: Readonly<Record<AnatomyLayerId, boolean>>,
  subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>,
  subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>,
): boolean {
  return (
    parentLayerVisibility[AnatomyLayerId.SKIN] &&
    subLayerVisibility[AnatomySubLayerId.SKIN] &&
    isSkinBronze(subLayerOpacities[AnatomySubLayerId.SKIN])
  );
}

export function createSkinEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(new RoomEnvironment(), 0.04);
  generator.dispose();
  return target;
}

export function attachSkinEnvMap(root: THREE.Object3D, envMap: THREE.Texture): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
      node.material.envMap = envMap;
      node.material.envMapIntensity = 0;
    }
  });
}

function buildGridIndices(rows: number, cols: number): number[] {
  const indices: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const a = r * (cols + 1) + c;
      const b = a + cols + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return indices;
}

function cross(o: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: readonly THREE.Vector2[]): THREE.Vector2[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (input: readonly THREE.Vector2[]): THREE.Vector2[] => {
    const chain: THREE.Vector2[] = [];
    for (const point of input) {
      while (chain.length > 1 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) {
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

function hullRadius(hull: readonly THREE.Vector2[], dirX: number, dirZ: number): number {
  let radius = 0;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const ex = b.x - a.x;
    const ez = b.y - a.y;
    const denom = dirX * ez - dirZ * ex;
    if (Math.abs(denom) < 1e-9) return;
    const t = (a.x * ez - a.y * ex) / denom;
    const u = (a.x * dirZ - a.y * dirX) / denom;
    if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) radius = Math.max(radius, t);
  });
  return radius;
}

export function createLoincloth(skinRoot: THREE.Object3D, envMap: THREE.Texture): THREE.Group {
  skinRoot.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();

  const slice: number[] = [];
  skinRoot.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const position = node.geometry.getAttribute('position');
    const index = node.geometry.getIndex();
    const count: number = index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
      const corners = [0, 1, 2].map((k) =>
        new THREE.Vector3()
          .fromBufferAttribute(position, index?.getX(i + k) ?? i + k)
          .applyMatrix4(node.matrixWorld),
      );
      if (
        corners.every((p) => p.y < FLAP_APEX_Y) ||
        corners.every((p) => p.y > BAND_TOP_Y) ||
        corners.every((p) => Math.abs(p.x) > TRUNK_HALF_WIDTH_M)
      ) {
        continue;
      }
      corners.forEach((p) => slice.push(p.x, p.y, p.z));
    }
  });
  const sliceGeometry = new THREE.BufferGeometry();
  sliceGeometry.setAttribute('position', new THREE.Float32BufferAttribute(slice, 3));
  const sliceMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const target = new THREE.Mesh(sliceGeometry, sliceMaterial);

  const waist: THREE.Vector2[] = [];
  for (let c = 0; c < BAND_SEGMENTS; c += 1) {
    const angle = (c / BAND_SEGMENTS) * Math.PI * 2;
    direction.set(Math.sin(angle), 0, Math.cos(angle));
    let radius = 0;
    for (let h = 0; h < BAND_SAMPLE_HEIGHTS; h += 1) {
      const y = BAND_TOP_Y - (h / (BAND_SAMPLE_HEIGHTS - 1)) * BAND_HEIGHT_M;
      raycaster.set(origin.set(0, y, 0), direction);
      const hit = raycaster.intersectObject(target, false)[0];
      if (hit !== undefined) radius = Math.max(radius, hit.distance);
    }
    if (radius > 0) waist.push(new THREE.Vector2(direction.x * radius, direction.z * radius));
  }
  const hull = convexHull(waist);

  const band: number[] = [];
  for (let r = 0; r <= 1; r += 1) {
    const y = BAND_TOP_Y - r * BAND_HEIGHT_M;
    for (let c = 0; c <= BAND_SEGMENTS; c += 1) {
      const angle = (c / BAND_SEGMENTS) * Math.PI * 2;
      const dirX = Math.sin(angle);
      const dirZ = Math.cos(angle);
      const radius = hullRadius(hull, dirX, dirZ) + CLOTH_GAP_M;
      band.push(dirX * radius, y, dirZ * radius);
    }
  }

  const bandFrontZ = (x: number): number => {
    let z = 0;
    for (let i = 0; i < BAND_SEGMENTS; i += 1) {
      const a = i * 3;
      const b = a + 3;
      const span = band[b] - band[a];
      const t = span === 0 ? -1 : (x - band[a]) / span;
      if (t >= 0 && t <= 1) z = Math.max(z, band[a + 2] + t * (band[b + 2] - band[a + 2]));
    }
    return z;
  };

  const flap: number[] = [];
  let hangingZ = -Infinity;
  for (let r = 0; r <= FLAP_ROWS; r += 1) {
    const v = r / FLAP_ROWS;
    const y = BAND_TOP_Y - v * (BAND_TOP_Y - FLAP_APEX_Y);
    const halfWidth = FLAP_HALF_WIDTH_M * (1 - v) + FLAP_TIP_HALF_WIDTH_M * v;
    const surfaceZ = Array.from({ length: FLAP_COLS + 1 }, (_, c) => {
      const x = ((c / FLAP_COLS) * 2 - 1) * halfWidth;
      raycaster.set(origin.set(x, y, 1), direction.set(0, 0, -1));
      const hit = raycaster.intersectObject(target, false)[0];
      const skinZ = hit === undefined ? -Infinity : hit.point.z + CLOTH_GAP_M;
      return y >= BAND_TOP_Y - BAND_HEIGHT_M * 1.5
        ? Math.max(skinZ, bandFrontZ(x) + CLOTH_LAYER_M)
        : skinZ;
    });
    hangingZ = Math.max(...surfaceZ, hangingZ - 0.002);
    surfaceZ.forEach((z, c) => {
      const u = (c / FLAP_COLS) * 2 - 1;
      flap.push(u * halfWidth, y, Math.max(z, hangingZ - 0.025 * u * u));
    });
  }

  sliceGeometry.dispose();
  sliceMaterial.dispose();

  const material = new THREE.MeshStandardMaterial({
    color: CLOTH_COLOR_HEX,
    roughness: 0.85,
    metalness: 0,
    side: THREE.DoubleSide,
    envMap,
    envMapIntensity: 0.25,
  });

  const group = new THREE.Group();
  group.name = 'AnatomySkinLoincloth';
  for (const [positions, rows, cols] of [
    [flap, FLAP_ROWS, FLAP_COLS],
    [band, 1, BAND_SEGMENTS],
  ] as const) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(buildGridIndices(rows, cols));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.raycast = () => undefined;
    group.add(mesh);
  }
  return group;
}