/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/AnatomyViewport.tsx（匯入 PinMarkerResources 與 createPinMarkerResources 建立法向量貼面標記點）
 * @depends-on public/models/anatomy/skin.glb（轉移痛熱圖複用其幾何緩衝，不可由此模組 dispose 幾何）
 */

import * as THREE from 'three';
import {
  PinLayerType,
  ReferredPainLevel,
  ReferredPainSpot,
} from './anatomyTypes';

export enum PinVisualTier {
  NORMAL = 'normal',
  FOCUSED = 'focused',
  DIMMED = 'dimmed',
}

export { MAX_REFERRED_SPOTS } from './anatomyTypes';

export interface PinMarkerResources {
  readonly planeGeometry: THREE.PlaneGeometry;
  readonly textures: ReadonlyMap<PinLayerType, THREE.CanvasTexture>;
  readonly materials: ReadonlyMap<string, THREE.MeshBasicMaterial>;
  readonly haloTexture: THREE.CanvasTexture;
  readonly haloMaterial: THREE.MeshBasicMaterial;
  dispose(): void;
}

function createPinCanvasTexture(type: PinLayerType): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('無法取得 2D Canvas Context 以繪製標記點圖示。');
  }

  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;

  if (type === PinLayerType.TRP) {
    // 白外描邊＋實心黑色叉叉 ×（在深色背景、紅肌腹與象牙骨上皆清晰可辨）
    const arm = 34;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - arm, cy - arm);
    ctx.lineTo(cx + arm, cy + arm);
    ctx.moveTo(cx + arm, cy - arm);
    ctx.lineTo(cx - arm, cy + arm);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 28;
    ctx.stroke();

    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 16;
    ctx.stroke();
  } else if (type === PinLayerType.CC) {
    // 琥珀橘實心菱形 ◆ 配深色與淺色雙細框
    const r = 42;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();

    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#fef3c7';
    ctx.stroke();
  } else {
    // 青綠色中空圓環 ○（重疊時可清楚看見中心套住的 × 或 ◆）
    const r = 44;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 20;
    ctx.strokeStyle = '#064e3b';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 12;
    ctx.strokeStyle = '#10b981';
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createSelectionHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('無法取得 2D Canvas Context 以繪製選取光圈。');
  }

  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 52, 0, Math.PI * 2);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 10;
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function getPinMaterialKey(type: PinLayerType, tier: PinVisualTier): string {
  return `${type}:${tier}`;
}

