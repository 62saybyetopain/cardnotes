/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomyCatalog.ts
 * @depends-on src/features/anatomy/anatomySequences.ts
 * @depends-on src/features/anatomy/anatomyPinDetails.ts
 * @depends-on src/components/Markdown.tsx
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANATOMY_SUB_LAYER_CONFIGS,
  AnatomyCardSummary,
  AnatomyDetailDockMode,
  AnatomyLayerId,
  AnatomyPin,
  AnatomySelection,
  AnatomySubLayerId,
  InteractionToolMode,
  MAX_REFERRED_SPOTS,
  MUSCLE_FUNCTION_META,
  MeshDictionaryEntry,
  PIN_LAYER_META,
  PinLayerType,
  PinSide,
  PinStatus,
  ReferredPainLevel,
  ReferredPainSpot,
  SelectionKind,
} from './anatomyTypes';
import { resolveMuscleFunction, translateAnatomyName } from './anatomyCatalog';
import { findSequencesForMesh } from './anatomySequences';
import { formatCunRefSummary } from './anatomyCunRuler';
import { resolvePinReferenceDetails } from './anatomyPinDetails';
import { api } from '../../api';
import { Markdown } from '../../components/Markdown';

export interface AnatomyCardDrawerProps {
  readonly selection: AnatomySelection | null;
  readonly meshEntry: MeshDictionaryEntry | null;
  readonly relatedCards: readonly AnatomyCardSummary[];
  readonly suggestedCards?: readonly AnatomyCardSummary[];
  readonly cardsLoading?: boolean;
  readonly cardsError?: string | null;
  readonly cardSearchQuery?: string;
  readonly cardSearchResults?: readonly AnatomyCardSummary[];
  readonly cardSearching?: boolean;
  readonly toolMode: InteractionToolMode;
  readonly paintLevel: ReferredPainLevel;
  readonly paintRadius: number;
  readonly dockMode?: AnatomyDetailDockMode;
  readonly cardSyncTick?: number;
  readonly muscleTrPs?: readonly AnatomyPin[];
  readonly muscleReferredZones?: readonly ReferredPainSpot[];
  readonly onSelectPin?: (pin: AnatomyPin) => void;
  readonly onChangeDockMode?: (mode: AnatomyDetailDockMode) => void;
  readonly onClose: () => void;
  readonly onFocusSelection?: () => void;
  readonly isMeshIsolated?: boolean;
  readonly onToggleIsolateMesh?: (meshName: string) => void;
  readonly onHideMesh?: (meshName: string) => void;
  readonly onSelectSequence?: (sequenceId: string) => void;
  readonly onStartRepositionPin?: (pinId: string) => void;
  readonly onLocatePinWithCunRuler?: (pin: AnatomyPin) => void;
  readonly onReplayCunRuler?: (pin: AnatomyPin) => void;
  readonly onMirrorPin?: (pinId: string) => void;
  readonly onDeleteOrResetPin?: (pinId: string) => void;
  readonly onTogglePaintReferred?: () => void;
  readonly onChangePaintLevel?: (level: ReferredPainLevel) => void;
  readonly onChangePaintRadius?: (radius: number) => void;
  readonly onUndoReferredSpot?: (pinId: string) => void;
  readonly onClearReferredZones?: (pinId: string) => void;
  readonly onQuickCreatePinOnMesh?: (meshName: string, layerType: PinLayerType) => void;
  readonly onCardSearchChange?: (query: string) => void;
  readonly onBindCardToPin?: (pinId: string, cardId: string) => void;
  readonly onUnbindCardFromPin?: (pinId: string, cardId: string) => void;
  readonly onOpenCard?: (cardId: string) => void;
}

interface FloatRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const FLOAT_RECT_STORAGE_KEY = 'cardboard:anatomy-detail-float-v1';
const DEFAULT_FLOAT_W = 310;
const MIN_FLOAT_W = 240;
const MIN_FLOAT_H = 260;
const DEFAULT_CARD_EXPANDED_H = 230;
const MIN_CARD_EXPANDED_H = 120;
const MAX_CARD_EXPANDED_H = 640;

function getDefaultFloatRect(): FloatRect {
  return {
    x: Math.max(24, window.innerWidth - DEFAULT_FLOAT_W - 20),
    y: 62,
    width: DEFAULT_FLOAT_W,
    height: Math.min(620, Math.max(380, window.innerHeight - 110)),
  };
}

function clampFloatRect(rect: FloatRect): FloatRect {
  const maxW = Math.max(MIN_FLOAT_W, window.innerWidth - 24);
  const maxH = Math.max(MIN_FLOAT_H, window.innerHeight - 24);
  const width = Math.min(maxW, Math.max(MIN_FLOAT_W, Math.round(rect.width)));
  const height = Math.min(maxH, Math.max(MIN_FLOAT_H, Math.round(rect.height)));
  const maxX = Math.max(12, window.innerWidth - width - 12);
  const maxY = Math.max(12, window.innerHeight - 56);
  const x = Math.min(maxX, Math.max(12, Math.round(rect.x)));
  const y = Math.min(maxY, Math.max(12, Math.round(rect.y)));
  return { x, y, width, height };
}

