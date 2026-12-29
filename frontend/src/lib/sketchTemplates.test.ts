import { describe, expect, it } from "vitest";
import { boxesConflict } from "./layout";
import { normalizeRect, shouldMarqueeSelectGroup } from "./selectionRules";
import {
  buildSketchTemplate,
  placeSketchTemplateAvoidingCollisions,
  SKETCH_TEMPLATES,
} from "./sketchTemplates";
import { SKETCH_ROLE_META } from "../types";

describe("sketchTemplates", () => {
  it("generates valid unique nodes and edges for all 4 templates", () => {
    for (const meta of SKETCH_TEMPLATES) {
      const tpl = buildSketchTemplate(meta.id, 400, 300);
      expect(tpl.nodes.length).toBeGreaterThanOrEqual(7);
      expect(tpl.edges.length).toBeGreaterThanOrEqual(6);

      const ids = new Set<string>();
      for (const n of tpl.nodes) {
        expect(ids.has(n.temp_id)).toBe(false);
        ids.add(n.temp_id);
        expect(n.done === 0 || n.done === 1).toBe(true);
        expect(n.w).toBeGreaterThan(0);
        expect(n.h).toBeGreaterThan(0);
        expect(n.color).toBe(SKETCH_ROLE_META[n.role].defaultColor);
      }

      for (let i = 0; i < tpl.nodes.length; i++) {
        for (let j = i + 1; j < tpl.nodes.length; j++) {
          expect(boxesConflict(tpl.nodes[i], tpl.nodes[j], 10)).toBe(false);
        }
      }

      for (const e of tpl.edges) {
        expect(ids.has(e.source_id)).toBe(true);
        expect(ids.has(e.target_id)).toBe(true);
        expect(e.source_id).not.toBe(e.target_id);
      }
    }
  });

  it("uses junction nodes along the spine in fishbone template", () => {
    const tpl = buildSketchTemplate("fishbone", 0, 0);
    const junctions = tpl.nodes.filter((n) => n.role === "junction");
    expect(junctions.length).toBe(3);
    const jIds = new Set(junctions.map((j) => j.temp_id));
    expect(tpl.edges.every((e) => jIds.has(e.source_id) || jIds.has(e.target_id))).toBe(true);
  });

  it("binds semantic colors strictly to roles", () => {
    expect(SKETCH_ROLE_META.idea.defaultColor).toBe("slate");
    expect(SKETCH_ROLE_META.goal.defaultColor).toBe("blue");
    expect(SKETCH_ROLE_META.action.defaultColor).toBe("green");
    expect(SKETCH_ROLE_META.question.defaultColor).toBe("amber");
    expect(SKETCH_ROLE_META.risk.defaultColor).toBe("red");
    expect(SKETCH_ROLE_META.decision.defaultColor).toBe("purple");
  });

  it("shifts entire template bounding box away from existing obstacles", () => {
    const raw = buildSketchTemplate("logic_right", 400, 300);
    const obstacle = { id: "card-1", x: 300, y: 200, w: 280, h: 140 };
    const { payload, shifted } = placeSketchTemplateAvoidingCollisions(raw, [obstacle]);
    expect(shifted).toBe(true);

    const minX = Math.min(...payload.nodes.map((n) => n.x));
    const minY = Math.min(...payload.nodes.map((n) => n.y));
    const maxX = Math.max(...payload.nodes.map((n) => n.x + n.w));
    const maxY = Math.max(...payload.nodes.map((n) => n.y + n.h));
    expect(boxesConflict({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, obstacle, 10)).toBe(false);

    // 相對位置必須完整保留
    const dx = payload.nodes[0].x - raw.nodes[0].x;
    const dy = payload.nodes[0].y - raw.nodes[0].y;
    for (let i = 1; i < payload.nodes.length; i++) {
      expect(payload.nodes[i].x - raw.nodes[i].x).toBe(dx);
      expect(payload.nodes[i].y - raw.nodes[i].y).toBe(dy);
    }
  });
});

describe("selectionRules (Figma/Miro group marquee)", () => {
  const group = { x1: 100, y1: 100, x2: 500, y2: 400 };

  it("does not select group when dragging inside group interior", () => {
    const marquee = normalizeRect(150, 180, 420, 360);
    expect(shouldMarqueeSelectGroup(marquee, group)).toBe(false);
  });

  it("selects group when marquee completely encloses it", () => {
    const marquee = normalizeRect(80, 80, 520, 420);
    expect(shouldMarqueeSelectGroup(marquee, group)).toBe(true);
  });

  it("selects group when marquee intersects the header bar", () => {
    const marquee = normalizeRect(120, 90, 260, 125);
    expect(shouldMarqueeSelectGroup(marquee, group)).toBe(true);
  });

  it("handles reversed drag directions via normalizeRect", () => {
    const marquee = normalizeRect(260, 125, 120, 90);
    expect(shouldMarqueeSelectGroup(marquee, group)).toBe(true);
  });
});
