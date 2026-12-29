// @depends-on ../types.ts (SketchLineStyle)
import { getBezierPath, getSmoothStepPath, getStraightPath, Position } from "@xyflow/react";
import type { SketchLineStyle } from "../types";

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EdgeRoutingInput {
  sx: number;
  sy: number;
  sourcePosition: Position;
  tx: number;
  ty: number;
  targetPosition: Position;
  obstacles: readonly Rect[];
  lineStyle: SketchLineStyle;
  padding?: number;
  borderRadius?: number;
  maxSteps?: number;
}

export interface EdgeRoutingResult {
  path: string;
  labelX: number;
  labelY: number;
  routed: boolean;
  points: Point[];
}

const EPS = 1e-6;
const DEFAULT_PADDING = 14;
const DEFAULT_BORDER_RADIUS = 10;
const DEFAULT_MAX_STEPS = 600;
const BEND_PENALTY = 120;
const END_WRONG_DIR_PENALTY = 240;
const MAX_AXIS_COORDS = 64;

const DIRS: readonly { dx: number; dy: number }[] = [
  { dx: 1, dy: 0 },  // 0: right
  { dx: -1, dy: 0 }, // 1: left
  { dx: 0, dy: 1 },  // 2: down
  { dx: 0, dy: -1 }, // 3: up
];

function positionToDirIndex(pos: Position): number {
  if (pos === Position.Right) return 0;
  if (pos === Position.Left) return 1;
  if (pos === Position.Bottom) return 2;
  return 3;
}

function oppositeDirIndex(dir: number): number {
  return dir ^ 1;
}

export function expandRect(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

/** 判斷點是否嚴格落在矩形內部（貼在邊界上視為安全） */
export function pointStrictlyInsideRect(x: number, y: number, r: Rect): boolean {
  return x > r.x + EPS && x < r.x + r.w - EPS && y > r.y + EPS && y < r.y + r.h - EPS;
}

/** 判斷任意線段是否穿過矩形內部（Liang-Barsky，貼在邊界上視為不碰撞） */
export function segmentHitsRect(a: Point, b: Point, r: Rect): boolean {
  const minX = r.x + EPS;
  const maxX = r.x + r.w - EPS;
  const minY = r.y + EPS;
  const maxY = r.y + r.h - EPS;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) <= EPS) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };

  if (!clip(-dx, a.x - minX)) return false;
  if (!clip(dx, maxX - a.x)) return false;
  if (!clip(-dy, a.y - minY)) return false;
  if (!clip(dy, maxY - a.y)) return false;
  return t0 <= t1;
}

/** 判斷正交線段是否穿過矩形內部（貼外框邊界行走視為安全） */
export function orthoSegmentHitsRect(a: Point, b: Point, r: Rect): boolean {
  if (Math.abs(a.y - b.y) <= EPS) {
    if (a.y <= r.y + EPS || a.y >= r.y + r.h - EPS) return false;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    return maxX > r.x + EPS && minX < r.x + r.w - EPS;
  }
  if (Math.abs(a.x - b.x) <= EPS) {
    if (a.x <= r.x + EPS || a.x >= r.x + r.w - EPS) return false;
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return maxY > r.y + EPS && minY < r.y + r.h - EPS;
  }
  return segmentHitsRect(a, b, r);
}

/** 無 DOM 依賴的 SVG 路徑取樣器（支援 M/L/H/V/Q/C），用於快速通道碰撞檢查 */
export function sampleSvgPathPoints(d: string): Point[] {
  const tokens = d.match(/[MLQCHV]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi);
  if (!tokens || tokens.length === 0) return [];

  const pts: Point[] = [];
  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;

  const nextNum = (): number => Number(tokens[i++]);
  const push = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last.x - x) > 0.01 || Math.abs(last.y - y) > 0.01) {
      pts.push({ x, y });
    }
  };

  while (i < tokens.length) {
    const tok = tokens[i];
    if (/^[MLQCHV]$/i.test(tok)) {
      cmd = tok;
      i++;
    }
    if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === "M" || upper === "L") {
      if (i + 1 >= tokens.length) break;
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      push(x, y);
      cx = x;
      cy = y;
      if (upper === "M") cmd = rel ? "l" : "L";
    } else if (upper === "H") {
      if (i >= tokens.length) break;
      cx = nextNum() + (rel ? cx : 0);
      push(cx, cy);
    } else if (upper === "V") {
      if (i >= tokens.length) break;
      cy = nextNum() + (rel ? cy : 0);
      push(cx, cy);
    } else if (upper === "Q") {
      if (i + 3 >= tokens.length) break;
      const x1 = nextNum() + (rel ? cx : 0);
      const y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const steps = 6;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        push(mt * mt * cx + 2 * mt * t * x1 + t * t * x2, mt * mt * cy + 2 * mt * t * y1 + t * t * y2);
      }
      cx = x2;
      cy = y2;
    } else if (upper === "C") {
      if (i + 5 >= tokens.length) break;
      const x1 = nextNum() + (rel ? cx : 0);
      const y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const x3 = nextNum() + (rel ? cx : 0);
      const y3 = nextNum() + (rel ? cy : 0);
      const steps = 14;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        push(
          mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3,
          mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3,
        );
      }
      cx = x3;
      cy = y3;
    } else {
      break;
    }
  }
  return pts;
}

