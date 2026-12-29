/**
 * @depends-on Blender Z-Anatomy 分系統匯出契約（public/models/anatomy/{layer}.glb）
 * @depends-on cardnotes 卡片與 anatomy_pins 資料結構契約
 */

export enum AnatomyLayerId {
  SKIN = 'skin',
  SKELETON = 'skeleton',
  MUSCLES = 'muscles',
  LIGAMENTS = 'ligaments',
  NERVES = 'nerves',
  BRAIN_SENSE = 'brain_sense',
}

export enum AnatomySubLayerId {
  SKIN = 'skin',
  FASCIA_INVESTING = 'fascia_investing',
  FASCIA_RETINACULUM = 'fascia_retinaculum',
  MUSCLE_SUPERFICIAL = 'muscle_superficial',
  MUSCLE_MIDDLE = 'muscle_middle',
  MUSCLE_DEEP = 'muscle_deep',
  BURSA_SHEATH = 'bursa_sheath',
  JOINT_LIGAMENT = 'joint_ligament',
  SKELETON = 'skeleton',
  NERVES = 'nerves',
  BRAIN_SENSE = 'brain_sense',
}

export enum ColorMode {
  ANATOMICAL = 'anatomical',
  TONIC_PHASIC = 'tonic_phasic',
}

export enum MuscleFunctionType {
  TONIC = 'tonic',
  PHASIC = 'phasic',
  UNCLASSIFIED = 'unclassified',
}

export enum PinLayerType {
  TRP = 'trp',
  CC = 'cc',
  ACUPOINT = 'acupoint',
}

export enum PinStatus {
  PENDING = 'pending',
  PLACED = 'placed',
}

export enum PinSide {
  RIGHT = 'r',
  LEFT = 'l',
  MID = 'mid',
}

export enum ReferredPainLevel {
  ESSENTIAL = 'essential',
  SPILLOVER = 'spillover',
  ERASE = 'erase',
}

export enum InteractionToolMode {
  INSPECT = 'inspect',
  PLACE_PIN = 'place_pin',
  PAINT_REFERRED = 'paint_referred',
  CUN_PICK_A = 'cun_pick_a',
  CUN_PICK_B = 'cun_pick_b',
}

export enum CunRulerProjectionMode {
  SURFACE = 'surface',
  STRAIGHT = 'straight',
}

export enum CunFromEnd {
  A = 'A',
  B = 'B',
}

export enum CunRulerUnitMode {
  CUN = 'cun',
  CM = 'cm',
  RATIO = 'ratio',
}

export enum PinFocusMode {
  DIM_OTHERS = 'dim_others',
  ISOLATE = 'isolate',
  ALL_EQUAL = 'all_equal',
}

export enum LayerLoadStatus {
  IDLE = 'idle',
  LOADING = 'loading',
  LOADED = 'loaded',
  ERROR = 'error',
}

export enum SelectionKind {
  PIN = 'pin',
  MESH = 'mesh',
}

export enum CameraPresetId {
  FRONT = 'front',
  BACK = 'back',
  LEFT = 'left',
  RIGHT = 'right',
  UPPER = 'upper',
  RESET = 'reset',
}

export enum NavigationMode {
  ROTATE = 'rotate',
  PAN = 'pan',
}

export enum SequenceSide {
  RIGHT = 'r',
  LEFT = 'l',
  BOTH = 'both',
}

export enum SequenceRegion {
  ALL = 'all',
  TRUNK = 'trunk',
  UPPER = 'upper',
  LOWER = 'lower',
}

export enum SequenceNonMemberMode {
  GHOST = 'ghost',
  HIDE = 'hide',
}

export enum AnatomySidebarTab {
  BROWSE = 'browse',
  PINS = 'pins',
}

export enum AnatomyDetailDockMode {
  DOCKED_LEFT = 'docked_left',
  FLOATING = 'floating',
}

export interface AnatomySequenceSegment {
  readonly code: string;
  readonly nameZh: string;
  readonly region: 'trunk' | 'upper' | 'lower';
  readonly meshes: readonly string[];
}

export interface AnatomySequenceDefinition {
  readonly id: string;
  readonly system: 'stecco' | 'anatomy_trains' | 'custom';
  readonly code: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly planeZh: string;
  readonly colorHex: string;
  readonly description: string;
  readonly segments: readonly AnatomySequenceSegment[];
}