function loadInitialFloatRect(): FloatRect {
  const fallback = getDefaultFloatRect();
  try {
    const raw = window.localStorage.getItem(FLOAT_RECT_STORAGE_KEY);
    if (!raw) return clampFloatRect(fallback);
    const parsed = JSON.parse(raw) as Partial<FloatRect>;
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      typeof parsed.width === 'number' &&
      typeof parsed.height === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.width) &&
      Number.isFinite(parsed.height)
    ) {
      return clampFloatRect({
        x: parsed.x,
        y: parsed.y,
        width: parsed.width,
        height: parsed.height,
      });
    }
  } catch {
    return clampFloatRect(fallback);
  }
  return clampFloatRect(fallback);
}

function isMuscleSubLayer(subLayerId: AnatomySubLayerId): boolean {
  return (
    subLayerId === AnatomySubLayerId.MUSCLE_SUPERFICIAL ||
    subLayerId === AnatomySubLayerId.MUSCLE_MIDDLE ||
    subLayerId === AnatomySubLayerId.MUSCLE_DEEP
  );
}

function PopoutIcon() {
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
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

function DockLeftIcon() {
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
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="9" y1="3" x2="9" y2="21" />
      <polyline points="16 15 13 12 16 9" />
    </svg>
  );
}

function CloseIcon() {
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
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function ChevronIcon({ down }: { readonly down: boolean }) {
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
      {down ? <polyline points="6 9 12 15 18 9" /> : <polyline points="6 15 12 9 18 15" />}
    </svg>
  );
}

interface ExpandableCardProps {
  readonly card: AnatomyCardSummary;
  readonly suggested?: boolean;
  readonly isExpanded: boolean;
  readonly expandedHeight: number;
  readonly fullBody?: string;
  readonly bodyLoading?: boolean;
  readonly bodyError?: string | null;
  readonly alreadyBound?: boolean;
  readonly onToggleExpand: (cardId: string) => void;
  readonly onChangeHeight: (cardId: string, nextHeight: number) => void;
  readonly onOpenCard?: (cardId: string) => void;
  readonly onBind?: (cardId: string) => void;
  readonly onUnbind?: (cardId: string) => void;
}

