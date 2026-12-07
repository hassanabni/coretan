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

/** Group strokes into handwriting lines, numbered 1..N from top to bottom. */
export function inkLines(strokes: Stroke[]): InkLine[] {
  const boxes = strokes.map(bbox).filter((b) => isFinite(b.x0)).sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const lines: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const b of boxes) {
    const cy = (b.y0 + b.y1) / 2;
    const tall = b.y1 - b.y0 > RULE * 1.6; // e.g. a long vertical stroke or bracket: attach, don't split
    const hit = lines.find((l) => (cy >= l.y0 - 8 && cy <= l.y1 + 8) || (tall && b.y0 < l.y1 && b.y1 > l.y0));
    if (hit) { hit.x0 = Math.min(hit.x0, b.x0); hit.y0 = Math.min(hit.y0, b.y0); hit.x1 = Math.max(hit.x1, b.x1); hit.y1 = Math.max(hit.y1, b.y1); }
    else lines.push({ ...b });
  }
  // merge lines that overlap a lot vertically (fractions, exponents)
  lines.sort((a, b) => a.y0 - b.y0);
  const merged: typeof lines = [];
  for (const l of lines) {
    const m = merged[merged.length - 1];
    const overlap = m ? Math.min(m.y1, l.y1) - Math.max(m.y0, l.y0) : -1;
    if (m && overlap > 0.5 * Math.min(m.y1 - m.y0, l.y1 - l.y0)) {
      m.x0 = Math.min(m.x0, l.x0); m.y0 = Math.min(m.y0, l.y0); m.x1 = Math.max(m.x1, l.x1); m.y1 = Math.max(m.y1, l.y1);
    } else merged.push({ ...l });
  }
  return merged.map((l, i) => ({ n: i + 1, x: l.x0, y: l.y0, w: l.x1 - l.x0, h: l.y1 - l.y0 }));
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
  return Math.ceil((y + 22) / RULE) * RULE - 10;
}

export function leftEdge(lines: InkLine[]): number {
  if (!lines.length) return 100;
  return Math.max(80, Math.min(...lines.slice(-3).map((l) => l.x)));
}

export const clampToPage = (x: number, y: number) => [Math.max(10, Math.min(PAGE_W - 40, x)), Math.max(40, Math.min(PAGE_H - 20, y))] as const;
