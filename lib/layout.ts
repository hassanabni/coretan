// Page layout computed from the student's own strokes, so the AI only has to
// refer to "line 2" instead of guessing pixel coordinates.
import { AIItem, Page, PAGE_H, PAGE_W, Stroke } from "./types";

export type InkLine = { n: number; x: number; y: number; w: number; h: number };

const RULE = 56;

function bbox(s: Stroke) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of s.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

/** Group strokes into handwriting lines, numbered 1..N from top to bottom.
 *  Strokes are clustered by their vertical centre (not their full height), so a
 *  tall "d" or a "y" descender doesn't swallow the line underneath it. */
export function inkLines(strokes: Stroke[]): InkLine[] {
  const boxes = strokes.map(bbox).filter((b) => isFinite(b.x0)).map((b) => ({ ...b, cy: (b.y0 + b.y1) / 2, h: b.y1 - b.y0 }));
  const normal = boxes.filter((b) => b.h <= RULE * 1.6).sort((a, b) => a.cy - b.cy);
  const tall = boxes.filter((b) => b.h > RULE * 1.6); // brackets, long fraction bars: attach later
  type L = { x0: number; y0: number; x1: number; y1: number; sum: number; n: number };
  const lines: L[] = [];
  const TOL = RULE * 0.42; // ~24px: centres closer than this to a line's mean centre belong to it
  for (const b of normal) {
    const l = lines[lines.length - 1];
    if (l && Math.abs(b.cy - l.sum / l.n) < TOL) {
      l.x0 = Math.min(l.x0, b.x0); l.y0 = Math.min(l.y0, b.y0); l.x1 = Math.max(l.x1, b.x1); l.y1 = Math.max(l.y1, b.y1);
      l.sum += b.cy; l.n++;
    } else lines.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, sum: b.cy, n: 1 });
  }
  for (const b of tall) {
    let best: L | null = null, d = Infinity;
    for (const l of lines) { const dd = Math.abs(l.sum / l.n - b.cy); if (dd < d) { d = dd; best = l; } }
    if (best) { best.x0 = Math.min(best.x0, b.x0); best.x1 = Math.max(best.x1, b.x1); }
    else lines.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, sum: b.cy, n: 1 });
  }
  lines.sort((a, b) => a.sum / a.n - b.sum / b.n);
  // a line's box is its strokes' extent, but clipped so it doesn't overlap its neighbours much
  return lines.map((l, i) => {
    const prev = lines[i - 1], next = lines[i + 1];
    const cy = l.sum / l.n;
    const top = prev ? Math.max(l.y0, (prev.sum / prev.n + cy) / 2 - 4) : l.y0;
    const bot = next ? Math.min(l.y1, (cy + next.sum / next.n) / 2 + 4) : l.y1;
    return { n: i + 1, x: l.x0, y: top, w: l.x1 - l.x0, h: Math.max(20, bot - top) };
  });
}

/** The line holding the most recently written stroke. */
export function latestLine(strokes: Stroke[], lines: InkLine[]): number {
  const s = strokes[strokes.length - 1];
  if (!s || !lines.length) return 0;
  const b = bbox(s), cy = (b.y0 + b.y1) / 2;
  let best = lines[0];
  for (const l of lines) if (Math.abs(l.y + l.h / 2 - cy) < Math.abs(best.y + best.h / 2 - cy)) best = l;
  return best.n;
}

/** Lowest y used by anything on the page (ink, tutor annotations, homework photo). */
export function contentBottom(page: Page, lines: InkLine[]): number {
  let b = page.bgRect ? page.bgRect.y + page.bgRect.h : 60;
  for (const l of lines) b = Math.max(b, l.y + l.h);
  for (const a of page.ai) b = Math.max(b, aiBottom(a));
  return b;
}

function aiBottom(a: AIItem): number {
  if (a.kind === "write") return a.y + (a.text.split("\n").length - 1) * a.size * 1.15 + a.size * 0.35;
  if (a.kind === "tick") return a.y + 16;
  return a.y + a.h;
}

/** Baseline of the next free ruled line under `y`. */
export function nextBaseline(y: number): number {
  return Math.ceil((y + 42) / RULE) * RULE - 10; // leave room for capital letters above the baseline
}

export function leftEdge(lines: InkLine[]): number {
  if (!lines.length) return 100;
  return Math.max(80, Math.min(...lines.slice(-3).map((l) => l.x)));
}

export const clampToPage = (x: number, y: number) => [Math.max(10, Math.min(PAGE_W - 40, x)), Math.max(40, Math.min(PAGE_H - 20, y))] as const;
