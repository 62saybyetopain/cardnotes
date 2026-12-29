import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  SKETCH_DEFAULT_H,
  SKETCH_DEFAULT_W,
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

export interface SketchPopupMenuProps {
  x: number;
  y: number;
  ariaLabel: string;
  triggerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

/** 分支格與連線共用的精簡右鍵／觸控浮動選單（以 Portal 掛載於 body，避免受畫布縮放或裁切影響） */
export function SketchPopupMenu({ x, y, ariaLabel, triggerRef, onClose, children }: SketchPopupMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(x, window.innerWidth - r.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - r.height - pad));
    setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as globalThis.Node | null;
      if (target && menuRef.current?.contains(target)) return;
      if (target && triggerRef?.current?.contains(target)) return;
      closeRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
    };
    const onWheel = (e: WheelEvent) => {
      const target = e.target as globalThis.Node | null;
      if (target && menuRef.current?.contains(target)) return;
      closeRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onWheel);
    };
  }, [triggerRef]);

  return createPortal(
    <div
      ref={menuRef}
      className="sketch-ctx-menu nodrag nopan"
      role="menu"
      aria-label={ariaLabel}
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

function SketchRoleMiniIcon({ role }: { role: Exclude<SketchNodeRole, "junction"> }) {
  const accent = SKETCH_ROLE_META[role].accent;
  const common = { fill: `color-mix(in srgb, ${accent} 16%, transparent)`, stroke: accent, strokeWidth: 1.6 };
  return (
    <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true" style={{ flexShrink: 0 }}>
      {role === "idea" && <rect x="1.5" y="1.5" width="17" height="11" rx="3" {...common} />}
      {role === "goal" && <rect x="1.5" y="1.5" width="17" height="11" rx="5.5" {...common} />}
      {role === "action" && (
        <>
          <rect x="1.5" y="1.5" width="17" height="11" {...common} />
          <rect x="1.5" y="1.5" width="3" height="11" fill={accent} />
        </>
      )}
      {role === "question" && (
        <path
          d="M 4 1.5 H 16 Q 18.5 1.5 18.5 4 V 8 Q 18.5 10.5 16 10.5 H 8 L 5 13 L 5.8 10.5 H 4 Q 1.5 10.5 1.5 8 V 4 Q 1.5 1.5 4 1.5 Z"
          {...common}
          strokeDasharray="3 2"
          strokeLinejoin="round"
        />
      )}
      {role === "risk" && (
        <polygon points="5,1.5 15,1.5 18.5,5 18.5,9 15,12.5 5,12.5 1.5,9 1.5,5" {...common} strokeLinejoin="round" />
      )}
      {role === "decision" && (
        <polygon points="5,1.5 15,1.5 18.5,7 15,12.5 5,12.5 1.5,7" {...common} strokeLinejoin="round" />
      )}
    </svg>
  );
}

function SketchShapeSvg({
  role,
  isMinimal,
  w,
  h,
  selected,
}: {
  role: Exclude<SketchNodeRole, "junction">;
  isMinimal: boolean;
  w: number;
  h: number;
  selected: boolean;
}) {
  const safeW = Math.max(40, w);
  const safeH = Math.max(24, h);
  const pad = 1.5;
  const iw = Math.max(10, safeW - pad * 2);
  const ih = Math.max(10, safeH - pad * 2);
  const strokeWidth = selected ? 2.4 : 1.8;
  const stroke = selected ? "var(--sk-accent)" : "var(--sk-border)";
  const fill = "var(--sk-fill)";

  let shape: ReactNode;
  if (role === "idea" && isMinimal) {
    shape = (
      <line
        x1={2}
        y1={safeH - 2}
        x2={safeW - 2}
        y2={safeH - 2}
        stroke={stroke}
        strokeWidth={selected ? 2.6 : 1.8}
        strokeLinecap="round"
      />
    );
  } else if (role === "goal") {
    const r = Math.min(iw / 2, ih / 2);
    shape = <rect x={pad} y={pad} width={iw} height={ih} rx={r} ry={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  } else if (role === "action") {
    shape = (
      <>
        <rect x={pad} y={pad} width={iw} height={ih} rx={0} ry={0} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
        <rect x={pad} y={pad} width={Math.min(6, iw)} height={ih} fill="var(--sk-accent)" />
      </>
    );
  } else if (role === "question") {
    const tailH = Math.min(7, ih * 0.2);
    const bh = ih - tailH;
    const r = Math.min(12, bh / 2, iw / 4);
    const x0 = pad;
    const y0 = pad;
    const x1 = pad + iw;
    const y1 = pad + bh;
    const tailStartX = Math.min(x1 - r - 12, Math.max(x0 + r + 4, 24));
    const tailTipX = tailStartX - 6;
    const tailEndX = tailStartX + 10;
    const d = [
      `M ${x0 + r} ${y0}`,
      `H ${x1 - r}`,
      `Q ${x1} ${y0} ${x1} ${y0 + r}`,
      `V ${y1 - r}`,
      `Q ${x1} ${y1} ${x1 - r} ${y1}`,
      `H ${tailEndX}`,
      `L ${tailTipX} ${y1 + tailH}`,
      `L ${tailStartX} ${y1}`,
      `H ${x0 + r}`,
      `Q ${x0} ${y1} ${x0} ${y1 - r}`,
      `V ${y0 + r}`,
      `Q ${x0} ${y0} ${x0 + r} ${y0}`,
      "Z",
    ].join(" ");
    shape = (
      <path
        d={d}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray="6 4"
        strokeLinejoin="round"
      />
    );
  } else if (role === "risk") {
    const c = Math.min(14, ih * 0.28, iw * 0.14);
    const pts = [
      `${pad + c},${pad}`,
      `${pad + iw - c},${pad}`,
      `${pad + iw},${pad + c}`,
      `${pad + iw},${pad + ih - c}`,
      `${pad + iw - c},${pad + ih}`,
      `${pad + c},${pad + ih}`,
      `${pad},${pad + ih - c}`,
      `${pad},${pad + c}`,
    ].join(" ");
    shape = <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  } else if (role === "decision") {
    const tip = Math.min(18, ih * 0.36, iw * 0.18);
    const my = pad + ih / 2;
    const pts = [
      `${pad + tip},${pad}`,
      `${pad + iw - tip},${pad}`,
      `${pad + iw},${my}`,
      `${pad + iw - tip},${pad + ih}`,
      `${pad + tip},${pad + ih}`,
      `${pad},${my}`,
    ].join(" ");
    shape = <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  } else {
    shape = <rect x={pad} y={pad} width={iw} height={ih} rx={12} ry={12} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }

  return (
    <svg
      className="sketch-shape-svg"
      width={safeW}
      height={safeH}
      viewBox={`0 0 ${safeW} ${safeH}`}
      aria-hidden="true"
    >
      {shape}
    </svg>
  );
}

export const SketchNode = memo(function SketchNode({ data, selected, width, height }: NodeProps<SketchFlowNode>) {
  const { sketch, onPatch, onAddChild, onDelete } = data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(sketch.text);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({
    w: width ?? sketch.w ?? SKETCH_DEFAULT_W,
    h: height ?? sketch.h ?? SKETCH_DEFAULT_H,
  });
  const nodeRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevSelectedRef = useRef(selected);
  const pendingHeightSyncRef = useRef<{ expectedText: string; expectedRole: SketchNodeRole; expectedStyle: SketchNodeStyle } | null>(null);

  const measureContentHeight = () => {
    const nodeEl = nodeRef.current;
    const bodyEl = bodyRef.current;
    if (!nodeEl || !bodyEl) return 0;
    const cs = getComputedStyle(nodeEl);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    return Math.ceil(bodyEl.scrollHeight + padY);
  };

  useEffect(() => {
    if (!editing) setDraft(sketch.text);
  }, [sketch.text, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  // 編輯中 textarea 隨內容即時自動撐高（不出現捲軸、刪字亦會自然縮回）
  useLayoutEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    el.style.height = "auto";
    el.style.height = `${Math.ceil(el.scrollHeight + borderY)}px`;
  }, [editing, draft, boxSize.w, sketch.role]);

  // 提交文字或切換角色／樣式後，若實際渲染高度大於儲存的 h，同步寫回確保連線錨點與避讓一致
  useLayoutEffect(() => {
    const pending = pendingHeightSyncRef.current;
    if (!pending || editing) return;
    if (
      sketch.text !== pending.expectedText ||
      sketch.role !== pending.expectedRole ||
      sketch.style !== pending.expectedStyle
    ) {
      return;
    }
    pendingHeightSyncRef.current = null;
    const requiredH = measureContentHeight();
    if (requiredH > sketch.h) {
      onPatch(sketch.id, { h: requiredH });
    }
  }, [editing, onPatch, sketch.h, sketch.id, sketch.role, sketch.style, sketch.text]);

  useEffect(() => {
    if (prevSelectedRef.current && !selected) {
      setMenuPos(null);
    }
    prevSelectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    const el = nodeRef.current;
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
      const rw = Math.round(el.offsetWidth);
      const rh = Math.round(el.offsetHeight);
      setBoxSize((prev) => (prev.w === rw && prev.h === rh ? prev : { w: rw, h: rh }));
      return;
    }
    const nextW = width ?? sketch.w ?? SKETCH_DEFAULT_W;
    const nextH = height ?? sketch.h ?? SKETCH_DEFAULT_H;
    setBoxSize((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
  }, [width, height, sketch.w, sketch.h, sketch.role, sketch.style, sketch.text]);

  useEffect(() => {
    const el = nodeRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const rw = Math.round(el.offsetWidth);
      const rh = Math.round(el.offsetHeight);
      if (rw <= 0 || rh <= 0) return;
      setBoxSize((prev) => (prev.w === rw && prev.h === rh ? prev : { w: rw, h: rh }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [sketch.role]);

  const commit = () => {
    const next = draft.slice(0, SKETCH_TEXT_MAX);
    pendingHeightSyncRef.current = {
      expectedText: next,
      expectedRole: sketch.role,
      expectedStyle: sketch.style,
    };
    setEditing(false);
    if (next !== sketch.text) {
      onPatch(sketch.id, { text: next });
    }
  };

  if (sketch.role === "junction") {
    return (
      <div
        className={`sketch-junction${selected ? " selected" : ""}`}
        title="分岔匯流點（拖曳可調整位置；右鍵可刪除）"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenuPos({ x: e.clientX, y: e.clientY });
        }}
      >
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
        {menuPos && (
          <SketchPopupMenu x={menuPos.x} y={menuPos.y} ariaLabel="匯流點選單" onClose={() => setMenuPos(null)}>
            <button
              type="button"
              role="menuitem"
              className="sketch-ctx-item danger"
              onClick={() => {
                setMenuPos(null);
                onDelete(sketch.id);
              }}
            >
              刪除分岔匯流點
            </button>
          </SketchPopupMenu>
        )}
      </div>
    );
  }

  const role = sketch.role;
  const meta = SKETCH_ROLE_META[role];
  const colorClass = `sketch-color-${meta.defaultColor}`;
  const isMinimal = role === "idea" && sketch.style === "minimal";
  const isAction = role === "action";

  return (
    <div
      ref={nodeRef}
      className={`sketch-node sketch-role-${role} ${colorClass}${isMinimal ? " is-minimal" : ""}${selected ? " selected" : ""}${isAction && sketch.done ? " is-done" : ""}`}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setMenuPos(null);
        setDraft(sketch.text);
        setEditing(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (editing) return;
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      <SketchShapeSvg role={role} isMinimal={isMinimal} w={boxSize.w} h={boxSize.h} selected={Boolean(selected)} />

      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={140}
        minHeight={52}
        lineClassName="sketch-resizer-line"
        handleClassName="sketch-resizer-handle"
        onResizeEnd={(_e, params) => {
          const requiredH = measureContentHeight();
          const nextW = Math.round(params.width);
          const nextH = Math.max(Math.round(params.height), requiredH);
          onPatch(sketch.id, { w: nextW, h: nextH });
        }}
      />

      <Handle type="source" id="right" position={Position.Right} className="sketch-handle" />

      {selected && !editing && (
        <button
          ref={moreBtnRef}
          type="button"
          className="sketch-more-btn nodrag nopan"
          title="開啟分支格選單（角色形狀／無框／刪除）"
          aria-label="開啟分支格選單"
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

      {menuPos && (
        <SketchPopupMenu
          x={menuPos.x}
          y={menuPos.y}
          ariaLabel="分支格選單"
          triggerRef={moreBtnRef}
          onClose={() => setMenuPos(null)}
        >
          <div className="sketch-ctx-section-title">角色形狀</div>
          {SKETCH_ROLE_ORDER.map((r) => {
            const rm = SKETCH_ROLE_META[r];
            const active = role === r;
            return (
              <button
                key={r}
                type="button"
                role="menuitem"
                className={`sketch-ctx-item${active ? " active" : ""}`}
                onClick={() => {
                  const nextStyle: SketchNodeStyle = r === "idea" ? sketch.style : "box";
                  setMenuPos(null);
                  pendingHeightSyncRef.current = {
                    expectedText: sketch.text,
                    expectedRole: r,
                    expectedStyle: nextStyle,
                  };
                  onPatch(sketch.id, {
                    role: r,
                    color: rm.defaultColor,
                    style: nextStyle,
                  });
                }}
              >
                <SketchRoleMiniIcon role={r} />
                <span className="sketch-ctx-item-label">{rm.label}</span>
                {active && <span className="sketch-ctx-check" aria-hidden="true">✓</span>}
              </button>
            );
          })}
          {role === "idea" && (
            <>
              <div className="sketch-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sketch-ctx-item"
                onClick={() => {
                  const nextStyle: SketchNodeStyle = isMinimal ? "box" : "minimal";
                  setMenuPos(null);
                  pendingHeightSyncRef.current = {
                    expectedText: sketch.text,
                    expectedRole: role,
                    expectedStyle: nextStyle,
                  };
                  onPatch(sketch.id, { style: nextStyle });
                }}
              >
                <span className="sketch-ctx-item-label">
                  {isMinimal ? "切換為圓角矩形外框" : "切換為極簡無框底線"}
                </span>
              </button>
            </>
          )}
          <div className="sketch-ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="sketch-ctx-item danger"
            onClick={() => {
              setMenuPos(null);
              onDelete(sketch.id);
            }}
          >
            <span className="sketch-ctx-item-label">刪除分支格</span>
          </button>
        </SketchPopupMenu>
      )}

      <div ref={bodyRef} className="sketch-node-body">
        {isAction && (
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
        )}

        {editing ? (
          <textarea
            ref={inputRef}
            className="sketch-node-input nodrag nowheel"
            value={draft}
            maxLength={SKETCH_TEXT_MAX}
            rows={1}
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

      {selected && !editing && (
        <button
          type="button"
          className="sketch-plus-btn sketch-plus-right nodrag nopan"
          title="新增分支（建立後可自由拖曳方向）"
          aria-label="新增分支"
          onClick={(e) => {
            e.stopPropagation();
            onAddChild(sketch.id, "right");
          }}
        >
          +
        </button>
      )}
    </div>
  );
});
