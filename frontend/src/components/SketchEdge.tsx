import { memo, useEffect, useRef, useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  useInternalNode,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { SKETCH_LABEL_MAX, SKETCH_LINE_STYLE_LABELS, type BoardSketchEdge, type SketchLineStyle } from "../types";
import { anchorToward, boxOf } from "./FloatingEdge";

export interface SketchEdgeData extends Record<string, unknown> {
  edge: BoardSketchEdge;
  onBranch: (edgeId: string, x: number, y: number) => void;
  onPatch: (edgeId: string, patch: { line_style?: SketchLineStyle; label?: string }) => void;
  onDelete: (edgeId: string) => void;
}

export type SketchFlowEdge = Edge<SketchEdgeData, "sketchEdge">;

const LINE_STYLE_ORDER: SketchLineStyle[] = ["smoothstep", "straight", "bezier"];

export const SketchEdge = memo(function SketchEdge({
  id,
  source,
  target,
  selected,
  data,
}: EdgeProps<SketchFlowEdge>) {
  const sNode = useInternalNode(source);
  const tNode = useInternalNode(target);
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(data?.edge.label ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingLabel) setDraftLabel(data?.edge.label ?? "");
  }, [data?.edge.label, editingLabel]);

  useEffect(() => {
    if (!selected) setEditingLabel(false);
  }, [selected]);

  useEffect(() => {
    if (editingLabel) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingLabel]);

  if (!sNode || !tNode || !data) return null;
  const sBox = boxOf(sNode);
  const tBox = boxOf(tNode);
  if (!sBox || !tBox) return null;

  const sIsJunction = (sNode.data as { sketch?: { role?: string } } | undefined)?.sketch?.role === "junction";
  const tIsJunction = (tNode.data as { sketch?: { role?: string } } | undefined)?.sketch?.role === "junction";
  const sAnchor = anchorToward(sBox, tBox);
  const tAnchor = anchorToward(tBox, sBox);
  const sx = sIsJunction ? sBox.cx : sAnchor.x;
  const sy = sIsJunction ? sBox.cy : sAnchor.y;
  const tx = tIsJunction ? tBox.cx : tAnchor.x;
  const ty = tIsJunction ? tBox.cy : tAnchor.y;

  const lineStyle = data.edge.line_style || "smoothstep";
  let path = "";
  let labelX = (sx + tx) / 2;
  let labelY = (sy + ty) / 2;
  if (lineStyle === "straight") {
    [path, labelX, labelY] = getStraightPath({ sourceX: sx, sourceY: sy, targetX: tx, targetY: ty });
  } else if (lineStyle === "bezier") {
    [path, labelX, labelY] = getBezierPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sAnchor.position,
      targetX: tx,
      targetY: ty,
      targetPosition: tAnchor.position,
    });
  } else {
    [path, labelX, labelY] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sAnchor.position,
      targetX: tx,
      targetY: ty,
      targetPosition: tAnchor.position,
      borderRadius: 10,
    });
  }

  const commitLabel = () => {
    setEditingLabel(false);
    const trimmed = draftLabel.trim().slice(0, SKETCH_LABEL_MAX);
    if (trimmed !== data.edge.label) {
      data.onPatch(data.edge.id, { label: trimmed });
    }
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={20}
        className={`sketch-edge-path${selected ? " selected" : ""}`}
      />
      <EdgeLabelRenderer>
        <div
          className="sketch-edge-overlay nodrag nopan"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
          {data.edge.label && !selected && (
            <span className="sketch-edge-label">{data.edge.label}</span>
          )}
          {selected && (
            <div
              className="sketch-edge-bar"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="sketch-edge-btn plus"
                title="從此連線分岔長出新旁支（匯流點）"
                onClick={() => data.onBranch(data.edge.id, Math.round(labelX), Math.round(labelY))}
              >
                +
              </button>
              {LINE_STYLE_ORDER.map((ls) => (
                <button
                  key={ls}
                  type="button"
                  className={`sketch-edge-btn${lineStyle === ls ? " active" : ""}`}
                  title={`線型：${SKETCH_LINE_STYLE_LABELS[ls]}`}
                  onClick={() => data.onPatch(data.edge.id, { line_style: ls })}
                >
                  {SKETCH_LINE_STYLE_LABELS[ls][0]}
                </button>
              ))}
              {editingLabel ? (
                <input
                  ref={inputRef}
                  className="sketch-edge-label-input"
                  value={draftLabel}
                  maxLength={SKETCH_LABEL_MAX}
                  placeholder="標籤"
                  onChange={(e) => setDraftLabel(e.target.value)}
                  onBlur={commitLabel}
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
                <button
                  type="button"
                  className="sketch-edge-btn"
                  title="編輯連線標籤"
                  onClick={() => {
                    setDraftLabel(data.edge.label);
                    setEditingLabel(true);
                  }}
                >
                  {data.edge.label ? data.edge.label : "標"}
                </button>
              )}
              <button
                type="button"
                className="sketch-edge-btn danger"
                title="刪除連線（Delete）"
                onClick={() => data.onDelete(data.edge.id)}
              >
                ✕
              </button>
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
