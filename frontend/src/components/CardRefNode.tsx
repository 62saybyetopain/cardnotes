import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";

export interface CardRefNodeData extends Record<string, unknown> {
  cardId: string;
  title: string;
  onOpen: (cardId: string) => void;
}

export type CardRefFlowNode = Node<CardRefNodeData, "cardRef">;

/** 網頁端倉庫專用：只渲染被自由連線接上的正式卡片，點擊於右側欄開啟閱讀／編輯（方案 A1） */
export const CardRefNode = memo(function CardRefNode({ data, selected }: NodeProps<CardRefFlowNode>) {
  return (
    <button
      type="button"
      className={`card-ref-node nodrag${selected ? " selected" : ""}`}
      title={`開啟卡片：${data.title || "（無標題）"}`}
      onClick={(e) => {
        e.stopPropagation();
        data.onOpen(data.cardId);
      }}
    >
      <Handle type="source" id="top" position={Position.Top} className="sketch-handle sketch-handle-ref" />
      <Handle type="source" id="right" position={Position.Right} className="sketch-handle sketch-handle-ref" />
      <Handle type="source" id="bottom" position={Position.Bottom} className="sketch-handle sketch-handle-ref" />
      <Handle type="source" id="left" position={Position.Left} className="sketch-handle sketch-handle-ref" />
      <span className="card-ref-icon" aria-hidden="true">
        ↗
      </span>
      <span className="card-ref-title">{data.title || "（無標題卡片）"}</span>
    </button>
  );
});
