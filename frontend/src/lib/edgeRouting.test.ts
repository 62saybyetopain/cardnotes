import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  orthoSegmentHitsRect,
  pointStrictlyInsideRect,
  routeSketchEdge,
  sampleSvgPathPoints,
  segmentHitsRect,
  type Point,
  type Rect,
} from "./edgeRouting";

function pointToSegmentDist(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function pointToPathDist(px: number, py: number, d: string): number {
  const pts = sampleSvgPathPoints(d);
  let minDist = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    minDist = Math.min(minDist, pointToSegmentDist(px, py, pts[i], pts[i + 1]));
  }
  return minDist;
}

function expectLabelOnPathAndOutside(labelX: number, labelY: number, path: string, obstacles: readonly Rect[]) {
  expect(pointToPathDist(labelX, labelY, path)).toBeLessThanOrEqual(0.5);
  for (const obs of obstacles) {
    expect(pointStrictlyInsideRect(labelX, labelY, obs)).toBe(false);
  }
}

describe("edgeRouting", () => {
  it("takes fast path when there are no obstacles or lineStyle is straight", () => {
    const smooth = routeSketchEdge({
      sx: 100,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 420,
      ty: 180,
      targetPosition: Position.Left,
      obstacles: [],
      lineStyle: "smoothstep",
    });
    expect(smooth.routed).toBe(false);
    expect(smooth.path.length).toBeGreaterThan(0);

    const straightBlocked = routeSketchEdge({
      sx: 100,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 500,
      ty: 100,
      targetPosition: Position.Left,
      obstacles: [{ x: 250, y: 50, w: 120, h: 100 }],
      lineStyle: "straight",
    });
    expect(straightBlocked.routed).toBe(false);
    expect(straightBlocked.path).toContain("L 500,100");
  });

  it("takes fast path when obstacles exist but do not intersect default path", () => {
    const res = routeSketchEdge({
      sx: 100,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 460,
      ty: 100,
      targetPosition: Position.Left,
      obstacles: [{ x: 220, y: 260, w: 180, h: 80 }],
      lineStyle: "smoothstep",
    });
    expect(res.routed).toBe(false);
    expectLabelOnPathAndOutside(res.labelX, res.labelY, res.path, [{ x: 220, y: 260, w: 180, h: 80 }]);
  });

  it("routes around a single blocking obstacle without intersecting it", () => {
    const obstacles: Rect[] = [{ x: 240, y: 50, w: 140, h: 100 }];
    const res = routeSketchEdge({
      sx: 100,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 520,
      ty: 100,
      targetPosition: Position.Left,
      obstacles,
      lineStyle: "smoothstep",
      padding: 14,
    });
    expect(res.routed).toBe(true);
    for (let i = 0; i < res.points.length - 1; i++) {
      expect(orthoSegmentHitsRect(res.points[i], res.points[i + 1], obstacles[0])).toBe(false);
    }
    expectLabelOnPathAndOutside(res.labelX, res.labelY, res.path, obstacles);
  });

  it("routes cleanly through multiple staggered obstacles for both smoothstep and bezier", () => {
    const obstacles: Rect[] = [
      { x: 200, y: 20, w: 120, h: 110 },
      { x: 360, y: 90, w: 120, h: 130 },
      { x: 520, y: 10, w: 120, h: 120 },
    ];
    for (const lineStyle of ["smoothstep", "bezier"] as const) {
      const res = routeSketchEdge({
        sx: 80,
        sy: 100,
        sourcePosition: Position.Right,
        tx: 740,
        ty: 100,
        targetPosition: Position.Left,
        obstacles,
        lineStyle,
        padding: 14,
      });
      expect(res.routed).toBe(true);
      for (let i = 0; i < res.points.length - 1; i++) {
        for (const obs of obstacles) {
          expect(orthoSegmentHitsRect(res.points[i], res.points[i + 1], obs)).toBe(false);
        }
      }
      const sampled = sampleSvgPathPoints(res.path);
      for (let i = 0; i < sampled.length - 1; i++) {
        for (const obs of obstacles) {
          expect(segmentHitsRect(sampled[i], sampled[i + 1], obs)).toBe(false);
        }
      }
      expectLabelOnPathAndOutside(res.labelX, res.labelY, res.path, obstacles);
    }
  });

  it("falls back safely without throwing or looping when endpoint is completely boxed in", () => {
    const wall: Rect[] = [
      { x: 100, y: 40, w: 20, h: 120 },  // right wall
      { x: 20, y: 40, w: 20, h: 120 },   // left wall
      { x: 20, y: 40, w: 100, h: 20 },   // top wall
      { x: 20, y: 140, w: 100, h: 20 },  // bottom wall
    ];
    const res = routeSketchEdge({
      sx: 70,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 480,
      ty: 100,
      targetPosition: Position.Left,
      obstacles: wall,
      lineStyle: "smoothstep",
      padding: 14,
      maxSteps: 600,
    });
    expect(res.routed).toBe(false);
    expect(res.path.length).toBeGreaterThan(0);
    expect(Number.isFinite(res.labelX)).toBe(true);
    expect(Number.isFinite(res.labelY)).toBe(true);
  });

  it("respects maxSteps budget and falls back cleanly on tight complex obstacles", () => {
    const obs: Rect[] = [{ x: 240, y: 50, w: 140, h: 100 }];
    const res = routeSketchEdge({
      sx: 100,
      sy: 100,
      sourcePosition: Position.Right,
      tx: 520,
      ty: 100,
      targetPosition: Position.Left,
      obstacles: obs,
      lineStyle: "smoothstep",
      padding: 14,
      maxSteps: 1,
    });
    expect(res.routed).toBe(false);
    expect(res.path.length).toBeGreaterThan(0);
  });
});
