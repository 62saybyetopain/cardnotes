/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on public/models/anatomy/skin.glb（貼面骨度尺優先投影至體表網格，絕不 dispose 外部模型幾何）
 */

import * as THREE from 'three';
import {
  AnatomyLayerId,
  CunFromEnd,
  CunMeasurementRef,
  CunRulerComputed,
  CunRulerLandmark,
  CunRulerProjectionMode,
  CunRulerState,
  CunRulerUnitMode,
} from './anatomyTypes';

// 臨床最常規同身寸換算（1 寸 ≈ 2.5 cm、2 寸 = 5 cm、3 寸四指一夫 = 7.5 cm）；面板另附 2.3 cm（170cm 骨度）快速切換
export const DEFAULT_CM_PER_CUN = 2.5;

export interface CunDistancePreset {
  readonly id: string;
  readonly label: string;
  readonly valueCun: number;
  readonly hint: string;
}

export interface CmDistancePreset {
  readonly id: string;
  readonly label: string;
  readonly valueCm: number;
}

export interface RatioPreset {
  readonly id: string;
  readonly label: string;
  readonly numerator: number;
  readonly denominator: number;
}

export const CUN_DISTANCE_PRESETS: readonly CunDistancePreset[] = [
  { id: 'c05', label: '0.5 寸', valueCun: 0.5, hint: '半指寬' },
  { id: 'c1', label: '1 寸 (1指)', valueCun: 1, hint: '大拇指指間關節寬度' },
  { id: 'c15', label: '1.5 寸 (2指)', valueCun: 1.5, hint: '食中二指併攏（如膀胱經第一側線）' },
  { id: 'c2', label: '2 寸 (3指)', valueCun: 2, hint: '三指併攏（如內關、手三里）' },
  { id: 'c3', label: '3 寸 (4指)', valueCun: 3, hint: '四指一夫（如足三里、三陰交、膀胱經第二側線）' },
  { id: 'c4', label: '4 寸', valueCun: 4, hint: '約一夫加一指' },
  { id: 'c5', label: '5 寸', valueCun: 5, hint: '如腕上 5 寸（郄門）' },
  { id: 'c6', label: '6 寸', valueCun: 6, hint: '兩個四指一夫' },
];

export const CM_DISTANCE_PRESETS: readonly CmDistancePreset[] = [
  { id: 'cm1', label: '1 cm', valueCm: 1 },
  { id: 'cm2', label: '2 cm', valueCm: 2 },
  { id: 'cm3', label: '3 cm', valueCm: 3 },
  { id: 'cm5', label: '5 cm', valueCm: 5 },
  { id: 'cm8', label: '8 cm', valueCm: 8 },
  { id: 'cm10', label: '10 cm', valueCm: 10 },
];

export const RATIO_PRESETS: readonly RatioPreset[] = [
  { id: 'r1_2', label: '1/2 中點', numerator: 1, denominator: 2 },
  { id: 'r1_3', label: '1/3', numerator: 1, denominator: 3 },
  { id: 'r2_3', label: '2/3', numerator: 2, denominator: 3 },
  { id: 'r1_4', label: '1/4', numerator: 1, denominator: 4 },
  { id: 'r3_4', label: '3/4', numerator: 3, denominator: 4 },
];

const RULER_SURFACE_OFFSET = 0.0045;
const RULER_TUBE_RADIUS = 0.0018;
const LANDMARK_SPHERE_RADIUS = 0.0052;
const TARGET_SPHERE_RADIUS = 0.0066;
const TICK_HALF_LENGTH = 0.0055;
const MAJOR_TICK_HALF_LENGTH = 0.0095;
const OUT_OF_RANGE_EPS_CM = 0.05;

interface SampledRulerPoint {
  readonly point: THREE.Vector3;
  readonly surfacePoint: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly meshName: string;
  readonly anchorSystem: AnatomyLayerId;
}