export interface ActiveSequenceFilter {
  readonly sequenceId: string;
  readonly side: SequenceSide;
  readonly region: SequenceRegion;
  readonly nonMemberMode: SequenceNonMemberMode;
  readonly tintWithSequenceColor: boolean;
  readonly showPath: boolean;
}

export interface AnatomyLayerConfig {
  readonly id: AnatomyLayerId;
  readonly label: string;
  readonly modelUrl: string;
}

export interface AnatomySubLayerConfig {
  readonly id: AnatomySubLayerId;
  readonly parentLayerId: AnatomyLayerId;
  readonly label: string;
  readonly depthOrder: number;
  readonly accentColor: string;
  readonly defaultVisible: boolean;
  readonly defaultOpacity: number;
}

export interface PeelStepConfig {
  readonly level: number;
  readonly label: string;
  readonly description: string;
  readonly visibility: Readonly<
    Record<Exclude<AnatomySubLayerId, AnatomySubLayerId.FASCIA_INVESTING>, boolean>
  >;
  readonly skinOpacity?: number;
}

export interface PinLayerMeta {
  readonly type: PinLayerType;
  readonly label: string;
  readonly symbol: string;
  readonly colorHex: number;
  readonly cssColor: string;
  readonly normalOffset: number;
}

export interface LayerRuntimeState {
  readonly status: LayerLoadStatus;
  readonly errorMessage: string | null;
}

export interface ReferredPainSpot {
  readonly position: readonly [number, number, number];
  readonly radius: number;
  readonly level: ReferredPainLevel;
  readonly stroke_id?: number | null;
}

// CONTRACT: 單肌轉移痛點數上限必須與後端 max_length 一致。來源: backend/app/schemas.py::AnatomyPinUpsert；守護: 無（此契約缺少守護）
export const MAX_REFERRED_SPOTS = 256;

export interface CunMeasurementRef {
  readonly landmarkAName: string;
  readonly landmarkAPos: readonly [number, number, number];
  readonly landmarkBName: string;
  readonly landmarkBPos: readonly [number, number, number];
  readonly totalCun: number;
  readonly offsetCun: number;
  readonly fromEnd: 'A' | 'B';
  readonly unitMode?: CunRulerUnitMode;
  readonly cmPerCun?: number;
  readonly distanceCm?: number;
  readonly ratioNumerator?: number;
  readonly ratioDenominator?: number;
  readonly note: string;
}

export interface CunRulerLandmark {
  readonly name: string;
  readonly meshName: string;
  readonly anchorSystem: AnatomyLayerId;
  readonly position: readonly [number, number, number];
  readonly normal: readonly [number, number, number] | null;
}

export interface CunRulerState {
  readonly enabled: boolean;
  readonly landmarkA: CunRulerLandmark | null;
  readonly landmarkB: CunRulerLandmark | null;
  readonly unitMode: CunRulerUnitMode;
  readonly cmPerCun: number;
  readonly targetCun: number;
  readonly targetCm: number;
  readonly ratioNumerator: number;
  readonly ratioDenominator: number;
  readonly fromEnd: CunFromEnd;
  readonly projectionMode: CunRulerProjectionMode;
  readonly note: string;
}

export interface CunRulerComputed {
  readonly straightDistanceCm: number;
  readonly rulerDistanceCm: number;
  readonly cmPerCun: number;
  readonly targetDistanceCm: number;
  readonly isOutOfRange: boolean;
  readonly targetPosition: readonly [number, number, number];
  readonly targetNormal: readonly [number, number, number];
  readonly targetMeshName: string;
  readonly targetAnchorSystem: AnatomyLayerId;
}

export interface AnatomyPin {
  readonly id: string;
  readonly seedCode: string | null;
  readonly layerType: PinLayerType;
  readonly label: string;
  readonly side: PinSide;
  readonly status: PinStatus;
  readonly position: readonly [number, number, number] | null;
  readonly normal: readonly [number, number, number] | null;
  readonly anchorSystem: AnatomyLayerId;
  readonly meshName: string;
  readonly sequenceCodes: readonly string[];
  readonly referredZones: readonly ReferredPainSpot[];
  readonly cunRef: CunMeasurementRef | null;
  readonly localizationNote: string;
  readonly cardIds: readonly string[];
  readonly updatedAt: string;
}

export interface PinSurfacePlacement {
  readonly position: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly meshName: string;
  readonly anchorSystem: AnatomyLayerId;
}

export interface PinDisambiguationEvent {
  readonly x: number;
  readonly y: number;
  readonly pinIds: readonly string[];
}