function polylineHitsAnyRect(pts: readonly Point[], rects: readonly Rect[]): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    for (let j = 0; j < rects.length; j++) {
      if (segmentHitsRect(a, b, rects[j])) return true;
    }
  }
  return false;
}

/** 清理重複點與共線中繼點 */
export function simplifyOrthogonalPoints(raw: readonly Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of raw) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > 0.01 || Math.abs(prev.y - p.y) > 0.01) {
      dedup.push({ x: p.x, y: p.y });
    }
  }
  if (dedup.length <= 2) return dedup;

  const out: Point[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = dedup[i];
    const next = dedup[i + 1];
    const sameX = Math.abs(prev.x - curr.x) <= 0.01 && Math.abs(curr.x - next.x) <= 0.01;
    const sameY = Math.abs(prev.y - curr.y) <= 0.01 && Math.abs(curr.y - next.y) <= 0.01;
    if (sameX || sameY) continue;
    out.push(curr);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

/** 以最長線段的中點作為標籤座標（必落在正交與圓角 Q 路徑本體上，且遠離轉折處） */
export function pickLabelPoint(pts: readonly Point[]): [number, number] {
  if (pts.length === 0) return [0, 0];
  if (pts.length === 1) return [pts[0].x, pts[0].y];

  let bestLen = -1;
  let bestX = (pts[0].x + pts[pts.length - 1].x) / 2;
  let bestY = (pts[0].y + pts[pts.length - 1].y) / 2;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      bestX = (a.x + b.x) / 2;
      bestY = (a.y + b.y) / 2;
    }
  }
  return [bestX, bestY];
}

function quadCornerHitsAnyRect(p0: Point, pc: Point, p1: Point, rawObstacles: readonly Rect[]): boolean {
  if (rawObstacles.length === 0) return false;
  let prev = p0;
  for (let s = 1; s <= 4; s++) {
    const t = s / 4;
    const mt = 1 - t;
    const curr = {
      x: mt * mt * p0.x + 2 * mt * t * pc.x + t * t * p1.x,
      y: mt * mt * p0.y + 2 * mt * t * pc.y + t * t * p1.y,
    };
    for (let j = 0; j < rawObstacles.length; j++) {
      if (segmentHitsRect(prev, curr, rawObstacles[j])) return true;
    }
    prev = curr;
  }
  return false;
}

/** 將正交折點轉為圓角 Q 指令 SVG 路徑（曲線模式加大圓角並檢查避免切回原始障礙物內） */
export function buildRoundedPath(
  pts: readonly Point[],
  radius: number,
  rawObstacles: readonly Rect[] = [],
  guardCurves = false,
): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x},${pts[0].y}`;
  if (pts.length === 2 || radius <= 0) {
    return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x},${p.y}`).join(" ");
  }

  const fmt = (n: number) => Math.round(n * 100) / 100;
  const cmds: string[] = [`M ${fmt(pts[0].x)},${fmt(pts[0].y)}`];

  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 <= EPS || len2 <= EPS) continue;

    let r = Math.min(radius, len1 / 2, len2 / 2);
    const ux1 = dx1 / len1;
    const uy1 = dy1 / len1;
    const ux2 = dx2 / len2;
    const uy2 = dy2 / len2;

    if (guardCurves && rawObstacles.length > 0) {
      while (r > 1) {
        const s = { x: curr.x - ux1 * r, y: curr.y - uy1 * r };
        const e = { x: curr.x + ux2 * r, y: curr.y + uy2 * r };
        if (!quadCornerHitsAnyRect(s, curr, e, rawObstacles)) break;
        r *= 0.5;
      }
    }

    const start = { x: curr.x - ux1 * r, y: curr.y - uy1 * r };
    const end = { x: curr.x + ux2 * r, y: curr.y + uy2 * r };
    cmds.push(`L ${fmt(start.x)},${fmt(start.y)}`);
    cmds.push(`Q ${fmt(curr.x)},${fmt(curr.y)} ${fmt(end.x)},${fmt(end.y)}`);
  }

  const last = pts[pts.length - 1];
  cmds.push(`L ${fmt(last.x)},${fmt(last.y)}`);
  return cmds.join(" ");
}

