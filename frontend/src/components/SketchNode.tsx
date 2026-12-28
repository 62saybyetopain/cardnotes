import { memo, useEffect, useRef, useState } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  SKETCH_COLORS,
  SKETCH_ROLE_META,
  SKETCH_ROLE_ORDER,
  SKETCH_TEXT_MAX,
  type BoardSketchNode,
  type SketchNodeRole,
  type SketchNodeStyle,
} from "../types";

export type SketchDirection = "top" | "right" | "bottom" | "left";

export interface SketchNodePatch {
  text?: string;
  role?: SketchNodeRole;
  style?: SketchNodeStyle;
  color?: string;
  done?: 0 | 1;
  w?: number;
  h?: number;
}

export interface SketchNodeData extends Record<string, unknown> {
  sketch: BoardSketchNode;
  onPatch: (id: string, patch: SketchNodePatch) => void;
  onAddChild: (id: string, dir: SketchDirection) => void;
  onDelete: (id: string) => void;
}

export type SketchFlowNode = Node<SketchNodeData, "boardSketch">;

export const SketchNode = memo(function SketchNode({ data, selected }: NodeProps<SketchFlowNode>) {
  const { sketch, onPatch, onAddChild, onDelete } = data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(sketch.text);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) setDraft(sketch.text);
  }, [sketch.text, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const next = draft.slice(0, SKETCH_TEXT_MAX);
    if (next !== sketch.text) {
      onPatch(sketch.id, { text: next });
    }
  };

  if (sketch.role === "junction") {
    return (
      <div className={`sketch-junction${selected ? " selected" : ""}`} title="分岔匯流點（拖曳可調整位置）">
        <Handle type="source" id="top" position={Position.Top} className="sketch-handle sketch-handle-dot" />
        <Handle type="source" id="right" position={Position.Right} className="sketch-handle sketch-handle-dot" />
        <Handle type="source" id="bottom" position={Position.Bottom} className="sketch-handle sketch-handle-dot" />
        <Handle type="source" id="left" position={Position.Left} className="sketch-handle sketch-handle-dot" />
        {selected && (
          <button
            type="button"
            className="sketch-junction-del nodrag nopan"
            title="刪除分岔點"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(sketch.id);
            }}
          >
            ✕
          </button>
        )}
      </div>
    );
  }

  const meta = SKETCH_ROLE_META[sketch.role];
  const colorClass = `sketch-color-${sketch.color || meta.defaultColor}`;
  const isMinimal = sketch.style === "minimal";
  const isAction = sketch.role === "action";

  return (
    <div
      className={`sketch-node ${colorClass}${isMinimal ? " is-minimal" : ""}${selected ? " selected" : ""}${isAction && sketch.done ? " is-done" : ""}`}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(sketch.text);
        setEditing(true);
      }}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={100}
        minHeight={36}
        lineClassName="sketch-resizer-line"
        handleClassName="sketch-resizer-handle"
        onResizeEnd={(_e, params) => {
          onPatch(sketch.id, { w: Math.round(params.width), h: Math.round(params.height) });
        }}
      />

      <Handle type="source" id="top" position={Position.Top} className="sketch-handle" />
      <Handle type="source" id="right" position={Position.Right} className="sketch-handle" />
      <Handle type="source" id="bottom" position={Position.Bottom} className="sketch-handle" />
      <Handle type="source" id="left" position={Position.Left} className="sketch-handle" />

      {selected && (
        <div
          className="sketch-floating-bar nodrag nopan"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="sketch-role-group">
            {SKETCH_ROLE_ORDER.map((r) => {
              const rm = SKETCH_ROLE_META[r];
              const active = sketch.role === r;
              return (
                <button
                  key={r}
                  type="button"
                  className={`sketch-bar-btn${active ? " active" : ""}`}
                  title={`角色：${rm.label}`}
                  onClick={() => onPatch(sketch.id, { role: r, color: rm.defaultColor })}
                >
                  <span>{rm.icon}</span>
                  <span>{rm.label}</span>
                </button>
              );
            })}
          </div>
          <span className="sketch-bar-sep" />
          <button
            type="button"
            className="sketch-bar-btn"
            title={isMinimal ? "切換為框線卡片" : "切換為無框文字"}
            onClick={() => onPatch(sketch.id, { style: isMinimal ? "box" : "minimal" })}
          >
            {isMinimal ? "□ 框" : "T 字"}
          </button>
          <div className="sketch-color-dots">
            {SKETCH_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`sketch-swatch swatch-${c}${sketch.color === c ? " active" : ""}`}
                title={`顏色：${c}`}
                onClick={() => onPatch(sketch.id, { color: c })}
              />
            ))}
          </div>
          <span className="sketch-bar-sep" />
          <button
            type="button"
            className="sketch-bar-btn danger"
            title="刪除分支格（Delete）"
            onClick={() => onDelete(sketch.id)}
          >
            ✕
          </button>
        </div>
      )}

      <div className="sketch-node-body">
        {isAction ? (
          <input
            type="checkbox"
            className="sketch-done-check nodrag"
            checked={Boolean(sketch.done)}
            onChange={(e) => {
              e.stopPropagation();
              onPatch(sketch.id, { done: e.target.checked ? 1 : 0 });
            }}
            onClick={(e) => e.stopPropagation()}
            aria-label="標記待辦完成"
          />
        ) : (
          <span className="sketch-role-icon" title={meta.label}>
            {meta.icon}
          </span>
        )}

        {editing ? (
          <textarea
            ref={inputRef}
            className="sketch-node-input nodrag nowheel"
            value={draft}
            maxLength={SKETCH_TEXT_MAX}
            rows={2}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                setDraft(sketch.text);
                setEditing(false);
              }
            }}
          />
        ) : (
          <div className="sketch-node-text">
            {sketch.text || <span className="muted">雙擊輸入內容…</span>}
          </div>
        )}
      </div>

      {selected && (
        <>
          {(["top", "right", "bottom", "left"] as SketchDirection[]).map((dir) => (
            <button
              key={dir}
              type="button"
              className={`sketch-plus-btn sketch-plus-${dir} nodrag nopan`}
              title="新增分支"
              onClick={(e) => {
                e.stopPropagation();
                onAddChild(sketch.id, dir);
              }}
            >
              +
            </button>
          ))}
        </>
      )}
    </div>
  );
});
