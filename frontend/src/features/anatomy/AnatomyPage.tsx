/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomyCatalog.ts
 * @depends-on src/features/anatomy/anatomyPinDetails.ts
 * @depends-on src/features/anatomy/AnatomyViewport.tsx
 * @depends-on src/features/anatomy/AnatomyCardDrawer.tsx
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANATOMY_SUB_LAYER_CONFIGS,
  ActiveSequenceFilter,
  AnatomyCardSummary,
  AnatomyDetailDockMode,
  AnatomyLayerId,
  AnatomyPin,
  AnatomySelection,
  AnatomySidebarTab,
  AnatomySubLayerId,
  CameraPresetId,
  CameraPresetRequest,
  ColorMode,
  CunFromEnd,
  CunMeasurementRef,
  CunRulerComputed,
  CunRulerLandmark,
  CunRulerProjectionMode,
  CunRulerState,
  CunRulerUnitMode,
  DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD,
  HoverTarget,
  ISOLATE_DEFAULT_OPACITY,
  ISOLATE_MAX_OPACITY,
  ISOLATE_MIN_OPACITY,
  InteractionToolMode,
  IsolateOthersMode,
  LayerLoadStatus,
  LayerRuntimeState,
  MAX_REFERRED_SPOTS,
  MUSCLE_FUNCTION_META,
  MeshDictionaryEntry,
  MuscleFunctionType,
  MuscleIsolateState,
  NavigationMode,
  PEEL_STEPS,
  PIN_LAYER_META,
  PinDisambiguationEvent,
  PinFocusMode,
  PinLayerType,
  PinSide,
  PinStatus,
  PinSurfacePlacement,
  ReferredPainLevel,
  ReferredPainSpot,
  SKIN_RAYCAST_OPACITY_THRESHOLD,
  SelectionKind,
  SequenceNonMemberMode,
  SequenceRegion,
  SequenceSide,
} from './anatomyTypes';
import {
  getContralateralMeshName,
  resolveMuscleFunction,
  splitSideSuffix,
  translateAnatomyName,
} from './anatomyCatalog';
import { isSkinBronzeVisible } from './anatomySkinAppearance';
import {
  STECCO_SEQUENCES,
  findSequencesForMesh,
  getSequenceById,
} from './anatomySequences';
import { api } from '../../api';
import { getPreferredDriverType } from '../../lib/storage';
import {
  ANATOMY_SEED_PINS,
  clearLegacyLocalStoragePins,
  createCustomPin,
  createMirroredPin,
  fromAnatomyPinWire,
  getMuscleReferredZones,
  getNextMuscleTrPLabel,
  loadLegacyLocalStoragePins,
  localPinRepository,
  mergeWithSeedPins,
  toAnatomyPinUpsertWire,
  toAnatomyPinWire,
} from './anatomyPinStore';
import {
  CM_DISTANCE_PRESETS,
  CUN_DISTANCE_PRESETS,
  DEFAULT_CM_PER_CUN,
  RATIO_PRESETS,
  createInitialCunRulerState,
  formatCunRefSummary,
} from './anatomyCunRuler';
import { buildAnatomyMeshCardQuery, buildPinCardQuery } from './anatomyPinDetails';
import { AnatomyViewport } from './AnatomyViewport';
import { AnatomyCardDrawer } from './AnatomyCardDrawer';

function isMuscleBellySubLayer(subLayerId: AnatomySubLayerId): boolean {
  return (
    subLayerId === AnatomySubLayerId.MUSCLE_SUPERFICIAL ||
    subLayerId === AnatomySubLayerId.MUSCLE_MIDDLE ||
    subLayerId === AnatomySubLayerId.MUSCLE_DEEP
  );
}

export interface AnatomyPageProps {
  readonly pins?: readonly AnatomyPin[];
  readonly meshDictionary?: Readonly<Record<string, MeshDictionaryEntry>>;
  readonly resolveCardsByIds?: (cardIds: readonly string[]) => readonly AnatomyCardSummary[];
  readonly resolveCardsByMeshName?: (
    meshName: string,
    entry: MeshDictionaryEntry | null,
  ) => readonly AnatomyCardSummary[];
  readonly onBackToBoard?: () => void;
  readonly onOpenCard?: (cardId: string) => void;
  readonly editorOpen?: boolean;
  readonly cardSyncTick?: number;
}

const EMPTY_DICTIONARY: Readonly<Record<string, MeshDictionaryEntry>> = {};
const EMPTY_CARDS: readonly AnatomyCardSummary[] = [];
const EMPTY_REFERRED_ZONES: readonly ReferredPainSpot[] = [];
const SIDEBAR_WIDTH_KEY = 'cardboard:anatomy-sidebar-width-v1';
const MIN_SIDEBAR_W = 280;
const MAX_SIDEBAR_W = 520;
const DEFAULT_SIDEBAR_W = 328;
const PIN_SCALE_KEY = 'cardboard:anatomy-pin-marker-scale-v1';
const MIN_PIN_SCALE = 0.3;
const MAX_PIN_SCALE = 1.5;
const DEFAULT_PIN_SCALE = 0.6;

function loadInitialPinScale(): number {
  try {
    const saved = Number(window.localStorage.getItem(PIN_SCALE_KEY));
    if (Number.isFinite(saved) && saved >= MIN_PIN_SCALE && saved <= MAX_PIN_SCALE) {
      return saved;
    }
  } catch {
    return DEFAULT_PIN_SCALE;
  }
  return DEFAULT_PIN_SCALE;
}

function loadInitialSidebarWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= MIN_SIDEBAR_W && saved <= MAX_SIDEBAR_W) {
      return saved;
    }
  } catch {
    return DEFAULT_SIDEBAR_W;
  }
  return DEFAULT_SIDEBAR_W;
}