// 與後端 anatomy.py／schemas.py 對齊的 snake_case 傳輸契約（單一來源，供 api.ts／driver.ts／anatomyPinStore.ts 共用）
export interface CunMeasurementRefWire {
  readonly landmark_a_name: string;
  readonly landmark_a_pos: readonly [number, number, number];
  readonly landmark_b_name: string;
  readonly landmark_b_pos: readonly [number, number, number];
  readonly total_cun: number;
  readonly offset_cun: number;
  readonly from_end: 'A' | 'B';
  readonly unit_mode?: CunRulerUnitMode;
  readonly cm_per_cun?: number | null;
  readonly distance_cm?: number | null;
  readonly ratio_numerator?: number | null;
  readonly ratio_denominator?: number | null;
  readonly note: string;
}

export interface AnatomyPinWire {
  readonly id: string;
  readonly seed_code: string | null;
  readonly layer_type: PinLayerType;
  readonly label: string;
  readonly side: PinSide;
  readonly status: PinStatus;
  readonly position: readonly [number, number, number] | null;
  readonly normal: readonly [number, number, number] | null;
  readonly anchor_system: AnatomyLayerId;
  readonly mesh_name: string;
  readonly sequence_codes: readonly string[];
  readonly referred_zones: readonly ReferredPainSpot[];
  readonly cun_ref: CunMeasurementRefWire | null;
  readonly localization_note: string;
  readonly card_ids: readonly string[];
  readonly updated_at: string;
}

export interface AnatomyPinUpsertWire {
  readonly seed_code: string | null;
  readonly layer_type: PinLayerType;
  readonly label: string;
  readonly side: PinSide;
  readonly status: PinStatus;
  readonly position: readonly [number, number, number] | null;
  readonly normal: readonly [number, number, number] | null;
  readonly anchor_system: AnatomyLayerId;
  readonly mesh_name: string;
  readonly sequence_codes: readonly string[];
  readonly referred_zones: readonly ReferredPainSpot[];
  readonly cun_ref: CunMeasurementRefWire | null;
  readonly localization_note: string;
  readonly card_ids?: readonly string[] | null;
}

export interface AnatomyPinsImportResult {
  readonly imported: number;
  readonly missing_card_bindings: number;
  readonly items: readonly AnatomyPinWire[];
}

export interface AnatomyCardSummary {
  readonly id: string;
  readonly title: string;
  readonly excerpt: string;
  readonly body?: string;
  readonly updatedAt?: string;
  readonly tags: readonly string[];
}

export interface MeshDictionaryEntry {
  readonly meshName: string;
  readonly zhName: string;
  readonly tags: readonly string[];
}

export interface HoverTarget {
  readonly kind: SelectionKind;
  readonly layerId: AnatomyLayerId | null;
  readonly subLayerId: AnatomySubLayerId | null;
  readonly label: string;
  readonly pinType: PinLayerType | null;
}

export interface CameraPresetRequest {
  readonly id: CameraPresetId;
  readonly nonce: number;
}

export type AnatomySelection =
  | {
      readonly kind: SelectionKind.PIN;
      readonly pin: AnatomyPin;
    }
  | {
      readonly kind: SelectionKind.MESH;
      readonly meshName: string;
      readonly layerId: AnatomyLayerId;
      readonly subLayerId: AnatomySubLayerId;
      readonly hitPoint: readonly [number, number, number];
    };

export const ANATOMY_LAYER_CONFIGS: readonly AnatomyLayerConfig[] = [
  { id: AnatomyLayerId.SKIN, label: '外觀表皮', modelUrl: '/models/anatomy/skin_merged.glb' },
  { id: AnatomyLayerId.SKELETON, label: '骨骼系統', modelUrl: '/models/anatomy/skeleton.glb' },
  { id: AnatomyLayerId.MUSCLES, label: '肌肉系統', modelUrl: '/models/anatomy/muscles.glb' },
  { id: AnatomyLayerId.LIGAMENTS, label: '韌帶與筋膜', modelUrl: '/models/anatomy/ligaments.glb' },
  { id: AnatomyLayerId.NERVES, label: '周邊與脊髓神經', modelUrl: '/models/anatomy/nerves.glb' },
  { id: AnatomyLayerId.BRAIN_SENSE, label: '腦部與感覺器官', modelUrl: '/models/anatomy/brain_sense.glb' },
];

