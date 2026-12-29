import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyNodeChanges,
  Background,
  ConnectionMode,
  Controls,
  Handle,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  type OnNodeDrag,
} from "@xyflow/react";
import { api } from "../api";
import { isEditableTarget, isRemoveKey } from "../lib/keys";
import { GRID_SIZE, placeCardsAvoidingCollisions, type LayoutBox } from "../lib/layout";
import {
  buildSketchTemplate,
  placeSketchTemplateAvoidingCollisions,
  SKETCH_TEMPLATES,
  type SketchTemplateId,
} from "../lib/sketchTemplates";
import {
  SKETCH_DEFAULT_H,
  SKETCH_DEFAULT_W,
  SKETCH_ROLE_META,
  type BoardCard,
  type BoardGroup,
  type BoardNote,
  type BoardSketchEdge,
  type BoardSketchNode,
  type BoardSummary,
  type SketchEndpointKind,
  type SketchLineStyle,
} from "../types";
import { CardRefNode, type CardRefFlowNode } from "./CardRefNode";
import { SketchEdge, type SketchFlowEdge } from "./SketchEdge";
import { SketchNode, type SketchDirection, type SketchFlowNode, type SketchNodePatch } from "./SketchNode";

const GROUP_COLORS = ["slate", "blue", "green", "amber", "purple"] as const;
const NOTE_COLORS = ["amber", "blue", "green", "purple", "slate"] as const;

interface WGroupData extends Record<string, unknown> {
  groupId: string;
  label: string;
  color: string;
  onResizeEnd: (gid: string, p: { x: number; y: number; width: number; height: number }) => void;
  onRename: (gid: string, cur: string) => void;
  onCycleColor: (gid: string, cur: string) => void;
  onRemove: (gid: string) => void;
}
type WGroupNode = Node<WGroupData, "boardGroup">;

interface WNoteData extends Record<string, unknown> {
  noteId: string;
  text: string;
  color: string;
  onResizeEnd: (nid: string, p: { x: number; y: number; width: number; height: number }) => void;
  onCommitText: (nid: string, text: string) => void;
  onCycleColor: (nid: string, cur: string) => void;
  onRemove: (nid: string) => void;
}
type WNoteNode = Node<WNoteData, "boardNote">;

type WarehouseFlowNode = SketchFlowNode | WGroupNode | WNoteNode | CardRefFlowNode;

const WGroupComponent = memo(function WGroupComponent({ data, selected }: NodeProps<WGroupNode>) {
  return (
    <div className={`group-node color-${data.color || "slate"}${selected ? " selected" : ""}`}>
      <Handle type="source" id="top" position={Position.Top} className="sketch-handle group-sketch-handle" />
      <Handle type="source" id="right" position={Position.Right} className="sketch-handle group-sketch-handle" />
      <Handle type="source" id="bottom" position={Position.Bottom} className="sketch-handle group-sketch-handle" />
      <Handle type="source" id="left" position={Position.Left} className="sketch-handle group-sketch-handle" />
      <NodeResizer
        minWidth={220}
        minHeight={140}
        isVisible={Boolean(selected)}
        onResizeEnd={(_e, p) => data.onResizeEnd(data.groupId, p)}
      />
      <div className="group-header">
        <span
          className="group-title"
          onDoubleClick={(e) => {
            e.stopPropagation();
            data.onRename(data.groupId, data.label);
          }}
        >
          {data.label || "視覺分組（未命名）"}
        </span>
        <span className="group-actions nodrag">
          <button
            type="button"
            title="切換顏色"
            onClick={(e) => {
              e.stopPropagation();
              data.onCycleColor(data.groupId, data.color);
            }}
          >
            ◐
          </button>
          <button
            type="button"
            title="重新命名"
            onClick={(e) => {
              e.stopPropagation();
              data.onRename(data.groupId, data.label);
            }}
          >
            ✎
          </button>
          <button
            type="button"
            title="刪除分組框"
            onClick={(e) => {
              e.stopPropagation();
              data.onRemove(data.groupId);
            }}
          >
            ✕
          </button>
        </span>
      </div>
    </div>
  );
});

const WNoteComponent = memo(function WNoteComponent({ data, selected }: NodeProps<WNoteNode>) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.text);
  useEffect(() => {
    if (!editing) setDraft(data.text);
  }, [data.text, editing]);

  const commit = () => {
    setEditing(false);
    if (draft !== data.text) data.onCommitText(data.noteId, draft);
  };

  return (
    <div
      className={`note-node color-${data.color || "amber"}${selected ? " selected" : ""}`}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(data.text);
        setEditing(true);
      }}
    >
      <NodeResizer
        minWidth={140}
        minHeight={100}
        isVisible={Boolean(selected)}
        onResizeEnd={(_e, p) => data.onResizeEnd(data.noteId, p)}
      />
      <div className="note-header">
        <span className="muted" style={{ fontSize: 11 }}>
          靈感筆記
        </span>
        <span className="group-actions nodrag">
          <button
            type="button"
            title="切換顏色"
            onClick={(e) => {
              e.stopPropagation();
              data.onCycleColor(data.noteId, data.color);
            }}
          >
            ◐
          </button>
          <button
            type="button"
            title="刪除便利貼"
            onClick={(e) => {
              e.stopPropagation();
              data.onRemove(data.noteId);
            }}
          >
            ✕
          </button>
        </span>
      </div>
      {editing ? (
        <textarea
          className="note-input nodrag nowheel"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              setDraft(data.text);
              setEditing(false);
            }
          }}
        />
      ) : (
        <div className="note-text">{data.text || <span className="muted">雙擊輸入便利貼…</span>}</div>
      )}
    </div>
  );
});

