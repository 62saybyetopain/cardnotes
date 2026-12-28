/** Figma／Miro 框選分組框規則（純函式，方便單元測試）。 */
export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const GROUP_HEADER_SELECT_HEIGHT = 40;

export function normalizeRect(ax: number, ay: number, bx: number, by: number): Rect {
  return {
    x1: Math.min(ax, bx),
    y1: Math.min(ay, by),
    x2: Math.max(ax, bx),
    y2: Math.max(ay, by),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x1 <= b.x2 && a.x2 >= b.x1 && a.y1 <= b.y2 && a.y2 >= b.y1;
}

export function rectContains(outer: Rect, inner: Rect): boolean {
  return outer.x1 <= inner.x1 && outer.y1 <= inner.y1 && outer.x2 >= inner.x2 && outer.y2 >= inner.y2;
}

/**
 * 判斷拖曳框選是否應選取某個分組框：
 * - 框選範圍完全包住分組框 → 選取
 * - 框選範圍碰到分組框頂部標題列 → 選取
 * - 否則（例如起訖點都在分組框內部框選卡片）→ 不誤選外框
 */
export function shouldMarqueeSelectGroup(
  marquee: Rect,
  group: Rect,
  headerHeight = GROUP_HEADER_SELECT_HEIGHT,
): boolean {
  if (rectContains(marquee, group)) return true;
  const headerRect: Rect = {
    x1: group.x1,
    y1: group.y1,
    x2: group.x2,
    y2: Math.min(group.y2, group.y1 + headerHeight),
  };
  return rectsIntersect(marquee, headerRect);
}
