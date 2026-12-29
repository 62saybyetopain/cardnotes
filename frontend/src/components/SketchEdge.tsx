import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  useInternalNode,
  useStore,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from "@xyflow/react";
import { routeSketchEdge, type Rect } from "../lib/edgeRouting";
import { SKETCH_LABEL_MAX, SKETCH_LINE_STYLE_LABELS, type BoardSketchEdge, type SketchLineStyle } from "../types";
import { anchorToward, boxOf } from "./FloatingEdge";
import { SketchPopupMenu } from "./SketchNode";

export interface SketchEdgeData extends Record<string, unknown> {
  edge: BoardSketchEdge;
  onBranch: (edgeId: string, x: number, y: number) => void;
  onPatch: (edgeId: string, patch: { line_style?: SketchLineStyle; label?: string }) => void;
  onDelete: (edgeId: string) => void;
}

export type SketchFlowEdge = Edge<SketchEdgeData, "sketchEdge">;

const LINE_STYLE_ORDER: SketchLineStyle[] = ["smoothstep", "straight", "bezier"];
const OBSTACLE_NODE_TYPES = new Set([
  "card",
  "boardNote",
  "boardLiterature",
  "boardImage",
  "boardQuestion",
  "boardSketch",
  "cardRef",
]);
const OBSTACLE_ROI_PAD = 360;

function obstacleRectOf(n: InternalNode): Rect | null {
  const w = n.measured?.width ?? n.width;
  const h = n.measured?.height ?? n.height;
  if (!w || !h || w <= 0 || h <= 0) return null;
  const p = n.internals.positionAbsolute;
  return { x: p.x, y: p.y, w, h };
}

function parseObstacleKey(key: string): Rect[] {
  if (!key) return [];
  return key.split("|").map((part) => {
    const [x, y, w, h] = part.split(",").map(Number);
    return { x, y, w, h };
  });
}