const warehouseNodeTypes = {
  boardSketch: SketchNode,
  boardGroup: WGroupComponent,
  boardNote: WNoteComponent,
  cardRef: CardRefNode,
};
const warehouseEdgeTypes = { sketchEdge: SketchEdge };

function parseEndpoint(nodeId: string): { kind: SketchEndpointKind; id: string } | null {
  if (nodeId.startsWith("sk:")) return { kind: "sketch", id: nodeId.slice(3) };
  if (nodeId.startsWith("group:")) return { kind: "group", id: nodeId.slice(6) };
  if (nodeId.startsWith("note:")) return null;
  return { kind: "card", id: nodeId };
}

function isValidWarehouseConnection(c: Edge | Connection): boolean {
  if (!c.source || !c.target || c.source === c.target) return false;
  if (!c.source.startsWith("sk:") && !c.target.startsWith("sk:")) return false;
  return parseEndpoint(c.source) !== null && parseEndpoint(c.target) !== null;
}

interface CanvasProps {
  board: BoardSummary;
  onBack: () => void;
  onBoardsChanged: () => void | Promise<void>;
  onSelectCard: (cardId: string) => void;
  rightOpen: boolean;
  onToggleRight: () => void;
  report: (e: unknown, prefix?: string) => void;
  info: (text: string) => void;
}