const ExpandableAnatomyCard: React.FC<ExpandableCardProps> = ({
  card,
  suggested = false,
  isExpanded,
  expandedHeight,
  fullBody,
  bodyLoading = false,
  bodyError = null,
  alreadyBound = false,
  onToggleExpand,
  onChangeHeight,
  onOpenCard,
  onBind,
  onUnbind,
}) => {
  const startResize = useCallback(
    (event: React.MouseEvent | React.TouchEvent) => {
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      const startY = 'touches' in event ? event.touches[0].clientY : event.clientY;
      const startH = expandedHeight;

      const onMove = (ev: MouseEvent | TouchEvent) => {
        if (ev.cancelable) ev.preventDefault();
        const curY = 'touches' in ev ? ev.touches[0].clientY : ev.clientY;
        const nextH = Math.min(
          MAX_CARD_EXPANDED_H,
          Math.max(MIN_CARD_EXPANDED_H, Math.round(startH + (curY - startY))),
        );
        onChangeHeight(card.id, nextH);
      };

      const onEnd = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onEnd);
        window.removeEventListener('touchmove', onMove);
        window.removeEventListener('touchend', onEnd);
        window.removeEventListener('touchcancel', onEnd);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onEnd);
      window.addEventListener('touchmove', onMove, { passive: false });
      window.addEventListener('touchend', onEnd);
      window.addEventListener('touchcancel', onEnd);
    },
    [card.id, expandedHeight, onChangeHeight],
  );

  const resolvedBody = fullBody ?? card.body ?? card.excerpt;

  return (
    <article
      className={`anatomy-card-item${isExpanded ? ' expanded' : ''}${suggested ? ' suggested' : ''}`}
      style={isExpanded ? { height: `${expandedHeight}px` } : undefined}
    >
      <div className="anatomy-card-head">
        <h3 className="anatomy-card-title">{card.title || '（無標題卡片）'}</h3>
        <div className="anatomy-card-head-actions">
          {onOpenCard !== undefined && (
            <button
              type="button"
              onClick={() => onOpenCard(card.id)}
              title="於 3D 解剖浮層開啟編輯"
            >
              編輯
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleExpand(card.id)}
            aria-expanded={isExpanded}
          >
            {isExpanded ? '收合' : '展開'}
          </button>
          {onUnbind !== undefined && (
            <button
              type="button"
              className="unbind"
              onClick={() => onUnbind(card.id)}
            >
              解綁
            </button>
          )}
          {onBind !== undefined && (
            <button
              type="button"
              className={alreadyBound ? undefined : 'bind'}
              disabled={alreadyBound}
              onClick={() => onBind(card.id)}
            >
              {alreadyBound ? '已綁定' : '綁定'}
            </button>
          )}
        </div>
      </div>

      {!isExpanded && card.excerpt.length > 0 && (
        <p className="anatomy-card-excerpt">{card.excerpt}</p>
      )}

      {isExpanded && (
        <div className="anatomy-card-body">
          {bodyLoading && <div className="muted">載入完整內文中…</div>}
          {!bodyLoading && bodyError !== null && (
            <div className="anatomy-callout danger">{bodyError}</div>
          )}
          {!bodyLoading && bodyError === null && (
            resolvedBody.trim().length > 0 ? (
              <Markdown onOpenCard={onOpenCard} source={resolvedBody}/>
            ) : (
              <span className="muted">（空白內文）</span>
            )
          )}
        </div>
      )}

      {card.tags.length > 0 && (
        <div className="anatomy-card-tags">
          {card.tags.map((tag) => (
            <span
              key={tag}
              className="facet-badge"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {isExpanded && (
        <div
          className="anatomy-card-resizer"
          onMouseDown={startResize}
          onTouchStart={startResize}
          title="按住拖曳調整卡片展開高度"
          aria-label="調整卡片展開高度"
        >
          <span className="anatomy-card-resizer-bar" />
        </div>
      )}
    </article>
  );
};

export const AnatomyCardDrawer: React.FC<AnatomyCardDrawerProps> = ({
  selection,
  meshEntry,
  relatedCards,
  suggestedCards = [],
  cardsLoading = false,
  cardsError = null,
  cardSearchQuery = '',
  cardSearchResults = [],
  cardSearching = false,
  toolMode,
  paintLevel,
  paintRadius,
  dockMode,
  cardSyncTick = 0,
  muscleTrPs = [],
  muscleReferredZones,
  onSelectPin,
  onChangeDockMode,
  onClose,
  onFocusSelection,
  isMeshIsolated = false,
  onToggleIsolateMesh,
  onHideMesh,
  onSelectSequence,
  onStartRepositionPin,
  onLocatePinWithCunRuler,
  onReplayCunRuler,
  onMirrorPin,
  onDeleteOrResetPin,
  onTogglePaintReferred,
  onChangePaintLevel,
  onChangePaintRadius,
  onUndoReferredSpot,
  onClearReferredZones,
  onQuickCreatePinOnMesh,
  onCardSearchChange,
  onBindCardToPin,
  onUnbindCardFromPin,
  onOpenCard,
}) => {
  const [floatRect, setFloatRect] = useState<FloatRect>(loadInitialFloatRect);
  const [floatCollapsed, setFloatCollapsed] = useState<boolean>(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const [loadedBodies, setLoadedBodies] = useState<Record<string, string>>({});
  const [loadingBodyIds, setLoadingBodyIds] = useState<Set<string>>(() => new Set());
  const [bodyErrors, setBodyErrors] = useState<Record<string, string>>({});
  const floatRectRef = useRef<FloatRect>(floatRect);
  floatRectRef.current = floatRect;

  const isFloating = dockMode === AnatomyDetailDockMode.FLOATING;
  const isLegacyRightDocked = dockMode === undefined;

  useEffect(() => {
    setLoadedBodies({});
    setBodyErrors({});
  }, [cardSyncTick]);

  const selectionKey =
    selection === null
      ? ''
      : selection.kind === SelectionKind.PIN
        ? `pin:${selection.pin.id}`
        : `mesh:${selection.meshName}`;

  useEffect(() => {
    setExpandedIds(new Set());
  }, [selectionKey]);

  useEffect(() => {
    if (!isFloating) return;
    const onWindowResize = () => {
      setFloatRect((prev) => clampFloatRect(prev));
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [isFloating]);

  const persistFloatRect = useCallback((rect: FloatRect) => {
    try {
      window.localStorage.setItem(FLOAT_RECT_STORAGE_KEY, JSON.stringify(rect));
    } catch {
      return;
    }
  }, []);

  const startDragFloat = useCallback(
    (event: React.MouseEvent) => {
      if (!isFloating) return;
      if ((event.target as HTMLElement).closest('button') !== null) return;
      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      const origin = floatRectRef.current;

      const onMove = (ev: MouseEvent) => {
        const next = clampFloatRect({
          ...origin,
          x: origin.x + (ev.clientX - startX),
          y: origin.y + (ev.clientY - startY),
        });
        setFloatRect(next);
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        persistFloatRect(floatRectRef.current);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [isFloating, persistFloatRect],
  );

  const startResizeFloat = useCallback(
    (direction: 'w' | 'e' | 's' | 'sw' | 'se', event: React.MouseEvent) => {
      if (!isFloating) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startY = event.clientY;
      const origin = floatRectRef.current;
      const isCorner = direction === 'sw' || direction === 'se';
      let didDrag = false;

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.hypot(dx, dy) > 4) {
          didDrag = true;
        }
        if (!didDrag) {
          return;
        }
        let nextX = origin.x;
        let nextWidth = origin.width;
        if (direction === 'e' || direction === 'se') {
          nextWidth = origin.width + dx;
        } else if (direction === 'w' || direction === 'sw') {
          const rightEdge = origin.x + origin.width;
          const maxLeftW = Math.max(MIN_FLOAT_W, rightEdge - 12);
          nextWidth = Math.min(maxLeftW, Math.max(MIN_FLOAT_W, Math.round(origin.width - dx)));
          nextX = rightEdge - nextWidth;
        }
        const nextHeight =
          direction === 's' || direction === 'se' || direction === 'sw'
            ? origin.height + dy
            : origin.height;
        setFloatRect(
          clampFloatRect({
            ...origin,
            x: nextX,
            width: nextWidth,
            height: nextHeight,
          }),
        );
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (isCorner && !didDrag) {
          const resetRect = clampFloatRect(getDefaultFloatRect());
          setFloatRect(resetRect);
          persistFloatRect(resetRect);
          return;
        }
        persistFloatRect(floatRectRef.current);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [isFloating, persistFloatRect],
  );

  const allCardsById = useMemo(() => {
    const map = new Map<string, AnatomyCardSummary>();
    for (const c of relatedCards) map.set(c.id, c);
    for (const c of suggestedCards) if (!map.has(c.id)) map.set(c.id, c);
    for (const c of cardSearchResults) if (!map.has(c.id)) map.set(c.id, c);
    return map;
  }, [relatedCards, suggestedCards, cardSearchResults]);

  const handleToggleExpandCard = useCallback(
    (cardId: string) => {
      const willExpand = !expandedIds.has(cardId);
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(cardId)) next.delete(cardId);
        else next.add(cardId);
        return next;
      });
      if (!willExpand) return;

      const target = allCardsById.get(cardId);
      if (
        (target?.body !== undefined && target.body.length > 0) ||
        loadedBodies[cardId] !== undefined ||
        loadingBodyIds.has(cardId)
      ) {
        return;
      }

      setLoadingBodyIds((prev) => new Set(prev).add(cardId));
      setBodyErrors((prev) => {
        if (prev[cardId] === undefined) return prev;
        const next = { ...prev };
        delete next[cardId];
        return next;
      });

      void api
        .getCard(cardId)
        .then((detail) => {
          setLoadedBodies((prev) => ({ ...prev, [cardId]: detail.body }));
        })
        .catch((err) => {
          setBodyErrors((prev) => ({
            ...prev,
            [cardId]: `讀取卡片全文失敗：${err instanceof Error ? err.message : String(err)}`,
          }));
        })
        .finally(() => {
          setLoadingBodyIds((prev) => {
            const next = new Set(prev);
            next.delete(cardId);
            return next;
          });
        });
    },
    [allCardsById, expandedIds, loadedBodies, loadingBodyIds],
  );

  const handleChangeCardHeight = useCallback((cardId: string, nextHeight: number) => {
    setCardHeights((prev) => (prev[cardId] === nextHeight ? prev : { ...prev, [cardId]: nextHeight }));
  }, []);

  if (selection === null) {
    return null;
  }

  const isPin = selection.kind === SelectionKind.PIN;
  const pin = selection.kind === SelectionKind.PIN ? selection.pin : null;
  const pinDetails = pin !== null ? resolvePinReferenceDetails(pin) : null;
  const subLayerConfig =
    selection.kind === SelectionKind.PIN
      ? undefined
      : ANATOMY_SUB_LAYER_CONFIGS.find((c) => c.id === selection.subLayerId);

  const layerLabel =
    selection.kind === SelectionKind.PIN
      ? `${PIN_LAYER_META[selection.pin.layerType].symbol} ${PIN_LAYER_META[selection.pin.layerType].label}`
      : subLayerConfig?.label ?? selection.layerId;

  const translatedInfo =
    selection.kind === SelectionKind.PIN ? null : translateAnatomyName(selection.meshName);
  const primaryTitle =
    selection.kind === SelectionKind.PIN
      ? selection.pin.label
      : meshEntry?.zhName ?? translatedInfo?.zhName ?? selection.meshName;

  const meshDisplayName =
    selection.kind === SelectionKind.PIN
      ? selection.pin.meshName.length > 0
        ? `${translateAnatomyName(selection.pin.meshName).zhName}（${selection.pin.meshName}）`
        : '尚未綁定解剖部位'
      : selection.meshName;

  const muscleFunctionType =
    selection.kind === SelectionKind.MESH && isMuscleSubLayer(selection.subLayerId)
      ? resolveMuscleFunction(selection.meshName)
      : null;

  const sequenceMemberships = findSequencesForMesh(
    selection.kind === SelectionKind.PIN ? selection.pin.meshName : selection.meshName,
  );

  const activeReferredList = muscleReferredZones ?? pin?.referredZones ?? [];
  const targetMeshNameForTrP =
    selection.kind === SelectionKind.MESH
      ? selection.meshName
      : pin !== null && pin.layerType === PinLayerType.TRP
        ? pin.meshName
        : '';
  const isMuscleMeshSelected =
    selection.kind === SelectionKind.MESH && isMuscleSubLayer(selection.subLayerId);
  const canEditMuscleReferred =
    (pin !== null && pin.layerType === PinLayerType.TRP) ||
    (!isPin && muscleTrPs.length > 0);
  const referredAnchorPinId = pin?.id ?? muscleTrPs[0]?.id ?? null;
  const isPaintingReferred =
    canEditMuscleReferred && toolMode === InteractionToolMode.PAINT_REFERRED;

  const coreCount = activeReferredList.filter(
    (z) => z.level === ReferredPainLevel.ESSENTIAL,
  ).length;
  const spilloverCount = activeReferredList.filter(
    (z) => z.level === ReferredPainLevel.SPILLOVER,
  ).length;
  const showMuscleTrPSection =
    (pin !== null && pin.layerType === PinLayerType.TRP) ||
    isMuscleMeshSelected ||
    muscleTrPs.length > 0;
  const hasReferenceSection =
    pin !== null || sequenceMemberships.length > 0 || showMuscleTrPSection;

  const panelClassName = [
    'anatomy-detail-panel',
    isFloating ? 'floating' : isLegacyRightDocked ? 'docked-right' : 'docked-left',
    isFloating && floatCollapsed ? 'collapsed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const floatingStyle: React.CSSProperties | undefined = isFloating
    ? {
        left: `${floatRect.x}px`,
        top: `${floatRect.y}px`,
        width: `${floatRect.width}px`,
        height: floatCollapsed ? 'auto' : `${floatRect.height}px`,
      }
    : undefined;

  return (
    <aside
      aria-label="點位與部位完整資料區"
      className={panelClassName}
      style={floatingStyle}
    >
      <div
        className={`anatomy-detail-titlebar${isFloating ? ' draggable' : ''}`}
        onMouseDown={isFloating ? startDragFloat : undefined}
        title={isFloating ? '按住拖曳移動視窗位置' : undefined}
      >
        <div className="anatomy-detail-titlebar-left">
          <span>{isFloating ? primaryTitle : isPin ? '點位完整資料' : '部位完整資料'}</span>
        </div>
        <div className="anatomy-detail-titlebar-actions">
          {isFloating && (
            <button
              type="button"
              onClick={() => setFloatCollapsed((v) => !v)}
              title={floatCollapsed ? '展開視窗內容' : '折疊為標題列'}
              aria-label={floatCollapsed ? '展開視窗內容' : '折疊為標題列'}
            >
              <ChevronIcon down={floatCollapsed}/>
            </button>
          )}
          {onChangeDockMode !== undefined && (
            <button
              type="button"
              onClick={() => {
                setFloatCollapsed(false);
                onChangeDockMode(
                  isFloating ? AnatomyDetailDockMode.DOCKED_LEFT : AnatomyDetailDockMode.FLOATING,
                );
              }}
              title={isFloating ? '停靠回左側工作台' : '拉出為獨立浮動視窗'}
            >
              {isFloating ? <DockLeftIcon/> : <PopoutIcon/>}
              <span>{isFloating ? '停靠左側' : '拉出視窗'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉資料區"
            title="關閉資料區"
          >
            <CloseIcon/>
          </button>
        </div>
      </div>

      {(!isFloating || !floatCollapsed) && (
        <div className="anatomy-detail-scroll">
          <div className="anatomy-detail-summary">
            <div className="anatomy-detail-badges">
              <span className="anatomy-pill">{layerLabel}</span>
              {pin !== null && (
                <span
                  className={`anatomy-pill ${pin.status === PinStatus.PLACED ? 'placed' : 'pending'}`}
                >
                  {pin.status === PinStatus.PLACED ? '已定位' : '待標註'}
                </span>
              )}
              {muscleFunctionType !== null && (
                <span className="anatomy-pill">
                  {MUSCLE_FUNCTION_META[muscleFunctionType].label}
                </span>
              )}
            </div>

            <h2 className="anatomy-detail-h2">{primaryTitle}</h2>
            <p className="anatomy-detail-sub">{meshDisplayName}</p>

            <div className="anatomy-detail-actions">
              {pin !== null && onStartRepositionPin !== undefined && (
                <button
                  type="button"
                  className={`anatomy-btn ${pin.status === PinStatus.PENDING ? 'primary' : ''}`}
                  onClick={() => onStartRepositionPin(pin.id)}
                >
                  {pin.status === PinStatus.PLACED ? '重新表面落點' : '點擊表面落點'}
                </button>
              )}
              {pin !== null &&
                (pin.layerType === PinLayerType.ACUPOINT || pin.layerType === PinLayerType.CC) &&
                onLocatePinWithCunRuler !== undefined && (
                  <button
                    type="button"
                    className="anatomy-btn on"
                    onClick={() => onLocatePinWithCunRuler(pin)}
                  >
                    用骨度尺定位
                  </button>
                )}
              {onFocusSelection !== undefined &&
                (pin === null || pin.status === PinStatus.PLACED) && (
                  <button
                    type="button"
                    className="anatomy-btn"
                    onClick={onFocusSelection}
                  >
                    聚焦視角
                  </button>
                )}
              {selection.kind === SelectionKind.MESH &&
                selection.layerId === AnatomyLayerId.MUSCLES &&
                isMuscleSubLayer(selection.subLayerId) &&
                onToggleIsolateMesh !== undefined && (
                  <button
                    type="button"
                    className={`anatomy-btn${isMeshIsolated ? ' on' : ''}`}
                    onClick={() => onToggleIsolateMesh(selection.meshName)}
                  >
                    {isMeshIsolated ? '退出獨顯' : '獨顯此肌'}
                  </button>
                )}
              {!isPin && onHideMesh !== undefined && (
                <button
                  type="button"
                  className="anatomy-btn"
                  onClick={() => onHideMesh(selection.meshName)}
                >
                  暫時隱藏部位
                </button>
              )}
              {targetMeshNameForTrP.length > 0 && onQuickCreatePinOnMesh !== undefined && (
                <button
                  type="button"
                  className="anatomy-btn on"
                  onClick={() => onQuickCreatePinOnMesh(targetMeshNameForTrP, PinLayerType.TRP)}
                >
                  {isPin ? '新增同肌激痛點' : '在此新增激痛點'}
                </button>
              )}
              {pin !== null &&
                pin.status === PinStatus.PLACED &&
                pin.side !== PinSide.MID &&
                onMirrorPin !== undefined && (
                  <button
                    type="button"
                    className="anatomy-btn success"
                    onClick={() => onMirrorPin(pin.id)}
                  >
                    鏡像至{pin.side === PinSide.RIGHT ? '左側' : '右側'}
                  </button>
                )}
              {pin !== null &&
                (pin.status === PinStatus.PLACED || pin.seedCode === null) &&
                onDeleteOrResetPin !== undefined && (
                  <button
                    type="button"
                    className="anatomy-btn danger-outline"
                    onClick={() => onDeleteOrResetPin(pin.id)}
                  >
                    {pin.seedCode !== null ? '退回待標註' : '刪除自訂點位'}
                  </button>
                )}
            </div>
          </div>

          {/* 分區 1：JSON 結構化參考資料與定位資訊 */}
          {hasReferenceSection && (
          <section className="anatomy-detail-section">
            <div className="anatomy-detail-section-head">
              <span>參考資料與定位資訊</span>
              {pin?.seedCode !== null && pin !== null && (
                <span className="muted">{pin.seedCode}</span>
              )}
            </div>

            {pin !== null && (
            <div className="anatomy-kv-list">

              {pinDetails?.ccPoint !== null && pinDetails !== null && (
                <>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">CC 點</span>
                    <span className="anatomy-kv-value">
                      {pinDetails.ccPoint.cc ?? `${pinDetails.ccPoint.seq}-${pinDetails.ccPoint.code}`}
                    </span>
                  </div>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">Stecco 位置</span>
                    <span className="anatomy-kv-value">
                      {pinDetails.ccPoint.location ?? '尚無位置描述'}
                    </span>
                  </div>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">觸發點</span>
                    <span className="anatomy-kv-value">
                      {pinDetails.ccPoint.trigger ?? '—'}
                    </span>
                  </div>
                  {pinDetails.ccSource !== null && (
                    <div className="anatomy-kv-row">
                      <span className="anatomy-kv-label">資料出處</span>
                      <span className="anatomy-kv-value muted">{pinDetails.ccSource}</span>
                    </div>
                  )}
                </>
              )}

              {pinDetails?.acupoint !== null && pinDetails !== null && (
                <>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">對應穴位</span>
                    <span className="anatomy-kv-value">
                      {pinDetails.acupoint.name}（{pinDetails.acupoint.code}）
                    </span>
                  </div>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">所屬經絡</span>
                    <span className="anatomy-kv-value">{pinDetails.acupoint.meridian}</span>
                  </div>
                  <div className="anatomy-kv-row">
                    <span className="anatomy-kv-label">標準取穴</span>
                    <span className="anatomy-kv-value">{pinDetails.acupoint.location}</span>
                  </div>
                </>
              )}

              {pinDetails !== null && pinDetails.extraNote.length > 0 && (
                <div className="anatomy-kv-row">
                  <span className="anatomy-kv-label">定位筆記</span>
                  <span className="anatomy-kv-value">{pinDetails.extraNote}</span>
                </div>
              )}

              {pin !== null &&
                pinDetails !== null &&
                pinDetails.ccPoint === null &&
                pinDetails.acupoint === null &&
                pinDetails.extraNote.length === 0 && (
                  <div className="muted">此點位尚無位置描述。</div>
                )}
            </div>
            )}

            {pinDetails?.ccPoint?.note !== undefined && (
              <div className="anatomy-callout warn">
                <strong>待確認備註</strong>
                <span>{pinDetails.ccPoint.note}</span>
              </div>
            )}

            {pinDetails?.acupoint !== null &&
              pinDetails !== null &&
              !pinDetails.acupoint.reviewed && (
                <div className="anatomy-callout warn">
                  <span>取穴描述為依標準穴位定位撰寫，尚待人工核對。</span>
                </div>
              )}

            {sequenceMemberships.length > 0 && (
              <div className="anatomy-detail-badges">
                <span
                  className="muted"
                  style={{ fontSize: '11px', width: '100%' }}
                >
                  所屬 Stecco 序列（點擊高亮）
                </span>
                {sequenceMemberships.map(({ sequence, segmentCodes }) => (
                  <button
                    key={sequence.id}
                    type="button"
                    className="anatomy-btn"
                    onClick={() => onSelectSequence?.(sequence.id)}
                  >
                    <span
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        backgroundColor: sequence.colorHex,
                        display: 'inline-block',
                      }}
                    />
                    <span>
                      {sequence.code} {sequence.nameZh} ({segmentCodes.join('/')})
                    </span>
                  </button>
                ))}
              </div>
            )}

            {pin !== null &&
              pin.cunRef !== null &&
              (() => {
                const summary = formatCunRefSummary(pin.cunRef);
                return (
                  <div className="anatomy-callout info">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong>骨度尺依據・{summary.modeLabel}</strong>
                      <span>{summary.badgeText}</span>
                    </div>
                    <div>
                      方向基準：{pin.cunRef.landmarkAName || '起點 A'} ↔{' '}
                      {pin.cunRef.landmarkBName || '終點 B'}
                    </div>
                    <div>
                      位置：自
                      {pin.cunRef.fromEnd === 'A'
                        ? pin.cunRef.landmarkAName || '起點 A'
                        : pin.cunRef.landmarkBName || '終點 B'}
                      起 <strong>{summary.offsetText}</strong>
                    </div>
                    {pin.cunRef.note.length > 0 && <div>備註：{pin.cunRef.note}</div>}
                    {onReplayCunRuler !== undefined && (
                      <button
                        type="button"
                        className="anatomy-btn on"
                        onClick={() => onReplayCunRuler(pin)}
                      >
                        在 3D 模型重現此點量尺
                      </button>
                    )}
                  </div>
                );
              })()}

            {muscleTrPs.length > 0 && (
              <div className="anatomy-detail-badges">
                <span
                  className="muted"
                  style={{ fontSize: '11px', width: '100%' }}
                >
                  此肌激痛點（{muscleTrPs.length}）
                </span>
                {muscleTrPs.map((trp) => (
                  <button
                    key={trp.id}
                    type="button"
                    className={`anatomy-btn${pin?.id === trp.id ? ' on' : ''}`}
                    onClick={() => onSelectPin?.(trp)}
                  >
                    <span>
                      {trp.status === PinStatus.PLACED ? '× ' : '○ '}
                      {trp.label}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {showMuscleTrPSection && (
              <div className="anatomy-box">
                <div className="anatomy-box-head">
                  <span className="anatomy-box-title">肌肉轉移痛體表熱圖</span>
                  <span
                    className="muted"
                    style={{ fontSize: '11px' }}
                  >
                    核心 {coreCount}・擴散 {spilloverCount}（{activeReferredList.length}/{MAX_REFERRED_SPOTS}）
                  </span>
                </div>

                {canEditMuscleReferred && onTogglePaintReferred !== undefined ? (
                  <button
                    type="button"
                    className={`anatomy-btn ${isPaintingReferred ? 'danger-outline' : ''}`}
                    onClick={onTogglePaintReferred}
                  >
                    {isPaintingReferred ? '結束繪製轉移痛區 (Esc)' : '開始繪製轉移痛區'}
                  </button>
                ) : (
                  <div
                    className="muted"
                    style={{ fontSize: '11px', lineHeight: 1.4 }}
                  >
                    請先點上方「在此新增激痛點」，即可為此肌繪製共用轉移痛區。
                  </div>
                )}

                {isPaintingReferred && (
                  <>
                    <div className="anatomy-seg-grid cols-3">
                      <button
                        type="button"
                        className={`anatomy-btn ${paintLevel === ReferredPainLevel.ESSENTIAL ? 'on' : ''}`}
                        onClick={() => onChangePaintLevel?.(ReferredPainLevel.ESSENTIAL)}
                      >
                        核心（密集）
                      </button>
                      <button
                        type="button"
                        className={`anatomy-btn ${paintLevel === ReferredPainLevel.SPILLOVER ? 'on' : ''}`}
                        onClick={() => onChangePaintLevel?.(ReferredPainLevel.SPILLOVER)}
                      >
                        擴散（稀疏）
                      </button>
                      <button
                        type="button"
                        className={`anatomy-btn ${paintLevel === ReferredPainLevel.ERASE ? 'on' : ''}`}
                        onClick={() => onChangePaintLevel?.(ReferredPainLevel.ERASE)}
                      >
                        橡皮擦
                      </button>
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
                        <span>
                          {paintLevel === ReferredPainLevel.ERASE ? '橡皮擦半徑' : '筆刷半徑'}
                        </span>
                        <span>{(paintRadius * 100).toFixed(1)} cm</span>
                      </div>
                      <input
                        type="range"
                        min={0.01}
                        max={0.08}
                        step={0.005}
                        value={paintRadius}
                        onChange={(e) => onChangePaintRadius?.(Number(e.target.value))}
                        style={{ width: '100%' }}
                      />
                    </div>
                  </>
                )}

                {activeReferredList.length > 0 && referredAnchorPinId !== null && (
                  <div className="anatomy-seg-grid cols-2">
                    <button
                      type="button"
                      className="anatomy-btn"
                      onClick={() => onUndoReferredSpot?.(referredAnchorPinId)}
                    >
                      復原上一筆
                    </button>
                    <button
                      type="button"
                      className="anatomy-btn danger-outline"
                      onClick={() => onClearReferredZones?.(referredAnchorPinId)}
                    >
                      清空痛區
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
          )}

          {/* 分區 2：關聯卡片區（類卡片冊可展開閱讀＋綁定管理） */}
          <section className="anatomy-detail-section">
            <div className="anatomy-detail-section-head">
              <span>
                {isPin
                  ? `已綁定卡片（${relatedCards.length}）`
                  : `自動匹配卡片（${relatedCards.length}）`}
              </span>
              {cardsLoading && <span className="muted">查詢中…</span>}
            </div>

            {cardsError !== null && (
              <div className="anatomy-callout danger">{cardsError}</div>
            )}

            {!cardsLoading && relatedCards.length === 0 ? (
              <div
                className="muted"
                style={{
                  padding: '10px',
                  borderRadius: '8px',
                  border: '1px dashed var(--line)',
                  fontSize: '12px',
                  lineHeight: 1.5,
                }}
              >
                {isPin
                  ? '此點位尚未綁定卡片，可於下方展開檢視推薦卡片或搜尋綁定。'
                  : '尚未在筆記標題、內文或標籤中匹配到此解剖部位的相關卡片。'}
              </div>
            ) : (
              <div className="anatomy-card-list">
                {relatedCards.map((card) => (
                  <ExpandableAnatomyCard
                    key={card.id}
                    card={card}
                    isExpanded={expandedIds.has(card.id)}
                    expandedHeight={cardHeights[card.id] ?? DEFAULT_CARD_EXPANDED_H}
                    fullBody={loadedBodies[card.id]}
                    bodyLoading={loadingBodyIds.has(card.id)}
                    bodyError={bodyErrors[card.id] ?? null}
                    onToggleExpand={handleToggleExpandCard}
                    onChangeHeight={handleChangeCardHeight}
                    onOpenCard={onOpenCard}
                    onUnbind={
                      pin !== null && onUnbindCardFromPin !== undefined
                        ? (cid) => onUnbindCardFromPin(pin.id, cid)
                        : undefined
                    }
                  />
                ))}
              </div>
            )}

            {pin !== null && suggestedCards.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  marginTop: '4px',
                }}
              >
                <div className="anatomy-detail-section-head">
                  <span>推薦相關卡片（{suggestedCards.length}）</span>
                </div>
                <div className="anatomy-card-list">
                  {suggestedCards.map((card) => (
                    <ExpandableAnatomyCard
                      key={card.id}
                      card={card}
                      suggested={true}
                      alreadyBound={pin.cardIds.includes(card.id)}
                      isExpanded={expandedIds.has(card.id)}
                      expandedHeight={cardHeights[card.id] ?? DEFAULT_CARD_EXPANDED_H}
                      fullBody={loadedBodies[card.id]}
                      bodyLoading={loadingBodyIds.has(card.id)}
                      bodyError={bodyErrors[card.id] ?? null}
                      onToggleExpand={handleToggleExpandCard}
                      onChangeHeight={handleChangeCardHeight}
                      onOpenCard={onOpenCard}
                      onBind={
                        onBindCardToPin !== undefined
                          ? (cid) => onBindCardToPin(pin.id, cid)
                          : undefined
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {pin !== null &&
              onCardSearchChange !== undefined &&
              onBindCardToPin !== undefined && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    paddingTop: '8px',
                    borderTop: '1px dashed var(--line)',
                  }}
                >
                  <div className="anatomy-detail-section-head">
                    <span>搜尋並綁定卡片</span>
                  </div>
                  <input
                    type="text"
                    placeholder="輸入關鍵字搜尋卡片標題／標籤…"
                    value={cardSearchQuery}
                    onChange={(e) => onCardSearchChange(e.target.value)}
                    style={{ width: '100%' }}
                  />
                  {cardSearching && (
                    <div
                      className="muted"
                      style={{ fontSize: '11px' }}
                    >
                      搜尋卡片中…
                    </div>
                  )}
                  {!cardSearching &&
                    cardSearchQuery.trim().length > 0 &&
                    cardSearchResults.length === 0 && (
                      <div
                        className="muted"
                        style={{ fontSize: '11px' }}
                      >
                        找不到符合的卡片。
                      </div>
                    )}
                  {cardSearchResults.length > 0 && (
                    <div className="anatomy-card-list">
                      {cardSearchResults.map((card) => (
                        <ExpandableAnatomyCard
                          key={card.id}
                          card={card}
                          alreadyBound={pin.cardIds.includes(card.id)}
                          isExpanded={expandedIds.has(card.id)}
                          expandedHeight={cardHeights[card.id] ?? DEFAULT_CARD_EXPANDED_H}
                          fullBody={loadedBodies[card.id]}
                          bodyLoading={loadingBodyIds.has(card.id)}
                          bodyError={bodyErrors[card.id] ?? null}
                          onToggleExpand={handleToggleExpandCard}
                          onChangeHeight={handleChangeCardHeight}
                          onOpenCard={onOpenCard}
                          onBind={(cid) => onBindCardToPin(pin.id, cid)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
          </section>
        </div>
      )}

      {isFloating && !floatCollapsed && (
        <>
          <div
            className="anatomy-float-resize-w"
            onMouseDown={(e) => startResizeFloat('w', e)}
            title="拖曳左側調整寬度"
          />
          <div
            className="anatomy-float-resize-e"
            onMouseDown={(e) => startResizeFloat('e', e)}
            title="拖曳右側調整寬度"
          />
          <div
            className="anatomy-float-resize-s"
            onMouseDown={(e) => startResizeFloat('s', e)}
            title="拖曳底部調整高度"
          />
          <div
            className="anatomy-float-resize-sw"
            onMouseDown={(e) => startResizeFloat('sw', e)}
            title="拖曳調整大小；點擊還原預設大小"
          />
          <div
            className="anatomy-float-resize-se"
            onMouseDown={(e) => startResizeFloat('se', e)}
            title="拖曳調整大小；點擊還原預設大小"
          />
        </>
      )}
    </aside>
  );
};