function collectRelevantObstacles(
  expanded: readonly Rect[],
  seedPoints: readonly Point[],
  padding: number,
): Rect[] {
  if (expanded.length <= 24) return [...expanded];

  let minX = Math.min(...seedPoints.map((p) => p.x));
  let maxX = Math.max(...seedPoints.map((p) => p.x));
  let minY = Math.min(...seedPoints.map((p) => p.y));
  let maxY = Math.max(...seedPoints.map((p) => p.y));
  const roiPad = Math.max(160, padding * 8);
  minX -= roiPad;
  maxX += roiPad;
  minY -= roiPad;
  maxY += roiPad;

  const chosen = new Set<number>();
  for (let pass = 0; pass < 3; pass++) {
    const roi: Rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    let grew = false;
    for (let i = 0; i < expanded.length; i++) {
      if (chosen.has(i)) continue;
      const r = expanded[i];
      if (!rectsIntersect(roi, r)) continue;
      chosen.add(i);
      const nextMinX = Math.min(minX, r.x - padding);
      const nextMaxX = Math.max(maxX, r.x + r.w + padding);
      const nextMinY = Math.min(minY, r.y - padding);
      const nextMaxY = Math.max(maxY, r.y + r.h + padding);
      if (nextMinX < minX || nextMaxX > maxX || nextMinY < minY || nextMaxY > maxY) {
        minX = nextMinX;
        maxX = nextMaxX;
        minY = nextMinY;
        maxY = nextMaxY;
        grew = true;
      }
    }
    if (!grew) break;
  }
  return Array.from(chosen, (idx) => expanded[idx]);
}

function dedupeSorted(values: number[], keepFirst: readonly number[], tol = 0.5): number[] {
  const out: number[] = [];
  const tryPush = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (out.some((existing) => Math.abs(existing - v) <= tol)) return;
    out.push(v);
  };
  for (const v of keepFirst) tryPush(v);
  for (const v of values) tryPush(v);
  out.sort((a, b) => a - b);
  return out;
}

function findClosestIndex(sorted: readonly number[], value: number): number {
  let best = 0;
  let bestDiff = Math.abs(sorted[0] - value);
  for (let i = 1; i < sorted.length; i++) {
    const d = Math.abs(sorted[i] - value);
    if (d < bestDiff) {
      bestDiff = d;
      best = i;
    }
  }
  return best;
}

class MinHeap {
  private keys: number[] = [];
  private scores: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, f: number): void {
    const keys = this.keys;
    const scores = this.scores;
    keys.push(key);
    scores.push(f);
    let idx = keys.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (scores[parent] <= scores[idx]) break;
      [keys[parent], keys[idx]] = [keys[idx], keys[parent]];
      [scores[parent], scores[idx]] = [scores[idx], scores[parent]];
      idx = parent;
    }
  }

  pop(): number {
    const keys = this.keys;
    const scores = this.scores;
    const top = keys[0];
    const lastKey = keys.pop()!;
    const lastScore = scores.pop()!;
    if (keys.length > 0) {
      keys[0] = lastKey;
      scores[0] = lastScore;
      let idx = 0;
      const len = keys.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && scores[left] < scores[smallest]) smallest = left;
        if (right < len && scores[right] < scores[smallest]) smallest = right;
        if (smallest === idx) break;
        [keys[smallest], keys[idx]] = [keys[idx], keys[smallest]];
        [scores[smallest], scores[idx]] = [scores[idx], scores[smallest]];
        idx = smallest;
      }
    }
    return top;
  }
}