function SketchWarehouseCanvasInner({
  board,
  onBack,
  onBoardsChanged,
  onSelectCard,
  rightOpen,
  onToggleRight,
  report,
  info,
}: CanvasProps) {
  const rf = useReactFlow();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [nodes, setNodes] = useState<WarehouseFlowNode[]>([]);
  const [boardCards, setBoardCards] = useState<BoardCard[]>([]);
  const [sketchEdges, setSketchEdges] = useState<BoardSketchEdge[]>([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<Set<string>>(new Set());
  const [tplOpen, setTplOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const displayNodesRef = useRef<WarehouseFlowNode[]>(nodes);
  const savedRef = useRef(new Map<string, { x: number; y: number; w: number; h: number }>());

  const collectWarehouseObstacles = useCallback((): LayoutBox[] =>
    displayNodesRef.current.map((n) => {
      const g = savedRef.current.get(n.id);
      const fallbackW =
        n.type === "boardGroup"
          ? 360
          : n.type === "boardNote"
            ? 260
            : n.type === "boardSketch"
              ? n.data.sketch.w
              : 180;
      const fallbackH =
        n.type === "boardGroup"
          ? 240
          : n.type === "boardNote"
            ? 220
            : n.type === "boardSketch"
              ? n.data.sketch.h
              : 36;
      return {
        id: n.id,
        x: g?.x ?? n.position.x,
        y: g?.y ?? n.position.y,
        w: g?.w ?? n.measured?.width ?? n.width ?? fallbackW,
        h:
          n.type === "boardSketch"
            ? Math.max(g?.h ?? 0, n.measured?.height ?? n.height ?? 0) || fallbackH
            : (g?.h ?? n.measured?.height ?? n.height ?? fallbackH),
      };
    }),
  []);

  const sketchNodeBoxStyle = (sk: BoardSketchNode) =>
    sk.role === "junction"
      ? { width: sk.w, height: sk.h, style: { width: sk.w, height: sk.h } }
      : { width: sk.w, height: undefined, style: { width: sk.w, minHeight: sk.h, height: "auto" as const } };

  const onPatchSketch = useCallback(
    async (sid: string, patch: SketchNodePatch) => {
      const nodeId = `sk:${sid}`;
      const prev = nodesRef.current.find((n): n is SketchFlowNode => n.id === nodeId && n.type === "boardSketch");
      if (!prev) return;
      const prevSk = prev.data.sketch;
      const optimistic: BoardSketchNode = { ...prevSk, ...patch };
      setNodes((ns) =>
        ns.map((n) =>
          n.id === nodeId && n.type === "boardSketch"
            ? {
                ...n,
                ...sketchNodeBoxStyle(optimistic),
                data: { ...n.data, sketch: optimistic },
              }
            : n,
        ),
      );
      try {
        const updated = await api.patchBoardSketchNode(board.id, sid, patch);
        savedRef.current.set(nodeId, { x: updated.x, y: updated.y, w: updated.w, h: updated.h });
        setNodes((ns) =>
          ns.map((n) =>
            n.id === nodeId && n.type === "boardSketch"
              ? {
                  ...n,
                  ...sketchNodeBoxStyle(updated),
                  data: { ...n.data, sketch: updated },
                }
              : n,
          ),
        );
      } catch (e) {
        setNodes((ns) =>
          ns.map((n) =>
            n.id === nodeId && n.type === "boardSketch"
              ? {
                  ...n,
                  ...sketchNodeBoxStyle(prevSk),
                  data: { ...n.data, sketch: prevSk },
                }
              : n,
          ),
        );
        report(e, "更新分支格失敗");
      }
    },
    [board.id, report],
  );

  const onDeleteSketch = useCallback(
    async (sid: string) => {
      try {
        await api.deleteBoardSketchNode(board.id, sid);
        const nodeId = `sk:${sid}`;
        setNodes((ns) => ns.filter((n) => n.id !== nodeId));
        setSketchEdges((ls) =>
          ls.filter(
            (e) =>
              !(e.source_kind === "sketch" && e.source_id === sid) &&
              !(e.target_kind === "sketch" && e.target_id === sid),
          ),
        );
        savedRef.current.delete(nodeId);
        void onBoardsChanged();
      } catch (e) {
        report(e, "刪除分支格失敗");
      }
    },
    [board.id, onBoardsChanged, report],
  );

  const addChildRef = useRef<((sid: string, dir: SketchDirection) => Promise<void>) | undefined>(undefined);
  const onAddSketchChild = useCallback((sid: string, dir: SketchDirection) => void addChildRef.current?.(sid, dir), []);

  const toSketchFlowNode = useCallback(
    (sk: BoardSketchNode): SketchFlowNode => ({
      id: `sk:${sk.id}`,
      type: "boardSketch",
      position: { x: sk.x, y: sk.y },
      ...sketchNodeBoxStyle(sk),
      data: {
        sketch: sk,
        onPatch: (id, patch) => void onPatchSketch(id, patch),
        onAddChild: onAddSketchChild,
        onDelete: (id) => void onDeleteSketch(id),
      },
    }),
    [onAddSketchChild, onDeleteSketch, onPatchSketch],
  );

  addChildRef.current = async (sid, dir) => {
    const parent = nodesRef.current.find((n): n is SketchFlowNode => n.id === `sk:${sid}` && n.type === "boardSketch");
    if (!parent) return;
    const p = parent.data.sketch;
    const childRole = p.role === "junction" ? "idea" : p.role;
    const childStyle = childRole === "idea" && p.style === "minimal" ? "minimal" : "box";
    const childColor = SKETCH_ROLE_META[childRole].defaultColor;
    const nx =
      dir === "right"
        ? p.x + p.w + 84
        : dir === "left"
          ? p.x - SKETCH_DEFAULT_W - 84
          : p.x + (p.w - SKETCH_DEFAULT_W) / 2;
    const ny =
      dir === "bottom"
        ? p.y + p.h + 76
        : dir === "top"
          ? p.y - SKETCH_DEFAULT_H - 76
          : p.y + (p.h - SKETCH_DEFAULT_H) / 2;
    const pcx = p.x + p.w / 2;
    const pcy = p.y + p.h / 2;
    const obstacles = collectWarehouseObstacles().filter(
      (o) => !(o.id.startsWith("group:") && pcx >= o.x && pcx <= o.x + o.w && pcy >= o.y && pcy <= o.y + o.h),
    );
    const baseX = Math.round(nx);
    const baseY = Math.round(ny);
    const placed = placeCardsAvoidingCollisions(
      [{ id: "__new_sketch_child__", x: baseX, y: baseY, w: SKETCH_DEFAULT_W, h: SKETCH_DEFAULT_H }],
      obstacles,
      GRID_SIZE * 2,
    ).get("__new_sketch_child__");
    try {
      const child = await api.createBoardSketchNode(board.id, {
        text: "新分支",
        role: childRole,
        style: childStyle,
        color: childColor,
        x: Math.round(placed?.x ?? baseX),
        y: Math.round(placed?.y ?? baseY),
        w: SKETCH_DEFAULT_W,
        h: SKETCH_DEFAULT_H,
      });
      const edgeRes = await api.createBoardSketchEdge(board.id, {
        source_kind: "sketch",
        source_id: sid,
        target_kind: "sketch",
        target_id: child.id,
        line_style: "smoothstep",
      });
      savedRef.current.set(`sk:${child.id}`, { x: child.x, y: child.y, w: child.w, h: child.h });
      setNodes((ns) => [...ns.map((m) => ({ ...m, selected: false })), { ...toSketchFlowNode(child), selected: true }]);
      setSketchEdges((ls) => (ls.some((e) => e.id === edgeRes.id) ? ls : [...ls, edgeRes]));
      setSelectedEdgeIds(new Set());
      void onBoardsChanged();
    } catch (e) {
      report(e, "新增分支格失敗");
    }
  };

  const toGroupNode = useCallback(
    (g: BoardGroup): WGroupNode => ({
      id: `group:${g.id}`,
      type: "boardGroup",
      position: { x: g.x, y: g.y },
      width: g.w,
      height: g.h,
      zIndex: -1,
      style: { width: g.w, height: g.h, zIndex: -1 },
      data: {
        groupId: g.id,
        label: g.label,
        color: g.color || "slate",
        onResizeEnd: (gid, p) => {
          void api
            .patchBoardGroup(board.id, gid, { x: p.x, y: p.y, w: p.width, h: p.height })
            .then(() => {
              savedRef.current.set(`group:${gid}`, { x: p.x, y: p.y, w: p.width, h: p.height });
            })
            .catch((e) => report(e, "調整分組框大小失敗"));
        },
        onRename: (gid, cur) => {
          const next = window.prompt("修改分組框名稱", cur);
          if (next === null) return;
          void api
            .patchBoardGroup(board.id, gid, { label: next.trim() || "視覺分組" })
            .then(() => {
              setNodes((ns) =>
                ns.map((n) =>
                  n.id === `group:${gid}` && n.type === "boardGroup"
                    ? { ...n, data: { ...n.data, label: next.trim() || "視覺分組" } }
                    : n,
                ),
              );
            })
            .catch((e) => report(e, "重新命名分組框失敗"));
        },
        onCycleColor: (gid, cur) => {
          const idx = GROUP_COLORS.indexOf((cur || "slate") as (typeof GROUP_COLORS)[number]);
          const color = GROUP_COLORS[(idx + 1) % GROUP_COLORS.length];
          void api
            .patchBoardGroup(board.id, gid, { color })
            .then(() => {
              setNodes((ns) =>
                ns.map((n) => (n.id === `group:${gid}` && n.type === "boardGroup" ? { ...n, data: { ...n.data, color } } : n)),
              );
            })
            .catch((e) => report(e, "切換分組框顏色失敗"));
        },
        onRemove: (gid) => {
          void api
            .deleteBoardGroup(board.id, gid)
            .then(() => {
              setNodes((ns) => ns.filter((n) => n.id !== `group:${gid}`));
              setSketchEdges((ls) =>
                ls.filter(
                  (e) =>
                    !(e.source_kind === "group" && e.source_id === gid) &&
                    !(e.target_kind === "group" && e.target_id === gid),
                ),
              );
              savedRef.current.delete(`group:${gid}`);
            })
            .catch((e) => report(e, "刪除分組框失敗"));
        },
      },
    }),
    [board.id, report],
  );

  const toNoteNode = useCallback(
    (nt: BoardNote): WNoteNode => ({
      id: `note:${nt.id}`,
      type: "boardNote",
      position: { x: nt.x, y: nt.y },
      width: nt.w,
      height: nt.h ?? 220,
      style: { width: nt.w, height: nt.h ?? 220 },
      data: {
        noteId: nt.id,
        text: nt.text,
        color: nt.color || "amber",
        onResizeEnd: (nid, p) => {
          void api
            .patchBoardNote(board.id, nid, { x: p.x, y: p.y, w: p.width, h: p.height })
            .then(() => {
              savedRef.current.set(`note:${nid}`, { x: p.x, y: p.y, w: p.width, h: p.height });
            })
            .catch((e) => report(e, "調整便利貼大小失敗"));
        },
        onCommitText: (nid, text) => {
          void api
            .patchBoardNote(board.id, nid, { text })
            .then(() => {
              setNodes((ns) =>
                ns.map((n) => (n.id === `note:${nid}` && n.type === "boardNote" ? { ...n, data: { ...n.data, text } } : n)),
              );
            })
            .catch((e) => report(e, "儲存便利貼內容失敗"));
        },
        onCycleColor: (nid, cur) => {
          const idx = NOTE_COLORS.indexOf((cur || "amber") as (typeof NOTE_COLORS)[number]);
          const color = NOTE_COLORS[(idx + 1) % NOTE_COLORS.length];
          void api
            .patchBoardNote(board.id, nid, { color })
            .then(() => {
              setNodes((ns) =>
                ns.map((n) => (n.id === `note:${nid}` && n.type === "boardNote" ? { ...n, data: { ...n.data, color } } : n)),
              );
            })
            .catch((e) => report(e, "切換便利貼顏色失敗"));
        },
        onRemove: (nid) => {
          void api
            .deleteBoardNote(board.id, nid)
            .then(() => {
              setNodes((ns) => ns.filter((n) => n.id !== `note:${nid}`));
              savedRef.current.delete(`note:${nid}`);
            })
            .catch((e) => report(e, "刪除便利貼失敗"));
        },
      },
    }),
    [board.id, report],
  );

  // 載入容器資料
  useEffect(() => {
    let alive = true;
    setLoading(true);
    savedRef.current.clear();
    api
      .getBoard(board.id)
      .then((data) => {
        if (!alive) return;
        const groups = data.groups ?? [];
        const notes = data.notes ?? [];
        const skNodes = data.sketch_nodes ?? [];
        const skEdges = data.sketch_edges ?? [];
        groups.forEach((g) => savedRef.current.set(`group:${g.id}`, { x: g.x, y: g.y, w: g.w, h: g.h }));
        notes.forEach((n) => savedRef.current.set(`note:${n.id}`, { x: n.x, y: n.y, w: n.w, h: n.h ?? 220 }));
        skNodes.forEach((s) => savedRef.current.set(`sk:${s.id}`, { x: s.x, y: s.y, w: s.w, h: s.h }));
        setBoardCards(data.cards ?? []);
        setSketchEdges(skEdges);
        setNodes([...groups.map(toGroupNode), ...notes.map(toNoteNode), ...skNodes.map(toSketchFlowNode)]);
        window.setTimeout(() => {
          if (alive && skNodes.length + groups.length + notes.length > 0) {
            void rf.fitView({ padding: 0.2, duration: 150 });
          }
        }, 40);
      })
      .catch((e) => report(e, "載入自由心智圖失敗"))
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [board.id, report, rf, toGroupNode, toNoteNode, toSketchFlowNode]);

  // 方案 A1：只渲染「至少被一條自由連線接上」的正式卡片超連結膠囊（不可拖曳刪除，點擊在右側欄開啟）
  const linkedCardNodes = useMemo<CardRefFlowNode[]>(() => {
    const connectedIds = new Set<string>();
    for (const se of sketchEdges) {
      if (se.source_kind === "card") connectedIds.add(se.source_id);
      if (se.target_kind === "card") connectedIds.add(se.target_id);
    }
    if (connectedIds.size === 0) return [];
    return boardCards
      .filter((c) => connectedIds.has(c.card_id))
      .map((c) => ({
        id: c.card_id,
        type: "cardRef" as const,
        position: { x: c.x, y: c.y },
        draggable: false,
        selectable: false,
        data: {
          cardId: c.card_id,
          title: c.title,
          onOpen: onSelectCard,
        },
      }));
  }, [boardCards, onSelectCard, sketchEdges]);

  const displayNodes = useMemo<WarehouseFlowNode[]>(() => [...nodes, ...linkedCardNodes], [linkedCardNodes, nodes]);
  displayNodesRef.current = displayNodes;

  const onBranchEdge = useCallback(
    async (edgeId: string, x: number, y: number) => {
      try {
        const res = await api.branchBoardSketchEdge(board.id, edgeId, {
          jx: x,
          jy: y,
          cx: x - SKETCH_DEFAULT_W / 2,
          cy: y + 84,
          text: "新旁支",
        });
        savedRef.current.set(`sk:${res.junction.id}`, {
          x: res.junction.x,
          y: res.junction.y,
          w: res.junction.w,
          h: res.junction.h,
        });
        savedRef.current.set(`sk:${res.child.id}`, {
          x: res.child.x,
          y: res.child.y,
          w: res.child.w,
          h: res.child.h,
        });
        setNodes((ns) => [
          ...ns.map((m) => ({ ...m, selected: false })),
          toSketchFlowNode(res.junction),
          { ...toSketchFlowNode(res.child), selected: true },
        ]);
        setSketchEdges((ls) => [
          ...ls.map((e) => (e.id === res.edge_updated.id ? res.edge_updated : e)),
          ...res.edges_created,
        ]);
        setSelectedEdgeIds(new Set());
        void onBoardsChanged();
      } catch (e) {
        report(e, "從連線分岔失敗");
      }
    },
    [board.id, onBoardsChanged, report, toSketchFlowNode],
  );

  const onPatchEdge = useCallback(
    async (edgeId: string, patch: { line_style?: SketchLineStyle; label?: string }) => {
      try {
        const updated = await api.patchBoardSketchEdge(board.id, edgeId, patch);
        setSketchEdges((ls) => ls.map((e) => (e.id === edgeId ? updated : e)));
      } catch (e) {
        report(e, "更新連線失敗");
      }
    },
    [board.id, report],
  );

  const onDeleteEdge = useCallback(
    async (edgeId: string) => {
      try {
        await api.deleteBoardSketchEdge(board.id, edgeId);
        setSketchEdges((ls) => ls.filter((e) => e.id !== edgeId));
        setSelectedEdgeIds((prev) => {
          const next = new Set(prev);
          next.delete(edgeId);
          return next;
        });
        void onBoardsChanged();
      } catch (e) {
        report(e, "刪除連線失敗");
      }
    },
    [board.id, onBoardsChanged, report],
  );

  const edges = useMemo<SketchFlowEdge[]>(
    () =>
      sketchEdges.map((se) => ({
        id: `skedge:${se.id}`,
        type: "sketchEdge",
        source: se.source_kind === "sketch" ? `sk:${se.source_id}` : se.source_kind === "group" ? `group:${se.source_id}` : se.source_id,
        target: se.target_kind === "sketch" ? `sk:${se.target_id}` : se.target_kind === "group" ? `group:${se.target_id}` : se.target_id,
        selected: selectedEdgeIds.has(se.id),
        selectable: true,
        focusable: true,
        deletable: false,
        data: {
          edge: se,
          onBranch: (eid, x, y) => void onBranchEdge(eid, x, y),
          onPatch: (eid, patch) => void onPatchEdge(eid, patch),
          onDelete: (eid) => void onDeleteEdge(eid),
        },
      })),
    [onBranchEdge, onDeleteEdge, onPatchEdge, selectedEdgeIds, sketchEdges],
  );

  const onNodesChange = useCallback((changes: NodeChange<WarehouseFlowNode>[]) => {
    const filtered = changes.filter((c) => !("id" in c && linkedCardNodes.some((cn) => cn.id === c.id)));
    if (filtered.length > 0) setNodes((ns) => applyNodeChanges(filtered, ns));
  }, [linkedCardNodes]);

  const onEdgesChange = useCallback(
    (changes: EdgeChange<Edge>[]) => {
      const selectChanges = changes.filter((c): c is Extract<EdgeChange<Edge>, { type: "select" }> => c.type === "select");
      if (selectChanges.length === 0) return;
      setSelectedEdgeIds((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const sc of selectChanges) {
          if (!sc.id.startsWith("skedge:")) continue;
          const sid = sc.id.slice("skedge:".length);
          if (sc.selected && !next.has(sid)) {
            next.add(sid);
            changed = true;
          } else if (!sc.selected && next.has(sid)) {
            next.delete(sid);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  const onNodeDragStop: OnNodeDrag<WarehouseFlowNode> = useCallback(
    async (_e, _node, dragged) => {
      const movedSk = dragged.filter((n): n is SketchFlowNode => n.type === "boardSketch");
      if (movedSk.length > 0) {
        try {
          await api.patchBoardSketchNodes(
            board.id,
            movedSk.map((sn) => ({ id: sn.data.sketch.id, x: sn.position.x, y: sn.position.y })),
          );
          movedSk.forEach((sn) => {
            savedRef.current.set(sn.id, { x: sn.position.x, y: sn.position.y, w: sn.data.sketch.w, h: sn.data.sketch.h });
          });
          setNodes((ns) =>
            ns.map((n) => {
              const hit = movedSk.find((m) => m.id === n.id);
              if (!hit || n.type !== "boardSketch") return n;
              return { ...n, data: { ...n.data, sketch: { ...n.data.sketch, x: hit.position.x, y: hit.position.y } } };
            }),
          );
        } catch (e) {
          report(e, "儲存分支格位置失敗");
        }
      }
      for (const gn of dragged.filter((n): n is WGroupNode => n.type === "boardGroup")) {
        try {
          await api.patchBoardGroup(board.id, gn.data.groupId, { x: gn.position.x, y: gn.position.y });
          const prev = savedRef.current.get(gn.id);
          savedRef.current.set(gn.id, { x: gn.position.x, y: gn.position.y, w: prev?.w ?? 360, h: prev?.h ?? 240 });
        } catch (e) {
          report(e, "儲存分組框位置失敗");
        }
      }
      for (const nn of dragged.filter((n): n is WNoteNode => n.type === "boardNote")) {
        try {
          await api.patchBoardNote(board.id, nn.data.noteId, { x: nn.position.x, y: nn.position.y });
          const prev = savedRef.current.get(nn.id);
          savedRef.current.set(nn.id, { x: nn.position.x, y: nn.position.y, w: prev?.w ?? 260, h: prev?.h ?? 220 });
        } catch (e) {
          report(e, "儲存便利貼位置失敗");
        }
      }
    },
    [board.id, report],
  );

  const onConnect = useCallback(
    async (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      const se = parseEndpoint(c.source);
      const te = parseEndpoint(c.target);
      if (!se || !te || (se.kind !== "sketch" && te.kind !== "sketch")) return;
      try {
        const res = await api.createBoardSketchEdge(board.id, {
          source_kind: se.kind,
          source_id: se.id,
          target_kind: te.kind,
          target_id: te.id,
          line_style: "smoothstep",
        });
        setSketchEdges((ls) => {
          if (ls.some((e) => e.id === res.id)) {
            info("這條連線已存在");
            return ls;
          }
          void onBoardsChanged();
          return [...ls, res];
        });
      } catch (e) {
        report(e, "建立自由連線失敗");
      }
    },
    [board.id, info, onBoardsChanged, report],
  );

  const removeSelected = useCallback(async () => {
    const selSk = nodesRef.current.filter((n): n is SketchFlowNode => n.type === "boardSketch" && !!n.selected);
    const selGroups = nodesRef.current.filter((n): n is WGroupNode => n.type === "boardGroup" && !!n.selected);
    const selNotes = nodesRef.current.filter((n): n is WNoteNode => n.type === "boardNote" && !!n.selected);
    const selEdgeIds = Array.from(selectedEdgeIds);
    if (!selSk.length && !selGroups.length && !selNotes.length && !selEdgeIds.length) return;

    for (const eid of selEdgeIds) await onDeleteEdge(eid);
    for (const s of selSk) await onDeleteSketch(s.data.sketch.id);
    for (const g of selGroups) {
      try {
        await api.deleteBoardGroup(board.id, g.data.groupId);
        setNodes((ns) => ns.filter((n) => n.id !== g.id));
        setSketchEdges((ls) =>
          ls.filter(
            (e) =>
              !(e.source_kind === "group" && e.source_id === g.data.groupId) &&
              !(e.target_kind === "group" && e.target_id === g.data.groupId),
          ),
        );
      } catch (e) {
        report(e, "刪除分組框失敗");
      }
    }
    for (const nt of selNotes) {
      try {
        await api.deleteBoardNote(board.id, nt.data.noteId);
        setNodes((ns) => ns.filter((n) => n.id !== nt.id));
      } catch (e) {
        report(e, "刪除便利貼失敗");
      }
    }
  }, [board.id, onDeleteEdge, onDeleteSketch, report, selectedEdgeIds]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isRemoveKey(e) || isEditableTarget(e.target)) return;
      if (!nodesRef.current.some((n) => n.selected) && selectedEdgeIds.size === 0) return;
      e.preventDefault();
      void removeSelected();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [removeSelected, selectedEdgeIds]);

  const flowCenter = () => {
    const r = wrapRef.current?.getBoundingClientRect();
    return r ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 240, y: 180 };
  };

  const handleAddSketch = async () => {
    const c = flowCenter();
    const baseX = Math.round(c.x - SKETCH_DEFAULT_W / 2);
    const baseY = Math.round(c.y - SKETCH_DEFAULT_H / 2);
    const placed = placeCardsAvoidingCollisions(
      [{ id: "__new_sketch__", x: baseX, y: baseY, w: SKETCH_DEFAULT_W, h: SKETCH_DEFAULT_H }],
      collectWarehouseObstacles(),
      GRID_SIZE * 2,
    ).get("__new_sketch__");
    try {
      const sk = await api.createBoardSketchNode(board.id, {
        text: "新想法",
        role: "idea",
        style: "box",
        color: SKETCH_ROLE_META.idea.defaultColor,
        x: Math.round(placed?.x ?? baseX),
        y: Math.round(placed?.y ?? baseY),
        w: SKETCH_DEFAULT_W,
        h: SKETCH_DEFAULT_H,
      });
      savedRef.current.set(`sk:${sk.id}`, { x: sk.x, y: sk.y, w: sk.w, h: sk.h });
      setNodes((ns) => [...ns.map((m) => ({ ...m, selected: false })), { ...toSketchFlowNode(sk), selected: true }]);
      setSelectedEdgeIds(new Set());
      void onBoardsChanged();
    } catch (e) {
      report(e, "新增分支格失敗");
    }
  };

  const handleTemplate = async (templateId: SketchTemplateId) => {
    setTplOpen(false);
    const c = flowCenter();
    const rawTpl = buildSketchTemplate(templateId, c.x, c.y);
    const { payload: tpl, shifted } = placeSketchTemplateAvoidingCollisions(
      rawTpl,
      collectWarehouseObstacles(),
      GRID_SIZE * 4,
    );
    try {
      const res = await api.batchCreateBoardSketch(board.id, tpl);
      res.nodes.forEach((s) => savedRef.current.set(`sk:${s.id}`, { x: s.x, y: s.y, w: s.w, h: s.h }));
      setNodes((ns) => [...ns.map((m) => ({ ...m, selected: false })), ...res.nodes.map(toSketchFlowNode)]);
      setSketchEdges((ls) => [...ls, ...res.edges]);
      void onBoardsChanged();
      const label = SKETCH_TEMPLATES.find((t) => t.id === templateId)?.label ?? templateId;
      info(shifted ? `已於附近空白區域生成「${label}」範本（避開既有節點）` : `已生成「${label}」範本`);
    } catch (e) {
      report(e, "套用心智圖範本失敗");
    }
  };

  const handleAddGroup = async () => {
    const label = window.prompt("輸入分組框名稱", "視覺分組");
    if (label === null) return;
    const c = flowCenter();
    try {
      const g = await api.createBoardGroup(board.id, {
        label: label.trim() || "視覺分組",
        x: Math.round(c.x - 190),
        y: Math.round(c.y - 130),
        w: 380,
        h: 260,
        color: "slate",
      });
      savedRef.current.set(`group:${g.id}`, { x: g.x, y: g.y, w: g.w, h: g.h });
      setNodes((ns) => [toGroupNode(g), ...ns]);
    } catch (e) {
      report(e, "新增分組框失敗");
    }
  };

  const handleAddNote = async () => {
    const c = flowCenter();
    try {
      const n = await api.createBoardNote(board.id, {
        x: Math.round(c.x - 130),
        y: Math.round(c.y - 110),
        w: 260,
        h: 220,
      });
      savedRef.current.set(`note:${n.id}`, { x: n.x, y: n.y, w: n.w, h: n.h ?? 220 });
      setNodes((ns) => [...ns, toNoteNode(n)]);
    } catch (e) {
      report(e, "新增便利貼失敗");
    }
  };

  return (
    <div className="sketch-canvas-shell">
      <div className="sketch-canvas-bar">
        <button type="button" onClick={onBack}>
          ← 返回倉庫
        </button>
        <span className="sketch-canvas-title">
          <span className={`facet-badge${board.kind === "sketch" ? " green" : ""}`}>
            {board.kind === "sketch" ? "獨立草稿" : "白板"}
          </span>
          {board.name}
        </span>
        <button type="button" className="primary" onClick={() => void handleAddSketch()}>
          + 分支格
        </button>
        <div className="sketch-template-menu-wrap">
          <button type="button" onClick={() => setTplOpen((v) => !v)}>
            範本 ▾
          </button>
          {tplOpen && (
            <div className="sketch-template-menu">
              {SKETCH_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="sketch-template-item"
                  onClick={() => void handleTemplate(t.id)}
                >
                  <strong>{t.label}</strong>
                  <span>{t.description}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button type="button" onClick={() => void handleAddGroup()}>
          + 分組框
        </button>
        <button type="button" onClick={() => void handleAddNote()}>
          + 便利貼
        </button>
        <button type="button" onClick={onToggleRight} title={rightOpen ? "收合右側面板" : "展開右側面板"}>
          {rightOpen ? "▶" : "◀"}
        </button>
      </div>
      <div className="sketch-canvas-wrap" ref={wrapRef}>
        {loading && <div className="muted pad">載入中…</div>}
        <ReactFlow
          nodes={displayNodes}
          edges={edges}
          nodeTypes={warehouseNodeTypes}
          edgeTypes={warehouseEdgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onConnect={onConnect}
          isValidConnection={isValidWarehouseConnection}
          connectionMode={ConnectionMode.Loose}
          selectionMode={SelectionMode.Partial}
          selectionKeyCode="Space"
          deleteKeyCode={null}
          minZoom={0.2}
          maxZoom={2}
        >
          <Background gap={20} />
          <Controls />
        </ReactFlow>
      </div>
    </div>
  );
}

interface WarehouseProps {
  boards: BoardSummary[];
  rightOpen: boolean;
  onToggleRight: () => void;
  onSelectCard: (cardId: string) => void;
  onBoardsChanged: () => void | Promise<void>;
  report: (e: unknown, prefix?: string) => void;
  info: (text: string) => void;
}

export function SketchWarehouseView({
  boards,
  rightOpen,
  onToggleRight,
  onSelectCard,
  onBoardsChanged,
  report,
  info,
}: WarehouseProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showAllBoards, setShowAllBoards] = useState(false);

  const drafts = useMemo(() => boards.filter((b) => b.kind === "sketch"), [boards]);
  const pcBoards = useMemo(
    () =>
      boards.filter((b) => {
        if (b.kind === "sketch" || b.question?.archived_at) return false;
        if (showAllBoards) return true;
        return (b.sketch_node_count ?? 0) + (b.sketch_edge_count ?? 0) > 0;
      }),
    [boards, showAllBoards],
  );

  const activeBoard = activeId ? boards.find((b) => b.id === activeId) ?? null : null;

  const createDraft = async () => {
    const name = window.prompt("輸入新自由心智圖草稿名稱", "頭腦風暴草稿");
    if (!name?.trim()) return;
    try {
      const created = await api.createBoard(name.trim(), "sketch");
      await onBoardsChanged();
      setActiveId(created.id);
    } catch (e) {
      report(e, "新建自由心智圖草稿失敗");
    }
  };

  const renameDraft = async (b: BoardSummary) => {
    const name = window.prompt("重新命名自由心智圖草稿", b.name);
    if (!name?.trim() || name.trim() === b.name) return;
    try {
      await api.renameBoard(b.id, name.trim());
      await onBoardsChanged();
    } catch (e) {
      report(e, "重新命名失敗");
    }
  };

  const deleteDraft = async (b: BoardSummary) => {
    if (!window.confirm(`確定要刪除草稿「${b.name}」嗎？`)) return;
    try {
      await api.deleteBoard(b.id);
      if (activeId === b.id) setActiveId(null);
      await onBoardsChanged();
    } catch (e) {
      report(e, "刪除草稿失敗");
    }
  };

  if (activeBoard) {
    return (
      <ReactFlowProvider>
        <SketchWarehouseCanvasInner
          board={activeBoard}
          onBack={() => setActiveId(null)}
          onBoardsChanged={onBoardsChanged}
          onSelectCard={onSelectCard}
          rightOpen={rightOpen}
          onToggleRight={onToggleRight}
          report={report}
          info={info}
        />
      </ReactFlowProvider>
    );
  }

  return (
    <div className="sketch-warehouse">
      <div className="sketch-warehouse-scroll">
        <div className="sketch-warehouse-header">
          <div>
            <h2>自由心智圖倉庫</h2>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              建立可同步回電腦端白板的頭腦風暴草稿；白板既有正式卡片若被連線接上，會以超連結膠囊呈現。
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button type="button" className="primary" onClick={() => void createDraft()}>
              + 新建自由心智圖
            </button>
            <button type="button" onClick={onToggleRight} title={rightOpen ? "收合右側面板" : "展開右側面板"}>
              {rightOpen ? "▶" : "◀"}
            </button>
          </div>
        </div>

        <section className="sketch-warehouse-section">
          <div className="sketch-warehouse-section-head">
            <h3>獨立草稿（網頁新建）</h3>
            <span className="muted" style={{ fontSize: 12 }}>
              {drafts.length} 份
            </span>
          </div>
          {drafts.length === 0 ? (
            <div className="empty">尚無獨立草稿。點右上角「+ 新建自由心智圖」開始發想！</div>
          ) : (
            <div className="sketch-warehouse-grid">
              {drafts.map((d) => (
                <div key={d.id} className="sketch-warehouse-card">
                  <div className="sketch-warehouse-card-title">{d.name}</div>
                  <div className="sketch-warehouse-card-meta">
                    分支格 {d.sketch_node_count ?? 0} · 連線 {d.sketch_edge_count ?? 0}
                  </div>
                  <div className="sketch-warehouse-card-actions">
                    <button type="button" className="primary" onClick={() => setActiveId(d.id)}>
                      開啟畫布
                    </button>
                    <button type="button" onClick={() => void renameDraft(d)}>
                      改名
                    </button>
                    <button type="button" className="danger" onClick={() => void deleteDraft(d)}>
                      刪除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="sketch-warehouse-section">
          <div className="sketch-warehouse-section-head">
            <h3>白板中的自由心智圖</h3>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={showAllBoards}
                onChange={(e) => setShowAllBoards(e.target.checked)}
              />
              顯示全部白板
            </label>
          </div>
          {pcBoards.length === 0 ? (
            <div className="empty">
              {showAllBoards
                ? "目前沒有任何白板。"
                : "目前沒有包含自由分支格的白板。可勾選右上角「顯示全部白板」來幫既有白板加上分支格。"}
            </div>
          ) : (
            <div className="sketch-warehouse-grid">
              {pcBoards.map((b) => (
                <div key={b.id} className="sketch-warehouse-card">
                  <div className="sketch-warehouse-card-title">{b.name}</div>
                  <div className="sketch-warehouse-card-meta">
                    分支格 {b.sketch_node_count ?? 0} · 連線 {b.sketch_edge_count ?? 0} · 卡片 {b.card_count}
                  </div>
                  <div className="sketch-warehouse-card-actions">
                    <button type="button" className="primary" onClick={() => setActiveId(b.id)}>
                      編輯自由心智圖
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
