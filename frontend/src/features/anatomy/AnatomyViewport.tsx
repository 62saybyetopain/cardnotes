/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomyCatalog.ts
 * @depends-on src/features/anatomy/anatomySequences.ts（getActiveSegmentsForPath 回傳的 branch.retro 決定後側線的朝外方向）
 * @depends-on public/models/anatomy/*.glb（五系統共用世界座標原點；本元件依子層與著色模式統一覆寫材質）
 */

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ANATOMY_LAYER_CONFIGS,
  ActiveSequenceFilter,
  AnatomyLayerId,
  AnatomyPin,
  AnatomySelection,
  AnatomySubLayerId,
  CameraPresetId,
  CameraPresetRequest,
  ColorMode,
  CunFromEnd,
  CunRulerComputed,
  CunRulerLandmark,
  CunRulerState,
  DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD,
  HoverTarget,
  ISOLATE_MAX_OPACITY,
  ISOLATE_MIN_OPACITY,
  InteractionToolMode,
  IsolateOthersMode,
  LayerLoadStatus,
  LayerRuntimeState,
  MUSCLE_FUNCTION_META,
  MuscleIsolateState,
  NavigationMode,
  PIN_LAYER_META,
  PinDisambiguationEvent,
  PinFocusMode,
  PinLayerType,
  PinSide,
  PinStatus,
  MAX_REFERRED_SPOTS,
  PinSurfacePlacement,
  ReferredPainLevel,
  ReferredPainSpot,
  SKIN_FULL_SLIDER_VALUE,
  SKIN_RAYCAST_OPACITY_THRESHOLD,
  SelectionKind,
  SequenceNonMemberMode,
  SequenceSide,
} from './anatomyTypes';
import {
  classifyMeshSubLayer,
  matchesMuscleIsolateTarget,
  resolveMuscleFunction,
  splitSideSuffix,
  translateAnatomyName,
} from './anatomyCatalog';
import {
  auditSteccoSequenceCoverage,
  getActiveSegmentsForPath,
  getSequenceById,
  isMeshInActiveSequence,
  normalizeSequenceMeshKey,
  parseCssHexColor,
} from './anatomySequences';
import {
  PinMarkerResources,
  PinVisualTier,
  createPinMarkerResources,
  createReferredPainShaderMaterial,
  getPinMaterialKey,
  syncPinMarkerMaterialMode,
  updateReferredPainUniforms,
} from './anatomyPinVisuals';
import { clearCunRulerGroup, rebuildCunRulerGroup } from './anatomyCunRuler';
import {
  SKIN_BRONZE_LOOK,
  attachSkinEnvMap,
  createLoincloth,
  createSkinEnvMap,
  isBronzeEyeballMeshName,
  isHairMeshName,
  isSkinBronze,
  isSkinBronzeVisible,
  toSkinOpacity,
} from './anatomySkinAppearance';

interface AnatomyViewportProps {
  readonly parentLayerVisibility: Readonly<Record<AnatomyLayerId, boolean>>;
  readonly subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>;
  readonly subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>;
  readonly colorMode: ColorMode;
  readonly activeSequence: ActiveSequenceFilter | null;
  readonly muscleIsolate?: MuscleIsolateState | null;
  readonly retryTokens: Readonly<Record<AnatomyLayerId, number>>;
  readonly hiddenMeshNames: readonly string[];
  readonly pins: readonly AnatomyPin[];
  readonly visiblePinTypes: Readonly<Record<PinLayerType, boolean>>;
  readonly pinFocusMode: PinFocusMode;
  readonly toolMode: InteractionToolMode;
  readonly activeReferredZones: readonly ReferredPainSpot[];
  readonly cunRuler: CunRulerState;
  readonly selectedPinId: string | null;
  readonly selectedMeshName: string | null;
  readonly selectedMeshLayerId: AnatomyLayerId | null;
  readonly navigationMode: NavigationMode;
  readonly paintBrushActive: boolean;
  readonly paintLevel: ReferredPainLevel;
  readonly paintRadius: number;
  readonly pinMarkerScale: number;
  readonly cameraPresetRequest: CameraPresetRequest | null;
  readonly focusSelectedNonce: number;
  readonly onLayerStateChange: (layerId: AnatomyLayerId, state: LayerRuntimeState) => void;
  readonly onSelect: (selection: AnatomySelection | null) => void;
  readonly onHoverChange: (target: HoverTarget | null) => void;
  readonly onPinDisambiguate?: (event: PinDisambiguationEvent) => void;
  readonly onPlacePinAtSurface?: (placement: PinSurfacePlacement) => void;
  readonly onMovePinAtSurface?: (pinId: string, placement: PinSurfacePlacement) => void;
  readonly onPaintReferredStroke?: (
    points: readonly (readonly [number, number, number])[],
  ) => void;
  readonly onPickCunLandmark?: (end: CunFromEnd, landmark: CunRulerLandmark) => void;
  readonly onCunRulerComputed?: (computed: CunRulerComputed | null) => void;
}

interface AnatomicalStyleSpec {
  readonly colorHex: number;
  readonly roughness: number;
  readonly metalness: number;
  readonly baseOpacityFactor: number;
  readonly emissiveHex: number;
  readonly emissiveIntensity: number;
  readonly lightnessJitter: number;
  readonly hueJitter: number;
  readonly renderOrder: number;
  readonly polygonOffset: boolean;
}

interface CameraPose {
  readonly position: THREE.Vector3;
  readonly target: THREE.Vector3;
}

const CLICK_DRAG_THRESHOLD_PX = 5;
const PIN_MARKER_BASE_SIZE = 0.022;
const PIN_FOCUSED_SCALE = 1.3;
const PIN_SELECTED_SCALE = 1.42;
const PIN_DIMMED_SCALE = 0.65;
const PIN_HIT_RADIUS_PX = 18;
const PIN_OCCLUSION_MARGIN_M = 0.012;
const DRACO_DECODER_PATH = '/draco/';
const UNIT_Z_AXIS = new THREE.Vector3(0, 0, 1);
const UNIT_Y_AXIS = new THREE.Vector3(0, 1, 0);
const CENTER_NDC = new THREE.Vector2(0, 0);
const HOVER_EMISSIVE_HEX = 0x475569;
const HOVER_EMISSIVE_INTENSITY = 0.65;
const SELECTED_EMISSIVE_HEX = 0x38bdf8;
const SELECTED_EMISSIVE_INTENSITY = 0.55;
const CAMERA_LERP_ALPHA = 0.16;
const HOVER_RAYCAST_INTERVAL_MS = 65;
const MAX_DEVICE_PIXEL_RATIO = 1.5;
const FASCIA_EDGE_ANGLE_DEG = 50;
const CAMERA_STOP_EPSILON_SQ = 1e-8;

const TOOTH_KEYWORDS = ['incisor', 'canine', 'premolar', 'molar', 'tooth'];
const TENDON_KEYWORDS = [
  'tendon',
  'tendinous',
  'aponeurosis',
  'linea alba',
  'tarsus',
  'trochlea',
];
const FIBROCARTILAGE_KEYWORDS = [
  'disc',
  'meniscus',
  'labrum',
  'nucleus pulposus',
  'symphysis',
  'fat pad',
];
const EYE_EAR_KEYWORDS = [
  'eyeball',
  'cornea',
  'lens',
  'iris',
  'retina',
  'sclera',
  'vitreous',
  'lacrimal',
  'auditory',
  'tympanic',
  'cochlea',
  'vestibule',
];
const SPINAL_CORD_KEYWORDS = [
  'spinal cord',
  'fasciculus',
  'tract',
  'central canal',
  'nucleus proprius',
  'intermediomedial',
  'intermediolateral',
  'spinal reticular',
  'intermediate substance',
];

function containsAny(lowerText: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => lowerText.includes(kw));
}

function hashNormalized(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 500 - 1;
}

function isMuscleBellySubLayer(subLayerId: AnatomySubLayerId): boolean {
  return (
    subLayerId === AnatomySubLayerId.MUSCLE_SUPERFICIAL ||
    subLayerId === AnatomySubLayerId.MUSCLE_MIDDLE ||
    subLayerId === AnatomySubLayerId.MUSCLE_DEEP
  );
}

function resolveAnatomicalStyle(
  subLayerId: AnatomySubLayerId,
  meshName: string,
  colorMode: ColorMode,
): AnatomicalStyleSpec {
  const lower = meshName.toLowerCase();

  if (subLayerId === AnatomySubLayerId.SKIN) {
    return {
      colorHex: 0xd2a18a,
      roughness: 0.55,
      metalness: 0,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0,
      hueJitter: 0,
      renderOrder: 50,
      polygonOffset: true,
    };
  }

  if (subLayerId === AnatomySubLayerId.FASCIA_INVESTING) {
    return {
      colorHex: 0xb7a9d6,
      roughness: 0.48,
      metalness: 0.03,
      baseOpacityFactor: 0.8,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.07,
      hueJitter: 0.05,
      renderOrder: 25,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.FASCIA_RETINACULUM) {
    return {
      colorHex: 0xd9b26f,
      roughness: 0.48,
      metalness: 0.03,
      baseOpacityFactor: 0.9,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.06,
      hueJitter: 0.03,
      renderOrder: 25,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.BURSA_SHEATH) {
    return {
      colorHex: 0x6ea6b8,
      roughness: 0.36,
      metalness: 0.05,
      baseOpacityFactor: 0.85,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.05,
      hueJitter: 0.01,
      renderOrder: 22,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.SKELETON) {
    if (containsAny(lower, TOOTH_KEYWORDS)) {
      return {
        colorHex: 0xf1ece0,
        roughness: 0.25,
        metalness: 0.05,
        baseOpacityFactor: 1.0,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.02,
        hueJitter: 0.005,
        renderOrder: 10,
        polygonOffset: false,
      };
    }
    if (lower.includes('cartilage')) {
      return {
        colorHex: 0x7cb0c9,
        roughness: 0.44,
        metalness: 0.04,
        baseOpacityFactor: 1.0,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.045,
        hueJitter: 0.01,
        renderOrder: 10,
        polygonOffset: false,
      };
    }
    return {
      colorHex: 0xe0d3b6,
      roughness: 0.56,
      metalness: 0.02,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.06,
      hueJitter: 0.01,
      renderOrder: 10,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.JOINT_LIGAMENT) {
    if (containsAny(lower, FIBROCARTILAGE_KEYWORDS)) {
      return {
        colorHex: 0x5ba8be,
        roughness: 0.4,
        metalness: 0.04,
        baseOpacityFactor: 1.0,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.05,
        hueJitter: 0.01,
        renderOrder: 16,
        polygonOffset: false,
      };
    }
    return {
      colorHex: 0xc9d4be,
      roughness: 0.52,
      metalness: 0.02,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.06,
      hueJitter: 0.01,
      renderOrder: 15,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.BRAIN_SENSE) {
    if (containsAny(lower, EYE_EAR_KEYWORDS)) {
      return {
        colorHex: 0x9eb9cc,
        roughness: 0.34,
        metalness: 0.05,
        baseOpacityFactor: 0.9,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.04,
        hueJitter: 0.01,
        renderOrder: 30,
        polygonOffset: false,
      };
    }
    return {
      colorHex: 0xd4a59a,
      roughness: 0.6,
      metalness: 0.02,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.06,
      hueJitter: 0.01,
      renderOrder: 30,
      polygonOffset: false,
    };
  }

  if (subLayerId === AnatomySubLayerId.NERVES) {
    if (lower.includes('spinal dura')) {
      return {
        colorHex: 0xb8c4cc,
        roughness: 0.55,
        metalness: 0.02,
        baseOpacityFactor: 0.72,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.03,
        hueJitter: 0.006,
        renderOrder: 31,
        polygonOffset: false,
      };
    }
    if (containsAny(lower, SPINAL_CORD_KEYWORDS)) {
      return {
        colorHex: 0xe8d8a8,
        roughness: 0.5,
        metalness: 0.03,
        baseOpacityFactor: 1.0,
        emissiveHex: 0x000000,
        emissiveIntensity: 0,
        lightnessJitter: 0.04,
        hueJitter: 0.008,
        renderOrder: 31,
        polygonOffset: false,
      };
    }
    return {
      colorHex: 0xf0c040,
      roughness: 0.4,
      metalness: 0.08,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x453000,
      emissiveIntensity: 0.35,
      lightnessJitter: 0.05,
      hueJitter: 0.008,
      renderOrder: 32,
      polygonOffset: false,
    };
  }

  // 肌肉三層（淺／中／深）：先區分純肌腱與肌腹
  if (containsAny(lower, TENDON_KEYWORDS)) {
    return {
      colorHex: 0xd9d2c3,
      roughness: 0.48,
      metalness: 0.03,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.045,
      hueJitter: 0.008,
      renderOrder: 21,
      polygonOffset: false,
    };
  }

  if (colorMode === ColorMode.TONIC_PHASIC && isMuscleBellySubLayer(subLayerId)) {
    const fnType = resolveMuscleFunction(meshName);
    const meta = MUSCLE_FUNCTION_META[fnType];
    return {
      colorHex: meta.colorHex,
      roughness: 0.5,
      metalness: 0.05,
      baseOpacityFactor: 1.0,
      emissiveHex: 0x000000,
      emissiveIntensity: 0,
      lightnessJitter: 0.06,
      hueJitter: 0.01,
      renderOrder: 20,
      polygonOffset: false,
    };
  }

  // 標準解剖色：依淺／中／深給微妙色階差，剝層時更容易辨識深度
  const depthColorHex =
    subLayerId === AnatomySubLayerId.MUSCLE_SUPERFICIAL
      ? 0xc24c42
      : subLayerId === AnatomySubLayerId.MUSCLE_MIDDLE
        ? 0xad403a
        : 0x943532;

  return {
    colorHex: depthColorHex,
    roughness: 0.52,
    metalness: 0.06,
    baseOpacityFactor: 1.0,
    emissiveHex: 0x000000,
    emissiveIntensity: 0,
    lightnessJitter: 0.07,
    hueJitter: 0.012,
    renderOrder: 20,
    polygonOffset: false,
  };
}

function getCameraPresetPose(presetId: CameraPresetId): CameraPose {
  switch (presetId) {
    case CameraPresetId.BACK:
      return {
        position: new THREE.Vector3(0, 0.96, -2.45),
        target: new THREE.Vector3(0, 0.86, 0),
      };
    case CameraPresetId.LEFT:
      return {
        position: new THREE.Vector3(2.45, 0.96, 0),
        target: new THREE.Vector3(0, 0.86, 0),
      };
    case CameraPresetId.RIGHT:
      return {
        position: new THREE.Vector3(-2.45, 0.96, 0),
        target: new THREE.Vector3(0, 0.86, 0),
      };
    case CameraPresetId.UPPER:
      return {
        position: new THREE.Vector3(0, 1.32, 1.28),
        target: new THREE.Vector3(0, 1.24, 0),
      };
    case CameraPresetId.FRONT:
    case CameraPresetId.RESET:
      return {
        position: new THREE.Vector3(0, 0.96, 2.45),
        target: new THREE.Vector3(0, 0.86, 0),
      };
  }
}

function disposeMaterial(material: THREE.Material): void {
  const materialRecord = material as unknown as Record<string, unknown>;
  for (const value of Object.values(materialRecord)) {
    if (value instanceof THREE.Texture) {
      value.dispose();
    }
  }
  material.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments) {
      node.geometry.dispose();
      if (Array.isArray(node.material)) {
        for (const mat of node.material) {
          disposeMaterial(mat);
        }
      } else {
        disposeMaterial(node.material);
      }
    }
  });
}

function computeStyledColor(
  style: AnatomicalStyleSpec,
  layerId: AnatomyLayerId,
  meshKey: string,
): THREE.Color {
  const color = new THREE.Color(style.colorHex);
  const seed = hashNormalized(`${layerId}:${meshKey}`);
  color.offsetHSL(seed * style.hueJitter, 0, seed * style.lightnessJitter);
  return color;
}

interface GltfNamedDef {
  readonly name?: string;
}

interface GltfAssociationEntry {
  readonly nodes?: number;
  readonly meshes?: number;
}

function resolveOriginalGltfName(
  mesh: THREE.Mesh,
  root: THREE.Object3D,
  parser: GLTF['parser'],
): string | null {
  const json = parser.json as {
    readonly nodes?: readonly GltfNamedDef[];
    readonly meshes?: readonly GltfNamedDef[];
  };
  const associations = parser.associations as Map<
    THREE.Object3D,
    GltfAssociationEntry | undefined
  >;

  // 優先沿父鏈取 glTF node.name（避免多材質 primitive 網格誤取內部 mesh 名稱）
  let cursor: THREE.Object3D | null = mesh;
  while (cursor !== null) {
    const assoc = associations.get(cursor);
    if (assoc !== undefined && typeof assoc.nodes === 'number') {
      const nodeName = json.nodes?.[assoc.nodes]?.name;
      if (typeof nodeName === 'string' && nodeName.length > 0) {
        return nodeName;
      }
    }
    if (cursor === root) {
      break;
    }
    cursor = cursor.parent;
  }

  const directAssoc = associations.get(mesh);
  if (directAssoc !== undefined && typeof directAssoc.meshes === 'number') {
    const meshName = json.meshes?.[directAssoc.meshes]?.name;
    if (typeof meshName === 'string' && meshName.length > 0) {
      return meshName;
    }
  }

  return null;
}

const VERTEX_WELD_TOLERANCE_M = 1e-4;

function weldGeometryAndComputeNormals(rawGeometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (rawGeometry.getAttribute('position') === undefined) {
    rawGeometry.computeVertexNormals();
    return rawGeometry;
  }
  rawGeometry.deleteAttribute('normal');
  const welded = mergeVertices(rawGeometry, VERTEX_WELD_TOLERANCE_M);
  welded.computeVertexNormals();
  return welded;
}

const SKIN_NORMAL_WELD_RADIUS_M = 0.0005;
const SKIN_WELD_CELL_OFFSET = 4096;
const SKIN_WELD_CELL_SPAN = 8192;

function weldSkinRegionNormals(root: THREE.Object3D): void {
  const radius = SKIN_NORMAL_WELD_RADIUS_M;
  root.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();

  const meshes: THREE.Mesh[] = [];
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      meshes.push(node);
    }
  });

  let total = 0;
  for (const mesh of meshes) {
    total += mesh.geometry.getAttribute('position').count;
  }

  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const offsets: number[] = [];
  const normalMatrices: THREE.Matrix3[] = [];
  const point = new THREE.Vector3();
  const dir = new THREE.Vector3();

  let cursor = 0;
  for (const mesh of meshes) {
    const relative = new THREE.Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(relative);
    const positionAttr = mesh.geometry.getAttribute('position');
    const normalAttr = mesh.geometry.getAttribute('normal');
    offsets.push(cursor);
    normalMatrices.push(normalMatrix);
    for (let i = 0; i < positionAttr.count; i += 1) {
      point.fromBufferAttribute(positionAttr, i).applyMatrix4(relative);
      dir.fromBufferAttribute(normalAttr, i).applyMatrix3(normalMatrix).normalize();
      positions[cursor * 3] = point.x;
      positions[cursor * 3 + 1] = point.y;
      positions[cursor * 3 + 2] = point.z;
      normals[cursor * 3] = dir.x;
      normals[cursor * 3 + 1] = dir.y;
      normals[cursor * 3 + 2] = dir.z;
      cursor += 1;
    }
  }

  const cellKey = (ix: number, iy: number, iz: number): number =>
    ((ix + SKIN_WELD_CELL_OFFSET) * SKIN_WELD_CELL_SPAN + (iy + SKIN_WELD_CELL_OFFSET)) *
      SKIN_WELD_CELL_SPAN +
    (iz + SKIN_WELD_CELL_OFFSET);

  const buckets = new Map<number, number[]>();
  for (let v = 0; v < total; v += 1) {
    const key = cellKey(
      Math.floor(positions[v * 3] / radius),
      Math.floor(positions[v * 3 + 1] / radius),
      Math.floor(positions[v * 3 + 2] / radius),
    );
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, [v]);
    } else {
      bucket.push(v);
    }
  }

  const welded = new Float32Array(normals);
  const radiusSq = radius * radius;
  for (let v = 0; v < total; v += 1) {
    const px = positions[v * 3];
    const py = positions[v * 3 + 1];
    const pz = positions[v * 3 + 2];
    const nx = normals[v * 3];
    const ny = normals[v * 3 + 1];
    const nz = normals[v * 3 + 2];
    const cx = Math.floor(px / radius);
    const cy = Math.floor(py / radius);
    const cz = Math.floor(pz / radius);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let matched = 0;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = buckets.get(cellKey(cx + dx, cy + dy, cz + dz));
          if (bucket === undefined) {
            continue;
          }
          for (const u of bucket) {
            const ex = positions[u * 3] - px;
            const ey = positions[u * 3 + 1] - py;
            const ez = positions[u * 3 + 2] - pz;
            if (ex * ex + ey * ey + ez * ez > radiusSq) {
              continue;
            }
            const un = u * 3;
            if (normals[un] * nx + normals[un + 1] * ny + normals[un + 2] * nz <= 0) {
              continue;
            }
            sx += normals[un];
            sy += normals[un + 1];
            sz += normals[un + 2];
            matched += 1;
          }
        }
      }
    }
    const length = Math.hypot(sx, sy, sz);
    if (matched > 1 && length > 0.0001) {
      welded[v * 3] = sx / length;
      welded[v * 3 + 1] = sy / length;
      welded[v * 3 + 2] = sz / length;
    }
  }

  for (let m = 0; m < meshes.length; m += 1) {
    const normalAttr = meshes[m].geometry.getAttribute('normal') as THREE.BufferAttribute;
    const inverseNormalMatrix = new THREE.Matrix3().copy(normalMatrices[m]).invert();
    for (let i = 0; i < normalAttr.count; i += 1) {
      const v = offsets[m] + i;
      dir.set(welded[v * 3], welded[v * 3 + 1], welded[v * 3 + 2]).applyMatrix3(inverseNormalMatrix).normalize();
      normalAttr.setXYZ(i, dir.x, dir.y, dir.z);
    }
    normalAttr.needsUpdate = true;
  }
}