function findOrthogonalPath(
  sx: number,
  sy: number,
  sourcePosition: Position,
  tx: number,
  ty: number,
  targetPosition: Position,
  expandedObstacles: readonly Rect[],
  padding: number,
  maxSteps: number,
): Point[] | null {
  const sOutDir = positionToDirIndex(sourcePosition);
  const tOutDir = positionToDirIndex(targetPosition);
  const stub = Math.max(padding, 16);
  const sStub = { x: sx + DIRS[sOutDir].dx * stub, y: sy + DIRS[sOutDir].dy * stub };
  const tStub = { x: tx + DIRS[tOutDir].dx * stub, y: ty + DIRS[tOutDir].dy * stub };

  const relevant = collectRelevantObstacles(
    expandedObstacles,
    [{ x: sx, y: sy }, { x: tx, y: ty }, sStub, tStub],
    padding,
  );

  // 若起點或終點本身被外擴障礙物完全包死，直接降級
  for (let i = 0; i < relevant.length; i++) {
    if (pointStrictlyInsideRect(sx, sy, relevant[i]) || pointStrictlyInsideRect(tx, ty, relevant[i])) {
      return null;
    }
  }

  let minX = Math.min(sx, tx, sStub.x, tStub.x);
  let maxX = Math.max(sx, tx, sStub.x, tStub.x);
  let minY = Math.min(sy, ty, sStub.y, tStub.y);
  let maxY = Math.max(sy, ty, sStub.y, tStub.y);
  const rawXs: number[] = [];
  const rawYs: number[] = [];

  for (const r of relevant) {
    rawXs.push(r.x, r.x + r.w);
    rawYs.push(r.y, r.y + r.h);
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.w);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.h);
  }

  const escape = Math.max(padding + 10, 24);
  rawXs.push(minX - escape, maxX + escape);
  rawYs.push(minY - escape, maxY + escape);

  const keepXs = [sx, tx, sStub.x, tStub.x];
  const keepYs = [sy, ty, sStub.y, tStub.y];
  let xs = dedupeSorted(rawXs, keepXs);
  let ys = dedupeSorted(rawYs, keepYs);

  // 在相鄰障礙物外框間距足夠且網格稀疏時插入走廊中線，讓繞行更置中美觀
  if (xs.length <= MAX_AXIS_COORDS - 8) {
    const midsX: number[] = [];
    for (let i = 0; i < relevant.length; i++) {
      const a = relevant[i];
      for (let j = 0; j < relevant.length; j++) {
        if (i === j) continue;
        const b = relevant[j];
        const gap = b.x - (a.x + a.w);
        if (gap > 2 && gap <= 320) midsX.push(a.x + a.w + gap / 2);
      }
    }
    const merged = dedupeSorted([...rawXs, ...midsX], keepXs);
    if (merged.length <= MAX_AXIS_COORDS) xs = merged;
  }
  if (ys.length <= MAX_AXIS_COORDS - 8) {
    const midsY: number[] = [];
    for (let i = 0; i < relevant.length; i++) {
      const a = relevant[i];
      for (let j = 0; j < relevant.length; j++) {
        if (i === j) continue;
        const b = relevant[j];
        const gap = b.y - (a.y + a.h);
        if (gap > 2 && gap <= 320) midsY.push(a.y + a.h + gap / 2);
      }
    }
    const merged = dedupeSorted([...rawYs, ...midsY], keepYs);
    if (merged.length <= MAX_AXIS_COORDS) ys = merged;
  }

  const nx = xs.length;
  const ny = ys.length;
  const sxi = findClosestIndex(xs, sx);
  const syi = findClosestIndex(ys, sy);
  const txi = findClosestIndex(xs, tx);
  const tyi = findClosestIndex(ys, ty);
  const badStartDir = oppositeDirIndex(sOutDir);
  const preferredEndDir = oppositeDirIndex(tOutDir);

  const encode = (xi: number, yi: number, dir: number) => (yi * nx + xi) * 5 + dir;
  const startState = encode(sxi, syi, 4);

  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, number>();
  const closed = new Set<number>();
  const open = new MinHeap();

  gScore.set(startState, 0);
  open.push(startState, Math.abs(xs[txi] - xs[sxi]) + Math.abs(ys[tyi] - ys[syi]));

  let steps = 0;
  let goalState = -1;

  while (open.size > 0 && steps < maxSteps) {
    const state = open.pop();
    if (closed.has(state)) continue;
    closed.add(state);
    steps++;

    const dir = state % 5;
    const cell = (state - dir) / 5;
    const xi = cell % nx;
    const yi = (cell - xi) / nx;

    if (xi === txi && yi === tyi) {
      goalState = state;
      break;
    }

    const curG = gScore.get(state)!;
    const a: Point = { x: xs[xi], y: ys[yi] };

    for (let nextDir = 0; nextDir < 4; nextDir++) {
      // 避免立刻 180 度回頭
      if (dir !== 4 && nextDir === oppositeDirIndex(dir)) continue;

      const nxi = xi + DIRS[nextDir].dx;
      const nyi = yi + DIRS[nextDir].dy;
      if (nxi < 0 || nxi >= nx || nyi < 0 || nyi >= ny) continue;

      const nextState = encode(nxi, nyi, nextDir);
      if (closed.has(nextState)) continue;

      const b: Point = { x: xs[nxi], y: ys[nyi] };
      let blocked = false;
      for (let k = 0; k < relevant.length; k++) {
        if (orthoSegmentHitsRect(a, b, relevant[k])) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const dist = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      let penalty = dir !== 4 && nextDir !== dir ? BEND_PENALTY : 0;
      if (dir === 4 && nextDir === badStartDir) penalty += END_WRONG_DIR_PENALTY;
      if (nxi === txi && nyi === tyi && nextDir !== preferredEndDir) {
        penalty += nextDir === tOutDir ? END_WRONG_DIR_PENALTY : END_WRONG_DIR_PENALTY * 0.25;
      }

      const tentativeG = curG + dist + penalty;
      const prevG = gScore.get(nextState);
      if (prevG !== undefined && tentativeG >= prevG) continue;

      gScore.set(nextState, tentativeG);
      cameFrom.set(nextState, state);
      const h = Math.abs(xs[txi] - b.x) + Math.abs(ys[tyi] - b.y);
      open.push(nextState, tentativeG + h);
    }
  }

  if (goalState === -1) return null;

  const rev: Point[] = [];
  let cursor = goalState;
  while (cursor !== undefined) {
    const dir = cursor % 5;
    const cell = (cursor - dir) / 5;
    const xi = cell % nx;
    const yi = (cell - xi) / nx;
    rev.push({ x: xs[xi], y: ys[yi] });
    const prev = cameFrom.get(cursor);
    if (prev === undefined) break;
    cursor = prev;
  }
  rev.reverse();
  if (rev.length > 0) {
    rev[0] = { x: sx, y: sy };
    rev[rev.length - 1] = { x: tx, y: ty };
  }
  return simplifyOrthogonalPoints(rev);
}