export function createInitialCunRulerState(): CunRulerState {
  return {
    enabled: false,
    landmarkA: null,
    landmarkB: null,
    unitMode: CunRulerUnitMode.CUN,
    cmPerCun: DEFAULT_CM_PER_CUN,
    targetCun: 2,
    targetCm: 5,
    ratioNumerator: 1,
    ratioDenominator: 2,
    fromEnd: CunFromEnd.A,
    projectionMode: CunRulerProjectionMode.SURFACE,
    note: '',
  };
}

export function formatCunRefSummary(ref: CunMeasurementRef): {
  readonly modeLabel: string;
  readonly badgeText: string;
  readonly offsetText: string;
} {
  const mode = ref.unitMode ?? CunRulerUnitMode.RATIO;
  if (mode === CunRulerUnitMode.CUN) {
    const unitCm = ref.cmPerCun ?? DEFAULT_CM_PER_CUN;
    const distCm = ref.distanceCm ?? ref.offsetCun * unitCm;
    return {
      modeLabel: '同身寸（固定長度）',
      badgeText: `1寸=${unitCm}cm`,
      offsetText: `${ref.offsetCun} 寸（約 ${distCm.toFixed(1)} cm）`,
    };
  }
  if (mode === CunRulerUnitMode.CM) {
    const distCm = ref.distanceCm ?? ref.offsetCun * (ref.cmPerCun ?? DEFAULT_CM_PER_CUN);
    return {
      modeLabel: '公分尺（固定長度）',
      badgeText: '單位 cm',
      offsetText: `${distCm.toFixed(1)} cm`,
    };
  }
  const num = ref.ratioNumerator ?? ref.offsetCun;
  const den = ref.ratioDenominator ?? ref.totalCun;
  const distSuffix = ref.distanceCm !== undefined ? `（約 ${ref.distanceCm.toFixed(1)} cm）` : '';
  return {
    modeLabel: '比例等分',
    badgeText: `比例 ${num}/${den}`,
    offsetText: `${num} / ${den}${distSuffix}`,
  };
}

export function clearCunRulerGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.Line ||
      child instanceof THREE.LineSegments
    ) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        for (const mat of child.material) {
          mat.dispose();
        }
      } else {
        child.material.dispose();
      }
    }
    group.remove(child);
  }
}

function resolveFallbackOutwardNormal(pos: THREE.Vector3): THREE.Vector3 {
  const radial = new THREE.Vector3(pos.x, 0, pos.z);
  if (radial.lengthSq() > 1e-4) {
    return radial.normalize();
  }
  return new THREE.Vector3(0, 0, pos.z >= 0 ? 1 : -1);
}

function getLandmarkNormal(landmark: CunRulerLandmark): THREE.Vector3 {
  if (landmark.normal !== null) {
    const n = new THREE.Vector3(landmark.normal[0], landmark.normal[1], landmark.normal[2]);
    if (n.lengthSq() > 1e-6) {
      return n.normalize();
    }
  }
  return resolveFallbackOutwardNormal(
    new THREE.Vector3(landmark.position[0], landmark.position[1], landmark.position[2]),
  );
}

function resolveLayerIdFromMesh(mesh: THREE.Mesh, fallback: AnatomyLayerId): AnatomyLayerId {
  let cursor: THREE.Object3D | null = mesh;
  while (cursor !== null) {
    const tagged = cursor.userData.anatomyLayerId as AnatomyLayerId | undefined;
    if (tagged !== undefined) {
      return tagged;
    }
    cursor = cursor.parent;
  }
  return fallback;
}

function extractOutwardNormal(
  hit: THREE.Intersection,
  preferredDir: THREE.Vector3,
): THREE.Vector3 {
  const normal = preferredDir.clone();
  if (hit.face !== null && hit.face !== undefined && hit.object instanceof THREE.Mesh) {
    const normalMat = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
    normal.copy(hit.face.normal).applyMatrix3(normalMat).normalize();
    if (normal.dot(preferredDir) < 0) {
      normal.negate();
    }
  }
  return normal;
}