function prepareLoadedLayerMeshes(
  layerId: AnatomyLayerId,
  root: THREE.Object3D,
  parser: GLTF['parser'],
  colorMode: ColorMode,
): void {
  let totalMeshes = 0;
  let restoredNames = 0;
  let translatedMeshes = 0;
  let vertsBeforeWeld = 0;
  let vertsAfterWeld = 0;
  const weldStartMs = performance.now();
  const weldedGeometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const untranslatedSamples: string[] = [];
  const subLayerCounts: Partial<Record<AnatomySubLayerId, number>> = {};
  const matchedEyeballs: string[] = [];
  const matchedHair: string[] = [];

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }

    totalMeshes += 1;
    const originalName = resolveOriginalGltfName(node, root, parser);
    if (originalName !== null) {
      // 還原被 GLTFLoader sanitizeNodeName 改寫（空白→底線、移除句點）的原始解剖名稱
      node.name = originalName;
      restoredNames += 1;
    }

    const meshName = node.name || '';
    const translated = translateAnatomyName(meshName);
    if (translated.isTranslated) {
      translatedMeshes += 1;
    } else if (untranslatedSamples.length < 6 && meshName.length > 0) {
      untranslatedSamples.push(meshName);
    }

    const subLayerId = classifyMeshSubLayer(layerId, meshName);
    subLayerCounts[subLayerId] = (subLayerCounts[subLayerId] ?? 0) + 1;
    const isFasciaSheet =
      subLayerId === AnatomySubLayerId.FASCIA_INVESTING ||
      subLayerId === AnatomySubLayerId.FASCIA_RETINACULUM;

    if (isFasciaSheet) {
      node.geometry.computeVertexNormals();
    } else {
      const rawGeometry = node.geometry;
      let welded = weldedGeometries.get(rawGeometry);
      if (welded === undefined) {
        vertsBeforeWeld += rawGeometry.getAttribute('position')?.count ?? 0;
        welded = weldGeometryAndComputeNormals(rawGeometry);
        vertsAfterWeld += welded.getAttribute('position')?.count ?? 0;
        weldedGeometries.set(rawGeometry, welded);
      }
      node.geometry = welded;
    }

    const style = resolveAnatomicalStyle(subLayerId, meshName, colorMode);
    const color = computeStyledColor(style, layerId, meshName || node.uuid);

    const newMaterial = new THREE.MeshStandardMaterial({
      color,
      roughness: style.roughness,
      metalness: style.metalness,
      emissive: new THREE.Color(style.emissiveHex),
      emissiveIntensity: style.emissiveIntensity,
      side: THREE.DoubleSide,
      polygonOffset: style.polygonOffset,
      polygonOffsetFactor: style.polygonOffset ? -1 : 0,
      polygonOffsetUnits: style.polygonOffset ? -1 : 0,
    });

    const oldMaterial = node.material;
    node.material = newMaterial;
    if (Array.isArray(oldMaterial)) {
      for (const m of oldMaterial) {
        disposeMaterial(m);
      }
    } else if (oldMaterial !== null && oldMaterial !== undefined) {
      disposeMaterial(oldMaterial);
    }

    const isEyeballMesh = isBronzeEyeballMeshName(layerId, meshName);
    const isHairMesh = isHairMeshName(meshName);
    if (isEyeballMesh) {
      matchedEyeballs.push(meshName);
    }
    if (isHairMesh) {
      matchedHair.push(meshName);
    }

    node.renderOrder = style.renderOrder;
    node.userData.anatomyLayerId = layerId;
    node.userData.subLayerId = subLayerId;
    node.userData.isEyeballMesh = isEyeballMesh;
    node.userData.isHairMesh = isHairMesh;
    node.userData.isBronzeEyeballActive = false;
    node.userData.isIsolateTarget = false;
    node.userData.baseOpacityFactor = style.baseOpacityFactor;
    node.userData.baseEmissiveHex = style.emissiveHex;
    node.userData.baseEmissiveIntensity = style.emissiveIntensity;

    if (isFasciaSheet) {
      const edgeLines = new THREE.LineSegments(
        new THREE.EdgesGeometry(node.geometry, FASCIA_EDGE_ANGLE_DEG),
        new THREE.LineBasicMaterial({
          color: color.clone().offsetHSL(0, 0.1, -0.3),
          transparent: true,
          depthWrite: false,
        }),
      );
      edgeLines.raycast = () => undefined;
      edgeLines.renderOrder = style.renderOrder + 1;
      node.add(edgeLines);
      node.userData.edgeLines = edgeLines;
    }
  });

  for (const [rawGeometry, weldedGeometry] of weldedGeometries) {
    if (weldedGeometry !== rawGeometry) {
      rawGeometry.dispose();
    }
  }

  if (layerId === AnatomyLayerId.SKIN) {
    weldSkinRegionNormals(root);
  }

  if (totalMeshes > 0) {
    const pct = Math.round((translatedMeshes / totalMeshes) * 100);
    const weldMs = Math.round(performance.now() - weldStartMs);
    const weldReductionPct =
      vertsBeforeWeld > 0 ? Math.round(((vertsBeforeWeld - vertsAfterWeld) / vertsBeforeWeld) * 100) : 0;
    console.info(
      `[AnatomyViewport] 載入完成 layer=${layerId} meshes=${totalMeshes} 原名還原=${restoredNames}/${totalMeshes} ` +
        `子層分佈=${JSON.stringify(subLayerCounts)} 中譯覆蓋=${translatedMeshes}/${totalMeshes} (${pct}%) ` +
        `頂點焊接=${weldedGeometries.size}件 (${vertsBeforeWeld.toLocaleString()}->${vertsAfterWeld.toLocaleString()}, -${weldReductionPct}%, ${weldMs}ms)` +
        (matchedEyeballs.length > 0 ? ` 眼球=${JSON.stringify(matchedEyeballs)}` : '') +
        (matchedHair.length > 0 ? ` 已隱藏頭髮=${JSON.stringify(matchedHair)}` : '') +
        (untranslatedSamples.length > 0 ? ` 未譯樣本=${JSON.stringify(untranslatedSamples)}` : ''),
    );
    if (layerId === AnatomyLayerId.BRAIN_SENSE && matchedEyeballs.length === 0) {
      console.warn(
        '[AnatomyViewport] 警告：brain_sense 圖層未比對到任何眼球網格，請確認 .glb 實際命名契約。',
      );
    }
    if (weldedGeometries.size > 0 && vertsBeforeWeld > 0 && vertsAfterWeld >= vertsBeforeWeld) {
      console.warn(
        `[AnatomyViewport] 警告：layer=${layerId} 頂點焊接未減少任何頂點（${vertsBeforeWeld}->${vertsAfterWeld}），請檢查 glTF 屬性或焊接容差。`,
      );
    }
    if (restoredNames === 0) {
      console.warn(
        `[AnatomyViewport] 警告：layer=${layerId} 無法從 gltf.parser 還原原始名稱，分類與翻譯可能失效。`,
      );
    }
    if (
      layerId === AnatomyLayerId.MUSCLES &&
      ((subLayerCounts[AnatomySubLayerId.MUSCLE_SUPERFICIAL] ?? 0) === 0 ||
        (subLayerCounts[AnatomySubLayerId.MUSCLE_MIDDLE] ?? 0) === 0)
    ) {
      console.warn(
        `[AnatomyViewport] 警告：muscles 層出現空的淺層或中層分類，請檢查網格命名契約：${JSON.stringify(subLayerCounts)}`,
      );
    }
  }
}

const SEQUENCE_GHOST_OPACITY = 0.12;

const SEQUENCE_PATH_TUBE_RADIUS = 0.0024;
const SEQUENCE_NODE_SURFACE_OFFSET = 0.0038;
const SEQUENCE_PATH_SURFACE_OFFSET = 0.0055;
const SEQUENCE_SAMPLE_STEP_M = 0.025;

function isSequenceControlledLayer(layerId: AnatomyLayerId | undefined): boolean {
  return layerId === AnatomyLayerId.MUSCLES || layerId === AnatomyLayerId.LIGAMENTS;
}

function recolorLayerMeshes(
  layerId: AnatomyLayerId,
  root: THREE.Object3D,
  colorMode: ColorMode,
  activeSequence: ActiveSequenceFilter | null,
): void {
  const seqDef = activeSequence !== null ? getSequenceById(activeSequence.sequenceId) : null;
  const seqColorHex = seqDef !== null ? parseCssHexColor(seqDef.colorHex) : 0x38bdf8;
  const controlledBySequence = activeSequence !== null && isSequenceControlledLayer(layerId);

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !(node.material instanceof THREE.MeshStandardMaterial)) {
      return;
    }
    const subLayerId = node.userData.subLayerId as AnatomySubLayerId | undefined;
    if (subLayerId === undefined) {
      return;
    }
    const meshName = node.name || '';
    const style = resolveAnatomicalStyle(subLayerId, meshName, colorMode);

    if (
      controlledBySequence &&
      activeSequence !== null &&
      activeSequence.tintWithSequenceColor &&
      isMeshInActiveSequence(meshName, activeSequence)
    ) {
      const tinted = new THREE.Color(seqColorHex);
      const seed = hashNormalized(`seq:${meshName || node.uuid}`);
      tinted.offsetHSL(seed * 0.015, 0, seed * 0.075);
      node.material.color.copy(tinted);
      node.material.roughness = 0.46;
      node.material.metalness = 0.06;
      node.material.emissive.setHex(seqColorHex);
      node.material.emissiveIntensity = 0.16;
      node.userData.baseOpacityFactor = 1.0;
      node.userData.baseEmissiveHex = seqColorHex;
      node.userData.baseEmissiveIntensity = 0.16;
      return;
    }

    node.material.color.copy(computeStyledColor(style, layerId, meshName || node.uuid));
    node.material.roughness = style.roughness;
    node.material.metalness = style.metalness;
    node.material.emissive.setHex(style.emissiveHex);
    node.material.emissiveIntensity = style.emissiveIntensity;
    node.userData.baseOpacityFactor = style.baseOpacityFactor;
    node.userData.baseEmissiveHex = style.emissiveHex;
    node.userData.baseEmissiveIntensity = style.emissiveIntensity;
  });
}