/**
 * 分支格連線避障尋路純函式：
 * 1. 直線直接走快速通道。
 * 2. 折線與曲線先驗證預設路徑是否撞到外擴障礙物，未碰撞直接回傳原路徑。
 * 3. 偵測碰撞才執行稀疏正交網格 A*（曼哈頓距離 + 轉彎懲罰 + 搜尋步數上限）。
 * 4. 無解或超時安全降級回傳預設路徑。
 */
export function routeSketchEdge(input: EdgeRoutingInput): EdgeRoutingResult {
  const {
    sx,
    sy,
    sourcePosition,
    tx,
    ty,
    targetPosition,
    obstacles,
    lineStyle,
    padding = DEFAULT_PADDING,
    borderRadius = DEFAULT_BORDER_RADIUS,
    maxSteps = DEFAULT_MAX_STEPS,
  } = input;

  if (lineStyle === "straight") {
    const [path, labelX, labelY] = getStraightPath({ sourceX: sx, sourceY: sy, targetX: tx, targetY: ty });
    return { path, labelX, labelY, routed: false, points: [{ x: sx, y: sy }, { x: tx, y: ty }] };
  }

  const [defaultPath, defaultLabelX, defaultLabelY] =
    lineStyle === "bezier"
      ? getBezierPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition,
          targetX: tx,
          targetY: ty,
          targetPosition,
        })
      : getSmoothStepPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition,
          targetX: tx,
          targetY: ty,
          targetPosition,
          borderRadius,
        });

  if (obstacles.length === 0) {
    return {
      path: defaultPath,
      labelX: defaultLabelX,
      labelY: defaultLabelY,
      routed: false,
      points: sampleSvgPathPoints(defaultPath),
    };
  }

  const expanded = obstacles.map((r) => expandRect(r, padding));
  const defaultSamples = sampleSvgPathPoints(defaultPath);
  if (!polylineHitsAnyRect(defaultSamples, expanded)) {
    return {
      path: defaultPath,
      labelX: defaultLabelX,
      labelY: defaultLabelY,
      routed: false,
      points: defaultSamples,
    };
  }

  const routedPts = findOrthogonalPath(
    sx,
    sy,
    sourcePosition,
    tx,
    ty,
    targetPosition,
    expanded,
    padding,
    maxSteps,
  );
  if (!routedPts || routedPts.length < 2) {
    return {
      path: defaultPath,
      labelX: defaultLabelX,
      labelY: defaultLabelY,
      routed: false,
      points: defaultSamples,
    };
  }

  const isBezier = lineStyle === "bezier";
  const curveRadius = isBezier ? Math.max(borderRadius, Math.min(32, padding * 2.2)) : borderRadius;
  const path = buildRoundedPath(routedPts, curveRadius, obstacles, isBezier);
  const [labelX, labelY] = pickLabelPoint(routedPts);
  return {
    path,
    labelX,
    labelY,
    routed: true,
    points: routedPts,
  };
}