function collectRulerSurfaceMeshes(
  loadedLayersMap: ReadonlyMap<AnatomyLayerId, THREE.Group>,
  projectionMode: CunRulerProjectionMode,
): THREE.Mesh[] {
  if (projectionMode === CunRulerProjectionMode.STRAIGHT) {
    return [];
  }

  // 貼面尺優先使用 skin.glb 體表輪廓（不論皮膚是否顯示），未載入時回退至當前可見的肌肉／韌帶／骨骼
  const skinGroup = loadedLayersMap.get(AnatomyLayerId.SKIN);
  if (skinGroup !== undefined) {
    skinGroup.updateMatrixWorld(true);
    const skinMeshes: THREE.Mesh[] = [];
    skinGroup.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        skinMeshes.push(node);
      }
    });
    if (skinMeshes.length > 0) {
      return skinMeshes;
    }
  }

  const fallbackMeshes: THREE.Mesh[] = [];
  for (const layerId of [AnatomyLayerId.MUSCLES, AnatomyLayerId.LIGAMENTS, AnatomyLayerId.SKELETON]) {
    const group = loadedLayersMap.get(layerId);
    if (group === undefined || !group.visible) {
      continue;
    }
    group.updateMatrixWorld(true);
    group.traverse((node) => {
      if (node instanceof THREE.Mesh && node.visible) {
        fallbackMeshes.push(node);
      }
    });
  }
  return fallbackMeshes;
}

function addMarkerSphere(
  group: THREE.Group,
  position: THREE.Vector3,
  radius: number,
  colorHex: number,
  renderOrder: number,
  depthTest: boolean,
): void {
  const geo = new THREE.SphereGeometry(radius, 14, 14);
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    depthTest,
    depthWrite: false,
    transparent: true,
    opacity: 0.98,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(position);
  mesh.renderOrder = renderOrder;
  group.add(mesh);
}

function samplePointAtArcLength(
  samples: readonly SampledRulerPoint[],
  cumLens: readonly number[],
  targetLen: number,
): {
  readonly point: THREE.Vector3;
  readonly surfacePoint: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly tangent: THREE.Vector3;
  readonly meshName: string;
  readonly anchorSystem: AnatomyLayerId;
} {
  const totalLen = cumLens[cumLens.length - 1];
  const clamped = Math.max(0, Math.min(totalLen, targetLen));

  let hi = 1;
  while (hi < cumLens.length - 1 && cumLens[hi] < clamped) {
    hi += 1;
  }
  const lo = Math.max(0, hi - 1);
  const segLen = cumLens[hi] - cumLens[lo];
  const alpha = segLen > 1e-6 ? (clamped - cumLens[lo]) / segLen : 0;

  const a = samples[lo];
  const b = samples[hi];
  const point = new THREE.Vector3().lerpVectors(a.point, b.point, alpha);
  const surfacePoint = new THREE.Vector3().lerpVectors(a.surfacePoint, b.surfacePoint, alpha);
  const normal = new THREE.Vector3().lerpVectors(a.normal, b.normal, alpha);
  if (normal.lengthSq() < 1e-6) {
    normal.copy(a.normal);
  } else {
    normal.normalize();
  }

  const tangent = new THREE.Vector3().subVectors(b.point, a.point);
  if (tangent.lengthSq() < 1e-8) {
    tangent.set(0, 1, 0);
  } else {
    tangent.normalize();
  }

  const nearest = alpha < 0.5 ? a : b;
  return {
    point,
    surfacePoint,
    normal,
    tangent,
    meshName: nearest.meshName,
    anchorSystem: nearest.anchorSystem,
  };
}

export interface RebuildCunRulerOptions {
  readonly overlayAboveSkin?: boolean;
}