interface BronzeEyeballBackup {
  readonly colorHex: number;
  readonly roughness: number;
  readonly metalness: number;
  readonly envMap: THREE.Texture | null;
  readonly envMapIntensity: number;
  readonly transparent: boolean;
  readonly opacity: number;
  readonly depthWrite: boolean;
  readonly side: THREE.Side;
}

interface SubLayerAppearanceContext {
  readonly parentLayerVisibility: Readonly<Record<AnatomyLayerId, boolean>>;
  readonly subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>;
  readonly subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>;
  readonly hiddenMeshSet: ReadonlySet<string>;
  readonly activeSequence: ActiveSequenceFilter | null;
  readonly muscleIsolate: MuscleIsolateState | null;
  readonly skinEnvTexture: THREE.Texture | null;
}

function shouldSnapSequenceAnchorsToSkin(
  parentLayerVisibility: Readonly<Record<AnatomyLayerId, boolean>>,
  subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>,
  subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>,
  muscleIsolate: MuscleIsolateState | null,
): boolean {
  if (muscleIsolate !== null) {
    return false;
  }
  return (
    isSkinBronzeVisible(parentLayerVisibility, subLayerVisibility, subLayerOpacities) ||
    (parentLayerVisibility[AnatomyLayerId.SKIN] &&
      subLayerVisibility[AnatomySubLayerId.SKIN] &&
      subLayerOpacities[AnatomySubLayerId.SKIN] >= SKIN_FULL_SLIDER_VALUE)
  );
}

function syncSubLayerAppearance(
  layerId: AnatomyLayerId,
  root: THREE.Object3D,
  ctx: SubLayerAppearanceContext,
): void {
  const {
    parentLayerVisibility,
    subLayerVisibility,
    subLayerOpacities,
    hiddenMeshSet,
    activeSequence,
    muscleIsolate,
    skinEnvTexture,
  } = ctx;
  const isBronzeActive =
    muscleIsolate === null &&
    isSkinBronzeVisible(parentLayerVisibility, subLayerVisibility, subLayerOpacities);
  const controlledBySequence =
    muscleIsolate === null && activeSequence !== null && isSequenceControlledLayer(layerId);

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }
    const subLayerId = node.userData.subLayerId as AnatomySubLayerId | undefined;
    if (subLayerId === undefined) {
      return;
    }

    const edgeLines = node.userData.edgeLines as THREE.LineSegments | undefined;

    // 頭髮網格一律強制隱藏並保持光頭外觀（同時不參與 Raycast）
    if (node.userData.isHairMesh === true) {
      node.visible = false;
      node.userData.isIsolateTarget = false;
      node.userData.isBronzeEyeballActive = false;
      if (edgeLines !== undefined && edgeLines.material instanceof THREE.LineBasicMaterial) {
        edgeLines.material.opacity = 0;
      }
      return;
    }

    const isHidden = hiddenMeshSet.has(node.name);

    // 銅人金屬雙眼：進入銅人狀態備份並覆寫 PBR，離開或獨顯時無損還原
    if (
      layerId === AnatomyLayerId.BRAIN_SENSE &&
      node.userData.isEyeballMesh === true &&
      node.material instanceof THREE.MeshStandardMaterial
    ) {
      const existingBackup = node.userData.bronzeEyeballBackup as BronzeEyeballBackup | undefined;
      if (isBronzeActive) {
        if (existingBackup === undefined) {
          const backup: BronzeEyeballBackup = {
            colorHex: node.material.color.getHex(),
            roughness: node.material.roughness,
            metalness: node.material.metalness,
            envMap: node.material.envMap,
            envMapIntensity: node.material.envMapIntensity,
            transparent: node.material.transparent,
            opacity: node.material.opacity,
            depthWrite: node.material.depthWrite,
            side: node.material.side,
          };
          node.userData.bronzeEyeballBackup = backup;
        }
        const envChanged = node.material.envMap !== skinEnvTexture;
        const transparencyChanged = node.material.transparent !== false;
        node.material.color.setHex(SKIN_BRONZE_LOOK.colorHex);
        node.material.roughness = SKIN_BRONZE_LOOK.roughness;
        node.material.metalness = SKIN_BRONZE_LOOK.metalness;
        node.material.envMap = skinEnvTexture;
        node.material.envMapIntensity = 1;
        node.material.transparent = false;
        node.material.opacity = 1.0;
        node.material.depthWrite = true;
        node.material.side = THREE.DoubleSide;
        if (envChanged || transparencyChanged) {
          node.material.needsUpdate = true;
        }
        node.visible = !isHidden;
        node.userData.isBronzeEyeballActive = true;
        node.userData.isIsolateTarget = false;
        node.userData.isSequenceMember = false;
        return;
      }

      if (existingBackup !== undefined) {
        const envChanged = node.material.envMap !== existingBackup.envMap;
        const transparencyChanged = node.material.transparent !== existingBackup.transparent;
        node.material.color.setHex(existingBackup.colorHex);
        node.material.roughness = existingBackup.roughness;
        node.material.metalness = existingBackup.metalness;
        node.material.envMap = existingBackup.envMap;
        node.material.envMapIntensity = existingBackup.envMapIntensity;
        node.material.transparent = existingBackup.transparent;
        node.material.opacity = existingBackup.opacity;
        node.material.depthWrite = existingBackup.depthWrite;
        node.material.side = existingBackup.side;
        if (envChanged || transparencyChanged) {
          node.material.needsUpdate = true;
        }
        delete node.userData.bronzeEyeballBackup;
        node.userData.isBronzeEyeballActive = false;
      }
    }

    let visible = false;
    let effectiveOpacity = 0;

    if (muscleIsolate !== null) {
      node.userData.isSequenceMember = false;
      if (layerId === AnatomyLayerId.SKIN) {
        node.userData.isIsolateTarget = false;
        visible = false;
        effectiveOpacity = 0;
      } else if (layerId === AnatomyLayerId.MUSCLES) {
        const isTarget = matchesMuscleIsolateTarget(
          node.name || '',
          muscleIsolate.targetMeshName,
          muscleIsolate.includeContralateral,
        );
        node.userData.isIsolateTarget = isTarget;
        if (isTarget) {
          visible = true;
          effectiveOpacity = 1.0;
        } else if (
          subLayerId === AnatomySubLayerId.BURSA_SHEATH ||
          subLayerId === AnatomySubLayerId.FASCIA_RETINACULUM
        ) {
          visible = false;
          effectiveOpacity = 0;
        } else if (muscleIsolate.othersMode === IsolateOthersMode.DIM) {
          visible = !isHidden;
          effectiveOpacity = Math.max(
            ISOLATE_MIN_OPACITY,
            Math.min(ISOLATE_MAX_OPACITY, muscleIsolate.othersOpacity),
          );
        } else {
          visible = false;
          effectiveOpacity = 0;
        }
      } else if (layerId === AnatomyLayerId.SKELETON) {
        node.userData.isIsolateTarget = false;
        if (muscleIsolate.keepSkeleton) {
          visible = !isHidden;
          effectiveOpacity = 1.0;
        } else {
          visible = false;
          effectiveOpacity = 0;
        }
      } else if (
        subLayerId === AnatomySubLayerId.FASCIA_INVESTING ||
        subLayerId === AnatomySubLayerId.FASCIA_RETINACULUM ||
        subLayerId === AnatomySubLayerId.BURSA_SHEATH
      ) {
        node.userData.isIsolateTarget = false;
        visible = false;
        effectiveOpacity = 0;
      } else {
        node.userData.isIsolateTarget = false;
        const isSubVisible = subLayerVisibility[subLayerId];
        const sliderValue = subLayerOpacities[subLayerId];
        const subOpacity = Math.max(0, Math.min(1, sliderValue));
        const baseFactor =
          typeof node.userData.baseOpacityFactor === 'number'
            ? node.userData.baseOpacityFactor
            : 1.0;
        effectiveOpacity = isSubVisible ? subOpacity * baseFactor : 0;
        visible = isSubVisible && !isHidden && effectiveOpacity > 0.01;
      }
    } else if (controlledBySequence && activeSequence !== null) {
      node.userData.isIsolateTarget = false;
      const isMember = isMeshInActiveSequence(node.name || '', activeSequence);
      node.userData.isSequenceMember = isMember;

      if (isMember) {
        visible = !isHidden;
        effectiveOpacity = 1.0;
      } else if (
        activeSequence.nonMemberMode === SequenceNonMemberMode.GHOST &&
        subLayerVisibility[subLayerId] &&
        !isHidden
      ) {
        visible = true;
        effectiveOpacity = SEQUENCE_GHOST_OPACITY;
      } else {
        visible = false;
        effectiveOpacity = 0;
      }
    } else {
      node.userData.isIsolateTarget = false;
      node.userData.isSequenceMember = false;
      const isSubVisible = subLayerVisibility[subLayerId];
      const sliderValue = subLayerOpacities[subLayerId];
      const subOpacity =
        subLayerId === AnatomySubLayerId.SKIN
          ? toSkinOpacity(sliderValue)
          : Math.max(0, Math.min(1, sliderValue));
      const baseFactor =
        typeof node.userData.baseOpacityFactor === 'number'
          ? node.userData.baseOpacityFactor
          : 1.0;
      effectiveOpacity = isSubVisible ? subOpacity * baseFactor : 0;
      visible = isSubVisible && !isHidden && effectiveOpacity > 0.01;
    }

    node.visible = visible;
    if (edgeLines !== undefined && edgeLines.material instanceof THREE.LineBasicMaterial) {
      edgeLines.material.opacity = effectiveOpacity;
    }
    if (!(node.material instanceof THREE.MeshStandardMaterial)) {
      return;
    }

    const shouldBeTransparent = effectiveOpacity < 0.99;
    const transparencyChanged = node.material.transparent !== shouldBeTransparent;
    node.material.opacity = effectiveOpacity;
    node.material.transparent = shouldBeTransparent;
    node.material.depthWrite = !shouldBeTransparent;
    if (subLayerId === AnatomySubLayerId.SKIN) {
      node.renderOrder = shouldBeTransparent ? 50 : 40;
      const isBronze = isSkinBronze(subLayerOpacities[subLayerId]);
      const look = isBronze
        ? SKIN_BRONZE_LOOK
        : resolveAnatomicalStyle(subLayerId, node.name, ColorMode.ANATOMICAL);
      node.material.color.setHex(look.colorHex);
      node.material.roughness = look.roughness;
      node.material.metalness = look.metalness;
      node.material.envMapIntensity = isBronze ? 1 : 0;
      node.material.side = shouldBeTransparent ? THREE.FrontSide : THREE.DoubleSide;
    }
    if (transparencyChanged) {
      node.material.needsUpdate = true;
    }
  });
}

function isMeshRaycastable(
  mesh: THREE.Mesh,
  subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>,
  subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>,
  activeSequence: ActiveSequenceFilter | null,
  muscleIsolate: MuscleIsolateState | null,
): boolean {
  if (!mesh.visible || mesh.userData.isHairMesh === true) {
    return false;
  }
  const layerId = mesh.userData.anatomyLayerId as AnatomyLayerId | undefined;
  const subLayerId = mesh.userData.subLayerId as AnatomySubLayerId | undefined;
  if (subLayerId === undefined) {
    return false;
  }
  if (muscleIsolate !== null) {
    if (
      layerId === AnatomyLayerId.SKIN ||
      subLayerId === AnatomySubLayerId.FASCIA_INVESTING ||
      subLayerId === AnatomySubLayerId.FASCIA_RETINACULUM ||
      subLayerId === AnatomySubLayerId.BURSA_SHEATH
    ) {
      return false;
    }
    if (layerId === AnatomyLayerId.MUSCLES) {
      return mesh.userData.isIsolateTarget === true;
    }
    if (layerId === AnatomyLayerId.SKELETON) {
      return muscleIsolate.keepSkeleton;
    }
    return (
      subLayerVisibility[subLayerId] &&
      subLayerOpacities[subLayerId] >= DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD
    );
  }
  if (activeSequence !== null && isSequenceControlledLayer(layerId)) {
    return mesh.userData.isSequenceMember === true;
  }
  if (!subLayerVisibility[subLayerId]) {
    return false;
  }
  const opacity = subLayerOpacities[subLayerId];
  if (subLayerId === AnatomySubLayerId.SKIN) {
    return opacity >= SKIN_RAYCAST_OPACITY_THRESHOLD;
  }
  return opacity >= DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD;
}

function isPinFocusedByContext(
  pin: AnatomyPin,
  selectedPinId: string | null,
  selectedMeshName: string | null,
  activeSequence: ActiveSequenceFilter | null,
): boolean {
  if (selectedPinId !== null && pin.id === selectedPinId) {
    return true;
  }
  if (activeSequence !== null) {
    const sideMatches =
      activeSequence.side === SequenceSide.BOTH ||
      pin.side === PinSide.MID ||
      (pin.side === PinSide.RIGHT && activeSequence.side === SequenceSide.RIGHT) ||
      (pin.side === PinSide.LEFT && activeSequence.side === SequenceSide.LEFT);
    if (!sideMatches) {
      return false;
    }
    if (pin.sequenceCodes.includes(activeSequence.sequenceId)) {
      return true;
    }
    if (pin.meshName.length > 0 && isMeshInActiveSequence(pin.meshName, activeSequence)) {
      return true;
    }
    return false;
  }
  if (selectedMeshName !== null && pin.meshName.length > 0) {
    const selKey = normalizeSequenceMeshKey(selectedMeshName);
    const pinKey = normalizeSequenceMeshKey(pin.meshName);
    if (selKey !== pinKey) {
      return false;
    }
    const selSide = splitSideSuffix(selectedMeshName).side;
    if (selSide !== null && pin.side !== PinSide.MID) {
      const selPinSide = selSide === 'r' ? PinSide.RIGHT : PinSide.LEFT;
      if (selPinSide !== pin.side) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function clearReferredOverlayGroup(group: THREE.Group): void {
  // 僅移除覆蓋層 Mesh，絕不 dispose 幾何（幾何與 skin.glb 共用，由 loadedLayersMap 統一釋放）
  while (group.children.length > 0) {
    group.remove(group.children[0]);
  }
}

function rebuildReferredOverlayGroup(
  overlayGroup: THREE.Group,
  loadedLayersMap: ReadonlyMap<AnatomyLayerId, THREE.Group>,
  parentLayerVisibility: Readonly<Record<AnatomyLayerId, boolean>>,
  subLayerVisibility: Readonly<Record<AnatomySubLayerId, boolean>>,
  subLayerOpacities: Readonly<Record<AnatomySubLayerId, number>>,
  shaderMaterial: THREE.ShaderMaterial,
  muscleIsolate: MuscleIsolateState | null,
): void {
  clearReferredOverlayGroup(overlayGroup);

  const skinVisible =
    muscleIsolate === null &&
    parentLayerVisibility[AnatomyLayerId.SKIN] &&
    subLayerVisibility[AnatomySubLayerId.SKIN] &&
    subLayerOpacities[AnatomySubLayerId.SKIN] > 0.01;
  const skinGroup = loadedLayersMap.get(AnatomyLayerId.SKIN);

  const sourceGroups: THREE.Group[] = [];
  if (skinVisible && skinGroup !== undefined) {
    sourceGroups.push(skinGroup);
  } else {
    for (const lid of [
      AnatomyLayerId.MUSCLES,
      AnatomyLayerId.SKELETON,
      AnatomyLayerId.LIGAMENTS,
    ]) {
      const group = loadedLayersMap.get(lid);
      if (group !== undefined && group.visible) {
        sourceGroups.push(group);
      }
    }
  }

  const worldPos = new THREE.Vector3();
  const worldQuat = new THREE.Quaternion();
  const worldScale = new THREE.Vector3();

  for (const group of sourceGroups) {
    group.updateMatrixWorld(true);
    group.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || node.userData.isHairMesh === true) {
        return;
      }
      if (!skinVisible) {
        if (!node.visible) {
          return;
        }
        if (node.material instanceof THREE.MeshStandardMaterial && !node.material.depthWrite) {
          return;
        }
      }
      node.matrixWorld.decompose(worldPos, worldQuat, worldScale);
      const overlayMesh = new THREE.Mesh(node.geometry, shaderMaterial);
      overlayMesh.name = `ReferredOverlay_${node.name}`;
      overlayMesh.position.copy(worldPos);
      overlayMesh.quaternion.copy(worldQuat);
      overlayMesh.scale.copy(worldScale);
      overlayMesh.renderOrder = 60;
      overlayGroup.add(overlayMesh);
    });
  }
}

function clearSequencePathGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    if (child instanceof THREE.Line || child instanceof THREE.Mesh) {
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

interface SurfaceAnchor {
  readonly point: THREE.Vector3;
  readonly normal: THREE.Vector3;
}

function orientPlaneToNormal(object: THREE.Object3D, unitNormal: THREE.Vector3): void {
  if (unitNormal.z < -0.9999) {
    object.quaternion.setFromAxisAngle(UNIT_Y_AXIS, Math.PI);
  } else {
    object.quaternion.setFromUnitVectors(UNIT_Z_AXIS, unitNormal);
  }
}

function extractHitWorldNormal(
  hit: THREE.Intersection,
  preferredOutwardDir: THREE.Vector3,
): THREE.Vector3 {
  const normal = new THREE.Vector3().copy(preferredOutwardDir);
  if (hit.face !== null && hit.face !== undefined && hit.object instanceof THREE.Mesh) {
    const normalMat = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
    normal.copy(hit.face.normal).applyMatrix3(normalMat).normalize();
    if (normal.dot(preferredOutwardDir) < 0) {
      normal.negate();
    }
  }
  return normal;
}

function resolveSequenceOutwardDir(
  sequenceId: string,
  side: 'r' | 'l',
  region: 'trunk' | 'upper' | 'lower',
): THREE.Vector3 {
  // 本模型標準站姿：前 +Z、後 -Z、右側 -X、左側 +X
  const lateralX = side === 'r' ? -1 : 1;
  switch (sequenceId) {
    case 'AN':
      return new THREE.Vector3(lateralX * 0.12, 0, 1).normalize();
    case 'RE':
      return new THREE.Vector3(lateralX * 0.12, 0, -1).normalize();
    case 'LA':
      return new THREE.Vector3(lateralX, 0, 0.08).normalize();
    case 'ME':
      return region === 'trunk'
        ? new THREE.Vector3(0, 0, 1)
        : new THREE.Vector3(-lateralX * 0.92, 0, 0.35).normalize();
    case 'IR':
      return region === 'trunk'
        ? new THREE.Vector3(lateralX * 0.25, 0, 0.96).normalize()
        : new THREE.Vector3(-lateralX * 0.35, 0, 0.93).normalize();
    case 'ER':
      return region === 'trunk'
        ? new THREE.Vector3(lateralX * 0.35, 0, -0.93).normalize()
        : new THREE.Vector3(lateralX * 0.55, 0, -0.83).normalize();
    default:
      return new THREE.Vector3(0, 0, 1);
  }
}

function buildSurfaceHuggingRoutePoints(
  anchors: readonly SurfaceAnchor[],
  outwardDir: THREE.Vector3,
  surfaceTargets: readonly THREE.Object3D[],
  raycaster: THREE.Raycaster,
): THREE.Vector3[] {
  if (anchors.length < 2) {
    return anchors.map((a) => a.point.clone());
  }

  const routePoints: THREE.Vector3[] = [anchors[0].point.clone()];
  const sampleDir = new THREE.Vector3();
  const inwardDir = new THREE.Vector3();
  const chordPt = new THREE.Vector3();
  const rayOrigin = new THREE.Vector3();
  const delta = new THREE.Vector3();

  for (let segIdx = 0; segIdx < anchors.length - 1; segIdx += 1) {
    const a = anchors[segIdx];
    const b = anchors[segIdx + 1];
    const dist = a.point.distanceTo(b.point);
    const steps = Math.min(18, Math.max(4, Math.ceil(dist / SEQUENCE_SAMPLE_STEP_M)));

    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      chordPt.lerpVectors(a.point, b.point, t);
      sampleDir
        .lerpVectors(a.normal, b.normal, t)
        .addScaledVector(outwardDir, 0.6)
        .normalize();
      inwardDir.copy(sampleDir).negate();

      // 僅在弦點前後合理深度範圍內搜尋表層組織，避免跨肢體誤打到軀幹或遠端骨骼
      rayOrigin.copy(chordPt).addScaledVector(sampleDir, 0.22);
      raycaster.set(rayOrigin, inwardDir);
      raycaster.near = 0.01;
      raycaster.far = 0.34;

      const hits = raycaster.intersectObjects(surfaceTargets as THREE.Object3D[], false);
      let chosenPoint: THREE.Vector3 | null = null;
      for (const hit of hits) {
        delta.subVectors(hit.point, chordPt);
        const along = delta.dot(sampleDir);
        if (along >= -0.12 && along <= 0.16) {
          const hitNormal = extractHitWorldNormal(hit, sampleDir);
          chosenPoint = hit.point.clone().addScaledVector(hitNormal, SEQUENCE_PATH_SURFACE_OFFSET);
          break;
        }
      }

      const nextPt = chosenPoint ?? chordPt.clone();
      const prevPt = routePoints[routePoints.length - 1];
      if (nextPt.distanceToSquared(prevPt) > 1e-6) {
        routePoints.push(nextPt);
      }
    }

    const endPt = b.point.clone();
    if (endPt.distanceToSquared(routePoints[routePoints.length - 1]) > 1e-6) {
      routePoints.push(endPt);
    }
  }

  return routePoints;
}

function rebuildSequencePathGroup(
  pathGroup: THREE.Group,
  loadedLayersMap: ReadonlyMap<AnatomyLayerId, THREE.Group>,
  activeSequence: ActiveSequenceFilter | null,
  pins: readonly AnatomyPin[],
  snapAnchorsToSkin = false,
): void {
  clearSequencePathGroup(pathGroup);
  if (activeSequence === null || !activeSequence.showPath) {
    return;
  }
  const seqDef = getSequenceById(activeSequence.sequenceId);
  if (seqDef === null) {
    return;
  }

  const branches = getActiveSegmentsForPath(activeSequence);
  if (branches.length === 0) {
    return;
  }

  const colorHex = parseCssHexColor(seqDef.colorHex);
  const sidesToRender: readonly ('r' | 'l')[] =
    activeSequence.side === SequenceSide.BOTH
      ? ['r', 'l']
      : activeSequence.side === SequenceSide.RIGHT
        ? ['r']
        : ['l'];

  // 先刷新世界矩陣，確保新載入的圖層在首幀前即可準確執行表面射線
  const meshesByKey = new Map<
    string,
    { readonly side: 'r' | 'l' | null; readonly mesh: THREE.Mesh }[]
  >();
  const activeMemberMeshes: THREE.Mesh[] = [];
  const visibleSkeletonMeshes: THREE.Mesh[] = [];

  for (const layerId of [AnatomyLayerId.MUSCLES, AnatomyLayerId.LIGAMENTS, AnatomyLayerId.SKELETON]) {
    const group = loadedLayersMap.get(layerId);
    if (group === undefined || !group.visible) {
      continue;
    }
    group.updateMatrixWorld(true);
    group.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.visible) {
        return;
      }
      if (layerId === AnatomyLayerId.SKELETON) {
        visibleSkeletonMeshes.push(node);
        return;
      }
      if (node.userData.isSequenceMember === true) {
        activeMemberMeshes.push(node);
        const key = normalizeSequenceMeshKey(node.name || '');
        const { side } = splitSideSuffix(node.name || '');
        let list = meshesByKey.get(key);
        if (list === undefined) {
          list = [];
          meshesByKey.set(key, list);
        }
        list.push({ side, mesh: node });
      }
    });
  }

  // 體表網格僅作為射線目標（不論皮膚是否顯示）；未載入時維持原本的肌肉＋骨骼目標池
  const skinMeshes: THREE.Mesh[] = [];
  const skinGroup = loadedLayersMap.get(AnatomyLayerId.SKIN);
  if (skinGroup !== undefined) {
    skinGroup.updateMatrixWorld(true);
    skinGroup.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        skinMeshes.push(node);
      }
    });
  }
  const surfaceTargets: THREE.Object3D[] =
    skinMeshes.length > 0 ? skinMeshes : [...activeMemberMeshes, ...visibleSkeletonMeshes];
  const raycaster = new THREE.Raycaster();

  // 路線只穿過已標註的 CC 點位（seedCode 形如 AN-PV.r／AN-PV.l，左側由鏡像產生）
  const ccPinBySeedCode = new Map<string, AnatomyPin>();
  for (const pin of pins) {
    if (
      pin.layerType === PinLayerType.CC &&
      pin.status === PinStatus.PLACED &&
      pin.position !== null &&
      pin.seedCode !== null
    ) {
      ccPinBySeedCode.set(pin.seedCode, pin);
    }
  }

  for (const branch of branches) {
    for (const side of sidesToRender) {
      const outwardDir = resolveSequenceOutwardDir(
        activeSequence.sequenceId,
        side,
        branch.region,
      );
      if (branch.retro) {
        outwardDir.negate();
      }
      const anchors: SurfaceAnchor[] = [];

      const ccSeedCodes: string[] = [];
      for (const { ccCodes } of branch.segments) {
        for (const ccCode of ccCodes) {
          ccSeedCodes.push(`${activeSequence.sequenceId}-${ccCode}.${side}`);
        }
      }

      for (const seedCode of ccSeedCodes) {
        const ccPin = ccPinBySeedCode.get(seedCode);
        if (ccPin === undefined || ccPin.position === null) {
          continue;
        }
        const pinNormal = new THREE.Vector3(0, 0, 0);
        if (ccPin.normal !== null) {
          pinNormal.set(ccPin.normal[0], ccPin.normal[1], ccPin.normal[2]);
        }
        if (pinNormal.lengthSq() < 1e-6) {
          pinNormal.copy(outwardDir);
        } else {
          pinNormal.normalize();
        }
        const anchorPos = new THREE.Vector3(
          ccPin.position[0],
          ccPin.position[1],
          ccPin.position[2],
        );
        let snapped = false;
        if (snapAnchorsToSkin && skinMeshes.length > 0) {
          const rayOrigin = anchorPos.clone().addScaledVector(pinNormal, 0.22);
          const inwardDir = pinNormal.clone().negate();
          raycaster.set(rayOrigin, inwardDir);
          raycaster.near = 0.01;
          raycaster.far = 0.34;
          const hits = raycaster.intersectObjects(skinMeshes, false);
          for (const hit of hits) {
            const along = hit.point.clone().sub(anchorPos).dot(pinNormal);
            if (along >= -0.02 && along <= 0.16) {
              const hitNormal = extractHitWorldNormal(hit, pinNormal);
              anchorPos
                .copy(hit.point)
                .addScaledVector(hitNormal, SEQUENCE_PATH_SURFACE_OFFSET);
              snapped = true;
              break;
            }
          }
        }
        if (!snapped) {
          anchorPos.addScaledVector(pinNormal, SEQUENCE_NODE_SURFACE_OFFSET);
        }
        anchors.push({
          point: anchorPos,
          normal: pinNormal,
        });
      }

      const routePoints = buildSurfaceHuggingRoutePoints(
        anchors,
        outwardDir,
        surfaceTargets,
        raycaster,
      );

      if (routePoints.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(routePoints, false, 'centripetal', 0.5);
        const tubularSegments = Math.min(220, Math.max(16, routePoints.length * 2));
        const tubeGeo = new THREE.TubeGeometry(
          curve,
          tubularSegments,
          SEQUENCE_PATH_TUBE_RADIUS,
          6,
          false,
        );
        const tubeMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          depthTest: true,
          depthWrite: false,
          transparent: true,
          opacity: 0.94,
          toneMapped: false,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        });
        const tube = new THREE.Mesh(tubeGeo, tubeMat);
        tube.renderOrder = 900;
        pathGroup.add(tube);
      }

      // 節點即 CC pin 本身（可點選），不另畫不可點選的假節點
    }
  }
}

function resolveLayerIdFromObject(object: THREE.Object3D): AnatomyLayerId | null {
  let cursor: THREE.Object3D | null = object;
  while (cursor !== null) {
    const taggedLayer = cursor.userData.anatomyLayerId as AnatomyLayerId | undefined;
    if (taggedLayer !== undefined) {
      return taggedLayer;
    }
    cursor = cursor.parent;
  }
  return null;
}

function restoreMeshEmissive(mesh: THREE.Mesh | null): void {
  if (mesh === null || !(mesh.material instanceof THREE.MeshStandardMaterial)) {
    return;
  }
  const baseHex =
    typeof mesh.userData.baseEmissiveHex === 'number' ? mesh.userData.baseEmissiveHex : 0x000000;
  const baseIntensity =
    typeof mesh.userData.baseEmissiveIntensity === 'number'
      ? mesh.userData.baseEmissiveIntensity
      : 0;
  mesh.material.emissive.setHex(baseHex);
  mesh.material.emissiveIntensity = baseIntensity;
}

function applyMeshEmissive(mesh: THREE.Mesh | null, hex: number, intensity: number): void {
  if (mesh === null || !(mesh.material instanceof THREE.MeshStandardMaterial)) {
    return;
  }
  mesh.material.emissive.setHex(hex);
  mesh.material.emissiveIntensity = intensity;
}

function findMeshByLayerAndName(
  loadedLayersMap: ReadonlyMap<AnatomyLayerId, THREE.Group>,
  layerId: AnatomyLayerId | null,
  meshName: string | null,
): THREE.Mesh | null {
  if (layerId === null || meshName === null) {
    return null;
  }
  const group = loadedLayersMap.get(layerId);
  if (group === undefined) {
    return null;
  }
  let found: THREE.Mesh | null = null;
  group.traverse((node) => {
    if (found === null && node instanceof THREE.Mesh && node.name === meshName) {
      found = node;
    }
  });
  return found;
}

