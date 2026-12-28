import {
  SKETCH_DEFAULT_H,
  SKETCH_DEFAULT_W,
  SKETCH_JUNCTION_SIZE,
  type SketchLineStyle,
  type SketchNodeRole,
  type SketchNodeStyle,
} from "../types";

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
  return {
    temp_id,
    text: isJunction ? "" : text,
    role,
    style: opts.style ?? (isJunction ? "minimal" : "box"),
    color: opts.color ?? (role === "goal" ? "blue" : role === "action" ? "green" : role === "question" ? "amber" : role === "risk" ? "rose" : role === "decision" ? "purple" : "slate"),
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

  if (templateId === "logic_right") {
    return {
      nodes: [
        node("root", "核心主題", cx - 260 - hw, cy - hh, { role: "goal", w: 196, h: 64 }),
        node("b1", "面向一：現況", cx - 10 - hw, cy - 135 - hh, { role: "idea" }),
        node("b2", "面向二：關鍵疑問", cx - 10 - hw, cy - hh, { role: "question" }),
        node("b3", "面向三：風險評估", cx - 10 - hw, cy + 135 - hh, { role: "risk" }),
        node("b1a", "補充觀察 1", cx + 240 - hw, cy - 175 - hh, { role: "idea", style: "minimal" }),
        node("b1b", "補充觀察 2", cx + 240 - hw, cy - 95 - hh, { role: "idea", style: "minimal" }),
        node("b2a", "待確認行動", cx + 240 - hw, cy - hh, { role: "action" }),
        node("b3a", "緩解決策", cx + 240 - hw, cy + 135 - hh, { role: "decision" }),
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
        node("root", "最終目標", cx - hw, cy - 150 - hh, { role: "goal", w: 200, h: 64 }),
        node("c1", "階段一：研究", cx - 230 - hw, cy - 15 - hh, { role: "idea" }),
        node("c2", "階段二：方案", cx - hw, cy - 15 - hh, { role: "decision" }),
        node("c3", "階段三：執行", cx + 230 - hw, cy - 15 - hh, { role: "action" }),
        node("c1a", "關鍵問題", cx - 320 - hw, cy + 125 - hh, { role: "question" }),
        node("c1b", "蒐集證據", cx - 140 - hw, cy + 125 - hh, { role: "action" }),
        node("c2a", "潛在風險", cx + 40 - hw, cy + 125 - hh, { role: "risk" }),
        node("c3a", "檢核待辦", cx + 230 - hw, cy + 125 - hh, { role: "action" }),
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
        node("tail", "起點背景", cx - 380 - hw, cy - hh, { role: "idea", w: 132, h: 44, style: "minimal" }),
        node("j1", "", cx - 200 - js, cy - js, { role: "junction" }),
        node("j2", "", cx - 20 - js, cy - js, { role: "junction" }),
        node("j3", "", cx + 150 - js, cy - js, { role: "junction" }),
        node("head", "問題結果", cx + 310 - hw, cy - hh, { role: "risk", w: 180, h: 64 }),
        node("u1", "人員因素", cx - 290 - hw, cy - 150 - hh, { role: "question" }),
        node("u2", "流程因素", cx - 110 - hw, cy - 150 - hh, { role: "question" }),
        node("u3", "資源因素", cx + 60 - hw, cy - 150 - hh, { role: "question" }),
        node("d1", "環境條件", cx - 290 - hw, cy + 150 - hh, { role: "idea" }),
        node("d2", "工具限制", cx - 110 - hw, cy + 150 - hh, { role: "risk" }),
        node("d3", "待驗證假設", cx + 60 - hw, cy + 150 - hh, { role: "action" }),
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
      node("root", "中心主題", cx - hw, cy - hh, { role: "goal", w: 196, h: 64 }),
      node("r1", "目標", cx - 260 - hw, cy - 110 - hh, { role: "goal" }),
      node("r2", "想法", cx + 260 - hw, cy - 110 - hh, { role: "idea" }),
      node("r3", "疑問", cx - 260 - hw, cy + 110 - hh, { role: "question" }),
      node("r4", "行動待辦", cx + 260 - hw, cy + 110 - hh, { role: "action" }),
      node("r5", "風險", cx - hw, cy - 175 - hh, { role: "risk" }),
      node("r6", "決策", cx - hw, cy + 175 - hh, { role: "decision" }),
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