export function rebuildCunRulerGroup(
  rulerGroup: THREE.Group,
  loadedLayersMap: ReadonlyMap<AnatomyLayerId, THREE.Group>,
  state: CunRulerState,
  options?: RebuildCunRulerOptions,
): CunRulerComputed | null {
  clearCunRulerGroup(rulerGroup);
  if (!state.enabled) {
    return null;
  }

  const overlayAboveSkin = options?.overlayAboveSkin === true;
  const depthTest = !overlayAboveSkin;

  const { landmarkA, landmarkB } = state;
  if (landmarkA === null && landmarkB === null) {
    return null;
  }

  if (landmarkA !== null) {
    const posA = new THREE.Vector3(landmarkA.position[0], landmarkA.position[1], landmarkA.position[2]);
    const normA = getLandmarkNormal(landmarkA);
    addMarkerSphere(
      rulerGroup,
      posA.clone().addScaledVector(normA, RULER_SURFACE_OFFSET),
      LANDMARK_SPHERE_RADIUS,
      0x38bdf8,
      920,
      depthTest,
    );
  }
  if (landmarkB !== null) {
    const posB = new THREE.Vector3(landmarkB.position[0], landmarkB.position[1], landmarkB.position[2]);
    const normB = getLandmarkNormal(landmarkB);
    addMarkerSphere(
      rulerGroup,
      posB.clone().addScaledVector(normB, RULER_SURFACE_OFFSET),
      LANDMARK_SPHERE_RADIUS,
      0xa78bfa,
      920,
      depthTest,
    );
  }

  if (landmarkA === null || landmarkB === null) {
    return null;
  }

  const posA = new THREE.Vector3(landmarkA.position[0], landmarkA.position[1], landmarkA.position[2]);
  const posB = new THREE.Vector3(landmarkB.position[0], landmarkB.position[1], landmarkB.position[2]);
  const straightDistM = posA.distanceTo(posB);
  if (straightDistM < 0.002) {
    return null;
  }

  const normA = getLandmarkNormal(landmarkA);
  const normB = getLandmarkNormal(landmarkB);
  const avgNormal = new THREE.Vector3().addVectors(normA, normB);
  if (avgNormal.lengthSq() < 1e-5) {
    avgNormal.copy(
      resolveFallbackOutwardNormal(new THREE.Vector3().addVectors(posA, posB).multiplyScalar(0.5)),
    );
  } else {
    avgNormal.normalize();
  }

  const safeCmPerCun = Math.max(0.5, Math.min(10, state.cmPerCun || DEFAULT_CM_PER_CUN));
  const surfaceMeshes = collectRulerSurfaceMeshes(loadedLayersMap, state.projectionMode);
  const useSurfaceProjection =
    state.projectionMode === CunRulerProjectionMode.SURFACE && surfaceMeshes.length > 0;

  const sampleCount = Math.min(96, Math.max(24, Math.ceil((straightDistM * 100) / 0.8)));
  const raycaster = new THREE.Raycaster();
  const samples: SampledRulerPoint[] = [];
  const chordPt = new THREE.Vector3();
  const sampleDir = new THREE.Vector3();
  const inwardDir = new THREE.Vector3();
  const rayOrigin = new THREE.Vector3();
  const delta = new THREE.Vector3();

  for (let i = 0; i <= sampleCount; i += 1) {
    const t = i / sampleCount;
    chordPt.lerpVectors(posA, posB, t);
    sampleDir.lerpVectors(normA, normB, t);
    if (sampleDir.lengthSq() < 1e-5) {
      sampleDir.copy(avgNormal);
    } else {
      sampleDir.normalize();
    }

    const fallbackLandmark = t < 0.5 ? landmarkA : landmarkB;

    if (useSurfaceProjection) {
      inwardDir.copy(sampleDir).negate();
      rayOrigin.copy(chordPt).addScaledVector(sampleDir, 0.22);
      raycaster.set(rayOrigin, inwardDir);
      raycaster.near = 0.01;
      raycaster.far = 0.34;

      const hits = raycaster.intersectObjects(surfaceMeshes, false);
      let chosen: SampledRulerPoint | null = null;
      for (const hit of hits) {
        delta.subVectors(hit.point, chordPt);
        const along = delta.dot(sampleDir);
        if (along >= -0.12 && along <= 0.16) {
          const hitMesh = hit.object as THREE.Mesh;
          const hitNorm = extractOutwardNormal(hit, sampleDir);
          chosen = {
            point: hit.point.clone().addScaledVector(hitNorm, RULER_SURFACE_OFFSET),
            surfacePoint: hit.point.clone(),
            normal: hitNorm,
            meshName: hitMesh.name || fallbackLandmark.meshName,
            anchorSystem: resolveLayerIdFromMesh(hitMesh, fallbackLandmark.anchorSystem),
          };
          break;
        }
      }

      if (chosen !== null) {
        samples.push(chosen);
        continue;
      }
    }

    samples.push({
      point: chordPt.clone().addScaledVector(sampleDir, RULER_SURFACE_OFFSET),
      surfacePoint: chordPt.clone(),
      normal: sampleDir.clone(),
      meshName: fallbackLandmark.meshName,
      anchorSystem: fallbackLandmark.anchorSystem,
    });
  }

  // 計算累積弧長，固定長度與比例等分皆沿真實貼面弧長量測
  const cumLens: number[] = [0];
  let accLen = 0;
  for (let i = 1; i < samples.length; i += 1) {
    accLen += samples[i].point.distanceTo(samples[i - 1].point);
    cumLens.push(accLen);
  }
  if (accLen < 0.001) {
    return null;
  }

  const straightDistanceCm = straightDistM * 100;
  const rulerDistanceCm = accLen * 100;

  // 繪製尺身管線（過濾重疊點避免 CatmullRomCurve3 切線退化）
  const dedupPoints: THREE.Vector3[] = [samples[0].point.clone()];
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].point.distanceToSquared(dedupPoints[dedupPoints.length - 1]) > 1e-8) {
      dedupPoints.push(samples[i].point.clone());
    }
  }
  if (dedupPoints.length >= 2) {
    const curve = new THREE.CatmullRomCurve3(dedupPoints, false, 'centripetal', 0.5);
    const tubeGeo = new THREE.TubeGeometry(
      curve,
      Math.min(180, Math.max(24, dedupPoints.length * 2)),
      RULER_TUBE_RADIUS,
      6,
      false,
    );
    const tubeMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      depthTest,
      depthWrite: false,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const tube = new THREE.Mesh(tubeGeo, tubeMat);
    tube.renderOrder = 910;
    rulerGroup.add(tube);
  }

  // 依模式決定刻度位置與目標弧長
  const tickSpecs: { readonly arcLenM: number; readonly isMajor: boolean }[] = [];
  let targetDistanceCm = 0;
  let isOutOfRange = false;

  if (state.unitMode === CunRulerUnitMode.CUN) {
    const safeTargetCun = Math.max(0, state.targetCun);
    targetDistanceCm = safeTargetCun * safeCmPerCun;
    isOutOfRange = targetDistanceCm > rulerDistanceCm + OUT_OF_RANGE_EPS_CM;

    const maxTicks = Math.min(60, Math.floor((rulerDistanceCm + OUT_OF_RANGE_EPS_CM) / safeCmPerCun));
    for (let k = 0; k <= maxTicks; k += 1) {
      const distFromStartM = (k * safeCmPerCun) / 100;
      const arcLenM = state.fromEnd === CunFromEnd.A ? distFromStartM : accLen - distFromStartM;
      tickSpecs.push({ arcLenM, isMajor: k === 0 || k % 3 === 0 });
    }
  } else if (state.unitMode === CunRulerUnitMode.CM) {
    const safeTargetCm = Math.max(0, state.targetCm);
    targetDistanceCm = safeTargetCm;
    isOutOfRange = targetDistanceCm > rulerDistanceCm + OUT_OF_RANGE_EPS_CM;

    const stepCm = rulerDistanceCm > 60 ? 2 : 1;
    const majorEvery = stepCm === 2 ? 10 : 5;
    const maxSteps = Math.min(80, Math.floor((rulerDistanceCm + OUT_OF_RANGE_EPS_CM) / stepCm));
    for (let k = 0; k <= maxSteps; k += 1) {
      const distCm = k * stepCm;
      const distFromStartM = distCm / 100;
      const arcLenM = state.fromEnd === CunFromEnd.A ? distFromStartM : accLen - distFromStartM;
      tickSpecs.push({ arcLenM, isMajor: k === 0 || distCm % majorEvery === 0 });
    }
  } else {
    const safeDen = Math.max(1, state.ratioDenominator);
    const safeNum = Math.max(0, state.ratioNumerator);
    isOutOfRange = safeNum > safeDen + 1e-6;
    targetDistanceCm = (safeNum / safeDen) * rulerDistanceCm;

    const wholeDen = Math.max(1, Math.round(safeDen));
    const stride = wholeDen > 40 ? Math.ceil(wholeDen / 40) : 1;
    for (let k = 0; k <= wholeDen; k += stride) {
      const ratioFromEnd = k / wholeDen;
      const ratioFromA = state.fromEnd === CunFromEnd.A ? ratioFromEnd : 1 - ratioFromEnd;
      const isMajor = k === 0 || k === wholeDen || k * 2 === wholeDen;
      tickSpecs.push({ arcLenM: ratioFromA * accLen, isMajor });
    }
  }

  const tickPositions: number[] = [];
  const lateral = new THREE.Vector3();
  for (const spec of tickSpecs) {
    const sampled = samplePointAtArcLength(samples, cumLens, spec.arcLenM);
    lateral.crossVectors(sampled.tangent, sampled.normal);
    if (lateral.lengthSq() < 1e-6) {
      lateral.set(1, 0, 0);
    } else {
      lateral.normalize();
    }
    const halfLen = spec.isMajor ? MAJOR_TICK_HALF_LENGTH : TICK_HALF_LENGTH;
    const p1 = sampled.point.clone().addScaledVector(lateral, -halfLen);
    const p2 = sampled.point.clone().addScaledVector(lateral, halfLen);
    tickPositions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
  }

  if (tickPositions.length >= 6) {
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPositions, 3));
    const tickMat = new THREE.LineBasicMaterial({
      color: 0xe0f2fe,
      depthTest,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const ticks = new THREE.LineSegments(tickGeo, tickMat);
    ticks.renderOrder = 915;
    rulerGroup.add(ticks);
  }

  // 繪製預覽落點（正常為亮黃、超出尺長轉紅警示）
  const clampedTargetM = Math.max(0, Math.min(accLen, targetDistanceCm / 100));
  const targetArcFromA =
    state.fromEnd === CunFromEnd.A ? clampedTargetM : accLen - clampedTargetM;
  const targetSample = samplePointAtArcLength(samples, cumLens, targetArcFromA);

  addMarkerSphere(
    rulerGroup,
    targetSample.point,
    TARGET_SPHERE_RADIUS,
    isOutOfRange ? 0xef4444 : 0xfacc15,
    925,
    depthTest,
  );

  const stemEnd = targetSample.point.clone().addScaledVector(targetSample.normal, 0.014);
  const stemGeo = new THREE.BufferGeometry().setFromPoints([targetSample.point, stemEnd]);
  const stemMat = new THREE.LineBasicMaterial({
    color: isOutOfRange ? 0xfca5a5 : 0xfef08a,
    depthTest,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
    toneMapped: false,
  });
  const stem = new THREE.Line(stemGeo, stemMat);
  stem.renderOrder = 926;
  rulerGroup.add(stem);

  return {
    straightDistanceCm,
    rulerDistanceCm,
    cmPerCun: safeCmPerCun,
    targetDistanceCm,
    isOutOfRange,
    targetPosition: [
      targetSample.surfacePoint.x,
      targetSample.surfacePoint.y,
      targetSample.surfacePoint.z,
    ],
    targetNormal: [targetSample.normal.x, targetSample.normal.y, targetSample.normal.z],
    targetMeshName: targetSample.meshName,
    targetAnchorSystem: targetSample.anchorSystem,
  };
}