export const AnatomyViewport: React.FC<AnatomyViewportProps> = ({
  parentLayerVisibility,
  subLayerVisibility,
  subLayerOpacities,
  colorMode,
  activeSequence,
  muscleIsolate = null,
  retryTokens,
  hiddenMeshNames,
  pins,
  visiblePinTypes,
  pinFocusMode,
  toolMode,
  activeReferredZones,
  cunRuler,
  selectedPinId,
  selectedMeshName,
  selectedMeshLayerId,
  navigationMode,
  paintBrushActive,
  paintLevel,
  paintRadius,
  pinMarkerScale,
  cameraPresetRequest,
  focusSelectedNonce,
  onLayerStateChange,
  onSelect,
  onHoverChange,
  onPinDisambiguate,
  onPlacePinAtSurface,
  onMovePinAtSurface,
  onPaintReferredStroke,
  onPickCunLandmark,
  onCunRulerComputed,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const isDisposedRef = useRef<boolean>(false);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const canvasDomRef = useRef<HTMLCanvasElement | null>(null);
  const modelRootRef = useRef<THREE.Group | null>(null);
  const pinGroupRef = useRef<THREE.Group | null>(null);
  const cunRulerGroupRef = useRef<THREE.Group | null>(null);
  const referredOverlayGroupRef = useRef<THREE.Group | null>(null);
  const referredShaderMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const brushPreviewRingRef = useRef<THREE.LineLoop | null>(null);
  const pinMarkerResRef = useRef<PinMarkerResources | null>(null);
  const sequencePathGroupRef = useRef<THREE.Group | null>(null);
  const sequenceAuditedRef = useRef<boolean>(false);
  const gltfLoaderRef = useRef<GLTFLoader | null>(null);
  const loadedLayersRef = useRef(new Map<AnatomyLayerId, THREE.Group>());
  const loadingLayersRef = useRef(new Set<AnatomyLayerId>());
  const hoveredMeshRef = useRef<THREE.Mesh | null>(null);
  const selectedMeshRef = useRef<THREE.Mesh | null>(null);
  const cameraTransitionRef = useRef<CameraPose | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const skinEnvRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const loinclothRef = useRef<THREE.Group | null>(null);
  const lastHoverKeyRef = useRef<string>('');
  const lastCunComputedKeyRef = useRef<string>('');

  const parentLayerVisibilityRef = useRef(parentLayerVisibility);
  const subLayerVisibilityRef = useRef(subLayerVisibility);
  const subLayerOpacitiesRef = useRef(subLayerOpacities);
  const colorModeRef = useRef(colorMode);
  const activeSequenceRef = useRef(activeSequence);
  const muscleIsolateRef = useRef(muscleIsolate);
  const hiddenMeshNamesRef = useRef(hiddenMeshNames);
  const pinsRef = useRef(pins);
  const toolModeRef = useRef(toolMode);
  const activeReferredZonesRef = useRef(activeReferredZones);
  const cunRulerRef = useRef(cunRuler);
  const navigationModeRef = useRef(navigationMode);
  const paintBrushActiveRef = useRef(paintBrushActive);
  const paintLevelRef = useRef(paintLevel);
  const paintRadiusRef = useRef(paintRadius);
  const selectedPinIdRef = useRef(selectedPinId);
  const selectedMeshNameRef = useRef(selectedMeshName);
  const selectedMeshLayerIdRef = useRef(selectedMeshLayerId);
  const onLayerStateChangeRef = useRef(onLayerStateChange);
  const onSelectRef = useRef(onSelect);
  const onHoverChangeRef = useRef(onHoverChange);
  const onPinDisambiguateRef = useRef(onPinDisambiguate);
  const onPlacePinAtSurfaceRef = useRef(onPlacePinAtSurface);
  const onMovePinAtSurfaceRef = useRef(onMovePinAtSurface);
  const onPaintReferredStrokeRef = useRef(onPaintReferredStroke);
  const onPickCunLandmarkRef = useRef(onPickCunLandmark);
  const onCunRulerComputedRef = useRef(onCunRulerComputed);

  parentLayerVisibilityRef.current = parentLayerVisibility;
  subLayerVisibilityRef.current = subLayerVisibility;
  subLayerOpacitiesRef.current = subLayerOpacities;
  colorModeRef.current = colorMode;
  activeSequenceRef.current = activeSequence;
  muscleIsolateRef.current = muscleIsolate;
  hiddenMeshNamesRef.current = hiddenMeshNames;
  pinsRef.current = pins;
  toolModeRef.current = toolMode;
  activeReferredZonesRef.current = activeReferredZones;
  cunRulerRef.current = cunRuler;
  navigationModeRef.current = navigationMode;
  paintBrushActiveRef.current = paintBrushActive;
  paintLevelRef.current = paintLevel;
  paintRadiusRef.current = paintRadius;
  selectedPinIdRef.current = selectedPinId;
  selectedMeshNameRef.current = selectedMeshName;
  selectedMeshLayerIdRef.current = selectedMeshLayerId;
  onLayerStateChangeRef.current = onLayerStateChange;
  onSelectRef.current = onSelect;
  onHoverChangeRef.current = onHoverChange;
  onPinDisambiguateRef.current = onPinDisambiguate;
  onPlacePinAtSurfaceRef.current = onPlacePinAtSurface;
  onMovePinAtSurfaceRef.current = onMovePinAtSurface;
  onPaintReferredStrokeRef.current = onPaintReferredStroke;
  onPickCunLandmarkRef.current = onPickCunLandmark;
  onCunRulerComputedRef.current = onCunRulerComputed;

  const syncCunRuler = (): void => {
    const group = cunRulerGroupRef.current;
    if (group === null) {
      return;
    }
    const overlayAboveSkin =
      muscleIsolateRef.current === null &&
      isSkinBronzeVisible(
        parentLayerVisibilityRef.current,
        subLayerVisibilityRef.current,
        subLayerOpacitiesRef.current,
      );
    const computed = rebuildCunRulerGroup(group, loadedLayersRef.current, cunRulerRef.current, {
      overlayAboveSkin,
    });
    const key =
      computed === null
        ? ''
        : `${computed.rulerDistanceCm.toFixed(2)}|${computed.cmPerCun.toFixed(3)}|` +
          `${computed.targetDistanceCm.toFixed(2)}|${computed.isOutOfRange ? '1' : '0'}|` +
          `${computed.targetPosition.map((v) => v.toFixed(4)).join(',')}|` +
          `${computed.targetNormal.map((v) => v.toFixed(3)).join(',')}|${computed.targetMeshName}`;
    if (lastCunComputedKeyRef.current !== key) {
      lastCunComputedKeyRef.current = key;
      onCunRulerComputedRef.current?.(computed);
    }
  };

  const getIdleCursor = (): string => {
    if (toolModeRef.current !== InteractionToolMode.INSPECT) {
      return 'crosshair';
    }
    return navigationModeRef.current === NavigationMode.PAN ? 'move' : 'grab';
  };

  const buildFocusPose = (targetPoint: THREE.Vector3, desiredDistance: number): CameraPose => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const viewDir = new THREE.Vector3(0, 0, 1);

    if (camera !== null && controls !== null) {
      viewDir.subVectors(camera.position, controls.target);
      if (viewDir.lengthSq() < 1e-6) {
        viewDir.set(0, 0, 1);
      } else {
        viewDir.normalize();
      }
    }

    const clampedDistance = THREE.MathUtils.clamp(desiredDistance, 0.32, 2.2);
    return {
      position: targetPoint.clone().addScaledVector(viewDir, clampedDistance),
      target: targetPoint.clone(),
    };
  };

  const updateHighlights = (
    nextHovered: THREE.Mesh | null,
    nextSelected: THREE.Mesh | null,
  ): boolean => {
    const prevHovered = hoveredMeshRef.current;
    const prevSelected = selectedMeshRef.current;
    if (prevHovered === nextHovered && prevSelected === nextSelected) {
      return false;
    }

    if (prevHovered !== nextHovered && prevHovered !== nextSelected) {
      restoreMeshEmissive(prevHovered);
    }
    if (prevSelected !== nextSelected && prevSelected !== nextHovered) {
      restoreMeshEmissive(prevSelected);
    }

    hoveredMeshRef.current = nextHovered;
    selectedMeshRef.current = nextSelected;

    if (nextHovered !== null && nextHovered !== nextSelected) {
      applyMeshEmissive(nextHovered, HOVER_EMISSIVE_HEX, HOVER_EMISSIVE_INTENSITY);
    }
    if (nextSelected !== null) {
      applyMeshEmissive(nextSelected, SELECTED_EMISSIVE_HEX, SELECTED_EMISSIVE_INTENSITY);
    }
    return true;
  };

  // 1. 初始化 Three.js：按需渲染、平移＋游標縮放、雙擊聚焦、節流 Hover 與強制 Context 回收
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }

    isDisposedRef.current = false;
    const loadedLayersMap = loadedLayersRef.current;
    const loadingLayersSet = loadingLayersRef.current;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1120);

    const initialWidth = container.clientWidth || 800;
    const initialHeight = container.clientHeight || 600;

    const initialPose = getCameraPresetPose(CameraPresetId.FRONT);
    const camera = new THREE.PerspectiveCamera(42, initialWidth / initialHeight, 0.03, 50);
    camera.position.copy(initialPose.position);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_DEVICE_PIXEL_RATIO));
    renderer.setSize(initialWidth, initialHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);
    canvasDomRef.current = renderer.domElement;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.screenSpacePanning = true;
    controls.zoomToCursor = true;
    controls.panSpeed = 1.0;
    controls.zoomSpeed = 1.1;
    controls.minDistance = 0.22;
    controls.maxDistance = 5.5;
    controls.target.copy(initialPose.target);
    controls.mouseButtons =
      navigationModeRef.current === NavigationMode.PAN
        ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
        : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.update();
    controlsRef.current = controls;

    const hemiLight = new THREE.HemisphereLight(0xf1f5f9, 0x334155, 0.95);
    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
    keyLight.position.set(2.2, 3.2, 2.8);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    rimLight.position.set(-2.5, 2.0, -2.8);
    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.4);
    fillLight.position.set(0, -1.0, 2.2);
    scene.add(hemiLight, keyLight, rimLight, fillLight);
    skinEnvRef.current = createSkinEnvMap(renderer);

    const modelRoot = new THREE.Group();
    modelRoot.name = 'AnatomyModelRoot';
    const referredOverlayGroup = new THREE.Group();
    referredOverlayGroup.name = 'AnatomyReferredOverlayGroup';
    referredOverlayGroup.visible = false;
    const pinGroup = new THREE.Group();
    pinGroup.name = 'AnatomyPinGroup';
    const cunRulerGroup = new THREE.Group();
    cunRulerGroup.name = 'AnatomyCunRulerGroup';
    const sequencePathGroup = new THREE.Group();
    sequencePathGroup.name = 'AnatomySequencePathGroup';
    scene.add(modelRoot, referredOverlayGroup, sequencePathGroup, cunRulerGroup, pinGroup);

    modelRootRef.current = modelRoot;
    referredOverlayGroupRef.current = referredOverlayGroup;
    pinGroupRef.current = pinGroup;
    cunRulerGroupRef.current = cunRulerGroup;
    sequencePathGroupRef.current = sequencePathGroup;
    sequenceAuditedRef.current = false;
    lastCunComputedKeyRef.current = '';

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);
    gltfLoaderRef.current = gltfLoader;

    const pinMarkerResources = createPinMarkerResources();
    pinMarkerResRef.current = pinMarkerResources;

    const referredShaderMat = createReferredPainShaderMaterial();
    referredShaderMatRef.current = referredShaderMat;

    const brushRingPoints: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i += 1) {
      const angle = (i / 48) * Math.PI * 2;
      brushRingPoints.push(new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0));
    }
    const brushPreviewGeo = new THREE.BufferGeometry().setFromPoints(brushRingPoints);
    const brushPreviewMat = new THREE.LineBasicMaterial({
      color: paintLevelRef.current === ReferredPainLevel.ERASE ? 0xe2e8f0 : 0xf472b6,
      transparent: true,
      opacity: 0.92,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const brushPreviewRing = new THREE.LineLoop(brushPreviewGeo, brushPreviewMat);
    brushPreviewRing.name = 'AnatomyBrushPreviewRing';
    brushPreviewRing.visible = false;
    brushPreviewRing.renderOrder = 998;
    brushPreviewRing.raycast = () => undefined;
    brushPreviewRing.scale.setScalar(paintRadiusRef.current);
    scene.add(brushPreviewRing);
    brushPreviewRingRef.current = brushPreviewRing;

    let animationFrameId = 0;
    let isExecutingFrame = false;
    let pendingPanPivotSnap = false;
    let snapOrbitTargetToCenterSurface = (): void => {};
    const prevCameraPos = new THREE.Vector3();
    const prevControlTarget = new THREE.Vector3();

    const renderFrame = (): void => {
      animationFrameId = 0;
      if (isDisposedRef.current) {
        return;
      }

      isExecutingFrame = true;
      prevCameraPos.copy(camera.position);
      prevControlTarget.copy(controls.target);

      const transition = cameraTransitionRef.current;
      if (transition !== null) {
        camera.position.lerp(transition.position, CAMERA_LERP_ALPHA);
        controls.target.lerp(transition.target, CAMERA_LERP_ALPHA);
        if (
          camera.position.distanceTo(transition.position) < 0.008 &&
          controls.target.distanceTo(transition.target) < 0.008
        ) {
          camera.position.copy(transition.position);
          controls.target.copy(transition.target);
          cameraTransitionRef.current = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);
      isExecutingFrame = false;

      const cameraStillMoving =
        cameraTransitionRef.current !== null ||
        prevCameraPos.distanceToSquared(camera.position) > CAMERA_STOP_EPSILON_SQ ||
        prevControlTarget.distanceToSquared(controls.target) > CAMERA_STOP_EPSILON_SQ;

      if (cameraStillMoving) {
        requestRender();
      } else if (pendingPanPivotSnap) {
        pendingPanPivotSnap = false;
        snapOrbitTargetToCenterSurface();
      }
    };

    const requestRender = (): void => {
      if (isDisposedRef.current || isExecutingFrame || animationFrameId !== 0) {
        return;
      }
      animationFrameId = window.requestAnimationFrame(renderFrame);
    };
    requestRenderRef.current = requestRender;

    const cancelTransition = (): void => {
      cameraTransitionRef.current = null;
    };
    controls.addEventListener('start', cancelTransition);
    controls.addEventListener('change', requestRender);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let activePanDownPos: { x: number; y: number } | null = null;
    let isPointerActive = false;
    let lastHoverRaycastAt = 0;
    let hoverThrottleTimer: number | null = null;
    let pendingHoverClientPos: { x: number; y: number } | null = null;

    const clearHoverThrottle = (): void => {
      if (hoverThrottleTimer !== null) {
        window.clearTimeout(hoverThrottleTimer);
        hoverThrottleTimer = null;
      }
      pendingHoverClientPos = null;
    };

    const collectVisibleParentGroups = (): THREE.Object3D[] => {
      const targets: THREE.Object3D[] = [];
      for (const group of loadedLayersMap.values()) {
        if (group.visible) {
          targets.push(group);
        }
      }
      return targets;
    };

    const findFirstMeshHit = (): THREE.Intersection | null => {
      const targets = collectVisibleParentGroups();
      const hits = raycaster.intersectObjects(targets, true);
      for (const hit of hits) {
        if (
          hit.object instanceof THREE.Mesh &&
          isMeshRaycastable(
            hit.object,
            subLayerVisibilityRef.current,
            subLayerOpacitiesRef.current,
            activeSequenceRef.current,
            muscleIsolateRef.current,
          )
        ) {
          return hit;
        }
      }
      return null;
    };

    const pivotViewDir = new THREE.Vector3();
    snapOrbitTargetToCenterSurface = (): void => {
      raycaster.setFromCamera(CENTER_NDC, camera);
      const centerHit = findFirstMeshHit();
      if (centerHit === null) {
        return;
      }
      pivotViewDir.subVectors(controls.target, camera.position);
      if (pivotViewDir.lengthSq() < 1e-8) {
        return;
      }
      pivotViewDir.normalize();
      const nextDist = THREE.MathUtils.clamp(
        centerHit.distance,
        controls.minDistance,
        controls.maxDistance,
      );
      controls.target.copy(camera.position).addScaledVector(pivotViewDir, nextDist);
    };

    const setPointerFromClientPos = (clientX: number, clientY: number): void => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
    };

    const emitHoverIfChanged = (key: string, target: HoverTarget | null): void => {
      if (lastHoverKeyRef.current === key) {
        return;
      }
      lastHoverKeyRef.current = key;
      onHoverChangeRef.current(target);
    };

    const occlusionRaycaster = new THREE.Raycaster();
    const occlusionDir = new THREE.Vector3();

    // 檢查標記點是否被不透明組織（depthWrite=true）遮蔽，避免從背面誤點到前側不可見點位
    const isPointOccludedByOpaqueMesh = (
      worldPoint: THREE.Vector3,
      worldNormal: THREE.Vector3 | null,
    ): boolean => {
      const isIsolate = muscleIsolateRef.current !== null;
      const isBronzeOverlay =
        !isIsolate &&
        isSkinBronzeVisible(
          parentLayerVisibilityRef.current,
          subLayerVisibilityRef.current,
          subLayerOpacitiesRef.current,
        );

      // 銅人狀態下點位採 depthTest: false + FrontSide 置頂繪製，忽略銅人表皮／遮羞布／眼球遮蔽，改以朝向鏡頭判定
      if (isBronzeOverlay) {
        if (worldNormal === null) {
          return false;
        }
        occlusionDir.subVectors(camera.position, worldPoint);
        return worldNormal.dot(occlusionDir) <= 0;
      }

      occlusionDir.subVectors(worldPoint, camera.position);
      const distToPin = occlusionDir.length();
      if (distToPin <= PIN_OCCLUSION_MARGIN_M + 0.01) {
        return false;
      }
      occlusionDir.divideScalar(distToPin);
      occlusionRaycaster.set(camera.position, occlusionDir);
      occlusionRaycaster.near = 0.01;
      occlusionRaycaster.far = distToPin - PIN_OCCLUSION_MARGIN_M;

      const targets = collectVisibleParentGroups();
      const hits = occlusionRaycaster.intersectObjects(targets, true);
      for (const hit of hits) {
        if (!(hit.object instanceof THREE.Mesh) || !hit.object.visible) {
          continue;
        }
        if (
          hit.object.userData.isHairMesh === true ||
          hit.object.userData.isBronzeEyeballActive === true
        ) {
          continue;
        }
        if (
          isIsolate &&
          !isMeshRaycastable(
            hit.object,
            subLayerVisibilityRef.current,
            subLayerOpacitiesRef.current,
            activeSequenceRef.current,
            muscleIsolateRef.current,
          )
        ) {
          continue;
        }
        if (
          hit.object.material instanceof THREE.MeshStandardMaterial &&
          hit.object.material.depthWrite
        ) {
          return true;
        }
      }
      return false;
    };

    // 以 2D 螢幕距離收集游標附近且未被不透明組織遮蔽的可見點位
    const findPinsNearClientPos = (
      clientX: number,
      clientY: number,
      radiusPx: number,
    ): readonly { readonly pin: AnatomyPin; readonly distPx: number; readonly depth: number }[] => {
      const rect = renderer.domElement.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const projected = new THREE.Vector3();
      const matches: { readonly pin: AnatomyPin; readonly distPx: number; readonly depth: number }[] = [];

      for (const child of pinGroup.children) {
        if (!child.visible) {
          continue;
        }
        const pinId = child.userData.pinId as string | undefined;
        if (pinId === undefined) {
          continue;
        }
        const matchedPin = pinsRef.current.find((p) => p.id === pinId);
        if (matchedPin === undefined) {
          continue;
        }
        projected.copy(child.position).project(camera);
        if (projected.z < -1 || projected.z > 1) {
          continue;
        }
        const sx = ((projected.x + 1) * 0.5) * rect.width;
        const sy = ((-projected.y + 1) * 0.5) * rect.height;
        const distPx = Math.hypot(sx - localX, sy - localY);
        const pinNormal = new THREE.Vector3(0, 0, 1);
        if (matchedPin.normal !== null) {
          pinNormal.set(matchedPin.normal[0], matchedPin.normal[1], matchedPin.normal[2]);
          if (pinNormal.lengthSq() >= 1e-6) {
            pinNormal.normalize();
          } else {
            pinNormal.set(0, 0, 1);
          }
        }
        if (distPx <= radiusPx && !isPointOccludedByOpaqueMesh(child.position, pinNormal)) {
          matches.push({ pin: matchedPin, distPx, depth: projected.z });
        }
      }

      matches.sort((a, b) => a.distPx - b.distPx || a.depth - b.depth);
      return matches;
    };

    const runHoverRaycast = (clientX: number, clientY: number): void => {
      if (isDisposedRef.current || isPointerActive || cameraTransitionRef.current !== null) {
        return;
      }
      lastHoverRaycastAt = performance.now();
      setPointerFromClientPos(clientX, clientY);

      if (toolModeRef.current === InteractionToolMode.INSPECT) {
        const nearbyPins = findPinsNearClientPos(clientX, clientY, PIN_HIT_RADIUS_PX);
        if (nearbyPins.length > 0) {
          const topPin = nearbyPins[0].pin;
          if (updateHighlights(null, selectedMeshRef.current)) {
            requestRender();
          }
          const isDraggableSelectedTrP =
            topPin.id === selectedPinIdRef.current && topPin.layerType === PinLayerType.TRP;
          renderer.domElement.style.cursor = isDraggableSelectedTrP ? 'move' : 'pointer';
          const multiSuffix = nearbyPins.length > 1 ? `（重疊 ${nearbyPins.length} 點）` : '';
          emitHoverIfChanged(`pin:${topPin.id}:${nearbyPins.length}`, {
            kind: SelectionKind.PIN,
            layerId: null,
            subLayerId: null,
            label: `${topPin.label}${multiSuffix}`,
            pinType: topPin.layerType,
          });
          return;
        }
      }

      const firstMeshHit = findFirstMeshHit();
      if (firstMeshHit !== null) {
        const hitMesh = firstMeshHit.object as THREE.Mesh;
        const layerId = resolveLayerIdFromObject(hitMesh);
        const subLayerId = (hitMesh.userData.subLayerId as AnatomySubLayerId | undefined) ?? null;
        if (layerId !== null) {
          if (updateHighlights(hitMesh, selectedMeshRef.current)) {
            requestRender();
          }
          renderer.domElement.style.cursor =
            toolModeRef.current === InteractionToolMode.INSPECT ? 'pointer' : 'crosshair';
          emitHoverIfChanged(`mesh:${layerId}:${hitMesh.name}`, {
            kind: SelectionKind.MESH,
            layerId,
            subLayerId,
            label: hitMesh.name || 'UnnamedMesh',
            pinType: null,
          });
          return;
        }
      }

      if (updateHighlights(null, selectedMeshRef.current)) {
        requestRender();
      }
      renderer.domElement.style.cursor = getIdleCursor();
      emitHoverIfChanged('', null);
    };

    let draggingPinId: string | null = null;
    let draggingPinPointerId: number | null = null;
    let didDragPin = false;
    let lastDragPinPlacement: PinSurfacePlacement | null = null;

    let isPaintingStroke = false;
    let paintStrokePointerId: number | null = null;
    let pendingStrokePoints: (readonly [number, number, number])[] = [];
    let lastPaintedPoint: THREE.Vector3 | null = null;

    const findPaintSurfaceHit = (): {
      readonly point: THREE.Vector3;
      readonly normal: THREE.Vector3;
    } | null => {
      let hit: THREE.Intersection | null = null;
      if (referredOverlayGroup.children.length > 0) {
        const skinHits = raycaster.intersectObjects(referredOverlayGroup.children, false);
        if (skinHits.length > 0) {
          hit = skinHits[0];
        }
      }
      if (hit === null) {
        hit = findFirstMeshHit();
      }
      if (hit === null) {
        return null;
      }
      const worldNormal = new THREE.Vector3(0, 0, 1);
      if (hit.face !== null && hit.face !== undefined && hit.object instanceof THREE.Mesh) {
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
        worldNormal.copy(hit.face.normal).applyMatrix3(normalMatrix).normalize();
      } else {
        worldNormal.subVectors(camera.position, hit.point).normalize();
      }
      const toCamera = new THREE.Vector3().subVectors(camera.position, hit.point);
      if (worldNormal.dot(toCamera) < 0) {
        worldNormal.negate();
      }
      return { point: hit.point, normal: worldNormal };
    };

    const updateBrushPreviewRing = (
      hit: { readonly point: THREE.Vector3; readonly normal: THREE.Vector3 } | null,
    ): void => {
      if (hit === null || !paintBrushActiveRef.current) {
        if (brushPreviewRing.visible) {
          brushPreviewRing.visible = false;
          requestRender();
        }
        return;
      }
      brushPreviewRing.position
        .copy(hit.point)
        .addScaledVector(hit.normal, 0.0025);
      orientPlaneToNormal(brushPreviewRing, hit.normal);
      brushPreviewRing.scale.setScalar(paintRadiusRef.current);
      brushPreviewRing.visible = true;
      requestRender();
    };

    const appendPaintSample = (worldPoint: THREE.Vector3): void => {
      const minSpacing = Math.max(0.008, paintRadiusRef.current * 0.45);
      if (lastPaintedPoint !== null && lastPaintedPoint.distanceTo(worldPoint) < minSpacing) {
        return;
      }
      const remaining = MAX_REFERRED_SPOTS - activeReferredZonesRef.current.length;
      if (remaining <= 0) {
        if (pendingStrokePoints.length === 0) {
          pendingStrokePoints.push([worldPoint.x, worldPoint.y, worldPoint.z]);
          lastPaintedPoint = worldPoint.clone();
        }
        return;
      }
      if (pendingStrokePoints.length >= remaining) {
        return;
      }
      pendingStrokePoints.push([worldPoint.x, worldPoint.y, worldPoint.z]);
      lastPaintedPoint = worldPoint.clone();
      const previewSpots: ReferredPainSpot[] = [
        ...activeReferredZonesRef.current,
        ...pendingStrokePoints.map((pos) => ({
          position: pos,
          radius: paintRadiusRef.current,
          level: paintLevelRef.current,
        })),
      ];
      updateReferredPainUniforms(referredShaderMat, previewSpots);
      requestRender();
    };

    const finishPaintStroke = (commit: boolean): boolean => {
      if (!isPaintingStroke) {
        return false;
      }
      const points = pendingStrokePoints;
      const capId = paintStrokePointerId;
      isPaintingStroke = false;
      paintStrokePointerId = null;
      pendingStrokePoints = [];
      lastPaintedPoint = null;
      if (capId !== null) {
        try {
          if (renderer.domElement.hasPointerCapture(capId)) {
            renderer.domElement.releasePointerCapture(capId);
          }
        } catch {
          // ignore
        }
      }
      if (commit && points.length > 0) {
        onPaintReferredStrokeRef.current?.(points);
      } else {
        updateReferredPainUniforms(referredShaderMat, activeReferredZonesRef.current);
        requestRender();
      }
      return true;
    };

    const computeSurfacePlacement = (hit: THREE.Intersection): PinSurfacePlacement => {
      const hitMesh = hit.object as THREE.Mesh;
      const layerId = resolveLayerIdFromObject(hitMesh) ?? AnatomyLayerId.MUSCLES;
      const worldNormal = new THREE.Vector3(0, 0, 1);
      if (hit.face !== null && hit.face !== undefined) {
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(hitMesh.matrixWorld);
        worldNormal.copy(hit.face.normal).applyMatrix3(normalMatrix).normalize();
      } else {
        worldNormal.subVectors(camera.position, hit.point).normalize();
      }
      const toCamera = new THREE.Vector3().subVectors(camera.position, hit.point);
      if (worldNormal.dot(toCamera) < 0) {
        worldNormal.negate();
      }
      return {
        position: [hit.point.x, hit.point.y, hit.point.z],
        normal: [worldNormal.x, worldNormal.y, worldNormal.z],
        meshName: hitMesh.name || 'UnnamedMesh',
        anchorSystem: layerId,
      };
    };

    const restoreDraggedPinMarker = (pinId: string): void => {
      const origin = pinsRef.current.find((p) => p.id === pinId);
      const marker = pinGroup.children.find((child) => child.userData.pinId === pinId);
      if (origin === undefined || origin.position === null || marker === undefined) {
        return;
      }
      const unitNormal = new THREE.Vector3(0, 0, 1);
      if (origin.normal !== null) {
        unitNormal.set(origin.normal[0], origin.normal[1], origin.normal[2]);
        if (unitNormal.lengthSq() >= 1e-6) {
          unitNormal.normalize();
        } else {
          unitNormal.set(0, 0, 1);
        }
      }
      const offset = PIN_LAYER_META[origin.layerType].normalOffset;
      marker.position.set(
        origin.position[0] + unitNormal.x * offset,
        origin.position[1] + unitNormal.y * offset,
        origin.position[2] + unitNormal.z * offset,
      );
      orientPlaneToNormal(marker, unitNormal);
      requestRender();
    };

    const finishPinDrag = (commit: boolean): boolean => {
      if (draggingPinId === null) {
        return false;
      }
      const pinId = draggingPinId;
      const moved = didDragPin;
      const placement = lastDragPinPlacement;
      const capId = draggingPinPointerId;
      draggingPinId = null;
      draggingPinPointerId = null;
      didDragPin = false;
      lastDragPinPlacement = null;
      controls.enabled = true;
      if (capId !== null) {
        try {
          if (renderer.domElement.hasPointerCapture(capId)) {
            renderer.domElement.releasePointerCapture(capId);
          }
        } catch {
          // ignore
        }
      }
      if (commit && moved && placement !== null) {
        onMovePinAtSurfaceRef.current?.(pinId, placement);
      } else if (moved) {
        restoreDraggedPinMarker(pinId);
      }
      return moved;
    };

    const handlePointerDown = (event: PointerEvent): void => {
      isPointerActive = true;
      pendingPanPivotSnap = false;
      clearHoverThrottle();
      if (event.button === 0) {
        pointerDownPos = { x: event.clientX, y: event.clientY };
        if (paintBrushActiveRef.current) {
          isPaintingStroke = true;
          paintStrokePointerId = event.pointerId;
          pendingStrokePoints = [];
          lastPaintedPoint = null;
          try {
            renderer.domElement.setPointerCapture(event.pointerId);
          } catch {
            // ignore
          }
          setPointerFromClientPos(event.clientX, event.clientY);
          const hit = findPaintSurfaceHit();
          updateBrushPreviewRing(hit);
          if (hit !== null) {
            appendPaintSample(hit.point);
          }
          renderer.domElement.style.cursor = 'crosshair';
          return;
        }
        if (
          toolModeRef.current === InteractionToolMode.INSPECT &&
          selectedPinIdRef.current !== null &&
          onMovePinAtSurfaceRef.current !== undefined
        ) {
          const nearbyPins = findPinsNearClientPos(event.clientX, event.clientY, PIN_HIT_RADIUS_PX);
          const topPin = nearbyPins[0]?.pin ?? null;
          if (
            topPin !== null &&
            topPin.id === selectedPinIdRef.current &&
            topPin.layerType === PinLayerType.TRP
          ) {
            draggingPinId = topPin.id;
            draggingPinPointerId = event.pointerId;
            didDragPin = false;
            lastDragPinPlacement = null;
            controls.enabled = false;
            try {
              renderer.domElement.setPointerCapture(event.pointerId);
            } catch {
              // ignore
            }
            renderer.domElement.style.cursor = 'grabbing';
            return;
          }
        }
      }
      const isPanGesture =
        (event.button === 0 && navigationModeRef.current === NavigationMode.PAN) ||
        (event.button === 2 && navigationModeRef.current === NavigationMode.ROTATE);
      activePanDownPos = isPanGesture ? { x: event.clientX, y: event.clientY } : null;
      renderer.domElement.style.cursor = 'grabbing';
    };

    const handlePointerMove = (event: PointerEvent): void => {
      if (isPaintingStroke) {
        if (!paintBrushActiveRef.current) {
          finishPaintStroke(true);
          updateBrushPreviewRing(null);
          return;
        }
        setPointerFromClientPos(event.clientX, event.clientY);
        const hit = findPaintSurfaceHit();
        updateBrushPreviewRing(hit);
        if (hit !== null) {
          appendPaintSample(hit.point);
        }
        return;
      }
      if (draggingPinId !== null) {
        if (
          !didDragPin &&
          pointerDownPos !== null &&
          Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) <=
            CLICK_DRAG_THRESHOLD_PX
        ) {
          return;
        }
        didDragPin = true;
        setPointerFromClientPos(event.clientX, event.clientY);
        const dragHit = findFirstMeshHit();
        if (dragHit !== null) {
          const placement = computeSurfacePlacement(dragHit);
          lastDragPinPlacement = placement;
          const marker = pinGroup.children.find(
            (child) => child.userData.pinId === draggingPinId,
          );
          if (marker !== undefined) {
            const unitNormal = new THREE.Vector3(
              placement.normal[0],
              placement.normal[1],
              placement.normal[2],
            );
            const offset = PIN_LAYER_META[PinLayerType.TRP].normalOffset;
            marker.position.set(
              placement.position[0] + unitNormal.x * offset,
              placement.position[1] + unitNormal.y * offset,
              placement.position[2] + unitNormal.z * offset,
            );
            orientPlaneToNormal(marker, unitNormal);
            requestRender();
          }
        }
        return;
      }
      if (isPointerActive || cameraTransitionRef.current !== null) {
        return;
      }
      if (paintBrushActiveRef.current) {
        setPointerFromClientPos(event.clientX, event.clientY);
        updateBrushPreviewRing(findPaintSurfaceHit());
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }
      const now = performance.now();
      const elapsed = now - lastHoverRaycastAt;
      if (elapsed >= HOVER_RAYCAST_INTERVAL_MS) {
        clearHoverThrottle();
        runHoverRaycast(event.clientX, event.clientY);
        return;
      }

      pendingHoverClientPos = { x: event.clientX, y: event.clientY };
      if (hoverThrottleTimer === null) {
        hoverThrottleTimer = window.setTimeout(() => {
          hoverThrottleTimer = null;
          const pos = pendingHoverClientPos;
          pendingHoverClientPos = null;
          if (pos !== null) {
            runHoverRaycast(pos.x, pos.y);
          }
        }, HOVER_RAYCAST_INTERVAL_MS - elapsed);
      }
    };

    const handlePointerLeave = (): void => {
      if (draggingPinId !== null || isPaintingStroke) {
        return;
      }
      isPointerActive = false;
      pointerDownPos = null;
      activePanDownPos = null;
      clearHoverThrottle();
      updateBrushPreviewRing(null);
      if (updateHighlights(null, selectedMeshRef.current)) {
        requestRender();
      }
      renderer.domElement.style.cursor = getIdleCursor();
      emitHoverIfChanged('', null);
    };

    const handlePointerCancel = (): void => {
      isPointerActive = false;
      pointerDownPos = null;
      activePanDownPos = null;
      finishPaintStroke(false);
      finishPinDrag(false);
      updateBrushPreviewRing(null);
      renderer.domElement.style.cursor = getIdleCursor();
    };

    const handlePointerUp = (event: PointerEvent): void => {
      isPointerActive = false;
      renderer.domElement.style.cursor = getIdleCursor();
      if (finishPaintStroke(true)) {
        pointerDownPos = null;
        activePanDownPos = null;
        return;
      }
      if (finishPinDrag(true)) {
        pointerDownPos = null;
        activePanDownPos = null;
        return;
      }
      const panDown = activePanDownPos;
      activePanDownPos = null;
      if (
        panDown !== null &&
        Math.hypot(event.clientX - panDown.x, event.clientY - panDown.y) > CLICK_DRAG_THRESHOLD_PX
      ) {
        snapOrbitTargetToCenterSurface();
        pendingPanPivotSnap = true;
      }
      if (event.button !== 0 || pointerDownPos === null) {
        return;
      }
      const deltaX = event.clientX - pointerDownPos.x;
      const deltaY = event.clientY - pointerDownPos.y;
      pointerDownPos = null;

      if (Math.hypot(deltaX, deltaY) > CLICK_DRAG_THRESHOLD_PX) {
        return;
      }

      setPointerFromClientPos(event.clientX, event.clientY);

      if (toolModeRef.current === InteractionToolMode.PAINT_REFERRED) {
        return;
      }

      // 點位放置模式：吸附目前可見解剖表面並計算朝向鏡頭的法向量
      if (toolModeRef.current === InteractionToolMode.PLACE_PIN) {
        const placeHit = findFirstMeshHit();
        if (placeHit !== null) {
          const hitMesh = placeHit.object as THREE.Mesh;
          const layerId = resolveLayerIdFromObject(hitMesh) ?? AnatomyLayerId.MUSCLES;
          const worldNormal = new THREE.Vector3(0, 0, 1);
          if (placeHit.face !== null && placeHit.face !== undefined) {
            const normalMatrix = new THREE.Matrix3().getNormalMatrix(hitMesh.matrixWorld);
            worldNormal.copy(placeHit.face.normal).applyMatrix3(normalMatrix).normalize();
          } else {
            worldNormal.subVectors(camera.position, placeHit.point).normalize();
          }
          // 防堵 DoubleSide 背面命中導致法向量朝內把點位埋進肌腹
          const toCamera = new THREE.Vector3().subVectors(camera.position, placeHit.point);
          if (worldNormal.dot(toCamera) < 0) {
            worldNormal.negate();
          }

          onPlacePinAtSurfaceRef.current?.({
            position: [placeHit.point.x, placeHit.point.y, placeHit.point.z],
            normal: [worldNormal.x, worldNormal.y, worldNormal.z],
            meshName: hitMesh.name || 'UnnamedMesh',
            anchorSystem: layerId,
          });
        }
        return;
      }

      // 骨度分寸尺基準點選取模式：吸附目前可見解剖表面並傳回名稱、座標與外法向量
      if (
        toolModeRef.current === InteractionToolMode.CUN_PICK_A ||
        toolModeRef.current === InteractionToolMode.CUN_PICK_B
      ) {
        const pickHit = findFirstMeshHit();
        if (pickHit !== null) {
          const hitMesh = pickHit.object as THREE.Mesh;
          const layerId = resolveLayerIdFromObject(hitMesh) ?? AnatomyLayerId.SKELETON;
          const worldNormal = new THREE.Vector3(0, 0, 1);
          if (pickHit.face !== null && pickHit.face !== undefined) {
            const normalMatrix = new THREE.Matrix3().getNormalMatrix(hitMesh.matrixWorld);
            worldNormal.copy(pickHit.face.normal).applyMatrix3(normalMatrix).normalize();
          } else {
            worldNormal.subVectors(camera.position, pickHit.point).normalize();
          }
          const toCamera = new THREE.Vector3().subVectors(camera.position, pickHit.point);
          if (worldNormal.dot(toCamera) < 0) {
            worldNormal.negate();
          }
          const meshName = hitMesh.name || 'UnnamedMesh';
          const end =
            toolModeRef.current === InteractionToolMode.CUN_PICK_A
              ? CunFromEnd.A
              : CunFromEnd.B;
          onPickCunLandmarkRef.current?.(end, {
            name: translateAnatomyName(meshName).zhName,
            meshName,
            anchorSystem: layerId,
            position: [pickHit.point.x, pickHit.point.y, pickHit.point.z],
            normal: [worldNormal.x, worldNormal.y, worldNormal.z],
          });
        }
        return;
      }

      // 檢視模式：先檢查游標附近點位，密集重疊時彈出消歧選單
      const nearbyPins = findPinsNearClientPos(event.clientX, event.clientY, PIN_HIT_RADIUS_PX);
      if (nearbyPins.length === 1) {
        onSelectRef.current({ kind: SelectionKind.PIN, pin: nearbyPins[0].pin });
        return;
      }
      if (nearbyPins.length > 1) {
        if (onPinDisambiguateRef.current !== undefined) {
          const rect = renderer.domElement.getBoundingClientRect();
          onPinDisambiguateRef.current({
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
            pinIds: nearbyPins.map((m) => m.pin.id),
          });
          return;
        }
        onSelectRef.current({ kind: SelectionKind.PIN, pin: nearbyPins[0].pin });
        return;
      }

      const firstMeshHit = findFirstMeshHit();
      if (firstMeshHit !== null) {
        const hitMesh = firstMeshHit.object as THREE.Mesh;
        const layerId = resolveLayerIdFromObject(hitMesh);
        const subLayerId =
          (hitMesh.userData.subLayerId as AnatomySubLayerId | undefined) ??
          AnatomySubLayerId.SKELETON;
        if (layerId !== null) {
          onSelectRef.current({
            kind: SelectionKind.MESH,
            meshName: hitMesh.name || 'UnnamedMesh',
            layerId,
            subLayerId,
            hitPoint: [firstMeshHit.point.x, firstMeshHit.point.y, firstMeshHit.point.z],
          });
          return;
        }
      }

      onSelectRef.current(null);
    };

    const handleDoubleClick = (event: MouseEvent): void => {
      if (toolModeRef.current !== InteractionToolMode.INSPECT) {
        return;
      }
      clearHoverThrottle();
      setPointerFromClientPos(event.clientX, event.clientY);
      const currentDist = camera.position.distanceTo(controls.target);

      const nearbyPins = findPinsNearClientPos(event.clientX, event.clientY, PIN_HIT_RADIUS_PX);
      const topPinPosition = nearbyPins[0]?.pin.position ?? null;
      if (topPinPosition !== null) {
        const targetPoint = new THREE.Vector3(
          topPinPosition[0],
          topPinPosition[1],
          topPinPosition[2],
        );
        cameraTransitionRef.current = buildFocusPose(
          targetPoint,
          Math.min(currentDist * 0.65, 0.65),
        );
        requestRender();
        return;
      }

      const firstMeshHit = findFirstMeshHit();
      if (firstMeshHit !== null) {
        const hitPoint = firstMeshHit.point.clone();
        const nextDistance = Math.min(Math.max(currentDist * 0.55, 0.36), 0.78);
        cameraTransitionRef.current = buildFocusPose(hitPoint, nextDistance);
        requestRender();
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown, true);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    renderer.domElement.addEventListener('pointercancel', handlePointerCancel);
    renderer.domElement.addEventListener('dblclick', handleDoubleClick);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) {
        return;
      }
      const nextWidth = Math.max(1, Math.floor(entry.contentRect.width));
      const nextHeight = Math.max(1, Math.floor(entry.contentRect.height));
      camera.aspect = nextWidth / nextHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(nextWidth, nextHeight);
      requestRender();
    });
    resizeObserver.observe(container);

    requestRender();

    return () => {
      isDisposedRef.current = true;
      finishPaintStroke(false);
      finishPinDrag(false);
      clearHoverThrottle();
      if (animationFrameId !== 0) {
        window.cancelAnimationFrame(animationFrameId);
        animationFrameId = 0;
      }
      requestRenderRef.current = () => {};
      resizeObserver.disconnect();
      controls.removeEventListener('start', cancelTransition);
      controls.removeEventListener('change', requestRender);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown, true);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('pointercancel', handlePointerCancel);
      renderer.domElement.removeEventListener('dblclick', handleDoubleClick);

      hoveredMeshRef.current = null;
      selectedMeshRef.current = null;
      cameraTransitionRef.current = null;

      for (const group of loadedLayersMap.values()) {
        disposeObject3D(group);
      }
      loadedLayersMap.clear();
      loadingLayersSet.clear();
      if (loinclothRef.current !== null) {
        disposeObject3D(loinclothRef.current);
        loinclothRef.current = null;
      }
      skinEnvRef.current?.dispose();
      skinEnvRef.current = null;

      clearSequencePathGroup(sequencePathGroup);
      sequencePathGroupRef.current = null;

      clearCunRulerGroup(cunRulerGroup);
      cunRulerGroupRef.current = null;
      lastCunComputedKeyRef.current = '';

      clearReferredOverlayGroup(referredOverlayGroup);
      referredOverlayGroupRef.current = null;
      referredShaderMat.dispose();
      referredShaderMatRef.current = null;

      brushPreviewGeo.dispose();
      brushPreviewMat.dispose();
      brushPreviewRingRef.current = null;

      pinGroup.clear();
      pinMarkerResources.dispose();
      pinMarkerResRef.current = null;

      controls.dispose();
      dracoLoader.dispose();
      renderer.renderLists.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.width = 0;
      renderer.domElement.height = 0;
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }

      cameraRef.current = null;
      controlsRef.current = null;
      canvasDomRef.current = null;
      modelRootRef.current = null;
      pinGroupRef.current = null;
      gltfLoaderRef.current = null;
    };
  }, []);

  // 2. 動態切換左鍵旋轉／平移模式與互動游標
  useEffect(() => {
    const controls = controlsRef.current;
    if (controls !== null) {
      controls.mouseButtons =
        toolMode === InteractionToolMode.PAINT_REFERRED
          ? {
              LEFT: paintBrushActive ? null : THREE.MOUSE.ROTATE,
              MIDDLE: THREE.MOUSE.DOLLY,
              RIGHT: THREE.MOUSE.PAN,
            }
          : navigationMode === NavigationMode.PAN
            ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
            : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    }
    if (canvasDomRef.current !== null) {
      canvasDomRef.current.style.cursor =
        toolMode !== InteractionToolMode.INSPECT
          ? 'crosshair'
          : navigationMode === NavigationMode.PAN
            ? 'move'
            : 'grab';
    }
  }, [navigationMode, toolMode, paintBrushActive]);

  useEffect(() => {
    const ring = brushPreviewRingRef.current;
    if (ring === null) {
      return;
    }
    ring.scale.setScalar(paintRadius);
    if (ring.material instanceof THREE.LineBasicMaterial) {
      ring.material.color.setHex(
        paintLevel === ReferredPainLevel.ERASE ? 0xe2e8f0 : 0xf472b6,
      );
    }
    if (!paintBrushActive) {
      ring.visible = false;
    }
    requestRenderRef.current();
  }, [paintBrushActive, paintLevel, paintRadius]);

  // 3. 依父層按需載入 5 份 .glb 並維護父群組可見性
  useEffect(() => {
    const modelRoot = modelRootRef.current;
    const gltfLoader = gltfLoaderRef.current;
    if (modelRoot === null || gltfLoader === null) {
      return;
    }

    let visibilityChanged = false;

    for (const config of ANATOMY_LAYER_CONFIGS) {
      const isParentVisible = parentLayerVisibility[config.id];
      const cachedGroup = loadedLayersRef.current.get(config.id);

      if (cachedGroup !== undefined) {
        if (cachedGroup.visible !== isParentVisible) {
          cachedGroup.visible = isParentVisible;
          visibilityChanged = true;
        }
        continue;
      }

      if (!isParentVisible || loadingLayersRef.current.has(config.id)) {
        continue;
      }

      loadingLayersRef.current.add(config.id);
      onLayerStateChangeRef.current(config.id, {
        status: LayerLoadStatus.LOADING,
        errorMessage: null,
      });

      gltfLoader.load(
        config.modelUrl,
        (gltf) => {
          loadingLayersRef.current.delete(config.id);

          if (isDisposedRef.current || modelRootRef.current === null) {
            disposeObject3D(gltf.scene);
            return;
          }

          const layerGroup = gltf.scene;
          layerGroup.name = `Layer_${config.id}`;
          layerGroup.userData.anatomyLayerId = config.id;
          prepareLoadedLayerMeshes(config.id, layerGroup, gltf.parser, colorModeRef.current);
          if (config.id === AnatomyLayerId.SKIN && skinEnvRef.current !== null) {
            attachSkinEnvMap(layerGroup, skinEnvRef.current.texture);
            const loincloth = createLoincloth(layerGroup, skinEnvRef.current.texture);
            loincloth.visible =
              muscleIsolateRef.current === null &&
              isSkinBronzeVisible(
                parentLayerVisibilityRef.current,
                subLayerVisibilityRef.current,
                subLayerOpacitiesRef.current,
              );
            modelRootRef.current.add(loincloth);
            loinclothRef.current = loincloth;
          }
          if (activeSequenceRef.current !== null && isSequenceControlledLayer(config.id)) {
            recolorLayerMeshes(
              config.id,
              layerGroup,
              colorModeRef.current,
              activeSequenceRef.current,
            );
          }
          syncSubLayerAppearance(config.id, layerGroup, {
            parentLayerVisibility: parentLayerVisibilityRef.current,
            subLayerVisibility: subLayerVisibilityRef.current,
            subLayerOpacities: subLayerOpacitiesRef.current,
            hiddenMeshSet: new Set(hiddenMeshNamesRef.current),
            activeSequence: activeSequenceRef.current,
            muscleIsolate: muscleIsolateRef.current,
            skinEnvTexture: skinEnvRef.current?.texture ?? null,
          });
          layerGroup.visible = parentLayerVisibilityRef.current[config.id];

          loadedLayersRef.current.set(config.id, layerGroup);
          modelRootRef.current.add(layerGroup);

          if (
            (config.id === AnatomyLayerId.SKIN ||
              config.id === AnatomyLayerId.MUSCLES ||
              config.id === AnatomyLayerId.SKELETON ||
              config.id === AnatomyLayerId.LIGAMENTS) &&
            referredOverlayGroupRef.current !== null &&
            referredShaderMatRef.current !== null
          ) {
            const showReferred =
              activeReferredZonesRef.current.length > 0 ||
              toolModeRef.current === InteractionToolMode.PAINT_REFERRED;
            if (showReferred) {
              rebuildReferredOverlayGroup(
                referredOverlayGroupRef.current,
                loadedLayersRef.current,
                parentLayerVisibilityRef.current,
                subLayerVisibilityRef.current,
                subLayerOpacitiesRef.current,
                referredShaderMatRef.current,
                muscleIsolateRef.current,
              );
              updateReferredPainUniforms(
                referredShaderMatRef.current,
                activeReferredZonesRef.current,
              );
            }
            referredOverlayGroupRef.current.visible = showReferred;
          }

          if (
            !sequenceAuditedRef.current &&
            loadedLayersRef.current.has(AnatomyLayerId.MUSCLES) &&
            loadedLayersRef.current.has(AnatomyLayerId.LIGAMENTS)
          ) {
            sequenceAuditedRef.current = true;
            const allNames = new Set<string>();
            for (const lid of [AnatomyLayerId.MUSCLES, AnatomyLayerId.LIGAMENTS]) {
              loadedLayersRef.current.get(lid)?.traverse((n) => {
                if (n instanceof THREE.Mesh && n.name) {
                  allNames.add(n.name);
                }
              });
            }
            const missing = auditSteccoSequenceCoverage(allNames);
            if (missing.length > 0) {
              console.warn(
                `[AnatomyViewport] Stecco 序列有 ${missing.length} 個未匹配網格名稱：`,
                missing,
              );
            } else {
              console.info('[AnatomyViewport] Stecco 6 平面序列網格契約稽核通過（0 缺漏）');
            }
          }

          if (sequencePathGroupRef.current !== null && activeSequenceRef.current !== null) {
            rebuildSequencePathGroup(
              sequencePathGroupRef.current,
              loadedLayersRef.current,
              activeSequenceRef.current,
              pinsRef.current,
              shouldSnapSequenceAnchorsToSkin(
                parentLayerVisibilityRef.current,
                subLayerVisibilityRef.current,
                subLayerOpacitiesRef.current,
                muscleIsolateRef.current,
              ),
            );
          }

          if (cunRulerRef.current.enabled) {
            syncCunRuler();
          }

          onLayerStateChangeRef.current(config.id, {
            status: LayerLoadStatus.LOADED,
            errorMessage: null,
          });
          requestRenderRef.current();
        },
        undefined,
        (error) => {
          loadingLayersRef.current.delete(config.id);
          if (isDisposedRef.current) {
            return;
          }
          const detail = error instanceof Error ? error.message : String(error);
          console.error(
            `[AnatomyViewport] 載入圖層失敗 layer=${config.id} url=${config.modelUrl}`,
            error,
          );
          onLayerStateChangeRef.current(config.id, {
            status: LayerLoadStatus.ERROR,
            errorMessage: `無法載入 ${config.modelUrl}（${detail}）`,
          });
        },
      );
    }

    if (visibilityChanged) {
      requestRenderRef.current();
    }
  }, [parentLayerVisibility, retryTokens]);

  // 4. 切換著色模式或 Stecco 序列：就地更新顏色、幽靈化與 3D 序列導引線
  useEffect(() => {
    const ctx: SubLayerAppearanceContext = {
      parentLayerVisibility: parentLayerVisibilityRef.current,
      subLayerVisibility: subLayerVisibilityRef.current,
      subLayerOpacities: subLayerOpacitiesRef.current,
      hiddenMeshSet: new Set(hiddenMeshNamesRef.current),
      activeSequence,
      muscleIsolate: muscleIsolateRef.current,
      skinEnvTexture: skinEnvRef.current?.texture ?? null,
    };
    for (const [layerId, group] of loadedLayersRef.current.entries()) {
      recolorLayerMeshes(layerId, group, colorMode, activeSequence);
      syncSubLayerAppearance(layerId, group, ctx);
    }
    if (sequencePathGroupRef.current !== null) {
      rebuildSequencePathGroup(
        sequencePathGroupRef.current,
        loadedLayersRef.current,
        activeSequence,
        pinsRef.current,
        shouldSnapSequenceAnchorsToSkin(
          parentLayerVisibilityRef.current,
          subLayerVisibilityRef.current,
          subLayerOpacitiesRef.current,
          muscleIsolateRef.current,
        ),
      );
    }
    if (hoveredMeshRef.current !== null && hoveredMeshRef.current !== selectedMeshRef.current) {
      applyMeshEmissive(hoveredMeshRef.current, HOVER_EMISSIVE_HEX, HOVER_EMISSIVE_INTENSITY);
    }
    if (selectedMeshRef.current !== null) {
      applyMeshEmissive(selectedMeshRef.current, SELECTED_EMISSIVE_HEX, SELECTED_EMISSIVE_INTENSITY);
    }
    requestRenderRef.current();
  }, [colorMode, activeSequence]);

  // 5. 同步細分圖層的可見性、透明度、單部位暫時隱藏、銅人雙眼與肌肉獨顯模式
  useEffect(() => {
    const ctx: SubLayerAppearanceContext = {
      parentLayerVisibility,
      subLayerVisibility,
      subLayerOpacities,
      hiddenMeshSet: new Set(hiddenMeshNames),
      activeSequence: activeSequenceRef.current,
      muscleIsolate,
      skinEnvTexture: skinEnvRef.current?.texture ?? null,
    };
    for (const [layerId, group] of loadedLayersRef.current.entries()) {
      syncSubLayerAppearance(layerId, group, ctx);
    }
    if (sequencePathGroupRef.current !== null && activeSequenceRef.current !== null) {
      rebuildSequencePathGroup(
        sequencePathGroupRef.current,
        loadedLayersRef.current,
        activeSequenceRef.current,
        pinsRef.current,
        shouldSnapSequenceAnchorsToSkin(
          parentLayerVisibility,
          subLayerVisibility,
          subLayerOpacities,
          muscleIsolate,
        ),
      );
    }
    requestRenderRef.current();
  }, [parentLayerVisibility, subLayerVisibility, subLayerOpacities, hiddenMeshNames, muscleIsolate]);

  useEffect(() => {
    if (loinclothRef.current === null) {
      return;
    }
    loinclothRef.current.visible =
      muscleIsolate === null &&
      isSkinBronzeVisible(parentLayerVisibility, subLayerVisibility, subLayerOpacities);
    requestRenderRef.current();
  }, [parentLayerVisibility, subLayerVisibility, subLayerOpacities, muscleIsolate]);

  // 5b. CC 點位新增／移動／刪除時，依已標註點位重建序列導引線
  useEffect(() => {
    if (sequencePathGroupRef.current !== null && activeSequenceRef.current !== null) {
      rebuildSequencePathGroup(
        sequencePathGroupRef.current,
        loadedLayersRef.current,
        activeSequenceRef.current,
        pins,
        shouldSnapSequenceAnchorsToSkin(
          parentLayerVisibilityRef.current,
          subLayerVisibilityRef.current,
          subLayerOpacitiesRef.current,
          muscleIsolateRef.current,
        ),
      );
      requestRenderRef.current();
    }
  }, [pins]);

  // 6. 同步選取部位高亮
  useEffect(() => {
    const nextSelected = findMeshByLayerAndName(
      loadedLayersRef.current,
      selectedMeshLayerId,
      selectedMeshName,
    );
    if (updateHighlights(hoveredMeshRef.current, nextSelected)) {
      requestRenderRef.current();
    }
  }, [selectedMeshLayerId, selectedMeshName]);

  // 7. 觸發相機預設視角平滑過渡
  useEffect(() => {
    if (cameraPresetRequest === null) {
      return;
    }
    cameraTransitionRef.current = getCameraPresetPose(cameraPresetRequest.id);
    requestRenderRef.current();
  }, [cameraPresetRequest]);

  // 8. 透過右側抽屜聚焦目前選中部位或標記點
  useEffect(() => {
    if (focusSelectedNonce === 0) {
      return;
    }
    const curSelectedPinId = selectedPinIdRef.current;
    if (curSelectedPinId !== null) {
      const matchedPin = pinsRef.current.find((p) => p.id === curSelectedPinId);
      if (matchedPin !== undefined && matchedPin.position !== null) {
        const targetPoint = new THREE.Vector3(
          matchedPin.position[0],
          matchedPin.position[1],
          matchedPin.position[2],
        );
        cameraTransitionRef.current = buildFocusPose(targetPoint, 0.58);
        requestRenderRef.current();
      }
      return;
    }

    const mesh =
      selectedMeshRef.current ??
      findMeshByLayerAndName(
        loadedLayersRef.current,
        selectedMeshLayerIdRef.current,
        selectedMeshNameRef.current,
      );
    if (mesh === null) {
      return;
    }

    const box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) {
      return;
    }
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    const desiredDistance = THREE.MathUtils.clamp(sphere.radius * 3.2, 0.42, 1.6);
    cameraTransitionRef.current = buildFocusPose(sphere.center, desiredDistance);
    requestRenderRef.current();
  }, [focusSelectedNonce]);

  // 9. 三體系貼面標記點同步（沿表面法向量對齊、啟用深度遮蔽與三態焦點對照）
  useEffect(() => {
    const pinGroup = pinGroupRef.current;
    const markerRes = pinMarkerResRef.current;
    if (pinGroup === null || markerRes === null) {
      return;
    }

    const isBronzeOverlay =
      muscleIsolate === null &&
      isSkinBronzeVisible(parentLayerVisibility, subLayerVisibility, subLayerOpacities);
    syncPinMarkerMaterialMode(markerRes, isBronzeOverlay);

    pinGroup.clear();

    const hasFocusContext =
      selectedPinId !== null || selectedMeshName !== null || activeSequence !== null;

    const renderOrderByType: Readonly<Record<PinLayerType, number>> = {
      [PinLayerType.TRP]: 995,
      [PinLayerType.CC]: 997,
      [PinLayerType.ACUPOINT]: 999,
    };

    const unitNormal = new THREE.Vector3();

    for (const pin of pins) {
      if (pin.status !== PinStatus.PLACED || pin.position === null) {
        continue;
      }
      if (!visiblePinTypes[pin.layerType]) {
        continue;
      }

      const isSelected = pin.id === selectedPinId;
      const isFocused = isPinFocusedByContext(pin, selectedPinId, selectedMeshName, activeSequence);

      let tier = PinVisualTier.NORMAL;
      let scaleMultiplier = 1.0;

      if (hasFocusContext && pinFocusMode !== PinFocusMode.ALL_EQUAL) {
        if (isFocused) {
          tier = PinVisualTier.FOCUSED;
          scaleMultiplier = isSelected ? PIN_SELECTED_SCALE : PIN_FOCUSED_SCALE;
        } else if (pinFocusMode === PinFocusMode.ISOLATE) {
          continue;
        } else {
          tier = PinVisualTier.DIMMED;
          scaleMultiplier = PIN_DIMMED_SCALE;
        }
      } else if (isSelected) {
        tier = PinVisualTier.FOCUSED;
        scaleMultiplier = PIN_SELECTED_SCALE;
      }

      const mat = markerRes.materials.get(getPinMaterialKey(pin.layerType, tier));
      if (mat === undefined) {
        continue;
      }

      if (pin.normal !== null) {
        unitNormal.set(pin.normal[0], pin.normal[1], pin.normal[2]);
        if (unitNormal.lengthSq() < 1e-6) {
          unitNormal.set(0, 0, 1);
        } else {
          unitNormal.normalize();
        }
      } else {
        unitNormal.set(0, 0, 1);
      }

      const meta = PIN_LAYER_META[pin.layerType];
      const px = pin.position[0] + unitNormal.x * meta.normalOffset;
      const py = pin.position[1] + unitNormal.y * meta.normalOffset;
      const pz = pin.position[2] + unitNormal.z * meta.normalOffset;

      const marker = new THREE.Mesh(markerRes.planeGeometry, mat);
      marker.position.set(px, py, pz);
      orientPlaneToNormal(marker, unitNormal);
      const size = PIN_MARKER_BASE_SIZE * scaleMultiplier * pinMarkerScale;
      marker.scale.set(size, size, 1);
      marker.renderOrder = renderOrderByType[pin.layerType] + (isSelected ? 10 : 0);
      marker.userData = { pinId: pin.id };
      pinGroup.add(marker);

      if (isSelected && pin.layerType !== PinLayerType.TRP) {
        const haloOffset = Math.max(0.0008, meta.normalOffset - 0.0003);
        const halo = new THREE.Mesh(markerRes.planeGeometry, markerRes.haloMaterial);
        halo.position.set(
          pin.position[0] + unitNormal.x * haloOffset,
          pin.position[1] + unitNormal.y * haloOffset,
          pin.position[2] + unitNormal.z * haloOffset,
        );
        orientPlaneToNormal(halo, unitNormal);
        const haloSize = size * 1.42;
        halo.scale.set(haloSize, haloSize, 1);
        halo.renderOrder = 994;
        pinGroup.add(halo);
      }
    }

    requestRenderRef.current();
  }, [
    pins,
    visiblePinTypes,
    pinFocusMode,
    pinMarkerScale,
    selectedPinId,
    selectedMeshName,
    activeSequence,
    parentLayerVisibility,
    subLayerVisibility,
    subLayerOpacities,
    muscleIsolate,
  ]);

  // 10. 同步激痛點體表輪廓轉移痛 Shader 熱圖
  useEffect(() => {
    const overlayGroup = referredOverlayGroupRef.current;
    const shaderMat = referredShaderMatRef.current;
    if (overlayGroup === null || shaderMat === null) {
      return;
    }

    const showReferred =
      activeReferredZones.length > 0 || toolMode === InteractionToolMode.PAINT_REFERRED;
    if (showReferred) {
      rebuildReferredOverlayGroup(
        overlayGroup,
        loadedLayersRef.current,
        parentLayerVisibility,
        subLayerVisibility,
        subLayerOpacities,
        shaderMat,
        muscleIsolate,
      );
      updateReferredPainUniforms(shaderMat, activeReferredZones);
    } else {
      clearReferredOverlayGroup(overlayGroup);
    }
    overlayGroup.visible = showReferred;
    requestRenderRef.current();
  }, [
    activeReferredZones,
    toolMode,
    parentLayerVisibility,
    subLayerVisibility,
    subLayerOpacities,
    hiddenMeshNames,
    activeSequence,
    muscleIsolate,
  ]);

  // 11. 同步兩點貼面骨度分寸輔助測量尺
  useEffect(() => {
    syncCunRuler();
    requestRenderRef.current();
  }, [cunRuler, parentLayerVisibility, subLayerVisibility, subLayerOpacities, hiddenMeshNames, muscleIsolate]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        cursor:
          toolMode !== InteractionToolMode.INSPECT
            ? 'crosshair'
            : navigationMode === NavigationMode.PAN
              ? 'move'
              : 'grab',
      }}
      aria-label="3D 人體解剖檢視畫布"
    />
  );
};