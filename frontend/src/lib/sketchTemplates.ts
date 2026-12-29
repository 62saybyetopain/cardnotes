import {
  SKETCH_DEFAULT_H,
  SKETCH_DEFAULT_W,
  SKETCH_JUNCTION_SIZE,
  SKETCH_ROLE_META,
  type SketchLineStyle,
  type SketchNodeRole,
  type SketchNodeStyle,
} from "../types";
import { GRID_SIZE, placeCardsAvoidingCollisions, type LayoutBox } from "./layout";

export type SketchTemplateId = "logic_right" | "org_down" | "fishbone" | "radial";

export interface SketchTemplateNode {
  temp_id: string;
  text: string;
  role: SketchNodeRole;
  style: SketchNodeStyle;
  color: string;
  done: 0 | 1;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SketchTemplateEdge {
  source_id: string;
  target_id: string;
  line_style: SketchLineStyle;
  label: string;
}

export interface SketchTemplatePayload {
  nodes: SketchTemplateNode[];
  edges: SketchTemplateEdge[];
}

export interface SketchTemplateMeta {
  id: SketchTemplateId;
  label: string;
  description: string;
}

export const SKETCH_TEMPLATES: SketchTemplateMeta[] = [
  { id: "logic_right", label: "向右邏輯圖", description: "由左向右展開主題、分支與行動項" },
  { id: "org_down", label: "向下階層圖", description: "目標向下拆解成子項目與待辦" },
  { id: "fishbone", label: "魚骨因果圖", description: "主幹匯流點分岔分析成因與對策" },
  { id: "radial", label: "中心發散圖", description: "由核心想法向四周輻射延伸" },
];

function node(
  temp_id: string,
  text: string,
  x: number,
  y: number,
  opts: Partial<Omit<SketchTemplateNode, "temp_id" | "text" | "x" | "y">> = {},
): SketchTemplateNode {
  const role = opts.role ?? "idea";
  const isJunction = role === "junction";
  const style: SketchNodeStyle = isJunction ? "minimal" : role === "idea" ? (opts.style ?? "box") : "box";
  return {
    temp_id,
    text: isJunction ? "" : text,
    role,
    style,
    color: opts.color ?? SKETCH_ROLE_META[role].defaultColor,
    done: opts.done ?? 0,
    x: Math.round(x),
    y: Math.round(y),
    w: opts.w ?? (isJunction ? SKETCH_JUNCTION_SIZE : SKETCH_DEFAULT_W),
    h: opts.h ?? (isJunction ? SKETCH_JUNCTION_SIZE : SKETCH_DEFAULT_H),
  };
}

function edge(
  source_id: string,
  target_id: string,
  line_style: SketchLineStyle = "smoothstep",
  label = "",
): SketchTemplateEdge {
  return { source_id, target_id, line_style, label };
}

/** 產生以 (cx, cy) 為中心的心智圖範本批次節點與連線（所有節點生成後皆可自由增刪拖曳） */
export function buildSketchTemplate(
  templateId: SketchTemplateId,
  cx: number,
  cy: number,
): SketchTemplatePayload {
  const hw = SKETCH_DEFAULT_W / 2;
  const hh = SKETCH_DEFAULT_H / 2;
  const rootW = 260;
  const rootH = 84;

  if (templateId === "logic_right") {
    return {
      nodes: [
        node("root", "核心主題", cx - 350 - rootW / 2, cy - rootH / 2, { role: "goal", w: rootW, h: rootH }),
        node("b1", "面向一：現況", cx - hw, cy - 180 - hh, { role: "idea" }),
        node("b2", "面向二：關鍵疑問", cx - hw, cy - hh, { role: "question" }),
        node("b3", "面向三：風險評估", cx - hw, cy + 180 - hh, { role: "risk" }),
        node("b1a", "補充觀察 1", cx + 340 - hw, cy - 230 - hh, { role: "idea", style: "minimal" }),
        node("b1b", "補充觀察 2", cx + 340 - hw, cy - 120 - hh, { role: "idea", style: "minimal" }),
        node("b2a", "待確認行動", cx + 340 - hw, cy - hh, { role: "action" }),
        node("b3a", "緩解決策", cx + 340 - hw, cy + 180 - hh, { role: "decision" }),
      ],
      edges: [
        edge("root", "b1", "smoothstep"),
        edge("root", "b2", "smoothstep"),
        edge("root", "b3", "smoothstep"),
        edge("b1", "b1a", "smoothstep"),
        edge("b1", "b1b", "smoothstep"),
        edge("b2", "b2a", "smoothstep"),
        edge("b3", "b3a", "smoothstep"),
      ],
    };
  }

  if (templateId === "org_down") {
    return {
      nodes: [
        node("root", "最終目標", cx - rootW / 2, cy - 200 - rootH / 2, { role: "goal", w: rootW, h: rootH }),
        node("c1", "階段一：研究", cx - 300 - hw, cy - 20 - hh, { role: "idea" }),
        node("c2", "階段二：方案", cx - hw, cy - 20 - hh, { role: "decision" }),
        node("c3", "階段三：執行", cx + 300 - hw, cy - 20 - hh, { role: "action" }),
        node("c1a", "關鍵問題", cx - 420 - hw, cy + 160 - hh, { role: "question" }),
        node("c1b", "蒐集證據", cx - 140 - hw, cy + 160 - hh, { role: "action" }),
        node("c2a", "潛在風險", cx + 140 - hw, cy + 160 - hh, { role: "risk" }),
        node("c3a", "檢核待辦", cx + 420 - hw, cy + 160 - hh, { role: "action" }),
      ],
      edges: [
        edge("root", "c1", "smoothstep"),
        edge("root", "c2", "smoothstep"),
        edge("root", "c3", "smoothstep"),
        edge("c1", "c1a", "smoothstep"),
        edge("c1", "c1b", "smoothstep"),
        edge("c2", "c2a", "smoothstep"),
        edge("c3", "c3a", "smoothstep"),
      ],
    };
  }

  if (templateId === "fishbone") {
    const js = SKETCH_JUNCTION_SIZE / 2;
    return {
      nodes: [
        node("tail", "起點背景", cx - 540 - 90, cy - 30, { role: "idea", w: 180, h: 60, style: "minimal" }),
        node("j1", "", cx - 300 - js, cy - js, { role: "junction" }),
        node("j2", "", cx - 30 - js, cy - js, { role: "junction" }),
        node("j3", "", cx + 240 - js, cy - js, { role: "junction" }),
        node("head", "問題結果", cx + 480 - hw, cy - rootH / 2, { role: "risk", w: SKETCH_DEFAULT_W, h: rootH }),
        node("u1", "人員因素", cx - 390 - hw, cy - 185 - hh, { role: "question" }),
        node("u2", "流程因素", cx - 120 - hw, cy - 185 - hh, { role: "question" }),
        node("u3", "資源因素", cx + 150 - hw, cy - 185 - hh, { role: "question" }),
        node("d1", "環境條件", cx - 390 - hw, cy + 185 - hh, { role: "idea" }),
        node("d2", "工具限制", cx - 120 - hw, cy + 185 - hh, { role: "risk" }),
        node("d3", "待驗證假設", cx + 150 - hw, cy + 185 - hh, { role: "action" }),
      ],
      edges: [
        edge("tail", "j1", "straight"),
        edge("j1", "j2", "straight"),
        edge("j2", "j3", "straight"),
        edge("j3", "head", "straight"),
        edge("u1", "j1", "straight"),
        edge("u2", "j2", "straight"),
        edge("u3", "j3", "straight"),
        edge("d1", "j1", "straight"),
        edge("d2", "j2", "straight"),
        edge("d3", "j3", "straight"),
      ],
    };
  }

  // radial（中心發散圖）
  return {
    nodes: [
      node("root", "中心主題", cx - rootW / 2, cy - rootH / 2, { role: "goal", w: rootW, h: rootH }),
      node("r1", "目標", cx - 350 - hw, cy - 135 - hh, { role: "goal" }),
      node("r2", "想法", cx + 350 - hw, cy - 135 - hh, { role: "idea" }),
      node("r3", "疑問", cx - 350 - hw, cy + 135 - hh, { role: "question" }),
      node("r4", "行動待辦", cx + 350 - hw, cy + 135 - hh, { role: "action" }),
      node("r5", "風險", cx - hw, cy - 225 - hh, { role: "risk" }),
      node("r6", "決策", cx - hw, cy + 225 - hh, { role: "decision" }),
    ],
    edges: [
      edge("root", "r1", "bezier"),
      edge("root", "r2", "bezier"),
      edge("root", "r3", "bezier"),
      edge("root", "r4", "bezier"),
      edge("root", "r5", "bezier"),
      edge("root", "r6", "bezier"),
    ],
  };
}

/** 將整組心智圖範本視為單一包圍盒，經 placeCardsAvoidingCollisions 平移至不與既有節點重疊的空白座標 */
export function placeSketchTemplateAvoidingCollisions(
  payload: SketchTemplatePayload,
  obstacles: readonly LayoutBox[],
  gridSize = GRID_SIZE * 4,
): { payload: SketchTemplatePayload; shifted: boolean } {
  if (payload.nodes.length === 0 || obstacles.length === 0) {
    return { payload, shifted: false };
  }
  const minX = Math.min(...payload.nodes.map((n) => n.x));
  const minY = Math.min(...payload.nodes.map((n) => n.y));
  const maxX = Math.max(...payload.nodes.map((n) => n.x + n.w));
  const maxY = Math.max(...payload.nodes.map((n) => n.y + n.h));
  const placed = placeCardsAvoidingCollisions(
    [{ id: "__sketch_template__", x: minX, y: minY, w: maxX - minX, h: maxY - minY }],
    obstacles,
    gridSize,
  ).get("__sketch_template__");
  if (!placed || (placed.x === minX && placed.y === minY)) {
    return { payload, shifted: false };
  }
  const dx = Math.round(placed.x - minX);
  const dy = Math.round(placed.y - minY);
  return {
    shifted: true,
    payload: {
      ...payload,
      nodes: payload.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })),
    },
  };
}