export const SketchEdge = memo(function SketchEdge({
  id,
  source,
  target,
  selected,
  data,
}: EdgeProps<SketchFlowEdge>) {
  const sNode = useInternalNode(source);
  const tNode = useInternalNode(target);

  // 僅訂閱起終點附近障礙物的量化字串鍵（不讀取 transform，避免平移／縮放觸發重算或重繪）
  const obstacleKey = useStore((s) => {
    const sn = s.nodeLookup.get(source);
    const tn = s.nodeLookup.get(target);
    if (!sn || !tn) return "";
    const sb = obstacleRectOf(sn);
    const tb = obstacleRectOf(tn);
    if (!sb || !tb) return "";

    const useRoi = s.nodeLookup.size > 28;
    const minX = Math.min(sb.x, tb.x) - OBSTACLE_ROI_PAD;
    const maxX = Math.max(sb.x + sb.w, tb.x + tb.w) + OBSTACLE_ROI_PAD;
    const minY = Math.min(sb.y, tb.y) - OBSTACLE_ROI_PAD;
    const maxY = Math.max(sb.y + sb.h, tb.y + tb.h) + OBSTACLE_ROI_PAD;

    const entries: { id: string; rect: string }[] = [];
    for (const [nid, n] of s.nodeLookup) {
      if (nid === source || nid === target) continue;
      if (n.hidden || nid.startsWith("pv:")) continue;
      if (!n.type || !OBSTACLE_NODE_TYPES.has(n.type)) continue;
      if (
        n.type === "boardSketch" &&
        (n.data as { sketch?: { role?: string } } | undefined)?.sketch?.role === "junction"
      ) {
        continue;
      }
      const r = obstacleRectOf(n);
      if (!r) continue;
      if (useRoi && (r.x > maxX || r.x + r.w < minX || r.y > maxY || r.y + r.h < minY)) continue;
      entries.push({
        id: nid,
        rect: `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`,
      });
    }
    if (entries.length === 0) return "";
    entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return entries.map((e) => e.rect).join("|");
  });

  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(data?.edge.label ?? "");
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const prevSelectedRef = useRef(selected);

  useEffect(() => {
    if (!editingLabel) setDraftLabel(data?.edge.label ?? "");
  }, [data?.edge.label, editingLabel]);

  useEffect(() => {
    if (!selected) setEditingLabel(false);
    if (prevSelectedRef.current && !selected) setMenuPos(null);
    prevSelectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    if (editingLabel) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingLabel]);

  const sBox = sNode ? boxOf(sNode) : null;
  const tBox = tNode ? boxOf(tNode) : null;
  const sIsJunction = (sNode?.data as { sketch?: { role?: string } } | undefined)?.sketch?.role === "junction";
  const tIsJunction = (tNode?.data as { sketch?: { role?: string } } | undefined)?.sketch?.role === "junction";
  const sAnchor = sBox && tBox ? anchorToward(sBox, tBox) : null;
  const tAnchor = sBox && tBox ? anchorToward(tBox, sBox) : null;
  const sx = sBox && sAnchor ? (sIsJunction ? sBox.cx : sAnchor.x) : 0;
  const sy = sBox && sAnchor ? (sIsJunction ? sBox.cy : sAnchor.y) : 0;
  const tx = tBox && tAnchor ? (tIsJunction ? tBox.cx : tAnchor.x) : 0;
  const ty = tBox && tAnchor ? (tIsJunction ? tBox.cy : tAnchor.y) : 0;
  const lineStyle: SketchLineStyle = data?.edge.line_style || "smoothstep";

  const routed = useMemo(() => {
    if (!sAnchor || !tAnchor) return null;
    const obstacles = parseObstacleKey(obstacleKey);
    return routeSketchEdge({
      sx,
      sy,
      sourcePosition: sAnchor.position,
      tx,
      ty,
      targetPosition: tAnchor.position,
      obstacles,
      lineStyle,
      padding: 14,
      borderRadius: 10,
    });
  }, [sx, sy, sAnchor?.position, tx, ty, tAnchor?.position, lineStyle, obstacleKey]);

  if (!sNode || !tNode || !data || !routed) return null;
  const { path, labelX, labelY } = routed;

  const commitLabel = () => {
    setEditingLabel(false);
    const trimmed = draftLabel.trim().slice(0, SKETCH_LABEL_MAX);
    if (trimmed !== data.edge.label) {
      data.onPatch(data.edge.id, { label: trimmed });
    }
  };

  const openMenuAt = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (editingLabel) return;
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={20}
        className={`sketch-edge-path${selected ? " selected" : ""}`}
      />
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={22}
        pointerEvents="stroke"
        className="react-flow__edge-interaction sketch-edge-hit"
        onContextMenu={openMenuAt}
      />
      <EdgeLabelRenderer>
        <div
          className="sketch-edge-overlay nodrag nopan"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
          onContextMenu={openMenuAt}
        >
          {editingLabel ? (
            <input
              ref={inputRef}
              className="sketch-edge-label-input"
              value={draftLabel}
              maxLength={SKETCH_LABEL_MAX}
              placeholder="輸入連線標籤"
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={commitLabel}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitLabel();
                } else if (e.key === "Escape") {
                  setDraftLabel(data.edge.label);
                  setEditingLabel(false);
                }
              }}
            />
          ) : (
            <div className="sketch-edge-chip">
              {data.edge.label && (
                <span className={`sketch-edge-label${selected ? " selected" : ""}`}>{data.edge.label}</span>
              )}
              {selected && (
                <button
                  ref={moreBtnRef}
                  type="button"
                  className="sketch-edge-more-btn nodrag nopan"
                  title="開啟連線選單（分岔／線型／標籤／刪除）"
                  aria-label="開啟連線選單"
                  aria-expanded={Boolean(menuPos)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (menuPos) {
                      setMenuPos(null);
                      return;
                    }
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenuPos({ x: r.left, y: r.bottom + 4 });
                  }}
                >
                  ⋯
                </button>
              )}
            </div>
          )}

          {menuPos && (
            <SketchPopupMenu
              x={menuPos.x}
              y={menuPos.y}
              ariaLabel="連線選單"
              triggerRef={moreBtnRef}
              onClose={() => setMenuPos(null)}
            >
              <button
                type="button"
                role="menuitem"
                className="sketch-ctx-item"
                onClick={() => {
                  setMenuPos(null);
                  data.onBranch(data.edge.id, Math.round(labelX), Math.round(labelY));
                }}
              >
                <span className="sketch-ctx-item-label">+ 匯流點分岔</span>
              </button>
              <div className="sketch-ctx-sep" />
              <div className="sketch-ctx-section-title">線型切換</div>
              {LINE_STYLE_ORDER.map((ls) => {
                const active = lineStyle === ls;
                return (
                  <button
                    key={ls}
                    type="button"
                    role="menuitem"
                    className={`sketch-ctx-item${active ? " active" : ""}`}
                    onClick={() => {
                      setMenuPos(null);
                      data.onPatch(data.edge.id, { line_style: ls });
                    }}
                  >
                    <span className="sketch-ctx-item-label">{SKETCH_LINE_STYLE_LABELS[ls]}</span>
                    {active && <span className="sketch-ctx-check" aria-hidden="true">✓</span>}
                  </button>
                );
              })}
              <div className="sketch-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sketch-ctx-item"
                onClick={() => {
                  setMenuPos(null);
                  setDraftLabel(data.edge.label);
                  setEditingLabel(true);
                }}
              >
                <span className="sketch-ctx-item-label">
                  {data.edge.label ? "編輯標籤" : "新增標籤"}
                </span>
              </button>
              <div className="sketch-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sketch-ctx-item danger"
                onClick={() => {
                  setMenuPos(null);
                  data.onDelete(data.edge.id);
                }}
              >
                <span className="sketch-ctx-item-label">刪除連線</span>
              </button>
            </SketchPopupMenu>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