function ArrowLeftIcon() {
  return (
    <svg
      className="ui-icon"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg
      className="ui-icon"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

function PanelOpenIcon() {
  return (
    <svg
      className="ui-icon"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="9" y1="3" x2="9" y2="21" />
      <polyline points="13 9 16 12 13 15" />
    </svg>
  );
}

function LayersTabIcon() {
  return (
    <svg
      className="ui-icon"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </svg>
  );
}

function PinTabIcon() {
  return (
    <svg
      className="ui-icon"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="10" r="3" />
      <path d="M12 2a8 8 0 0 0-8 8c0 5.4 8 12 8 12s8-6.6 8-12a8 8 0 0 0-8-8z" />
    </svg>
  );
}

const CAMERA_BUTTONS: readonly { readonly id: CameraPresetId; readonly label: string }[] = [
  { id: CameraPresetId.FRONT, label: '前' },
  { id: CameraPresetId.BACK, label: '後' },
  { id: CameraPresetId.LEFT, label: '左' },
  { id: CameraPresetId.RIGHT, label: '右' },
  { id: CameraPresetId.UPPER, label: '上半身' },
  { id: CameraPresetId.RESET, label: '重置' },
];

const DEFAULT_PEEL_LEVEL = 2;

const MUSCLE_SUB_LAYER_IDS: readonly AnatomySubLayerId[] = [
  AnatomySubLayerId.MUSCLE_SUPERFICIAL,
  AnatomySubLayerId.MUSCLE_MIDDLE,
  AnatomySubLayerId.MUSCLE_DEEP,
];

function createInitialSubLayerVisibility(): Record<AnatomySubLayerId, boolean> {
  const result = {} as Record<AnatomySubLayerId, boolean>;
  for (const cfg of ANATOMY_SUB_LAYER_CONFIGS) {
    result[cfg.id] = cfg.defaultVisible;
  }
  return result;
}

function createInitialSubLayerOpacities(): Record<AnatomySubLayerId, number> {
  const result = {} as Record<AnatomySubLayerId, number>;
  for (const cfg of ANATOMY_SUB_LAYER_CONFIGS) {
    result[cfg.id] = cfg.defaultOpacity;
  }
  return result;
}

function createInitialLayerStates(): Record<AnatomyLayerId, LayerRuntimeState> {
  const idle: LayerRuntimeState = { status: LayerLoadStatus.IDLE, errorMessage: null };
  return {
    [AnatomyLayerId.SKIN]: idle,
    [AnatomyLayerId.SKELETON]: idle,
    [AnatomyLayerId.MUSCLES]: idle,
    [AnatomyLayerId.LIGAMENTS]: idle,
    [AnatomyLayerId.NERVES]: idle,
    [AnatomyLayerId.BRAIN_SENSE]: idle,
  };
}

function createInitialRetryTokens(): Record<AnatomyLayerId, number> {
  return {
    [AnatomyLayerId.SKIN]: 0,
    [AnatomyLayerId.SKELETON]: 0,
    [AnatomyLayerId.MUSCLES]: 0,
    [AnatomyLayerId.LIGAMENTS]: 0,
    [AnatomyLayerId.NERVES]: 0,
    [AnatomyLayerId.BRAIN_SENSE]: 0,
  };
}

function createInitialPinVisibility(): Record<PinLayerType, boolean> {
  return {
    [PinLayerType.TRP]: true,
    [PinLayerType.CC]: true,
    [PinLayerType.ACUPOINT]: true,
  };
}

export const AnatomyPage: React.FC<AnatomyPageProps> = ({
  pins: externalPins,
  meshDictionary = EMPTY_DICTIONARY,
  resolveCardsByIds,
  resolveCardsByMeshName,
  onBackToBoard,
  onOpenCard,
  editorOpen = false,
  cardSyncTick = 0,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadInitialSidebarWidth);
  const [sidebarTab, setSidebarTab] = useState<AnatomySidebarTab>(AnatomySidebarTab.BROWSE);
  const [detailDockMode, setDetailDockMode] = useState<AnatomyDetailDockMode>(
    AnatomyDetailDockMode.DOCKED_LEFT,
  );
  const [pinListCollapsed, setPinListCollapsed] = useState<boolean>(false);

  const startResizeSidebar = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const maxW = Math.min(MAX_SIDEBAR_W, Math.max(MIN_SIDEBAR_W, window.innerWidth - 340));
      const next = Math.min(maxW, Math.max(MIN_SIDEBAR_W, Math.round(ev.clientX)));
      setSidebarWidth(next);
      try {
        window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
      } catch {
        return;
      }
    };
    const onUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const useSqlitePins = externalPins === undefined && getPreferredDriverType() === 'http';
  const [storedPins, setStoredPins] = useState<readonly AnatomyPin[]>(() => {
    if (externalPins !== undefined) {
      return externalPins;
    }
    return useSqlitePins ? [...ANATOMY_SEED_PINS] : localPinRepository.loadPins();
  });
  const pins = externalPins ?? storedPins;
  const [pinsSyncError, setPinsSyncError] = useState<string | null>(null);
  const [legacyLocalPins, setLegacyLocalPins] = useState<readonly AnatomyPin[]>(() =>
    useSqlitePins ? loadLegacyLocalStoragePins() : [],
  );

  // 電腦端啟動時從後端 SQLite 載入點位並合併待標註種子
  useEffect(() => {
    if (!useSqlitePins) {
      return;
    }
    let cancelled = false;
    setPinsSyncError(null);
    api
      .listAnatomyPins()
      .then((res) => {
        if (cancelled) {
          return;
        }
        const loaded = res.items.map(fromAnatomyPinWire);
        setStoredPins(mergeWithSeedPins(loaded));
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setPinsSyncError(`無法從 SQLite 讀取標記點：${msg}`);
      });
    return () => {
      cancelled = true;
    };
  }, [useSqlitePins]);

  const updateLocalPins = useCallback(
    (updater: (prev: readonly AnatomyPin[]) => readonly AnatomyPin[]) => {
      setStoredPins((prev) => {
        const next = updater(prev);
        if (externalPins === undefined && !useSqlitePins) {
          localPinRepository.savePins(next);
        }
        return next;
      });
    },
    [externalPins, useSqlitePins],
  );

  const persistPin = useCallback(
    async (pin: AnatomyPin): Promise<AnatomyPin> => {
      if (!useSqlitePins) {
        updateLocalPins((prev) => {
          const exists = prev.some((p) => p.id === pin.id);
          return exists ? prev.map((p) => (p.id === pin.id ? pin : p)) : [...prev, pin];
        });
        return pin;
      }
      setPinsSyncError(null);
      const savedWire = await api.upsertAnatomyPin(pin.id, toAnatomyPinUpsertWire(pin, true));
      const saved = fromAnatomyPinWire(savedWire);
      setStoredPins((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [...prev, saved];
      });
      return saved;
    },
    [useSqlitePins, updateLocalPins],
  );

  const persistPinsBatch = useCallback(
    async (batch: readonly AnatomyPin[]): Promise<void> => {
      if (batch.length === 0) {
        return;
      }
      if (batch.length === 1) {
        await persistPin(batch[0]);
        return;
      }
      if (!useSqlitePins) {
        const byId = new Map(batch.map((p) => [p.id, p]));
        updateLocalPins((prev) => {
          const seen = new Set<string>();
          const next = prev.map((p) => {
            const replacement = byId.get(p.id);
            if (replacement !== undefined) {
              seen.add(p.id);
              return replacement;
            }
            return p;
          });
          for (const p of batch) {
            if (!seen.has(p.id)) {
              next.push(p);
            }
          }
          return next;
        });
        return;
      }
      // CONTRACT: importAnatomyPins 在單一 SQLite 寫交易內批次 upsert 所有點位，失敗整批回滾不會留下同肌不同步。來源: backend/app/anatomy.py::import_anatomy_pins；守護: 無（此契約缺少守護）
      setPinsSyncError(null);
      const res = await api.importAnatomyPins(batch.map(toAnatomyPinWire));
      const mergedFromDb = mergeWithSeedPins(res.items.map(fromAnatomyPinWire));
      setStoredPins((prev) => {
        const byId = new Map<string, AnatomyPin>();
        for (const p of mergedFromDb) {
          byId.set(p.id, p);
        }
        for (const p of prev) {
          if (!byId.has(p.id) && p.status === PinStatus.PENDING && p.seedCode === null) {
            byId.set(p.id, p);
          }
        }
        return Array.from(byId.values());
      });
    },
    [persistPin, useSqlitePins, updateLocalPins],
  );
  const [subLayerVisibility, setSubLayerVisibility] = useState<
    Record<AnatomySubLayerId, boolean>
  >(createInitialSubLayerVisibility);
  const [subLayerOpacities, setSubLayerOpacities] = useState<Record<AnatomySubLayerId, number>>(
    createInitialSubLayerOpacities,
  );
  const [peelLevel, setPeelLevel] = useState<number | null>(DEFAULT_PEEL_LEVEL);
  const [colorMode, setColorMode] = useState<ColorMode>(ColorMode.ANATOMICAL);
  const [activeSequenceId, setActiveSequenceId] = useState<string | null>(null);
  const [muscleIsolate, setMuscleIsolate] = useState<MuscleIsolateState | null>(null);
  const [sequenceSide, setSequenceSide] = useState<SequenceSide>(SequenceSide.RIGHT);
  const [sequenceRegion, setSequenceRegion] = useState<SequenceRegion>(SequenceRegion.ALL);
  const [sequenceNonMemberMode, setSequenceNonMemberMode] = useState<SequenceNonMemberMode>(
    SequenceNonMemberMode.GHOST,
  );
  const [sequenceTintColor, setSequenceTintColor] = useState<boolean>(true);
  const [showSequencePath, setShowSequencePath] = useState<boolean>(true);
  const [layerStates, setLayerStates] = useState<Record<AnatomyLayerId, LayerRuntimeState>>(
    createInitialLayerStates,
  );
  const [retryTokens, setRetryTokens] = useState<Record<AnatomyLayerId, number>>(
    createInitialRetryTokens,
  );
  const [visiblePinTypes, setVisiblePinTypes] = useState<Record<PinLayerType, boolean>>(
    createInitialPinVisibility,
  );
  const [hiddenMeshNames, setHiddenMeshNames] = useState<readonly string[]>([]);
  const [selection, setSelection] = useState<AnatomySelection | null>(null);
  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);
  const [navigationMode, setNavigationMode] = useState<NavigationMode>(NavigationMode.ROTATE);
  const [spacePanActive, setSpacePanActive] = useState<boolean>(false);
  const effectiveNavigationMode = spacePanActive ? NavigationMode.PAN : navigationMode;
  const [cameraPresetRequest, setCameraPresetRequest] = useState<CameraPresetRequest | null>(null);
  const [focusSelectedNonce, setFocusSelectedNonce] = useState<number>(0);

  const [toolMode, setToolMode] = useState<InteractionToolMode>(InteractionToolMode.INSPECT);
  const isPaintBrushActive = toolMode === InteractionToolMode.PAINT_REFERRED && !spacePanActive;
  const [placingPinId, setPlacingPinId] = useState<string | null>(null);
  const [pinFocusMode, setPinFocusMode] = useState<PinFocusMode>(PinFocusMode.DIM_OTHERS);
  const [pinFilterType, setPinFilterType] = useState<'all' | PinLayerType>('all');
  const [pinFilterStatus, setPinFilterStatus] = useState<PinStatus>(PinStatus.PENDING);
  const [pinSearchQuery, setPinSearchQuery] = useState<string>('');
  const [showCustomPinForm, setShowCustomPinForm] = useState<boolean>(false);
  const [customPinType, setCustomPinType] = useState<PinLayerType>(PinLayerType.TRP);
  const [customPinSide, setCustomPinSide] = useState<PinSide>(PinSide.RIGHT);
  const [customPinLabel, setCustomPinLabel] = useState<string>('');
  const [customPinNote, setCustomPinNote] = useState<string>('');
  const [paintLevel, setPaintLevel] = useState<ReferredPainLevel>(ReferredPainLevel.ESSENTIAL);
  const [paintRadius, setPaintRadius] = useState<number>(0.035);
  const [pinMarkerScale, setPinMarkerScale] = useState<number>(loadInitialPinScale);

  const handleChangePinMarkerScale = useCallback((next: number) => {
    setPinMarkerScale(next);
    try {
      window.localStorage.setItem(PIN_SCALE_KEY, String(next));
    } catch {
      return;
    }
  }, []);
  const [disambiguationMenu, setDisambiguationMenu] = useState<PinDisambiguationEvent | null>(null);
  const [pinNotice, setPinNotice] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [cunRuler, setCunRuler] = useState<CunRulerState>(createInitialCunRulerState);
  const [cunRulerComputed, setCunRulerComputed] = useState<CunRulerComputed | null>(null);
  const [cunTargetPinId, setCunTargetPinId] = useState<string>('');

  const [fetchedRelatedCards, setFetchedRelatedCards] = useState<readonly AnatomyCardSummary[]>(
    EMPTY_CARDS,
  );
  const [suggestedPinCards, setSuggestedPinCards] = useState<readonly AnatomyCardSummary[]>(
    EMPTY_CARDS,
  );
  const [cardsLoading, setCardsLoading] = useState<boolean>(false);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [cardSearchQuery, setCardSearchQuery] = useState<string>('');
  const [cardSearchResults, setCardSearchResults] = useState<readonly AnatomyCardSummary[]>(
    EMPTY_CARDS,
  );
  const [cardSearching, setCardSearching] = useState<boolean>(false);

  // 由 10 個細分圖層自動推導 6 份 .glb 是否需要載入與顯示
  const parentLayerVisibility = useMemo<Record<AnatomyLayerId, boolean>>(() => {
    const result: Record<AnatomyLayerId, boolean> = {
      [AnatomyLayerId.SKIN]: false,
      [AnatomyLayerId.SKELETON]: false,
      [AnatomyLayerId.MUSCLES]: false,
      [AnatomyLayerId.LIGAMENTS]: false,
      [AnatomyLayerId.NERVES]: false,
      [AnatomyLayerId.BRAIN_SENSE]: false,
    };
    for (const cfg of ANATOMY_SUB_LAYER_CONFIGS) {
      if (subLayerVisibility[cfg.id]) {
        result[cfg.parentLayerId] = true;
      }
    }
    return result;
  }, [subLayerVisibility]);

  const handleApplyPeelLevel = useCallback((nextLevel: number) => {
    const step = PEEL_STEPS.find((s) => s.level === nextLevel);
    if (step === undefined) {
      return;
    }
    setPeelLevel(nextLevel);
    setSubLayerVisibility((prev) => ({
      ...step.visibility,
      [AnatomySubLayerId.FASCIA_INVESTING]: false,
      // 神經與腦部感覺層為獨立可選層，剝層滑桿保留使用者原本的勾選狀態
      [AnatomySubLayerId.NERVES]: prev[AnatomySubLayerId.NERVES],
      [AnatomySubLayerId.BRAIN_SENSE]: prev[AnatomySubLayerId.BRAIN_SENSE],
    }));
    if (step.skinOpacity !== undefined) {
      const nextSkinOpacity = step.skinOpacity;
      setSubLayerOpacities((prev) => ({
        ...prev,
        [AnatomySubLayerId.SKIN]: nextSkinOpacity,
      }));
    }
  }, []);

  const activeSequence = useMemo<ActiveSequenceFilter | null>(() => {
    if (activeSequenceId === null) {
      return null;
    }
    return {
      sequenceId: activeSequenceId,
      side: sequenceSide,
      region: sequenceRegion,
      nonMemberMode: sequenceNonMemberMode,
      tintWithSequenceColor: sequenceTintColor,
      showPath: showSequencePath,
    };
  }, [
    activeSequenceId,
    sequenceSide,
    sequenceRegion,
    sequenceNonMemberMode,
    sequenceTintColor,
    showSequencePath,
  ]);

  const activeSequenceDef = useMemo(
    () => getSequenceById(activeSequenceId),
    [activeSequenceId],
  );

  // 從最新 pins 同步選中點位，避免編輯轉移痛或重定位後抽屜顯示舊資料
  const resolvedSelection = useMemo<AnatomySelection | null>(() => {
    if (selection === null || selection.kind !== SelectionKind.PIN) {
      return selection;
    }
    const latest = pins.find((p) => p.id === selection.pin.id);
    return latest !== undefined ? { kind: SelectionKind.PIN, pin: latest } : null;
  }, [selection, pins]);

  const selectedMuscleMeshName = useMemo<string>(() => {
    if (resolvedSelection === null) {
      return '';
    }
    if (resolvedSelection.kind === SelectionKind.MESH) {
      return resolvedSelection.meshName;
    }
    return resolvedSelection.pin.layerType === PinLayerType.TRP
      ? resolvedSelection.pin.meshName
      : '';
  }, [resolvedSelection]);

  const selectedMuscleTrPs = useMemo<readonly AnatomyPin[]>(() => {
    if (selectedMuscleMeshName.length === 0) {
      return [];
    }
    return pins.filter(
      (p) => p.layerType === PinLayerType.TRP && p.meshName === selectedMuscleMeshName,
    );
  }, [pins, selectedMuscleMeshName]);

  const activeReferredZones = useMemo<readonly ReferredPainSpot[]>(() => {
    if (resolvedSelection === null) {
      return EMPTY_REFERRED_ZONES;
    }
    if (selectedMuscleMeshName.length > 0) {
      const muscleZones = getMuscleReferredZones(pins, selectedMuscleMeshName);
      if (muscleZones.length > 0) {
        return muscleZones;
      }
    }
    if (
      resolvedSelection.kind === SelectionKind.PIN &&
      resolvedSelection.pin.layerType === PinLayerType.TRP
    ) {
      return resolvedSelection.pin.referredZones;
    }
    return EMPTY_REFERRED_ZONES;
  }, [resolvedSelection, selectedMuscleMeshName, pins]);

  // 銅人開啟時需自動載入 brain_sense.glb 以顯示金屬雙眼（其餘感官器官仍維持隱藏）
  const skinBronzeActive =
    muscleIsolate === null &&
    isSkinBronzeVisible(parentLayerVisibility, subLayerVisibility, subLayerOpacities);

  // 導引線與貼面骨度尺需要體表網格作為表面射線目標；皮膚是否「顯示」仍由子圖層可見度決定
  const needsSkinForSequencePath =
    activeSequenceId !== null && showSequencePath && muscleIsolate === null;
  const needsSkinForCunRuler =
    cunRuler.enabled &&
    cunRuler.projectionMode === CunRulerProjectionMode.SURFACE &&
    muscleIsolate === null;

  // 啟用序列、銅人金屬雙眼、肌肉獨顯或貼面骨度尺時自動確保所需 .glb 已載入
  const effectiveParentLayerVisibility = useMemo<Record<AnatomyLayerId, boolean>>(() => {
    const forceMuscles = activeSequenceId !== null || muscleIsolate !== null;
    const forceLigaments = activeSequenceId !== null;
    const forceSkeleton =
      activeSequenceId !== null || (muscleIsolate !== null && muscleIsolate.keepSkeleton);
    const forceSkin = needsSkinForSequencePath || needsSkinForCunRuler;
    const hideSkin = muscleIsolate !== null;
    const forceBrainSense = skinBronzeActive;

    if (
      !forceMuscles &&
      !forceLigaments &&
      !forceSkeleton &&
      !forceSkin &&
      !hideSkin &&
      !forceBrainSense
    ) {
      return parentLayerVisibility;
    }
    return {
      ...parentLayerVisibility,
      ...(forceMuscles ? { [AnatomyLayerId.MUSCLES]: true } : {}),
      ...(forceLigaments ? { [AnatomyLayerId.LIGAMENTS]: true } : {}),
      ...(forceSkeleton ? { [AnatomyLayerId.SKELETON]: true } : {}),
      ...(forceSkin ? { [AnatomyLayerId.SKIN]: true } : {}),
      ...(hideSkin ? { [AnatomyLayerId.SKIN]: false } : {}),
      ...(forceBrainSense ? { [AnatomyLayerId.BRAIN_SENSE]: true } : {}),
    };
  }, [
    parentLayerVisibility,
    activeSequenceId,
    muscleIsolate,
    needsSkinForSequencePath,
    needsSkinForCunRuler,
    skinBronzeActive,
  ]);

  const handleSelectSequence = useCallback((seqId: string) => {
    setActiveSequenceId((cur) => {
      const next = cur === seqId ? null : seqId;
      if (next !== null) {
        setMuscleIsolate(null);
      }
      return next;
    });
  }, []);

  const handleActivateSequenceFromDrawer = useCallback((seqId: string) => {
    setMuscleIsolate(null);
    setActiveSequenceId(seqId);
  }, []);

  const handleToggleIsolateMesh = useCallback(
    (meshName: string) => {
      if (muscleIsolate !== null && muscleIsolate.targetMeshName === meshName) {
        setMuscleIsolate(null);
        return;
      }
      setActiveSequenceId(null);
      setMuscleIsolate((cur) =>
        cur !== null
          ? { ...cur, targetMeshName: meshName }
          : {
              targetMeshName: meshName,
              othersMode: IsolateOthersMode.DIM,
              othersOpacity: ISOLATE_DEFAULT_OPACITY,
              keepSkeleton: true,
              includeContralateral: false,
            },
      );
    },
    [muscleIsolate],
  );

  const handleToggleSubLayer = useCallback((subLayerId: AnatomySubLayerId) => {
    setPeelLevel(null);
    setSubLayerVisibility((prev) => ({ ...prev, [subLayerId]: !prev[subLayerId] }));
  }, []);

  const handleToggleMuscleGroup = useCallback(() => {
    setPeelLevel(null);
    setSubLayerVisibility((prev) => {
      const nextVisible = !MUSCLE_SUB_LAYER_IDS.every((id) => prev[id]);
      const next = { ...prev };
      for (const id of MUSCLE_SUB_LAYER_IDS) {
        next[id] = nextVisible;
      }
      return next;
    });
  }, []);

  const isMuscleGroupAllVisible = MUSCLE_SUB_LAYER_IDS.every((id) => subLayerVisibility[id]);
  const isMuscleGroupSomeVisible = MUSCLE_SUB_LAYER_IDS.some((id) => subLayerVisibility[id]);

  const handleChangeSubOpacity = useCallback((subLayerId: AnatomySubLayerId, value: number) => {
    setSubLayerOpacities((prev) => ({ ...prev, [subLayerId]: value }));
  }, []);

  const handleRetryLayer = useCallback((layerId: AnatomyLayerId) => {
    setRetryTokens((prev) => ({ ...prev, [layerId]: prev[layerId] + 1 }));
  }, []);

  const handleLayerStateChange = useCallback(
    (layerId: AnatomyLayerId, nextState: LayerRuntimeState) => {
      setLayerStates((prev) => ({ ...prev, [layerId]: nextState }));
    },
    [],
  );

  const handleTogglePinType = useCallback((pinType: PinLayerType) => {
    setVisiblePinTypes((prev) => ({ ...prev, [pinType]: !prev[pinType] }));
  }, []);

  const handleHideMesh = useCallback((meshName: string) => {
    setHiddenMeshNames((prev) => (prev.includes(meshName) ? prev : [...prev, meshName]));
    setSelection((cur) =>
      cur !== null && cur.kind === SelectionKind.MESH && cur.meshName === meshName ? null : cur,
    );
  }, []);

  const handleRestoreAllMeshes = useCallback(() => {
    setHiddenMeshNames([]);
  }, []);

  const handleRequestCamera = useCallback((id: CameraPresetId) => {
    setCameraPresetRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const handleFocusSelection = useCallback(() => {
    setFocusSelectedNonce((n) => n + 1);
  }, []);

  const handleCancelToolMode = useCallback(() => {
    setToolMode(InteractionToolMode.INSPECT);
    setPlacingPinId(null);
    setDisambiguationMenu(null);
  }, []);

  useEffect(() => {
    // CONTRACT: 中央卡片編輯器開啟時由 App.tsx 處理 Escape 關閉編輯器，此處暫停監聽以免同時取消 3D 工具模式。來源: App.tsx::App；守護: 無（此契約缺少守護）
    if (editorOpen) {
      setSpacePanActive(false);
      return;
    }
    let isHoldingSpace = false;
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) {
        return false;
      }
      if (target.isContentEditable) {
        return true;
      }
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };
    const releaseSpacePan = (): void => {
      if (isHoldingSpace) {
        isHoldingSpace = false;
        setSpacePanActive(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (isEditableTarget(event.target)) {
          return;
        }
        if (
          toolMode !== InteractionToolMode.INSPECT ||
          placingPinId !== null ||
          disambiguationMenu !== null
        ) {
          handleCancelToolMode();
          return;
        }
        if (muscleIsolate !== null) {
          setMuscleIsolate(null);
        }
        return;
      }
      if (
        event.code === 'Space' &&
        !event.isComposing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        if (!isHoldingSpace) {
          isHoldingSpace = true;
          setSpacePanActive(true);
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space' && isHoldingSpace) {
        event.preventDefault();
        releaseSpacePan();
      }
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        releaseSpacePan();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpacePan);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpacePan);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      setSpacePanActive(false);
    };
  }, [editorOpen, handleCancelToolMode, toolMode, placingPinId, disambiguationMenu, muscleIsolate]);

  const handleSelectFromViewport = useCallback(
    (next: AnatomySelection | null) => {
      setDisambiguationMenu(null);
      setSelection(next);
      if (
        next !== null &&
        next.kind === SelectionKind.MESH &&
        next.layerId === AnatomyLayerId.MUSCLES &&
        isMuscleBellySubLayer(next.subLayerId)
      ) {
        setMuscleIsolate((cur) =>
          cur !== null && cur.targetMeshName !== next.meshName
            ? { ...cur, targetMeshName: next.meshName }
            : cur,
        );
      }
      if (next === null || next.kind !== SelectionKind.PIN) {
        setToolMode((cur) =>
          cur === InteractionToolMode.PAINT_REFERRED ? InteractionToolMode.INSPECT : cur,
        );
      }
      if (next !== null && detailDockMode === AnatomyDetailDockMode.DOCKED_LEFT) {
        if (sidebarTab === AnatomySidebarTab.BROWSE) {
          setDetailDockMode(AnatomyDetailDockMode.FLOATING);
        } else {
          setSidebarOpen(true);
        }
      }
      if (
        next !== null &&
        next.kind === SelectionKind.PIN &&
        (next.pin.layerType === PinLayerType.ACUPOINT ||
          next.pin.layerType === PinLayerType.CC)
      ) {
        setCunTargetPinId(next.pin.id);
      }
    },
    [detailDockMode, sidebarTab],
  );

  const handleSelectChecklistPin = useCallback((pin: AnatomyPin) => {
    setDisambiguationMenu(null);
    setPlacingPinId(null);
    setToolMode((cur) =>
      cur === InteractionToolMode.PLACE_PIN || cur === InteractionToolMode.PAINT_REFERRED
        ? InteractionToolMode.INSPECT
        : cur,
    );
    setSelection({ kind: SelectionKind.PIN, pin });
    if (pin.layerType === PinLayerType.ACUPOINT || pin.layerType === PinLayerType.CC) {
      setCunTargetPinId(pin.id);
    }
    if (pin.status === PinStatus.PLACED) {
      setFocusSelectedNonce((n) => n + 1);
    }
  }, []);

  const handleCloseDetail = useCallback(() => {
    setSelection(null);
    setPlacingPinId(null);
    setToolMode((cur) =>
      cur === InteractionToolMode.PAINT_REFERRED || cur === InteractionToolMode.PLACE_PIN
        ? InteractionToolMode.INSPECT
        : cur,
    );
  }, []);

  const handleToggleCunRuler = useCallback(() => {
    setCunRuler((prev) => {
      const nextEnabled = !prev.enabled;
      if (!nextEnabled) {
        setToolMode((cur) =>
          cur === InteractionToolMode.CUN_PICK_A || cur === InteractionToolMode.CUN_PICK_B
            ? InteractionToolMode.INSPECT
            : cur,
        );
      }
      return { ...prev, enabled: nextEnabled };
    });
  }, []);

  const handleStartPickCunEnd = useCallback((end: CunFromEnd) => {
    setDisambiguationMenu(null);
    setPlacingPinId(null);
    setCunRuler((prev) => ({ ...prev, enabled: true }));
    setToolMode(
      end === CunFromEnd.A ? InteractionToolMode.CUN_PICK_A : InteractionToolMode.CUN_PICK_B,
    );
  }, []);

  const handlePickCunLandmark = useCallback((end: CunFromEnd, landmark: CunRulerLandmark) => {
    setCunRuler((prev) => {
      const next =
        end === CunFromEnd.A
          ? { ...prev, enabled: true, landmarkA: landmark }
          : { ...prev, enabled: true, landmarkB: landmark };
      if (end === CunFromEnd.A && prev.landmarkB === null) {
        setToolMode(InteractionToolMode.CUN_PICK_B);
      } else {
        setToolMode(InteractionToolMode.INSPECT);
      }
      return next;
    });
  }, []);

  const handleSwapCunLandmarks = useCallback(() => {
    setCunRuler((prev) => ({
      ...prev,
      landmarkA: prev.landmarkB,
      landmarkB: prev.landmarkA,
    }));
  }, []);

  const handleClearCunLandmarks = useCallback(() => {
    setCunRuler((prev) => ({ ...prev, landmarkA: null, landmarkB: null, note: '' }));
    setCunRulerComputed(null);
    setToolMode((cur) =>
      cur === InteractionToolMode.CUN_PICK_A || cur === InteractionToolMode.CUN_PICK_B
        ? InteractionToolMode.INSPECT
        : cur,
    );
  }, []);

  const handleLocatePinWithCunRuler = useCallback((pin: AnatomyPin) => {
    setCunTargetPinId(pin.id);
    setSidebarTab(AnatomySidebarTab.PINS);
    setSidebarOpen(true);
    setCunRuler((prev) => {
      if (prev.landmarkA === null) {
        setToolMode(InteractionToolMode.CUN_PICK_A);
      } else if (prev.landmarkB === null) {
        setToolMode(InteractionToolMode.CUN_PICK_B);
      }
      return { ...prev, enabled: true };
    });
    setPinNotice(`已將骨度尺目標設為「${pin.label}」`);
  }, []);

  const handleReplayCunRuler = useCallback((pin: AnatomyPin) => {
    const ref = pin.cunRef;
    if (ref === null) {
      return;
    }
    const mode = ref.unitMode ?? CunRulerUnitMode.RATIO;
    const unitCm = ref.cmPerCun ?? DEFAULT_CM_PER_CUN;
    const summary = formatCunRefSummary(ref);

    setCunTargetPinId(pin.id);
    setSidebarTab(AnatomySidebarTab.PINS);
    setSidebarOpen(true);
    setCunRuler({
      enabled: true,
      landmarkA: {
        name: ref.landmarkAName || '起點 A',
        meshName: '',
        anchorSystem: pin.anchorSystem,
        position: ref.landmarkAPos,
        normal: null,
      },
      landmarkB: {
        name: ref.landmarkBName || '終點 B',
        meshName: '',
        anchorSystem: pin.anchorSystem,
        position: ref.landmarkBPos,
        normal: null,
      },
      unitMode: mode,
      cmPerCun: unitCm,
      targetCun: ref.offsetCun,
      targetCm: ref.distanceCm ?? Number((ref.offsetCun * unitCm).toFixed(1)),
      ratioNumerator: ref.ratioNumerator ?? ref.offsetCun,
      ratioDenominator: ref.ratioDenominator ?? ref.totalCun,
      fromEnd: ref.fromEnd === 'B' ? CunFromEnd.B : CunFromEnd.A,
      projectionMode: CunRulerProjectionMode.SURFACE,
      note: ref.note,
    });
    setToolMode(InteractionToolMode.INSPECT);
    setPinNotice(`已重現「${pin.label}」量尺（${summary.modeLabel}：${summary.offsetText}）`);
  }, []);

  const handlePlacePinAtCunTarget = useCallback(() => {
    if (cunRuler.landmarkA === null || cunRuler.landmarkB === null || cunRulerComputed === null) {
      setPinNotice('請先設定起點 A 與終點 B 基準點');
      return;
    }
    if (cunRulerComputed.isOutOfRange) {
      setPinNotice('目標距離超出目前 A–B 範圍，請先將遠端基準點延伸或調整分子／分母');
      return;
    }
    const target = pins.find((p) => p.id === cunTargetPinId);
    if (target === undefined) {
      setPinNotice('請先從下拉選單選擇要落點的穴道或 CC 點');
      return;
    }

    const safeCmPerCun = Math.max(0.5, cunRuler.cmPerCun || DEFAULT_CM_PER_CUN);
    const spanInCun = Math.max(0.1, Number((cunRulerComputed.rulerDistanceCm / safeCmPerCun).toFixed(2)));

    const cunRef: CunMeasurementRef =
      cunRuler.unitMode === CunRulerUnitMode.CUN
        ? {
            landmarkAName: cunRuler.landmarkA.name,
            landmarkAPos: cunRuler.landmarkA.position,
            landmarkBName: cunRuler.landmarkB.name,
            landmarkBPos: cunRuler.landmarkB.position,
            totalCun: spanInCun,
            offsetCun: cunRuler.targetCun,
            fromEnd: cunRuler.fromEnd === CunFromEnd.B ? 'B' : 'A',
            unitMode: CunRulerUnitMode.CUN,
            cmPerCun: safeCmPerCun,
            distanceCm: Number(cunRulerComputed.targetDistanceCm.toFixed(2)),
            note: cunRuler.note.trim(),
          }
        : cunRuler.unitMode === CunRulerUnitMode.CM
          ? {
              landmarkAName: cunRuler.landmarkA.name,
              landmarkAPos: cunRuler.landmarkA.position,
              landmarkBName: cunRuler.landmarkB.name,
              landmarkBPos: cunRuler.landmarkB.position,
              totalCun: spanInCun,
              offsetCun: Number((cunRuler.targetCm / safeCmPerCun).toFixed(2)),
              fromEnd: cunRuler.fromEnd === CunFromEnd.B ? 'B' : 'A',
              unitMode: CunRulerUnitMode.CM,
              cmPerCun: safeCmPerCun,
              distanceCm: Number(cunRuler.targetCm.toFixed(2)),
              note: cunRuler.note.trim(),
            }
          : {
              landmarkAName: cunRuler.landmarkA.name,
              landmarkAPos: cunRuler.landmarkA.position,
              landmarkBName: cunRuler.landmarkB.name,
              landmarkBPos: cunRuler.landmarkB.position,
              totalCun: Math.max(1, cunRuler.ratioDenominator),
              offsetCun: Math.max(0, cunRuler.ratioNumerator),
              fromEnd: cunRuler.fromEnd === CunFromEnd.B ? 'B' : 'A',
              unitMode: CunRulerUnitMode.RATIO,
              distanceCm: Number(cunRulerComputed.targetDistanceCm.toFixed(2)),
              ratioNumerator: Math.max(0, cunRuler.ratioNumerator),
              ratioDenominator: Math.max(1, cunRuler.ratioDenominator),
              note: cunRuler.note.trim(),
            };

    const nextMeshName = cunRulerComputed.targetMeshName || target.meshName;
    const inferredSeqs =
      target.sequenceCodes.length > 0
        ? target.sequenceCodes
        : nextMeshName.length > 0
          ? findSequencesForMesh(nextMeshName).map((m) => m.sequence.code)
          : [];

    const updated: AnatomyPin = {
      ...target,
      status: PinStatus.PLACED,
      position: cunRulerComputed.targetPosition,
      normal: cunRulerComputed.targetNormal,
      anchorSystem: cunRulerComputed.targetAnchorSystem,
      meshName: nextMeshName,
      sequenceCodes: inferredSeqs,
      cunRef,
      updatedAt: new Date().toISOString(),
    };

    void persistPin(updated)
      .then((saved) => {
        setVisiblePinTypes((prev) => ({ ...prev, [saved.layerType]: true }));
        setSelection({ kind: SelectionKind.PIN, pin: saved });
        setToolMode(InteractionToolMode.INSPECT);
        setPinNotice(`已依量尺落點並儲存「${saved.label}」`);
      })
      .catch((err) => {
        setPinsSyncError(`量尺落點儲存失敗：${err instanceof Error ? err.message : String(err)}`);
      });
  }, [cunRuler, cunRulerComputed, cunTargetPinId, pins, persistPin]);

  const handleStartPlacePin = useCallback(
    (pinId: string) => {
      setDisambiguationMenu(null);
      const target = pins.find((p) => p.id === pinId);
      if (target !== undefined) {
        setSelection({ kind: SelectionKind.PIN, pin: target });
      }
      setPlacingPinId(pinId);
      setToolMode(InteractionToolMode.PLACE_PIN);
      setPinNotice(null);
    },
    [pins],
  );

  const handlePlacePinAtSurface = useCallback(
    (placement: PinSurfacePlacement) => {
      if (placingPinId === null) {
        return;
      }
      const target = pins.find((p) => p.id === placingPinId);
      if (target === undefined) {
        setToolMode(InteractionToolMode.INSPECT);
        setPlacingPinId(null);
        return;
      }

      const inferredSeqs =
        target.sequenceCodes.length > 0
          ? target.sequenceCodes
          : findSequencesForMesh(placement.meshName).map((m) => m.sequence.code);

      const inheritedReferredZones =
        target.layerType === PinLayerType.TRP && target.referredZones.length === 0
          ? [...getMuscleReferredZones(pins, placement.meshName)]
          : target.referredZones;

      const updated: AnatomyPin = {
        ...target,
        status: PinStatus.PLACED,
        position: placement.position,
        normal: placement.normal,
        anchorSystem: placement.anchorSystem,
        meshName: placement.meshName,
        sequenceCodes: inferredSeqs,
        referredZones: inheritedReferredZones,
        updatedAt: new Date().toISOString(),
      };

      void persistPin(updated)
        .then((saved) => {
          setVisiblePinTypes((prev) => ({ ...prev, [saved.layerType]: true }));
          setSelection({ kind: SelectionKind.PIN, pin: saved });
          setToolMode(InteractionToolMode.INSPECT);
          setPlacingPinId(null);
          setPinNotice(`已儲存標記「${saved.label}」`);
        })
        .catch((err) => {
          setPinsSyncError(`儲存標記點失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [placingPinId, pins, persistPin],
  );

  const handleMovePinAtSurface = useCallback(
    (pinId: string, placement: PinSurfacePlacement) => {
      const target = pins.find((p) => p.id === pinId);
      if (target === undefined || target.layerType !== PinLayerType.TRP) {
        return;
      }
      if (target.meshName.length > 0 && placement.meshName !== target.meshName) {
        setPinNotice(`「${target.label}」只能在原肌肉上移動`);
        return;
      }
      const updated: AnatomyPin = {
        ...target,
        status: PinStatus.PLACED,
        position: placement.position,
        normal: placement.normal,
        anchorSystem: placement.anchorSystem,
        meshName: placement.meshName,
        updatedAt: new Date().toISOString(),
      };
      void persistPin(updated)
        .then((saved) => {
          setSelection({ kind: SelectionKind.PIN, pin: saved });
          setPinNotice(`已移動「${saved.label}」`);
        })
        .catch((err) => {
          setPinsSyncError(`移動標記點失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [pins, persistPin],
  );

  const handleMirrorPin = useCallback(
    (pinId: string) => {
      const source = pins.find((p) => p.id === pinId);
      if (source === undefined) {
        return;
      }
      let mirrored: AnatomyPin;
      try {
        mirrored = createMirroredPin(source, pins);
      } catch (error) {
        setPinNotice(error instanceof Error ? error.message : String(error));
        return;
      }
      const syncSiblings =
        mirrored.layerType === PinLayerType.TRP &&
        mirrored.meshName.length > 0 &&
        mirrored.referredZones.length > 0
          ? pins
              .filter(
                (p) =>
                  p.layerType === PinLayerType.TRP &&
                  p.meshName === mirrored.meshName &&
                  p.id !== mirrored.id &&
                  p.referredZones.length === 0,
              )
              .map((p) => ({
                ...p,
                referredZones: mirrored.referredZones,
                updatedAt: mirrored.updatedAt,
              }))
          : [];

      void persistPinsBatch([mirrored, ...syncSiblings])
        .then(() => {
          setVisiblePinTypes((prev) => ({ ...prev, [mirrored.layerType]: true }));
          setSelection({ kind: SelectionKind.PIN, pin: mirrored });
          setPinNotice(`已鏡像儲存「${mirrored.label}」`);
        })
        .catch((err) => {
          setPinsSyncError(`鏡像儲存失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [pins, persistPinsBatch],
  );

  const handleDeleteOrResetPin = useCallback(
    (pinId: string) => {
      const target = pins.find((p) => p.id === pinId);
      if (target === undefined) {
        return;
      }
      const originalSeed = ANATOMY_SEED_PINS.find((s) => s.id === pinId);

      const applyLocalRemoval = (): void => {
        if (originalSeed !== undefined) {
          updateLocalPins((prev) => prev.map((p) => (p.id === pinId ? originalSeed : p)));
          setPinNotice(`已將「${target.label}」退回待標註清單`);
        } else {
          updateLocalPins((prev) => prev.filter((p) => p.id !== pinId));
          setPinNotice(`已刪除「${target.label}」`);
        }
        setSelection(null);
        setToolMode(InteractionToolMode.INSPECT);
      };

      if (!useSqlitePins) {
        applyLocalRemoval();
        return;
      }

      setPinsSyncError(null);
      void api
        .deleteAnatomyPin(pinId)
        .then(() => {
          applyLocalRemoval();
        })
        .catch((err) => {
          setPinsSyncError(`刪除標記點失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [pins, useSqlitePins, updateLocalPins],
  );

  const handleQuickCreatePinOnMesh = useCallback(
    (meshName: string, layerType: PinLayerType) => {
      const { side } = splitSideSuffix(meshName);
      const pinSide =
        side === 'r' ? PinSide.RIGHT : side === 'l' ? PinSide.LEFT : PinSide.MID;
      const zhName = translateAnatomyName(meshName).zhName;
      const seqCodes = findSequencesForMesh(meshName).map((m) => m.sequence.code);
      const label =
        layerType === PinLayerType.TRP
          ? getNextMuscleTrPLabel(pins, meshName, zhName)
          : zhName;
      const inheritedZones =
        layerType === PinLayerType.TRP ? [...getMuscleReferredZones(pins, meshName)] : [];
      const created: AnatomyPin = {
        ...createCustomPin({
          layerType,
          label,
          side: pinSide,
          meshName,
          sequenceCodes: seqCodes,
        }),
        referredZones: inheritedZones,
      };
      // 自訂點位先放於前端狀態，待落點確定後再寫入 SQLite，避免取消落點留下未定位雜項
      setStoredPins((prev) => [...prev, created]);
      setSelection({ kind: SelectionKind.PIN, pin: created });
      if (detailDockMode === AnatomyDetailDockMode.DOCKED_LEFT) {
        if (sidebarTab === AnatomySidebarTab.BROWSE) {
          setDetailDockMode(AnatomyDetailDockMode.FLOATING);
        } else {
          setSidebarTab(AnatomySidebarTab.PINS);
          setSidebarOpen(true);
        }
      }
      setPlacingPinId(created.id);
      setToolMode(InteractionToolMode.PLACE_PIN);
      setPinNotice(`請點擊 3D 表面為「${created.label}」定位`);
    },
    [detailDockMode, sidebarTab, pins],
  );

  const handleCreateCustomPinSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = customPinLabel.trim();
      if (trimmed.length === 0) {
        return;
      }
      const created = createCustomPin({
        layerType: customPinType,
        label: trimmed,
        side: customPinSide,
        localizationNote: customPinNote,
      });
      setStoredPins((prev) => [...prev, created]);
      setSelection({ kind: SelectionKind.PIN, pin: created });
      setCustomPinLabel('');
      setCustomPinNote('');
      setShowCustomPinForm(false);
      setPlacingPinId(created.id);
      setToolMode(InteractionToolMode.PLACE_PIN);
      setPinNotice(`已建立「${created.label}」，請點擊 3D 模型表面落點`);
    },
    [customPinLabel, customPinType, customPinSide, customPinNote],
  );

  const handleTogglePaintReferred = useCallback(() => {
    setPlacingPinId(null);
    setToolMode((cur) =>
      cur === InteractionToolMode.PAINT_REFERRED
        ? InteractionToolMode.INSPECT
        : InteractionToolMode.PAINT_REFERRED,
    );
  }, []);

  const updateMuscleReferredZones = useCallback(
    (
      targetMeshName: string,
      fallbackPin: AnatomyPin | null,
      nextZones: readonly ReferredPainSpot[],
      errorPrefix: string,
    ) => {
      const nowIso = new Date().toISOString();
      const targets =
        targetMeshName.length > 0
          ? pins.filter((p) => p.layerType === PinLayerType.TRP && p.meshName === targetMeshName)
          : fallbackPin !== null
            ? [fallbackPin]
            : [];
      if (targets.length === 0) {
        return;
      }
      const updatedBatch = targets.map((p) => ({
        ...p,
        referredZones: [...nextZones],
        updatedAt: nowIso,
      }));
      void persistPinsBatch(updatedBatch).catch((err) => {
        setPinsSyncError(`${errorPrefix}：${err instanceof Error ? err.message : String(err)}`);
      });
    },
    [pins, persistPinsBatch],
  );

  const handlePaintReferredStroke = useCallback(
    (points: readonly (readonly [number, number, number])[]) => {
      if (resolvedSelection === null || points.length === 0) {
        return;
      }
      const remaining = MAX_REFERRED_SPOTS - activeReferredZones.length;
      if (remaining <= 0) {
        setPinNotice(`此肌轉移痛點數已達上限（${MAX_REFERRED_SPOTS} 筆），請先復原或清空後再繪製`);
        return;
      }
      const accepted = points.slice(0, remaining);
      if (points.length > remaining) {
        setPinNotice(`此肌轉移痛點數已達上限（${MAX_REFERRED_SPOTS} 筆），已保留前 ${remaining} 筆`);
      }
      const fallbackPin =
        resolvedSelection.kind === SelectionKind.PIN &&
        resolvedSelection.pin.layerType === PinLayerType.TRP
          ? resolvedSelection.pin
          : null;
      let maxStrokeId = -1;
      for (const spot of activeReferredZones) {
        if (typeof spot.stroke_id === 'number' && spot.stroke_id > maxStrokeId) {
          maxStrokeId = spot.stroke_id;
        }
      }
      const nextStrokeId = maxStrokeId + 1;
      const newSpots: ReferredPainSpot[] = accepted.map((worldPos) => ({
        position: worldPos,
        radius: paintRadius,
        level: paintLevel,
        stroke_id: nextStrokeId,
      }));
      updateMuscleReferredZones(
        selectedMuscleMeshName,
        fallbackPin,
        [...activeReferredZones, ...newSpots],
        '儲存轉移痛區失敗',
      );
    },
    [
      resolvedSelection,
      selectedMuscleMeshName,
      activeReferredZones,
      paintRadius,
      paintLevel,
      updateMuscleReferredZones,
    ],
  );

  const handleUndoReferredSpot = useCallback(
    (pinId: string) => {
      const target = pins.find((p) => p.id === pinId) ?? null;
      const meshName = target?.meshName ?? selectedMuscleMeshName;
      const currentZones =
        meshName.length > 0
          ? getMuscleReferredZones(pins, meshName)
          : target?.referredZones ?? [];
      if (currentZones.length === 0) {
        return;
      }
      const lastSpot = currentZones[currentZones.length - 1];
      let nextZones: readonly ReferredPainSpot[];
      if (typeof lastSpot.stroke_id === 'number') {
        let cutIndex = currentZones.length - 1;
        while (cutIndex > 0 && currentZones[cutIndex - 1].stroke_id === lastSpot.stroke_id) {
          cutIndex -= 1;
        }
        nextZones = currentZones.slice(0, cutIndex);
      } else {
        nextZones = currentZones.slice(0, -1);
      }
      updateMuscleReferredZones(
        meshName,
        target,
        nextZones,
        '復原轉移痛區失敗',
      );
    },
    [pins, selectedMuscleMeshName, updateMuscleReferredZones],
  );

  const handleClearReferredZones = useCallback(
    (pinId: string) => {
      const target = pins.find((p) => p.id === pinId) ?? null;
      const meshName = target?.meshName ?? selectedMuscleMeshName;
      updateMuscleReferredZones(meshName, target, [], '清空轉移痛區失敗');
    },
    [pins, selectedMuscleMeshName, updateMuscleReferredZones],
  );

  const handleBindCardToPin = useCallback(
    (pinId: string, cardId: string) => {
      const target = pins.find((p) => p.id === pinId);
      if (target === undefined || target.cardIds.includes(cardId)) {
        return;
      }
      const updated: AnatomyPin = {
        ...target,
        cardIds: [...target.cardIds, cardId],
        updatedAt: new Date().toISOString(),
      };
      void persistPin(updated)
        .then(() => {
          setPinNotice('已綁定卡片至標記點');
        })
        .catch((err) => {
          setPinsSyncError(`綁定卡片失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [pins, persistPin],
  );

  const handleUnbindCardFromPin = useCallback(
    (pinId: string, cardId: string) => {
      const target = pins.find((p) => p.id === pinId);
      if (target === undefined) {
        return;
      }
      const updated: AnatomyPin = {
        ...target,
        cardIds: target.cardIds.filter((id) => id !== cardId),
        updatedAt: new Date().toISOString(),
      };
      void persistPin(updated)
        .then(() => {
          setPinNotice('已解除卡片綁定');
        })
        .catch((err) => {
          setPinsSyncError(`解除綁定失敗：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [pins, persistPin],
  );

  const handleMigrateLegacyPins = useCallback(() => {
    if (!useSqlitePins || legacyLocalPins.length === 0) {
      return;
    }
    setPinsSyncError(null);
    void api
      .importAnatomyPins(legacyLocalPins.map(toAnatomyPinWire))
      .then((res) => {
        setStoredPins(mergeWithSeedPins(res.items.map(fromAnatomyPinWire)));
        clearLegacyLocalStoragePins();
        setLegacyLocalPins([]);
        const missingNote =
          res.missing_card_bindings > 0
            ? `（另有 ${res.missing_card_bindings} 筆舊卡片綁定因卡片不存在未匯入）`
            : '';
        setPinNotice(`已將 ${res.imported} 個舊暫存點位遷移至 SQLite${missingNote}`);
      })
      .catch((err) => {
        setPinsSyncError(`遷移舊點位失敗：${err instanceof Error ? err.message : String(err)}`);
      });
  }, [useSqlitePins, legacyLocalPins]);

  const handleExportPins = useCallback(() => {
    const json = localPinRepository.exportPinsJson(pins);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anatomy-pins-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setPinNotice('已匯出點位備份 JSON');
  }, [pins]);

  const handleImportPinsFile = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file === undefined) {
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const text = typeof reader.result === 'string' ? reader.result : '';
          const merged = localPinRepository.importPinsJson(text);
          const activePins = merged.filter(
            (p) =>
              p.status === PinStatus.PLACED ||
              p.seedCode === null ||
              p.referredZones.length > 0 ||
              p.cardIds.length > 0,
          );
          if (!useSqlitePins) {
            updateLocalPins(() => merged);
            const placedTotal = merged.filter((p) => p.status === PinStatus.PLACED).length;
            setPinNotice(`匯入成功：目前共 ${placedTotal} 個已定位點位`);
            return;
          }
          setPinsSyncError(null);
          void api
            .importAnatomyPins(activePins.map(toAnatomyPinWire))
            .then((res) => {
              setStoredPins(mergeWithSeedPins(res.items.map(fromAnatomyPinWire)));
              const missingNote =
                res.missing_card_bindings > 0
                  ? `（${res.missing_card_bindings} 筆卡片綁定因卡片不存在未匯入）`
                  : '';
              setPinNotice(`已匯入 ${res.imported} 個點位至 SQLite${missingNote}`);
            })
            .catch((err) => {
              setPinsSyncError(`匯入 SQLite 失敗：${err instanceof Error ? err.message : String(err)}`);
            });
        } catch (error) {
          setPinNotice(
            `匯入失敗：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      };
      reader.readAsText(file, 'utf-8');
    },
    [useSqlitePins, updateLocalPins],
  );

  const selectedMeshEntry = useMemo<MeshDictionaryEntry | null>(() => {
    if (resolvedSelection === null || resolvedSelection.kind !== SelectionKind.MESH) {
      return null;
    }
    return meshDictionary[resolvedSelection.meshName] ?? null;
  }, [resolvedSelection, meshDictionary]);

  const selectionIdentity =
    resolvedSelection === null
      ? ''
      : resolvedSelection.kind === SelectionKind.PIN
        ? `pin:${resolvedSelection.pin.id}`
        : `mesh:${resolvedSelection.meshName}`;

  useEffect(() => {
    setCardSearchQuery('');
    setCardSearchResults(EMPTY_CARDS);
  }, [selectionIdentity]);

  // 依目前選取項目從 Cardboard 卡片庫載入已綁定卡片或依解剖名稱自動匹配卡片
  useEffect(() => {
    setCardsError(null);

    if (resolvedSelection === null) {
      setFetchedRelatedCards(EMPTY_CARDS);
      setSuggestedPinCards(EMPTY_CARDS);
      setCardsLoading(false);
      return;
    }

    if (resolvedSelection.kind === SelectionKind.PIN && resolveCardsByIds !== undefined) {
      setFetchedRelatedCards(resolveCardsByIds(resolvedSelection.pin.cardIds));
      setSuggestedPinCards(EMPTY_CARDS);
      setCardsLoading(false);
      return;
    }
    if (resolvedSelection.kind === SelectionKind.MESH && resolveCardsByMeshName !== undefined) {
      setFetchedRelatedCards(resolveCardsByMeshName(resolvedSelection.meshName, selectedMeshEntry));
      setSuggestedPinCards(EMPTY_CARDS);
      setCardsLoading(false);
      return;
    }

    let cancelled = false;
    setCardsLoading(true);

    if (resolvedSelection.kind === SelectionKind.MESH) {
      setSuggestedPinCards(EMPTY_CARDS);
      const query = buildAnatomyMeshCardQuery(resolvedSelection.meshName);
      api
        .listCards({ q: query, limit: 20 })
        .then((res) => {
          if (cancelled) {
            return;
          }
          setFetchedRelatedCards(
            res.items.map((c) => ({
              id: c.id,
              title: c.title,
              excerpt: c.snippet,
              updatedAt: c.updated_at,
              tags: (c.tags ?? []).map((t) => t.name),
            })),
          );
        })
        .catch((err) => {
          if (cancelled) {
            return;
          }
          setFetchedRelatedCards(EMPTY_CARDS);
          setCardsError(`查詢相關卡片失敗：${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          if (!cancelled) {
            setCardsLoading(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    // 選中標記點：載入全部已綁定卡片＋依穴名或部位名稱提供推薦卡片
    const targetPin = resolvedSelection.pin;
    const boundIds = targetPin.cardIds;

    const loadBoundPromise = Promise.allSettled(boundIds.map((cid) => api.getCard(cid)));
    const suggestQuery = buildPinCardQuery(targetPin);
    const loadSuggestPromise =
      suggestQuery.length > 0
        ? api.listCards({ q: suggestQuery, limit: 8 })
        : Promise.resolve({ items: [] });

    Promise.all([loadBoundPromise, loadSuggestPromise])
      .then(([boundResults, suggestRes]) => {
        if (cancelled) {
          return;
        }
        const boundCards: AnatomyCardSummary[] = [];
        let missingBoundCount = 0;
        for (const r of boundResults) {
          if (r.status === 'fulfilled') {
            const d = r.value;
            boundCards.push({
              id: d.id,
              title: d.title,
              excerpt: d.body.slice(0, 140),
              body: d.body,
              updatedAt: d.updated_at,
              tags: (d.tags ?? []).map((t) => t.name),
            });
          } else {
            missingBoundCount += 1;
          }
        }
        setFetchedRelatedCards(boundCards);
        if (missingBoundCount > 0) {
          setCardsError(`有 ${missingBoundCount} 張已綁定卡片讀取失敗或已被刪除。`);
        }

        const boundSet = new Set(boundIds);
        setSuggestedPinCards(
          suggestRes.items
            .filter((c) => !boundSet.has(c.id))
            .map((c) => ({
              id: c.id,
              title: c.title,
              excerpt: c.snippet,
              updatedAt: c.updated_at,
              tags: (c.tags ?? []).map((t) => t.name),
            })),
        );
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setCardsError(`載入點位卡片失敗：${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        if (!cancelled) {
          setCardsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedSelection, selectedMeshEntry, resolveCardsByIds, resolveCardsByMeshName, cardSyncTick]);

  // 抽屜內即時搜尋欲綁定的卡片（250ms 防抖）
  useEffect(() => {
    const q = cardSearchQuery.trim();
    if (q.length === 0) {
      setCardSearchResults(EMPTY_CARDS);
      setCardSearching(false);
      return;
    }
    let cancelled = false;
    setCardSearching(true);
    const timer = window.setTimeout(() => {
      api
        .listCards({ q, limit: 12 })
        .then((res) => {
          if (cancelled) {
            return;
          }
          setCardSearchResults(
            res.items.map((c) => ({
              id: c.id,
              title: c.title,
              excerpt: c.snippet,
              updatedAt: c.updated_at,
              tags: (c.tags ?? []).map((t) => t.name),
            })),
          );
        })
        .catch((err) => {
          if (cancelled) {
            return;
          }
          setCardsError(`搜尋卡片失敗：${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          if (!cancelled) {
            setCardSearching(false);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cardSearchQuery, cardSyncTick]);

  const relatedCards = fetchedRelatedCards;

  const selectedPinId =
    resolvedSelection?.kind === SelectionKind.PIN ? resolvedSelection.pin.id : null;
  const selectedMeshName =
    resolvedSelection?.kind === SelectionKind.MESH ? resolvedSelection.meshName : null;
  const selectedMeshLayerId =
    resolvedSelection?.kind === SelectionKind.MESH ? resolvedSelection.layerId : null;

  const placingPin = useMemo(
    () => (placingPinId !== null ? pins.find((p) => p.id === placingPinId) ?? null : null),
    [placingPinId, pins],
  );

  const filteredChecklistPins = useMemo(() => {
    const q = pinSearchQuery.trim().toLowerCase();
    return pins.filter((pin) => {
      if (pin.status !== pinFilterStatus) {
        return false;
      }
      if (pinFilterType !== 'all' && pin.layerType !== pinFilterType) {
        return false;
      }
      if (q.length > 0) {
        const haystack =
          `${pin.label} ${pin.seedCode ?? ''} ${pin.meshName} ${pin.localizationNote}`.toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [pins, pinFilterStatus, pinFilterType, pinSearchQuery]);

  const placedPinCount = useMemo(
    () => pins.filter((p) => p.status === PinStatus.PLACED).length,
    [pins],
  );
  const pendingPinCount = pins.length - placedPinCount;

  const activePeelConfig = useMemo(
    () => (peelLevel !== null ? PEEL_STEPS.find((s) => s.level === peelLevel) ?? null : null),
    [peelLevel],
  );

  const hoverDisplay = useMemo<{
    readonly color: string;
    readonly primary: string;
    readonly secondary: string | null;
  } | null>(() => {
    if (hoverTarget === null) {
      return null;
    }
    if (hoverTarget.kind === SelectionKind.PIN && hoverTarget.pinType !== null) {
      return {
        color: PIN_LAYER_META[hoverTarget.pinType].cssColor,
        primary: hoverTarget.label,
        secondary: null,
      };
    }

    const customZh = meshDictionary[hoverTarget.label]?.zhName;
    const auto = translateAnatomyName(hoverTarget.label);
    const zhLabel = customZh ?? auto.zhName;
    const isMuscle =
      hoverTarget.subLayerId === AnatomySubLayerId.MUSCLE_SUPERFICIAL ||
      hoverTarget.subLayerId === AnatomySubLayerId.MUSCLE_MIDDLE ||
      hoverTarget.subLayerId === AnatomySubLayerId.MUSCLE_DEEP;

    let dotColor =
      ANATOMY_SUB_LAYER_CONFIGS.find((c) => c.id === hoverTarget.subLayerId)?.accentColor ??
      'var(--accent)';
    let fnSuffix = '';

    if (colorMode === ColorMode.TONIC_PHASIC && isMuscle) {
      const fnType = resolveMuscleFunction(hoverTarget.label);
      dotColor = MUSCLE_FUNCTION_META[fnType].cssColor;
      fnSuffix = ` · ${MUSCLE_FUNCTION_META[fnType].label}`;
    }

    return {
      color: dotColor,
      primary: `${zhLabel}${fnSuffix}`,
      secondary: zhLabel !== hoverTarget.label ? hoverTarget.label : null,
    };
  }, [hoverTarget, meshDictionary, colorMode]);

  const handleSelectPinFromDrawer = useCallback(
    (pin: AnatomyPin) => {
      handleSelectFromViewport({ kind: SelectionKind.PIN, pin });
    },
    [handleSelectFromViewport],
  );

  const isCurrentMeshIsolated =
    resolvedSelection !== null &&
    resolvedSelection.kind === SelectionKind.MESH &&
    muscleIsolate !== null &&
    muscleIsolate.targetMeshName === resolvedSelection.meshName;

  const isolateTargetZhName =
    muscleIsolate !== null ? translateAnatomyName(muscleIsolate.targetMeshName).zhName : '';
  const isolateHasContralateral =
    muscleIsolate !== null && getContralateralMeshName(muscleIsolate.targetMeshName) !== null;

  const renderDetailPanel = (mode: AnatomyDetailDockMode) => (
    <AnatomyCardDrawer cardSearchQuery={cardSearchQuery} cardSearchResults={cardSearchResults} cardSearching={cardSearching} cardSyncTick={cardSyncTick} cardsError={cardsError} cardsLoading={cardsLoading} dockMode={mode} isMeshIsolated={isCurrentMeshIsolated} meshEntry={selectedMeshEntry} muscleReferredZones={activeReferredZones} muscleTrPs={selectedMuscleTrPs} onBindCardToPin={handleBindCardToPin} onCardSearchChange={setCardSearchQuery} onChangeDockMode={setDetailDockMode} onChangePaintLevel={setPaintLevel} onChangePaintRadius={setPaintRadius} onClearReferredZones={handleClearReferredZones} onClose={handleCloseDetail} onDeleteOrResetPin={handleDeleteOrResetPin} onFocusSelection={handleFocusSelection} onHideMesh={handleHideMesh} onLocatePinWithCunRuler={handleLocatePinWithCunRuler} onMirrorPin={handleMirrorPin} onOpenCard={onOpenCard} onQuickCreatePinOnMesh={handleQuickCreatePinOnMesh} onReplayCunRuler={handleReplayCunRuler} onSelectPin={handleSelectPinFromDrawer} onSelectSequence={handleActivateSequenceFromDrawer} onStartRepositionPin={handleStartPlacePin} onToggleIsolateMesh={handleToggleIsolateMesh} onTogglePaintReferred={handleTogglePaintReferred} onUnbindCardFromPin={handleUnbindCardFromPin} onUndoReferredSpot={handleUndoReferredSpot} paintLevel={paintLevel} paintRadius={paintRadius} relatedCards={relatedCards} selection={resolvedSelection} suggestedCards={suggestedPinCards} toolMode={toolMode}/>
  );

  const statusStripClass =
    toolMode === InteractionToolMode.PAINT_REFERRED
      ? 'anatomy-status-strip paint'
      : toolMode === InteractionToolMode.CUN_PICK_A ||
          toolMode === InteractionToolMode.CUN_PICK_B
        ? 'anatomy-status-strip ruler'
        : 'anatomy-status-strip place';

  return (
    <div className="anatomy-view">
      {sidebarOpen && (
        <aside
          aria-label="3D 解剖控制工作台"
          className="anatomy-sidebar"
          style={{ width: `${sidebarWidth}px` }}
        >
          <div className="anatomy-sidebar-head">
            {onBackToBoard !== undefined ? (
              <button
                type="button"
                className="anatomy-back-btn"
                onClick={onBackToBoard}
                title="返回白板筆記"
              >
                <ArrowLeftIcon/>
                <span>返回白板筆記</span>
              </button>
            ) : (
              <span className="left-header-title">3D 解剖</span>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="收合左側面板"
              title="收合左側面板"
            >
              <ChevronLeftIcon/>
            </button>
          </div>

          <div className="anatomy-tab-bar">
            <div
              className="view-switch"
              role="tablist"
              aria-label="3D 解剖模式切換"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === AnatomySidebarTab.BROWSE}
                className={sidebarTab === AnatomySidebarTab.BROWSE ? 'on' : ''}
                onClick={() => setSidebarTab(AnatomySidebarTab.BROWSE)}
              >
                <LayersTabIcon/>
                <span>瀏覽圖層</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === AnatomySidebarTab.PINS}
                className={sidebarTab === AnatomySidebarTab.PINS ? 'on' : ''}
                onClick={() => setSidebarTab(AnatomySidebarTab.PINS)}
              >
                <PinTabIcon/>
                <span>點位與標註</span>
              </button>
            </div>
          </div>

          <div className="anatomy-sidebar-body">
            {sidebarTab === AnatomySidebarTab.BROWSE && (
              <>
                {/* 一鍵由淺入深解剖剝層滑桿 */}
                <section className="anatomy-box">
                  <div className="anatomy-box-head">
                    <label
                      htmlFor="anatomy-peel-slider"
                      className="anatomy-box-title"
                    >
                      解剖剝層（由淺入深）
                    </label>
                    <span className="anatomy-pill">
                      {activePeelConfig !== null ? activePeelConfig.label : '自訂'}
                    </span>
                  </div>
                  <input
                    id="anatomy-peel-slider"
                    type="range"
                    min={0}
                    max={PEEL_STEPS.length - 1}
                    step={1}
                    value={peelLevel ?? DEFAULT_PEEL_LEVEL}
                    onChange={(event) => handleApplyPeelLevel(Number(event.target.value))}
                    style={{ width: '100%' }}
                  />
                  <div
                    className="muted"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '10px',
                    }}
                  >
                    <span>表皮</span>
                    <span>淺肌</span>
                    <span>中肌</span>
                    <span>深肌</span>
                    <span>骨骼</span>
                  </div>
                  {activePeelConfig !== null && (
                    <p
                      className="muted"
                      style={{ margin: 0, fontSize: '11px', lineHeight: 1.4 }}
                    >
                      {activePeelConfig.description}
                    </p>
                  )}
                </section>

                {/* Stecco FM 6 平面筋膜序列 */}
                <section
                  className="anatomy-box"
                  style={
                    activeSequenceDef !== null
                      ? { borderColor: activeSequenceDef.colorHex }
                      : undefined
                  }
                >
                  <div className="anatomy-box-head">
                    <h2 className="anatomy-box-title">Stecco 筋膜序列 (FM)</h2>
                    {activeSequenceId !== null && (
                      <button
                        type="button"
                        className="anatomy-btn"
                        onClick={() => setActiveSequenceId(null)}
                      >
                        關閉序列
                      </button>
                    )}
                  </div>

                  <div className="anatomy-seg-grid cols-3">
                    {STECCO_SEQUENCES.map((seq) => {
                      const isActive = activeSequenceId === seq.id;
                      return (
                        <button
                          key={seq.id}
                          type="button"
                          className={`anatomy-btn${isActive ? ' on' : ''}`}
                          onClick={() => handleSelectSequence(seq.id)}
                          title={`${seq.code} ${seq.nameZh}（${seq.planeZh}）`}
                          style={isActive ? { borderColor: seq.colorHex } : undefined}
                        >
                          <span
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              backgroundColor: seq.colorHex,
                              display: 'inline-block',
                              flexShrink: 0,
                            }}
                          />
                          <span>
                            {seq.code} {seq.nameZh.slice(0, 2)}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeSequenceDef !== null && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div
                        className="muted"
                        style={{ fontSize: '11px', lineHeight: 1.4 }}
                      >
                        <strong style={{ color: 'var(--text)' }}>
                          {activeSequenceDef.code} {activeSequenceDef.nameZh}
                        </strong>{' '}
                        · {activeSequenceDef.planeZh}
                        <div>{activeSequenceDef.description}</div>
                      </div>

                      <div className="anatomy-seg-grid cols-3">
                        {(
                          [
                            { id: SequenceSide.RIGHT, label: '右側' },
                            { id: SequenceSide.LEFT, label: '左側' },
                            { id: SequenceSide.BOTH, label: '雙側' },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={`anatomy-btn${sequenceSide === item.id ? ' on' : ''}`}
                            onClick={() => setSequenceSide(item.id)}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      <div className="anatomy-seg-grid cols-4">
                        {(
                          [
                            { id: SequenceRegion.ALL, label: '全身' },
                            { id: SequenceRegion.TRUNK, label: '軀幹' },
                            { id: SequenceRegion.UPPER, label: '上肢' },
                            { id: SequenceRegion.LOWER, label: '下肢' },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={`anatomy-btn${sequenceRegion === item.id ? ' on' : ''}`}
                            onClick={() => setSequenceRegion(item.id)}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      <div className="anatomy-seg-grid cols-2">
                        <button
                          type="button"
                          className={`anatomy-btn${sequenceNonMemberMode === SequenceNonMemberMode.GHOST ? ' on' : ''}`}
                          onClick={() => setSequenceNonMemberMode(SequenceNonMemberMode.GHOST)}
                        >
                          其餘幽靈透視
                        </button>
                        <button
                          type="button"
                          className={`anatomy-btn${sequenceNonMemberMode === SequenceNonMemberMode.HIDE ? ' on' : ''}`}
                          onClick={() => setSequenceNonMemberMode(SequenceNonMemberMode.HIDE)}
                        >
                          僅顯示本序列
                        </button>
                      </div>

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          cursor: 'pointer',
                          fontSize: '12px',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={sequenceTintColor}
                          onChange={() => setSequenceTintColor((v) => !v)}
                        />
                        套用序列專屬色高亮
                      </label>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          cursor: 'pointer',
                          fontSize: '12px',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={showSequencePath}
                          onChange={() => setShowSequencePath((v) => !v)}
                        />
                        顯示 3D 張力導引線
                      </label>
                    </div>
                  )}
                </section>

                {/* 著色模式切換（標準解剖色／姿勢肌與相位肌） */}
                <section className="anatomy-box">
                  <h2 className="anatomy-box-title">肌肉著色模式</h2>
                  <div className="anatomy-seg-grid cols-2">
                    <button
                      type="button"
                      className={`anatomy-btn${colorMode === ColorMode.ANATOMICAL ? ' on' : ''}`}
                      onClick={() => setColorMode(ColorMode.ANATOMICAL)}
                    >
                      標準解剖色
                    </button>
                    <button
                      type="button"
                      className={`anatomy-btn${colorMode === ColorMode.TONIC_PHASIC ? ' on' : ''}`}
                      onClick={() => setColorMode(ColorMode.TONIC_PHASIC)}
                    >
                      姿勢／相位肌
                    </button>
                  </div>
                  {colorMode === ColorMode.TONIC_PHASIC && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        fontSize: '11px',
                      }}
                    >
                      {(
                        [
                          MuscleFunctionType.TONIC,
                          MuscleFunctionType.PHASIC,
                          MuscleFunctionType.UNCLASSIFIED,
                        ] as const
                      ).map((fnType) => (
                        <div
                          key={fnType}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <span
                            style={{
                              width: '10px',
                              height: '10px',
                              borderRadius: '3px',
                              backgroundColor: MUSCLE_FUNCTION_META[fnType].cssColor,
                              display: 'inline-block',
                              flexShrink: 0,
                            }}
                          />
                          <span>{MUSCLE_FUNCTION_META[fnType].label}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 點位顯示控制（瀏覽用：三體系開關＋三態焦點模式） */}
                <section className="anatomy-box">
                  <div className="anatomy-box-head">
                    <h2 className="anatomy-box-title">點位顯示控制</h2>
                    <span
                      className="muted"
                      style={{ fontSize: '11px', fontVariantNumeric: 'tabular-nums' }}
                    >
                      已定位 {placedPinCount}/{pins.length}
                    </span>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                    }}
                  >
                    {Object.values(PIN_LAYER_META).map((meta) => {
                      const placedCount = pins.filter(
                        (p) => p.layerType === meta.type && p.status === PinStatus.PLACED,
                      ).length;
                      const totalCount = pins.filter((p) => p.layerType === meta.type).length;
                      return (
                        <label
                          key={meta.type}
                          className="anatomy-layer-item"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            cursor: 'pointer',
                            fontSize: '12px',
                          }}
                        >
                          <span
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '7px',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={visiblePinTypes[meta.type]}
                              onChange={() => handleTogglePinType(meta.type)}
                            />
                            <span
                              style={{
                                width: '16px',
                                height: '16px',
                                borderRadius: '4px',
                                backgroundColor:
                                  meta.type === PinLayerType.TRP ? '#f8fafc' : 'var(--bg)',
                                color: meta.cssColor,
                                border:
                                  meta.type === PinLayerType.TRP
                                    ? '1px solid var(--line)'
                                    : `1px solid ${meta.cssColor}`,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '11px',
                                fontWeight: 800,
                                lineHeight: 1,
                              }}
                            >
                              {meta.symbol}
                            </span>
                            <span>{meta.label}</span>
                          </span>
                          <span
                            className="muted"
                            style={{ fontSize: '10px', fontVariantNumeric: 'tabular-nums' }}
                          >
                            {placedCount}/{totalCount}
                          </span>
                        </label>
                      );
                    })}
                  </div>

                  <div className="anatomy-seg-grid cols-3">
                    {(
                      [
                        { id: PinFocusMode.DIM_OTHERS, label: '淡化非焦點' },
                        { id: PinFocusMode.ISOLATE, label: '僅顯焦點' },
                        { id: PinFocusMode.ALL_EQUAL, label: '全部等權' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`anatomy-btn${pinFocusMode === opt.id ? ' on' : ''}`}
                        onClick={() => setPinFocusMode(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div>
                    <div
                      className="muted"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '11px',
                      }}
                    >
                      <span>點位大小</span>
                      <span>{Math.round(pinMarkerScale * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={MIN_PIN_SCALE}
                      max={MAX_PIN_SCALE}
                      step={0.05}
                      value={pinMarkerScale}
                      onChange={(event) => handleChangePinMarkerScale(Number(event.target.value))}
                      style={{ width: '100%' }}
                    />
                  </div>
                </section>

                {/* 細分圖層獨立開關與透明度 */}
                <section className="anatomy-box">
                  <h2 className="anatomy-box-title">分層圖層控制（由淺入深）</h2>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    {ANATOMY_SUB_LAYER_CONFIGS.map((config) => {
                      const runtime = layerStates[config.parentLayerId];
                      const isChecked = subLayerVisibility[config.id];
                      const opacity = subLayerOpacities[config.id];
                      const isPassThrough =
                        config.id === AnatomySubLayerId.SKIN
                          ? opacity < SKIN_RAYCAST_OPACITY_THRESHOLD
                          : opacity < DEEP_LAYER_RAYCAST_OPACITY_THRESHOLD;

                      const itemClass =
                        runtime.status === LayerLoadStatus.ERROR
                          ? 'anatomy-layer-item error'
                          : isChecked
                            ? 'anatomy-layer-item active'
                            : 'anatomy-layer-item';

                      return (
                        <React.Fragment key={config.id}>
                          {config.id === AnatomySubLayerId.MUSCLE_SUPERFICIAL && (
                            <label
                              className={
                                isMuscleGroupAllVisible
                                  ? 'anatomy-layer-item active'
                                  : 'anatomy-layer-item'
                              }
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 600,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isMuscleGroupAllVisible}
                                ref={(element) => {
                                  if (element !== null) {
                                    element.indeterminate =
                                      isMuscleGroupSomeVisible && !isMuscleGroupAllVisible;
                                  }
                                }}
                                onChange={handleToggleMuscleGroup}
                              />
                              <span>肌肉系統（淺／中／深）</span>
                            </label>
                          )}
                        <div
                          className={itemClass}
                          style={{
                            marginLeft: MUSCLE_SUB_LAYER_IDS.includes(config.id) ? '14px' : undefined,
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              cursor: 'pointer',
                              fontSize: '12px',
                            }}
                          >
                            <span
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => handleToggleSubLayer(config.id)}
                              />
                              <span
                                style={{
                                  width: '9px',
                                  height: '9px',
                                  borderRadius: '3px',
                                  backgroundColor: config.accentColor,
                                  display: 'inline-block',
                                  flexShrink: 0,
                                }}
                              />
                              <span style={{ color: isChecked ? 'var(--text)' : 'var(--muted)' }}>
                                {config.label}
                              </span>
                            </span>
                            <span
                              className="muted"
                              style={{ fontSize: '10px' }}
                            >
                              {runtime.status === LayerLoadStatus.LOADING && '載入中…'}
                              {runtime.status === LayerLoadStatus.LOADED && '已快取'}
                              {runtime.status === LayerLoadStatus.ERROR && '失敗'}
                            </span>
                          </label>

                          {isChecked && (
                            <div style={{ marginTop: '6px' }}>
                              <div
                                className="muted"
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  fontSize: '10px',
                                  marginBottom: '2px',
                                }}
                              >
                                <span>{isPassThrough ? '透明度（可穿透點擊）' : '透明度'}</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                                  {Math.round(opacity * 100)}%
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label={`${config.label}透明度`}
                                min={0}
                                max={1}
                                step={0.05}
                                value={opacity}
                                onChange={(event) =>
                                  handleChangeSubOpacity(config.id, Number(event.target.value))
                                }
                                style={{ width: '100%' }}
                              />
                            </div>
                          )}

                          {runtime.status === LayerLoadStatus.ERROR &&
                            runtime.errorMessage !== null && (
                              <div
                                className="anatomy-callout danger"
                                style={{ marginTop: '6px' }}
                              >
                                <div>{runtime.errorMessage}</div>
                                <button
                                  type="button"
                                  className="anatomy-btn danger-outline"
                                  onClick={() => handleRetryLayer(config.parentLayerId)}
                                >
                                  重試載入
                                </button>
                              </div>
                            )}
                        </div>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </section>

                {/* 已隱藏部位快速還原 */}
                {hiddenMeshNames.length > 0 && (
                  <section className="anatomy-box">
                    <div className="anatomy-box-head">
                      <span style={{ fontSize: '12px', fontWeight: 600 }}>
                        已隱藏 {hiddenMeshNames.length} 個部位
                      </span>
                      <button
                        type="button"
                        className="anatomy-btn on"
                        onClick={handleRestoreAllMeshes}
                      >
                        全部顯示
                      </button>
                    </div>
                    <div
                      className="muted"
                      style={{ fontSize: '11px', lineHeight: 1.4 }}
                    >
                      {hiddenMeshNames
                        .slice(-3)
                        .map((name) => translateAnatomyName(name).zhName)
                        .join('、')}
                      {hiddenMeshNames.length > 3 ? ` 等 ${hiddenMeshNames.length} 項` : ''}
                    </div>
                  </section>
                )}
              </>
            )}

            {sidebarTab === AnatomySidebarTab.PINS && (
              <>
                {/* 點位清單（待標註／已定位） */}
                <section className="anatomy-box">
                  <div className="anatomy-box-head">
                    <h2 className="anatomy-box-title">
                      點位清單（待標註 {pendingPinCount}／已定位 {placedPinCount}）
                    </h2>
                    <div style={{ display: 'inline-flex', gap: '4px' }}>
                      <button
                        type="button"
                        className="anatomy-btn"
                        onClick={() => setPinListCollapsed((v) => !v)}
                      >
                        {pinListCollapsed ? '展開' : '收合'}
                      </button>
                      <button
                        type="button"
                        className="anatomy-btn"
                        onClick={handleExportPins}
                        title="匯出已定位與自訂點位 JSON"
                      >
                        匯出
                      </button>
                      <button
                        type="button"
                        className="anatomy-btn"
                        onClick={() => importInputRef.current?.click()}
                        title="匯入點位 JSON"
                      >
                        匯入
                      </button>
                      <input
                        ref={importInputRef}
                        type="file"
                        accept="application/json"
                        onChange={handleImportPinsFile}
                        style={{ display: 'none' }}
                      />
                    </div>
                  </div>

                  {!pinListCollapsed && (
                    <>
                      <div className="anatomy-seg-grid cols-2">
                        <button
                          type="button"
                          className={`anatomy-btn${pinFilterStatus === PinStatus.PENDING ? ' on' : ''}`}
                          onClick={() => setPinFilterStatus(PinStatus.PENDING)}
                        >
                          待標註 ({pendingPinCount})
                        </button>
                        <button
                          type="button"
                          className={`anatomy-btn${pinFilterStatus === PinStatus.PLACED ? ' success' : ''}`}
                          onClick={() => setPinFilterStatus(PinStatus.PLACED)}
                        >
                          已定位 ({placedPinCount})
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: '4px' }}>
                        <select
                          aria-label="點位體系篩選"
                          value={pinFilterType}
                          onChange={(e) =>
                            setPinFilterType(e.target.value as 'all' | PinLayerType)
                          }
                          style={{ fontSize: '12px' }}
                        >
                          <option value="all">全部體系</option>
                          <option value={PinLayerType.TRP}>× 激痛點</option>
                          <option value={PinLayerType.CC}>◆ CC 點</option>
                          <option value={PinLayerType.ACUPOINT}>○ 穴道</option>
                        </select>
                        <input
                          type="text"
                          placeholder="搜尋名稱／代碼…"
                          value={pinSearchQuery}
                          onChange={(e) => setPinSearchQuery(e.target.value)}
                          style={{ flex: 1, minWidth: 0, fontSize: '12px' }}
                        />
                      </div>

                      <button
                        type="button"
                        className="anatomy-btn"
                        onClick={() => setShowCustomPinForm((v) => !v)}
                        style={{ borderStyle: 'dashed' }}
                      >
                        {showCustomPinForm ? '收合自訂表單' : '＋ 新增自訂點位'}
                      </button>

                      {showCustomPinForm && (
                        <form
                          onSubmit={handleCreateCustomPinSubmit}
                          style={{
                            padding: '8px',
                            borderRadius: '6px',
                            background: 'var(--card)',
                            border: '1px solid var(--line)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div style={{ display: 'flex', gap: '4px' }}>
                            <select
                              value={customPinType}
                              onChange={(e) => setCustomPinType(e.target.value as PinLayerType)}
                              style={{ flex: 1, fontSize: '12px' }}
                            >
                              <option value={PinLayerType.TRP}>× 激痛點</option>
                              <option value={PinLayerType.CC}>◆ CC 點</option>
                              <option value={PinLayerType.ACUPOINT}>○ 穴道</option>
                            </select>
                            <select
                              value={customPinSide}
                              onChange={(e) => setCustomPinSide(e.target.value as PinSide)}
                              style={{ width: '74px', fontSize: '12px' }}
                            >
                              <option value={PinSide.RIGHT}>右側</option>
                              <option value={PinSide.LEFT}>左側</option>
                              <option value={PinSide.MID}>中線</option>
                            </select>
                          </div>
                          <input
                            type="text"
                            placeholder="點位名稱（如：右旋前圓肌 TrP2）"
                            value={customPinLabel}
                            onChange={(e) => setCustomPinLabel(e.target.value)}
                            required
                            style={{ fontSize: '12px' }}
                          />
                          <input
                            type="text"
                            placeholder="定位筆記（選填）"
                            value={customPinNote}
                            onChange={(e) => setCustomPinNote(e.target.value)}
                            style={{ fontSize: '12px' }}
                          />
                          <button
                            type="submit"
                            className="anatomy-btn primary"
                          >
                            建立並點擊模型落點
                          </button>
                        </form>
                      )}

                      {useSqlitePins && legacyLocalPins.length > 0 && (
                        <div className="anatomy-callout warn">
                          <span>
                            偵測到 {legacyLocalPins.length} 個舊瀏覽器暫存點位尚未寫入 SQLite。
                          </span>
                          <button
                            type="button"
                            className="anatomy-btn warn"
                            onClick={handleMigrateLegacyPins}
                          >
                            一鍵匯入 SQLite 並清除暫存
                          </button>
                        </div>
                      )}

                      {pinsSyncError !== null && (
                        <div className="anatomy-callout danger">{pinsSyncError}</div>
                      )}

                      {pinNotice !== null && (
                        <div
                          style={{
                            fontSize: '11px',
                            color: 'var(--accent)',
                            lineHeight: 1.4,
                          }}
                        >
                          {pinNotice}
                        </div>
                      )}

                      <div
                        style={{
                          maxHeight:
                            resolvedSelection !== null &&
                            detailDockMode === AnatomyDetailDockMode.DOCKED_LEFT
                              ? '170px'
                              : '280px',
                          overflowY: 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        {filteredChecklistPins.length === 0 ? (
                          <div
                            className="muted"
                            style={{ fontSize: '11px', padding: '6px 2px' }}
                          >
                            目前篩選條件無符合項目。
                          </div>
                        ) : (
                          filteredChecklistPins.slice(0, 80).map((pin) => {
                            const meta = PIN_LAYER_META[pin.layerType];
                            const isPlacingThis =
                              toolMode === InteractionToolMode.PLACE_PIN &&
                              placingPinId === pin.id;
                            const isSelectedThis = selectedPinId === pin.id;
                            const rowClass = isPlacingThis
                              ? 'anatomy-pin-row placing'
                              : isSelectedThis
                                ? 'anatomy-pin-row selected'
                                : 'anatomy-pin-row';

                            return (
                              <button
                                key={pin.id}
                                type="button"
                                className={rowClass}
                                onClick={() => handleSelectChecklistPin(pin)}
                                title={pin.localizationNote}
                              >
                                <span
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    minWidth: 0,
                                  }}
                                >
                                  <span
                                    style={{
                                      color:
                                        meta.type === PinLayerType.TRP
                                          ? 'var(--text)'
                                          : meta.cssColor,
                                      fontWeight: 800,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {meta.symbol}
                                  </span>
                                  <span
                                    style={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {pin.label}
                                  </span>
                                </span>
                                <span
                                  className="muted"
                                  style={{ fontSize: '10px', flexShrink: 0 }}
                                >
                                  {isPlacingThis
                                    ? '待落點'
                                    : pin.status === PinStatus.PENDING
                                      ? '檢視資料'
                                      : '已定位'}
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </>
                  )}
                </section>

                {/* 點位／部位完整資料展示區（停靠左側時整合於此） */}
                {detailDockMode === AnatomyDetailDockMode.DOCKED_LEFT &&
                  (resolvedSelection !== null ? (
                    renderDetailPanel(AnatomyDetailDockMode.DOCKED_LEFT)
                  ) : (
                    <div
                      className="anatomy-box muted"
                      style={{
                        borderStyle: 'dashed',
                        fontSize: '12px',
                        lineHeight: 1.5,
                      }}
                    >
                      點擊上方清單點位或 3D 模型部位，即可在此檢視完整定位資料與關聯卡片（亦可拉出為獨立視窗）。
                    </div>
                  ))}

                {detailDockMode === AnatomyDetailDockMode.FLOATING &&
                  resolvedSelection !== null && (
                    <div className="anatomy-box">
                      <div className="anatomy-box-head">
                        <span
                          className="muted"
                          style={{ fontSize: '11px' }}
                        >
                          點位資料已拉出為獨立視窗
                        </span>
                        <button
                          type="button"
                          className="anatomy-btn on"
                          onClick={() => setDetailDockMode(AnatomyDetailDockMode.DOCKED_LEFT)}
                        >
                          停靠回左側
                        </button>
                      </div>
                    </div>
                  )}

                {/* 兩點貼面「骨度分寸」輔助測量尺（整合於標註區，預設折疊） */}
                <section
                  className="anatomy-box"
                  style={cunRuler.enabled ? { borderColor: 'var(--accent)' } : undefined}
                >
                  <div className="anatomy-box-head">
                    <h2 className="anatomy-box-title">骨度分寸尺（穴道／CC 定位）</h2>
                    <button
                      type="button"
                      className={`anatomy-btn${cunRuler.enabled ? ' on' : ''}`}
                      onClick={handleToggleCunRuler}
                    >
                      {cunRuler.enabled ? '關閉尺規' : '開啟尺規'}
                    </button>
                  </div>

                  {cunRuler.enabled && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        fontSize: '11px',
                      }}
                    >
                      <div className="anatomy-seg-grid cols-2">
                        <button
                          type="button"
                          className={`anatomy-btn${toolMode === InteractionToolMode.CUN_PICK_A ? ' on' : ''}`}
                          onClick={() => handleStartPickCunEnd(CunFromEnd.A)}
                        >
                          {toolMode === InteractionToolMode.CUN_PICK_A
                            ? '請點擊起點 A…'
                            : cunRuler.landmarkA !== null
                              ? '重設起點 A'
                              : '設起點 A'}
                        </button>
                        <button
                          type="button"
                          className={`anatomy-btn${toolMode === InteractionToolMode.CUN_PICK_B ? ' on' : ''}`}
                          onClick={() => handleStartPickCunEnd(CunFromEnd.B)}
                        >
                          {toolMode === InteractionToolMode.CUN_PICK_B
                            ? '請點擊終點 B…'
                            : cunRuler.landmarkB !== null
                              ? '重設終點 B'
                              : '設終點 B'}
                        </button>
                      </div>

                      {(cunRuler.landmarkA !== null || cunRuler.landmarkB !== null) && (
                        <div
                          className="anatomy-layer-item"
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '5px',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <span style={{ color: 'var(--accent)', fontWeight: 700 }}>A</span>
                            <input
                              type="text"
                              value={cunRuler.landmarkA?.name ?? ''}
                              disabled={cunRuler.landmarkA === null}
                              placeholder="尚未選取起點 A"
                              onChange={(e) =>
                                setCunRuler((prev) =>
                                  prev.landmarkA === null
                                    ? prev
                                    : {
                                        ...prev,
                                        landmarkA: { ...prev.landmarkA, name: e.target.value },
                                      },
                                )
                              }
                              style={{ flex: 1, minWidth: 0, fontSize: '11px' }}
                            />
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <span style={{ color: 'var(--warn)', fontWeight: 700 }}>B</span>
                            <input
                              type="text"
                              value={cunRuler.landmarkB?.name ?? ''}
                              disabled={cunRuler.landmarkB === null}
                              placeholder="尚未選取終點 B"
                              onChange={(e) =>
                                setCunRuler((prev) =>
                                  prev.landmarkB === null
                                    ? prev
                                    : {
                                        ...prev,
                                        landmarkB: { ...prev.landmarkB, name: e.target.value },
                                      },
                                )
                              }
                              style={{ flex: 1, minWidth: 0, fontSize: '11px' }}
                            />
                          </div>
                          <div className="anatomy-seg-grid cols-2">
                            <button
                              type="button"
                              className="anatomy-btn"
                              onClick={handleSwapCunLandmarks}
                              disabled={
                                cunRuler.landmarkA === null && cunRuler.landmarkB === null
                              }
                            >
                              對調 A / B
                            </button>
                            <button
                              type="button"
                              className="anatomy-btn danger-outline"
                              onClick={handleClearCunLandmarks}
                            >
                              清除基準點
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="anatomy-seg-grid cols-2">
                        <button
                          type="button"
                          className={`anatomy-btn${cunRuler.projectionMode === CunRulerProjectionMode.SURFACE ? ' on' : ''}`}
                          onClick={() =>
                            setCunRuler((prev) => ({
                              ...prev,
                              projectionMode: CunRulerProjectionMode.SURFACE,
                            }))
                          }
                        >
                          貼面體表尺
                        </button>
                        <button
                          type="button"
                          className={`anatomy-btn${cunRuler.projectionMode === CunRulerProjectionMode.STRAIGHT ? ' on' : ''}`}
                          onClick={() =>
                            setCunRuler((prev) => ({
                              ...prev,
                              projectionMode: CunRulerProjectionMode.STRAIGHT,
                            }))
                          }
                        >
                          直線骨性尺
                        </button>
                      </div>

                      <div className="anatomy-seg-grid cols-3">
                        {(
                          [
                            { id: CunRulerUnitMode.CUN, label: '同身寸' },
                            { id: CunRulerUnitMode.CM, label: '公分 (cm)' },
                            { id: CunRulerUnitMode.RATIO, label: '比例等分' },
                          ] as const
                        ).map((modeItem) => (
                          <button
                            key={modeItem.id}
                            type="button"
                            className={`anatomy-btn${cunRuler.unitMode === modeItem.id ? ' on' : ''}`}
                            onClick={() =>
                              setCunRuler((prev) => ({ ...prev, unitMode: modeItem.id }))
                            }
                          >
                            {modeItem.label}
                          </button>
                        ))}
                      </div>

                      {cunRuler.unitMode === CunRulerUnitMode.CUN && (
                        <>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span className="muted">1 寸 =</span>
                            <input
                              type="number"
                              min={1}
                              max={5}
                              step={0.1}
                              value={cunRuler.cmPerCun}
                              onChange={(e) => {
                                const val = Math.max(
                                  0.5,
                                  Math.min(10, Number(e.target.value) || DEFAULT_CM_PER_CUN),
                                );
                                setCunRuler((prev) => ({ ...prev, cmPerCun: val }));
                              }}
                              style={{
                                width: '58px',
                                fontSize: '11px',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            />
                            <span className="muted">cm</span>
                            <button
                              type="button"
                              className={`anatomy-btn${cunRuler.cmPerCun === 2.5 ? ' on' : ''}`}
                              title="臨床常規口算（2寸=5cm、3寸四指=7.5cm）"
                              onClick={() => setCunRuler((prev) => ({ ...prev, cmPerCun: 2.5 }))}
                            >
                              2.5
                            </button>
                            <button
                              type="button"
                              className={`anatomy-btn${cunRuler.cmPerCun === 2.3 ? ' on' : ''}`}
                              title="170cm 身高按骨度 75 寸折算（約 2.27 cm）"
                              onClick={() => setCunRuler((prev) => ({ ...prev, cmPerCun: 2.3 }))}
                            >
                              2.3
                            </button>
                          </div>

                          <div className="anatomy-seg-grid cols-2">
                            {CUN_DISTANCE_PRESETS.map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                className={`anatomy-btn${cunRuler.targetCun === preset.valueCun ? ' warn' : ''}`}
                                title={preset.hint}
                                onClick={() =>
                                  setCunRuler((prev) => ({ ...prev, targetCun: preset.valueCun }))
                                }
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </>
                      )}

                      {cunRuler.unitMode === CunRulerUnitMode.CM && (
                        <div className="anatomy-seg-grid cols-3">
                          {CM_DISTANCE_PRESETS.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              className={`anatomy-btn${cunRuler.targetCm === preset.valueCm ? ' warn' : ''}`}
                              onClick={() =>
                                setCunRuler((prev) => ({ ...prev, targetCm: preset.valueCm }))
                              }
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {cunRuler.unitMode === CunRulerUnitMode.RATIO && (
                        <>
                          <div className="anatomy-seg-grid cols-5">
                            {RATIO_PRESETS.map((preset) => {
                              const active =
                                cunRuler.ratioNumerator === preset.numerator &&
                                cunRuler.ratioDenominator === preset.denominator;
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  className={`anatomy-btn${active ? ' warn' : ''}`}
                                  onClick={() =>
                                    setCunRuler((prev) => ({
                                      ...prev,
                                      ratioNumerator: preset.numerator,
                                      ratioDenominator: preset.denominator,
                                    }))
                                  }
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>

                          <div
                            className="anatomy-layer-item"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <span className="muted">比例</span>
                            <input
                              type="number"
                              aria-label="比例分子"
                              min={0}
                              max={60}
                              step={0.5}
                              value={cunRuler.ratioNumerator}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                setCunRuler((prev) => ({ ...prev, ratioNumerator: val }));
                              }}
                              style={{
                                width: '56px',
                                fontSize: '11px',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            />
                            <strong>/</strong>
                            <input
                              type="number"
                              aria-label="比例分母"
                              min={1}
                              max={60}
                              step={1}
                              value={cunRuler.ratioDenominator}
                              onChange={(e) => {
                                const nextDen = Math.max(1, Number(e.target.value) || 1);
                                setCunRuler((prev) => ({
                                  ...prev,
                                  ratioDenominator: nextDen,
                                  ratioNumerator: Math.min(prev.ratioNumerator, nextDen),
                                }));
                              }}
                              style={{
                                width: '56px',
                                fontSize: '11px',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            />
                            <span
                              className="muted"
                              style={{ fontSize: '10px' }}
                            >
                              分子 / 分母
                            </span>
                          </div>
                        </>
                      )}

                      {cunRulerComputed !== null && (
                        <div
                          style={{
                            color: 'var(--accent)',
                            fontSize: '11px',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          A–B 尺長：{cunRulerComputed.rulerDistanceCm.toFixed(1)} cm（約{' '}
                          {(cunRulerComputed.rulerDistanceCm / cunRulerComputed.cmPerCun).toFixed(
                            1,
                          )}{' '}
                          寸）
                        </div>
                      )}

                      {cunRulerComputed !== null && (
                        <div
                          className={`anatomy-layer-item${cunRulerComputed.isOutOfRange ? ' error' : ''}`}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div className="anatomy-seg-grid cols-2">
                            <button
                              type="button"
                              className={`anatomy-btn${cunRuler.fromEnd === CunFromEnd.A ? ' on' : ''}`}
                              onClick={() =>
                                setCunRuler((prev) => ({ ...prev, fromEnd: CunFromEnd.A }))
                              }
                            >
                              自 A 起算
                            </button>
                            <button
                              type="button"
                              className={`anatomy-btn${cunRuler.fromEnd === CunFromEnd.B ? ' on' : ''}`}
                              onClick={() =>
                                setCunRuler((prev) => ({ ...prev, fromEnd: CunFromEnd.B }))
                              }
                            >
                              自 B 起算
                            </button>
                          </div>

                          {cunRuler.unitMode === CunRulerUnitMode.CUN && (
                            <div>
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  marginBottom: '2px',
                                  color: cunRulerComputed.isOutOfRange
                                    ? 'var(--danger)'
                                    : 'var(--warn)',
                                }}
                              >
                                <span>
                                  距離（約 {cunRulerComputed.targetDistanceCm.toFixed(1)} cm）
                                </span>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                  }}
                                >
                                  <input
                                    type="number"
                                    min={0}
                                    max={40}
                                    step={0.1}
                                    value={cunRuler.targetCun}
                                    onChange={(e) =>
                                      setCunRuler((prev) => ({
                                        ...prev,
                                        targetCun: Math.max(0, Number(e.target.value) || 0),
                                      }))
                                    }
                                    style={{
                                      width: '54px',
                                      fontSize: '11px',
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  />
                                  <span>寸</span>
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={Math.max(
                                  0.5,
                                  Math.floor(
                                    (cunRulerComputed.rulerDistanceCm /
                                      cunRulerComputed.cmPerCun) *
                                      2,
                                  ) / 2,
                                )}
                                step={0.5}
                                value={Math.min(
                                  cunRuler.targetCun,
                                  Math.max(
                                    0.5,
                                    Math.floor(
                                      (cunRulerComputed.rulerDistanceCm /
                                        cunRulerComputed.cmPerCun) *
                                        2,
                                    ) / 2,
                                  ),
                                )}
                                onChange={(e) =>
                                  setCunRuler((prev) => ({
                                    ...prev,
                                    targetCun: Number(e.target.value),
                                  }))
                                }
                                style={{ width: '100%' }}
                              />
                            </div>
                          )}

                          {cunRuler.unitMode === CunRulerUnitMode.CM && (
                            <div>
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  marginBottom: '2px',
                                  color: cunRulerComputed.isOutOfRange
                                    ? 'var(--danger)'
                                    : 'var(--warn)',
                                }}
                              >
                                <span>距離</span>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                  }}
                                >
                                  <input
                                    type="number"
                                    min={0}
                                    max={150}
                                    step={0.5}
                                    value={cunRuler.targetCm}
                                    onChange={(e) =>
                                      setCunRuler((prev) => ({
                                        ...prev,
                                        targetCm: Math.max(0, Number(e.target.value) || 0),
                                      }))
                                    }
                                    style={{
                                      width: '56px',
                                      fontSize: '11px',
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  />
                                  <span>cm</span>
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={Math.max(
                                  0.5,
                                  Number(cunRulerComputed.rulerDistanceCm.toFixed(1)),
                                )}
                                step={0.5}
                                value={Math.min(
                                  cunRuler.targetCm,
                                  Math.max(
                                    0.5,
                                    Number(cunRulerComputed.rulerDistanceCm.toFixed(1)),
                                  ),
                                )}
                                onChange={(e) =>
                                  setCunRuler((prev) => ({
                                    ...prev,
                                    targetCm: Number(e.target.value),
                                  }))
                                }
                                style={{ width: '100%' }}
                              />
                            </div>
                          )}

                          {cunRuler.unitMode === CunRulerUnitMode.RATIO && (
                            <div style={{ fontSize: '11px', color: 'var(--warn)' }}>
                              落點位置：{cunRuler.ratioNumerator} / {cunRuler.ratioDenominator}
                              （約 {cunRulerComputed.targetDistanceCm.toFixed(1)} cm）
                            </div>
                          )}

                          {cunRulerComputed.isOutOfRange && (
                            <div className="anatomy-callout danger">
                              {cunRuler.unitMode === CunRulerUnitMode.RATIO
                                ? '分子不可大於分母，請調整比例數值。'
                                : `目標距離 (${cunRulerComputed.targetDistanceCm.toFixed(1)} cm) 超出目前 A–B 尺長 (${cunRulerComputed.rulerDistanceCm.toFixed(1)} cm)，請將遠端點往外延伸。`}
                            </div>
                          )}

                          <input
                            type="text"
                            placeholder="定位備註（選填，如：腕橫紋上 2 寸）"
                            value={cunRuler.note}
                            onChange={(e) =>
                              setCunRuler((prev) => ({ ...prev, note: e.target.value }))
                            }
                            style={{ fontSize: '11px' }}
                          />

                          <select
                            aria-label="選擇要落於此量尺刻度的點位"
                            value={cunTargetPinId}
                            onChange={(e) => setCunTargetPinId(e.target.value)}
                            style={{ fontSize: '11px' }}
                          >
                            <option value="">-- 選擇要落點的穴道／CC 點 --</option>
                            {pins
                              .filter(
                                (p) =>
                                  p.layerType === PinLayerType.ACUPOINT ||
                                  p.layerType === PinLayerType.CC,
                              )
                              .map((p) => (
                                <option
                                  key={p.id}
                                  value={p.id}
                                >
                                  {p.status === PinStatus.PLACED ? '✓ ' : '○ '}
                                  {p.label}
                                </option>
                              ))}
                          </select>

                          <button
                            type="button"
                            className="anatomy-btn warn"
                            onClick={handlePlacePinAtCunTarget}
                            disabled={cunTargetPinId.length === 0 || cunRulerComputed.isOutOfRange}
                          >
                            落點至黃色刻度並儲存定位
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>

          <div
            className="anatomy-sidebar-resizer"
            onMouseDown={startResizeSidebar}
            title="拖曳調整左側工作台寬度"
          />
        </aside>
      )}

      {/* 中央 3D 檢視畫布與浮動控制列 */}
      <section className="anatomy-stage">
        <AnatomyViewport activeReferredZones={activeReferredZones} activeSequence={activeSequence} cameraPresetRequest={cameraPresetRequest} colorMode={colorMode} cunRuler={cunRuler} focusSelectedNonce={focusSelectedNonce} hiddenMeshNames={hiddenMeshNames} muscleIsolate={muscleIsolate} navigationMode={effectiveNavigationMode} onCunRulerComputed={setCunRulerComputed} onHoverChange={setHoverTarget} onLayerStateChange={handleLayerStateChange} onMovePinAtSurface={handleMovePinAtSurface} onPaintReferredStroke={handlePaintReferredStroke} onPickCunLandmark={handlePickCunLandmark} onPinDisambiguate={setDisambiguationMenu} onPlacePinAtSurface={handlePlacePinAtSurface} onSelect={handleSelectFromViewport} paintBrushActive={isPaintBrushActive} paintLevel={paintLevel} paintRadius={paintRadius} parentLayerVisibility={effectiveParentLayerVisibility} pinFocusMode={pinFocusMode} pinMarkerScale={pinMarkerScale} pins={pins} retryTokens={retryTokens} selectedMeshLayerId={selectedMeshLayerId} selectedMeshName={selectedMeshName} selectedPinId={selectedPinId} subLayerOpacities={subLayerOpacities} subLayerVisibility={subLayerVisibility} toolMode={toolMode} visiblePinTypes={visiblePinTypes}/>

        {/* 左側工作台收合時左上角精簡膠囊列 */}
        {!sidebarOpen && (
          <div
            className="anatomy-float-pill"
            style={{ top: '12px', left: '12px', zIndex: 20 }}
          >
            <button
              type="button"
              className="anatomy-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="展開左側面板"
              title="展開左側面板"
            >
              <PanelOpenIcon/>
              <span>展開面板</span>
            </button>
            {onBackToBoard !== undefined && (
              <button
                type="button"
                className="anatomy-btn"
                onClick={onBackToBoard}
                title="返回白板筆記"
              >
                <ArrowLeftIcon/>
                <span>返回白板</span>
              </button>
            )}
          </div>
        )}

        {/* 工具模式頂部極簡單行狀態條 */}
        {toolMode !== InteractionToolMode.INSPECT && (
          <div
            role="status"
            className={statusStripClass}
          >
            <span>
              {toolMode === InteractionToolMode.PLACE_PIN
                ? `落點模式：點擊 3D 模型表面放置「${placingPin?.label ?? ''}」`
                : toolMode === InteractionToolMode.CUN_PICK_A
                  ? '骨度尺：請點擊 3D 模型表面設定「起點 A」基準點'
                  : toolMode === InteractionToolMode.CUN_PICK_B
                    ? '骨度尺：請點擊 3D 模型表面設定「終點 B」基準點'
                    : `轉移痛繪製（${paintLevel === ReferredPainLevel.ERASE ? '橡皮擦' : paintLevel === ReferredPainLevel.ESSENTIAL ? '核心密集' : '擴散稀疏'}・${(paintRadius * 100).toFixed(1)}cm）：左鍵按住塗抹・空白鍵＋左鍵旋轉・右鍵平移`}
            </span>
            <button
              type="button"
              className="anatomy-btn"
              onClick={handleCancelToolMode}
            >
              完成 / 取消 (Esc)
            </button>
          </div>
        )}

        {/* 密集重疊區點位消歧浮動選單 */}
        {disambiguationMenu !== null && (
          <div
            role="menu"
            aria-label="重疊點位選擇清單"
            className="anatomy-disambig-menu"
            style={{
              left: `${Math.max(8, disambiguationMenu.x + 8)}px`,
              top: `${Math.max(8, disambiguationMenu.y + 8)}px`,
            }}
          >
            <div
              className="muted"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '11px',
                padding: '2px 4px',
              }}
            >
              <span>此處有 {disambiguationMenu.pinIds.length} 個重疊點位</span>
              <button
                type="button"
                className="anatomy-btn"
                onClick={() => setDisambiguationMenu(null)}
              >
                關閉
              </button>
            </div>
            {disambiguationMenu.pinIds.map((id) => {
              const matched = pins.find((p) => p.id === id);
              if (matched === undefined) {
                return null;
              }
              const meta = PIN_LAYER_META[matched.layerType];
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  className="anatomy-pin-row"
                  onClick={() => {
                    handleSelectFromViewport({ kind: SelectionKind.PIN, pin: matched });
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <span
                      style={{
                        color:
                          meta.type === PinLayerType.TRP ? 'var(--text)' : meta.cssColor,
                        fontWeight: 800,
                      }}
                    >
                      {meta.symbol}
                    </span>
                    <span>{matched.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* 右上角操控模式與視角快速切換列 */}
        <div
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <div
            role="group"
            aria-label="滑鼠左鍵操控模式"
            className="anatomy-float-pill"
            style={{ position: 'static' }}
          >
            <button
              type="button"
              className={`anatomy-btn${effectiveNavigationMode === NavigationMode.ROTATE ? ' on' : ''}`}
              onClick={() => setNavigationMode(NavigationMode.ROTATE)}
            >
              旋轉
            </button>
            <button
              type="button"
              className={`anatomy-btn${effectiveNavigationMode === NavigationMode.PAN ? ' on' : ''}`}
              onClick={() => setNavigationMode(NavigationMode.PAN)}
              title="平移（或按住空白鍵暫時切換）"
            >
              平移
            </button>
          </div>

          <div
            role="group"
            aria-label="視角方向切換"
            className="anatomy-float-pill"
            style={{ position: 'static' }}
          >
            {CAMERA_BUTTONS.map((btn) => (
              <button
                key={btn.id}
                type="button"
                className="anatomy-btn"
                onClick={() => handleRequestCamera(btn.id)}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {/* 肌肉獨顯／聚焦控制列 */}
        {muscleIsolate !== null && (
          <div
            role="region"
            aria-label="肌肉獨顯控制列"
            className="anatomy-isolate-bar"
          >
            <span className="anatomy-isolate-title" title={muscleIsolate.targetMeshName}>
              獨顯：{isolateTargetZhName}
            </span>
            <div className="anatomy-isolate-group" role="group" aria-label="其餘肌肉顯示方式">
              <button
                type="button"
                className={`anatomy-btn${muscleIsolate.othersMode === IsolateOthersMode.DIM ? ' on' : ''}`}
                onClick={() =>
                  setMuscleIsolate((cur) =>
                    cur !== null ? { ...cur, othersMode: IsolateOthersMode.DIM } : cur,
                  )
                }
              >
                淡化其餘
              </button>
              <button
                type="button"
                className={`anatomy-btn${muscleIsolate.othersMode === IsolateOthersMode.HIDE ? ' on' : ''}`}
                onClick={() =>
                  setMuscleIsolate((cur) =>
                    cur !== null ? { ...cur, othersMode: IsolateOthersMode.HIDE } : cur,
                  )
                }
              >
                隱形其餘
              </button>
            </div>
            <label className="anatomy-isolate-slider">
              <span>不透明度 {Math.round(muscleIsolate.othersOpacity * 100)}%</span>
              <input
                type="range"
                aria-label="其餘肌肉不透明度"
                min={ISOLATE_MIN_OPACITY}
                max={ISOLATE_MAX_OPACITY}
                step={0.05}
                value={muscleIsolate.othersOpacity}
                onChange={(event) => {
                  const nextOpacity = Number(event.target.value);
                  setMuscleIsolate((cur) =>
                    cur !== null
                      ? {
                          ...cur,
                          othersMode: IsolateOthersMode.DIM,
                          othersOpacity: nextOpacity,
                        }
                      : cur,
                  );
                }}
              />
            </label>
            <label className="anatomy-isolate-check">
              <input
                type="checkbox"
                checked={muscleIsolate.keepSkeleton}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setMuscleIsolate((cur) =>
                    cur !== null ? { ...cur, keepSkeleton: checked } : cur,
                  );
                }}
              />
              <span>保留骨骼</span>
            </label>
            {isolateHasContralateral && (
              <label className="anatomy-isolate-check">
                <input
                  type="checkbox"
                  checked={muscleIsolate.includeContralateral}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setMuscleIsolate((cur) =>
                      cur !== null ? { ...cur, includeContralateral: checked } : cur,
                    );
                  }}
                />
                <span>含對側</span>
              </label>
            )}
            <button
              type="button"
              className="anatomy-btn danger-outline"
              onClick={() => setMuscleIsolate(null)}
              title="退出獨顯 (Esc)"
            >
              退出獨顯
            </button>
          </div>
        )}

        {/* 左下角操控提示 */}
        <div className="anatomy-hint-pill">
          {effectiveNavigationMode === NavigationMode.PAN
            ? '左鍵平移｜右鍵旋轉｜滾輪朝游標縮放｜雙擊部位聚焦'
            : '左鍵旋轉｜右鍵平移｜按住空白鍵平移｜滾輪朝游標縮放｜雙擊部位聚焦'}
        </div>

        {/* 底部中央 Hover 部位中英即時提示膠囊 */}
        {hoverDisplay !== null && (
          <div
            role="status"
            className="anatomy-hover-pill"
          >
            <span
              style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: hoverDisplay.color,
                display: 'inline-block',
              }}
            />
            <span>{hoverDisplay.primary}</span>
            {hoverDisplay.secondary !== null && (
              <span
                className="muted"
                style={{ fontSize: '11px' }}
              >
                {hoverDisplay.secondary}
              </span>
            )}
          </div>
        )}
      </section>

      {/* 點位／部位完整資料區（獨立浮動視窗模式） */}
      {detailDockMode === AnatomyDetailDockMode.FLOATING &&
        resolvedSelection !== null &&
        renderDetailPanel(AnatomyDetailDockMode.FLOATING)}
    </div>
  );
};

export default AnatomyPage;