export const ANATOMY_SUB_LAYER_CONFIGS: readonly AnatomySubLayerConfig[] = [
  {
    id: AnatomySubLayerId.SKIN,
    parentLayerId: AnatomyLayerId.SKIN,
    label: '外觀表皮',
    depthOrder: 1,
    accentColor: '#c4b09c',
    defaultVisible: false,
    defaultOpacity: 0.3,
  },
  {
    id: AnatomySubLayerId.FASCIA_INVESTING,
    parentLayerId: AnatomyLayerId.LIGAMENTS,
    label: '深筋膜（包覆層）',
    depthOrder: 2,
    accentColor: '#b7a9d6',
    defaultVisible: false,
    defaultOpacity: 0.55,
  },
  {
    id: AnatomySubLayerId.FASCIA_RETINACULUM,
    parentLayerId: AnatomyLayerId.LIGAMENTS,
    label: '支持帶・腱膜・肌間隔',
    depthOrder: 2,
    accentColor: '#d9b26f',
    defaultVisible: false,
    defaultOpacity: 0.85,
  },
  {
    id: AnatomySubLayerId.MUSCLE_SUPERFICIAL,
    parentLayerId: AnatomyLayerId.MUSCLES,
    label: '淺層肌肉',
    depthOrder: 3,
    accentColor: '#c84f45',
    defaultVisible: true,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.MUSCLE_MIDDLE,
    parentLayerId: AnatomyLayerId.MUSCLES,
    label: '中層肌肉',
    depthOrder: 4,
    accentColor: '#ad3f38',
    defaultVisible: true,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.MUSCLE_DEEP,
    parentLayerId: AnatomyLayerId.MUSCLES,
    label: '深層肌肉',
    depthOrder: 5,
    accentColor: '#8f302b',
    defaultVisible: true,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.BURSA_SHEATH,
    parentLayerId: AnatomyLayerId.MUSCLES,
    label: '滑囊與腱鞘',
    depthOrder: 6,
    accentColor: '#6ea6b8',
    defaultVisible: false,
    defaultOpacity: 0.9,
  },
  {
    id: AnatomySubLayerId.JOINT_LIGAMENT,
    parentLayerId: AnatomyLayerId.LIGAMENTS,
    label: '關節韌帶與軟骨',
    depthOrder: 7,
    accentColor: '#c9d4be',
    defaultVisible: false,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.SKELETON,
    parentLayerId: AnatomyLayerId.SKELETON,
    label: '骨骼系統',
    depthOrder: 8,
    accentColor: '#e2d7bd',
    defaultVisible: true,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.NERVES,
    parentLayerId: AnatomyLayerId.NERVES,
    label: '周邊與脊髓神經',
    depthOrder: 9,
    accentColor: '#f0c040',
    defaultVisible: false,
    defaultOpacity: 1.0,
  },
  {
    id: AnatomySubLayerId.BRAIN_SENSE,
    parentLayerId: AnatomyLayerId.BRAIN_SENSE,
    label: '腦部與感覺器官',
    depthOrder: 10,
    accentColor: '#d4a59a',
    defaultVisible: false,
    defaultOpacity: 1.0,
  },
];