export function createPinMarkerResources(): PinMarkerResources {
  const planeGeometry = new THREE.PlaneGeometry(1, 1);
  const textures = new Map<PinLayerType, THREE.CanvasTexture>();
  const materials = new Map<string, THREE.MeshBasicMaterial>();

  const opacityByTier: Readonly<Record<PinVisualTier, number>> = {
    [PinVisualTier.NORMAL]: 0.96,
    [PinVisualTier.FOCUSED]: 1.0,
    [PinVisualTier.DIMMED]: 0.24,
  };

  for (const type of [PinLayerType.TRP, PinLayerType.CC, PinLayerType.ACUPOINT]) {
    const tex = createPinCanvasTexture(type);
    textures.set(type, tex);
    for (const tier of [PinVisualTier.NORMAL, PinVisualTier.FOCUSED, PinVisualTier.DIMMED]) {
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.02,
        opacity: opacityByTier[tier],
        side: THREE.DoubleSide,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      materials.set(getPinMaterialKey(type, tier), mat);
    }
  }

  const haloTexture = createSelectionHaloTexture();
  const haloMaterial = new THREE.MeshBasicMaterial({
    map: haloTexture,
    transparent: true,
    alphaTest: 0.02,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  return {
    planeGeometry,
    textures,
    materials,
    haloTexture,
    haloMaterial,
    dispose(): void {
      planeGeometry.dispose();
      for (const mat of materials.values()) {
        mat.dispose();
      }
      materials.clear();
      for (const tex of textures.values()) {
        tex.dispose();
      }
      textures.clear();
      haloMaterial.dispose();
      haloTexture.dispose();
    },
  };
}

export function syncPinMarkerMaterialMode(
  resources: PinMarkerResources,
  isBronzeOverlay: boolean,
): void {
  const targetDepthTest = !isBronzeOverlay;
  const targetSide = isBronzeOverlay ? THREE.FrontSide : THREE.DoubleSide;

  for (const mat of resources.materials.values()) {
    if (mat.depthTest !== targetDepthTest || mat.side !== targetSide) {
      mat.depthTest = targetDepthTest;
      mat.side = targetSide;
      mat.needsUpdate = true;
    }
  }
  if (
    resources.haloMaterial.depthTest !== targetDepthTest ||
    resources.haloMaterial.side !== targetSide
  ) {
    resources.haloMaterial.depthTest = targetDepthTest;
    resources.haloMaterial.side = targetSide;
    resources.haloMaterial.needsUpdate = true;
  }
}

const MASK_DIM_X = 64;
const MASK_DIM_Y = 128;
const MASK_DIM_Z = 64;
const MIN_BOX_SPAN_X = 0.32;
const MIN_BOX_SPAN_Y = 0.64;
const MIN_BOX_SPAN_Z = 0.32;
const ERASE_FULL_THRESHOLD = 0.4;

const REFERRED_VERTEX_SHADER = `
  out vec3 vWorldPos;
  out vec3 vWorldNormal;
  void main() {
    float normalLen = length(normal);
    vec3 safeNormal = normalLen > 0.0001 ? normal / normalLen : vec3(0.0);
    vec3 displaced = position + safeNormal * 0.0020;
    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    vec3 wn = mat3(modelMatrix) * safeNormal;
    float wnLen = length(wn);
    vWorldNormal = wnLen > 0.0001 ? wn / wnLen : vec3(0.0, 1.0, 0.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const REFERRED_FRAGMENT_SHADER = `
  uniform int uHasMask;
  uniform highp sampler3D uMaskTex;
  uniform vec3 uBoxMin;
  uniform vec3 uBoxInvSize;
  in vec3 vWorldPos;
  in vec3 vWorldNormal;
  out vec4 fragColor;

  float hexGridDist(vec2 p) {
    const vec2 s = vec2(1.0, 1.7320508);
    vec2 h = s * 0.5;
    vec2 a = mod(p, s) - h;
    vec2 b = mod(p - h, s) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    return length(gv);
  }

  float evalStipplePlane(vec2 uv, float density, vec2 aa) {
    const float COARSE_SCALE = 180.0;
    const float FINE_SCALE = 360.0;

    float d1 = hexGridDist(uv * COARSE_SCALE);
    float d2 = hexGridDist(uv * FINE_SCALE);

    float r1 = 0.18 * smoothstep(0.03, 0.22, density);
    float r2 = mix(0.0, 0.36, smoothstep(0.36, 0.66, density))
             + mix(0.0, 0.24, smoothstep(0.66, 0.94, density));

    float dot1 = r1 > 0.001 ? 1.0 - smoothstep(r1 - aa.x, r1 + aa.x, d1) : 0.0;
    float dot2 = r2 > 0.001 ? 1.0 - smoothstep(r2 - aa.y, r2 + aa.y, d2) : 0.0;
    return max(dot1, dot2);
  }

  void main() {
    const float COARSE_SCALE = 180.0;
    const float FINE_SCALE = 360.0;

    vec2 aaX = vec2(
      clamp(length(fwidth(vWorldPos.yz * COARSE_SCALE)) * 0.65, 0.015, 0.12),
      clamp(length(fwidth(vWorldPos.yz * FINE_SCALE)) * 0.65, 0.02, 0.16)
    );
    vec2 aaY = vec2(
      clamp(length(fwidth(vWorldPos.xz * COARSE_SCALE)) * 0.65, 0.015, 0.12),
      clamp(length(fwidth(vWorldPos.xz * FINE_SCALE)) * 0.65, 0.02, 0.16)
    );
    vec2 aaZ = vec2(
      clamp(length(fwidth(vWorldPos.xy * COARSE_SCALE)) * 0.65, 0.015, 0.12),
      clamp(length(fwidth(vWorldPos.xy * FINE_SCALE)) * 0.65, 0.02, 0.16)
    );

    if (uHasMask == 0) {
      discard;
    }
    vec3 uvw = (vWorldPos - uBoxMin) * uBoxInvSize;
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) {
      discard;
    }

    vec2 mask = texture(uMaskTex, uvw).rg;
    float essDensity = smoothstep(0.02, 0.85, mask.r);
    float spillDensity = smoothstep(0.02, 0.36, mask.g) * 0.34;
    float density = max(essDensity, spillDensity);
    if (density < 0.03) {
      discard;
    }

    vec3 nAbs = abs(normalize(vWorldNormal));
    vec3 n2 = nAbs * nAbs;
    vec3 n4 = n2 * n2;
    vec3 w = n4 * n4 * n4;
    w /= max(w.x + w.y + w.z, 0.0001);

    float aX = w.x > 0.005 ? evalStipplePlane(vWorldPos.yz, density, aaX) : 0.0;
    float aY = w.y > 0.005 ? evalStipplePlane(vWorldPos.xz, density, aaY) : 0.0;
    float aZ = w.z > 0.005 ? evalStipplePlane(vWorldPos.xy, density, aaZ) : 0.0;

    float stipple = w.x * aX + w.y * aY + w.z * aZ;
    float finalAlpha = clamp(stipple * 0.92, 0.0, 0.92);
    if (finalAlpha < 0.02) {
      discard;
    }

    vec3 painColor = vec3(0.92, 0.18, 0.68);
    fragColor = vec4(painColor, finalAlpha);
  }
`;

export function createReferredPainShaderMaterial(): THREE.ShaderMaterial {
  const maskData = new Uint8Array(MASK_DIM_X * MASK_DIM_Y * MASK_DIM_Z * 2);
  const maskTexture = new THREE.Data3DTexture(maskData, MASK_DIM_X, MASK_DIM_Y, MASK_DIM_Z);
  maskTexture.format = THREE.RGFormat;
  maskTexture.type = THREE.UnsignedByteType;
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.wrapS = THREE.ClampToEdgeWrapping;
  maskTexture.wrapT = THREE.ClampToEdgeWrapping;
  maskTexture.wrapR = THREE.ClampToEdgeWrapping;
  maskTexture.generateMipmaps = false;
  maskTexture.unpackAlignment = 4;
  maskTexture.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: REFERRED_VERTEX_SHADER,
    fragmentShader: REFERRED_FRAGMENT_SHADER,
    uniforms: {
      uHasMask: { value: 0 },
      uMaskTex: { value: maskTexture },
      uBoxMin: { value: new THREE.Vector3(0, 0, 0) },
      uBoxInvSize: { value: new THREE.Vector3(1, 1, 1) },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  material.userData.referredMaskData = maskData;
  material.userData.referredMaskTex = maskTexture;
  // CONTRACT: AnatomyViewport.tsx 卸載時僅呼叫 referredShaderMat.dispose()，由此監聽器同步釋放 Data3DTexture。來源: AnatomyViewport.tsx::AnatomyViewport；守護: 無（此契約缺少守護）
  material.addEventListener('dispose', () => {
    maskTexture.dispose();
  });

  return material;
}

export function updateReferredPainUniforms(
  material: THREE.ShaderMaterial,
  spots: readonly ReferredPainSpot[],
): void {
  const maskData = material.userData.referredMaskData as Uint8Array | undefined;
  const maskTex = material.userData.referredMaskTex as THREE.Data3DTexture | undefined;
  if (maskData === undefined || maskTex === undefined) {
    throw new Error('[AnatomyPinVisuals] 轉移痛材質缺少 3D 遮罩緩衝區。');
  }

  let rawMinX = Infinity;
  let rawMinY = Infinity;
  let rawMinZ = Infinity;
  let rawMaxX = -Infinity;
  let rawMaxY = -Infinity;
  let rawMaxZ = -Infinity;
  let hasPaint = false;

  for (const spot of spots) {
    if (spot.level === ReferredPainLevel.ERASE) {
      continue;
    }
    hasPaint = true;
    const [px, py, pz] = spot.position;
    const r = Math.max(spot.radius, 0.001);
    if (px - r < rawMinX) rawMinX = px - r;
    if (py - r < rawMinY) rawMinY = py - r;
    if (pz - r < rawMinZ) rawMinZ = pz - r;
    if (px + r > rawMaxX) rawMaxX = px + r;
    if (py + r > rawMaxY) rawMaxY = py + r;
    if (pz + r > rawMaxZ) rawMaxZ = pz + r;
  }

  if (!hasPaint) {
    material.uniforms.uHasMask.value = 0;
    return;
  }

  const sizeX = Math.max(MIN_BOX_SPAN_X, ((rawMaxX - rawMinX) * MASK_DIM_X) / (MASK_DIM_X - 4));
  const sizeY = Math.max(MIN_BOX_SPAN_Y, ((rawMaxY - rawMinY) * MASK_DIM_Y) / (MASK_DIM_Y - 4));
  const sizeZ = Math.max(MIN_BOX_SPAN_Z, ((rawMaxZ - rawMinZ) * MASK_DIM_Z) / (MASK_DIM_Z - 4));
  const minX = (rawMinX + rawMaxX - sizeX) * 0.5;
  const minY = (rawMinY + rawMaxY - sizeY) * 0.5;
  const minZ = (rawMinZ + rawMaxZ - sizeZ) * 0.5;

  const stepX = sizeX / MASK_DIM_X;
  const stepY = sizeY / MASK_DIM_Y;
  const stepZ = sizeZ / MASK_DIM_Z;

  maskData.fill(0);

  for (const spot of spots) {
    const [px, py, pz] = spot.position;
    const rad = Math.max(spot.radius, 0.001);
    const radSq = rad * rad;
    const invRad = 1 / rad;

    const ixMin = Math.max(1, Math.floor((px - rad - minX) / stepX - 0.5));
    const ixMax = Math.min(MASK_DIM_X - 2, Math.ceil((px + rad - minX) / stepX - 0.5));
    const iyMin = Math.max(1, Math.floor((py - rad - minY) / stepY - 0.5));
    const iyMax = Math.min(MASK_DIM_Y - 2, Math.ceil((py + rad - minY) / stepY - 0.5));
    const izMin = Math.max(1, Math.floor((pz - rad - minZ) / stepZ - 0.5));
    const izMax = Math.min(MASK_DIM_Z - 2, Math.ceil((pz + rad - minZ) / stepZ - 0.5));

    if (ixMin > ixMax || iyMin > iyMax || izMin > izMax) {
      continue;
    }

    const isErase = spot.level === ReferredPainLevel.ERASE;
    const channelOffset = spot.level === ReferredPainLevel.ESSENTIAL ? 0 : 1;

    for (let iz = izMin; iz <= izMax; iz += 1) {
      const dz = minZ + (iz + 0.5) * stepZ - pz;
      const dzSq = dz * dz;
      const zBase = iz * MASK_DIM_Y;

      for (let iy = iyMin; iy <= iyMax; iy += 1) {
        const dy = minY + (iy + 0.5) * stepY - py;
        const dyzSq = dzSq + dy * dy;
        if (dyzSq >= radSq) {
          continue;
        }
        const rowBase = (zBase + iy) * MASK_DIM_X;

        for (let ix = ixMin; ix <= ixMax; ix += 1) {
          const dx = minX + (ix + 0.5) * stepX - px;
          const dSq = dyzSq + dx * dx;
          if (dSq >= radSq) {
            continue;
          }
          const t = 1 - Math.sqrt(dSq) * invRad;
          const byteIdx = (rowBase + ix) * 2;

          if (isErase) {
            if (t >= ERASE_FULL_THRESHOLD) {
              maskData[byteIdx] = 0;
              maskData[byteIdx + 1] = 0;
            } else {
              const keep = 1 - t / ERASE_FULL_THRESHOLD;
              maskData[byteIdx] = Math.round(maskData[byteIdx] * keep);
              maskData[byteIdx + 1] = Math.round(maskData[byteIdx + 1] * keep);
            }
          } else {
            const nextByte = Math.round(t * 255);
            const targetIdx = byteIdx + channelOffset;
            if (nextByte > maskData[targetIdx]) {
              maskData[targetIdx] = nextByte;
            }
          }
        }
      }
    }
  }

  (material.uniforms.uBoxMin.value as THREE.Vector3).set(minX, minY, minZ);
  (material.uniforms.uBoxInvSize.value as THREE.Vector3).set(1 / sizeX, 1 / sizeY, 1 / sizeZ);
  material.uniforms.uHasMask.value = 1;
  maskTex.needsUpdate = true;
}