import { describe, expect, it } from "vitest";
import { normalizeRect, shouldMarqueeSelectGroup } from "./selectionRules";
import { buildSketchTemplate, SKETCH_TEMPLATES } from "./sketchTemplates";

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