export const PEEL_STEPS: readonly PeelStepConfig[] = [
  {
    level: 0,
    label: '完整覆蓋',
    description: '表皮透視＋支持帶與腱膜＋全層肌肉＋韌帶＋骨骼',
    skinOpacity: 0.35,
    visibility: {
      [AnatomySubLayerId.SKIN]: true,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: true,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: true,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: true,
      [AnatomySubLayerId.MUSCLE_DEEP]: true,
      [AnatomySubLayerId.BURSA_SHEATH]: true,
      [AnatomySubLayerId.JOINT_LIGAMENT]: true,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 1,
    label: '剝除表皮',
    description: '露出支持帶、腱膜與全層肌肉',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: true,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: true,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: true,
      [AnatomySubLayerId.MUSCLE_DEEP]: true,
      [AnatomySubLayerId.BURSA_SHEATH]: true,
      [AnatomySubLayerId.JOINT_LIGAMENT]: true,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 2,
    label: '剝除筋膜滑囊',
    description: '完整淺／中／深層肌肉＋骨骼（預設）',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: false,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: true,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: true,
      [AnatomySubLayerId.MUSCLE_DEEP]: true,
      [AnatomySubLayerId.BURSA_SHEATH]: false,
      [AnatomySubLayerId.JOINT_LIGAMENT]: false,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 3,
    label: '剝除淺層肌',
    description: '移開斜方肌、三角肌、臀大肌等，露出中／深層肌',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: false,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: false,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: true,
      [AnatomySubLayerId.MUSCLE_DEEP]: true,
      [AnatomySubLayerId.BURSA_SHEATH]: false,
      [AnatomySubLayerId.JOINT_LIGAMENT]: true,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 4,
    label: '剝除中層肌',
    description: '露出肩胛下肌、多裂肌、腰方肌、梨狀肌等深層肌',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: false,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: false,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: false,
      [AnatomySubLayerId.MUSCLE_DEEP]: true,
      [AnatomySubLayerId.BURSA_SHEATH]: false,
      [AnatomySubLayerId.JOINT_LIGAMENT]: true,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 5,
    label: '關節韌帶層',
    description: '移除全部肌肉，檢視關節囊、韌帶、半月板與椎間盤',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: false,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: false,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: false,
      [AnatomySubLayerId.MUSCLE_DEEP]: false,
      [AnatomySubLayerId.BURSA_SHEATH]: false,
      [AnatomySubLayerId.JOINT_LIGAMENT]: true,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
  {
    level: 6,
    label: '純骨骼層',
    description: '僅保留骨骼與軟骨標誌',
    visibility: {
      [AnatomySubLayerId.SKIN]: false,
      [AnatomySubLayerId.FASCIA_RETINACULUM]: false,
      [AnatomySubLayerId.MUSCLE_SUPERFICIAL]: false,
      [AnatomySubLayerId.MUSCLE_MIDDLE]: false,
      [AnatomySubLayerId.MUSCLE_DEEP]: false,
      [AnatomySubLayerId.BURSA_SHEATH]: false,
      [AnatomySubLayerId.JOINT_LIGAMENT]: false,
      [AnatomySubLayerId.SKELETON]: true,
      [AnatomySubLayerId.NERVES]: false,
      [AnatomySubLayerId.BRAIN_SENSE]: false,
    },
  },
];

export const PIN_LAYER_META: Readonly<Record<PinLayerType, PinLayerMeta>> = {
  [PinLayerType.TRP]: {
    type: PinLayerType.TRP,
    label: '激痛點 (TrP)',
    symbol: '×',
    colorHex: 0x111827,
    cssColor: '#111827',
    normalOffset: 0.0028,
  },
  [PinLayerType.CC]: {
    type: PinLayerType.CC,
    label: '筋膜協調中心 (CC)',
    symbol: '◆',
    colorHex: 0xf59e0b,
    cssColor: '#f59e0b',
    normalOffset: 0.0034,
  },
  [PinLayerType.ACUPOINT]: {
    type: PinLayerType.ACUPOINT,
    label: '穴道 (Acupoint)',
    symbol: '○',
    colorHex: 0x10b981,
    cssColor: '#10b981',
    normalOffset: 0.004,
  },
};

export const MUSCLE_FUNCTION_META: Readonly<
  Record<MuscleFunctionType, { readonly label: string; readonly colorHex: number; readonly cssColor: string }>
> = {
  [MuscleFunctionType.TONIC]: {
    label: '姿勢肌 (Tonic)',
    colorHex: 0xe0652b,
    cssColor: '#e0652b',
  },
  [MuscleFunctionType.PHASIC]: {
    label: '相位肌 (Phasic)',
    colorHex: 0x2b8fe0,
    cssColor: '#2b8fe0',
  },
  [MuscleFunctionType.UNCLASSIFIED]: {
    label: '未歸類肌群',
    colorHex: 0x7c7476,
    cssColor: '#7c7476',
  },
};

export enum IsolateOthersMode {
  DIM = 'dim',
  HIDE = 'hide',
}

export interface MuscleIsolateState {
  readonly targetMeshName: string;
  readonly othersMode: IsolateOthersMode;
  readonly othersOpacity: number;
  readonly keepSkeleton: boolean;
  readonly includeContralateral: boolean;
}

export const ISOLATE_DEFAULT_OPACITY = 0.12;
export const ISOLATE_MIN_OPACITY = 0.05;
export const ISOLATE_MAX_OPACITY = 0.5;

export const SKIN_FULL_SLIDER_VALUE = 0.95;
export const SKIN_BRONZE_SLIDER_VALUE = 0.975;
export const SKIN_RAYCAST_OPACITY_THRESHOLD = SKIN_FULL_SLIDER_VALUE;
export const DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD = 0.35;