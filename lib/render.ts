import { getStroke } from "perfect-freehand";
import { compile } from "./expr";
import { AIGraph, AIItem, Page, PAGE_H, PAGE_W, pageH, Stroke } from "./types";

export const AI_INK = "#2b59c3"; // tutor writes in "pen blue"
export const MARK_RED = "#e5383b";
export const TICK_GREEN = "#2a9d4b";
const GRAPH_COLORS = ["#e76f51", "#2a9d8f", "#8e44ad", "#f4a261"];

const WRITE_SIZES = { small: 30, medium: 40, large: 54 } as const;
export const writeSize = (s: string) => WRITE_SIZES[s as keyof typeof WRITE_SIZES] ?? 40;

function strokePath(s: Stroke): Path2D {
  const outline = getStroke(s.points, {
    size: s.size,
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: s.points.every((p) => p[2] === 0.5),
  });
  const path = new Path2D();
  if (!outline.length) return path;
  path.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length; i++) {
    const [x0, y0] = outline[i - 1];
    const [x1, y1] = outline[i];
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  path.closePath();
  return path;
}

const pathCache = new WeakMap<Stroke, { n: number; p: Path2D }>();
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  let c = pathCache.get(s);
  if (!c || c.n !== s.points.length) {
    c = { n: s.points.length, p: strokePath(s) };
    pathCache.set(s, c);
  }
  ctx.fillStyle = s.color;
  ctx.fill(c.p);
}

export function drawPaper(ctx: CanvasRenderingContext2D, page: Page, bgImg: HTMLImageElement | null) {
  const H = pageH(page);
  ctx.fillStyle = "#fffdf7";
  ctx.fillRect(0, 0, PAGE_W, H);
  if (bgImg && page.bgRect) {
    const r = page.bgRect;
    ctx.drawImage(bgImg, r.x, r.y, r.w, r.h);
    // ruled lines only below the homework image
    drawLines(ctx, r.y + r.h + 20, H);
  } else {
    drawLines(ctx, 120, H);
  }
  // sheet breaks: the topic is one long scrolling notebook made of sheets
  ctx.save();
  ctx.font = "15px system-ui, sans-serif";
  ctx.textAlign = "right";
  for (let k = 1; k * PAGE_H < H; k++) {
    const y = k * PAGE_H;
    ctx.fillStyle = "#e9ebef";
    ctx.fillRect(0, y - 3, PAGE_W, 6);
    ctx.fillStyle = "#9aa1ad";
    ctx.fillText(`page ${k + 1}`, PAGE_W - 16, y + 64); // below the page's delete button
  }
  ctx.restore();
}

function drawLines(ctx: CanvasRenderingContext2D, fromY: number, H: number) {
  ctx.strokeStyle = "#dbe7f5";
  ctx.lineWidth = 1.5;
  for (let y = Math.ceil(fromY / 56) * 56; y < H; y += 56) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(PAGE_W, y);
    ctx.stroke();
  }
  ctx.strokeStyle = "#f3c4c4";
  ctx.beginPath();
  ctx.moveTo(70, 0);
  ctx.lineTo(70, H);
  ctx.stroke();
}

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

function drawGraph(ctx: CanvasRenderingContext2D, g: AIGraph, prog: number) {
  const { x, y, w, h, xmin, xmax, ymin, ymax } = g;
  if (!(xmax > xmin) || !(ymax > ymin) || w < 20 || h < 20) return;
  const sx = (v: number) => x + ((v - xmin) / (xmax - xmin)) * w;
  const sy = (v: number) => y + h - ((v - ymin) / (ymax - ymin)) * h;
  ctx.save();
  ctx.globalAlpha = Math.min(1, prog * 3);
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fillRect(x, y, w, h);
  // grid
  ctx.strokeStyle = "#e6e9ef";
  ctx.lineWidth = 1;
  const step = (span: number) => {
    const raw = span / 10;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
  };
  const xs = step(xmax - xmin), ys = step(ymax - ymin);
  ctx.font = "13px system-ui, sans-serif";
  ctx.fillStyle = "#8a93a3";
  for (let v = Math.ceil(xmin / xs) * xs; v <= xmax; v += xs) {
    ctx.beginPath(); ctx.moveTo(sx(v), y); ctx.lineTo(sx(v), y + h); ctx.stroke();
  }
  for (let v = Math.ceil(ymin / ys) * ys; v <= ymax; v += ys) {
    ctx.beginPath(); ctx.moveTo(x, sy(v)); ctx.lineTo(x + w, sy(v)); ctx.stroke();
  }
  // axes
  ctx.strokeStyle = "#3d4552";
  ctx.lineWidth = 2;
  const ax = Math.min(Math.max(0, xmin), xmax), ay = Math.min(Math.max(0, ymin), ymax);
  ctx.beginPath(); ctx.moveTo(x, sy(ay)); ctx.lineTo(x + w, sy(ay)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(sx(ax), y); ctx.lineTo(sx(ax), y + h); ctx.stroke();
  // tick labels
  ctx.fillStyle = "#5b6472";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let v = Math.ceil(xmin / xs) * xs; v <= xmax; v += xs * 2) {
    if (Math.abs(v) < xs / 2) continue;
    ctx.fillText(fmt(v), sx(v), Math.min(sy(ay) + 4, y + h - 16));
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let v = Math.ceil(ymin / ys) * ys; v <= ymax; v += ys * 2) {
    if (Math.abs(v) < ys / 2) continue;
    ctx.fillText(fmt(v), Math.max(sx(ax) - 5, x + 30), sy(v));
  }
  // curves, drawn left-to-right as the animation progresses
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  g.expressions.forEach((src, i) => {
    const f = compile(src);
    if (!f) return;
    ctx.strokeStyle = GRAPH_COLORS[i % GRAPH_COLORS.length];
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    let pen = false;
    const N = Math.max(2, Math.floor(w * 1.5 * ease(prog)));
    for (let k = 0; k <= N; k++) {
      const xv = xmin + ((xmax - xmin) * k) / (w * 1.5);
      const yv = f(xv);
      if (!isFinite(yv) || yv > ymax + (ymax - ymin) * 2 || yv < ymin - (ymax - ymin) * 2) { pen = false; continue; }
      if (!pen) { ctx.moveTo(sx(xv), sy(yv)); pen = true; } else ctx.lineTo(sx(xv), sy(yv));
    }
    ctx.stroke();
  });
  ctx.restore();
  // legend
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = "bold 15px system-ui, sans-serif";
  const pretty = (src: string) => "y = " + src.replace(/^\s*(y|f\(x\))\s*=\s*/i, "").replace(/\^2\b/g, "²").replace(/\^3\b/g, "³").replace(/\s*\*\s*/g, "");
  // drop a title that just repeats an equation (the legend already shows it)
  const norm = (v: string) => v.replace(/^\s*(y|f\(x\))\s*=\s*/i, "").replace(/[\s*·]/g, "").replace(/²/g, "^2").replace(/³/g, "^3").replace(/−/g, "-").toLowerCase();
  const title = g.title && !g.expressions.some((e) => norm(e) === norm(g.title)) && !/^\s*(y|f\(x\))\s*=/i.test(g.title) ? g.title : "";
  const lw = Math.max(title ? ctx.measureText(title).width : 0, ...g.expressions.map((e) => ctx.measureText(pretty(e)).width));
  const lh = (title ? 22 : 0) + g.expressions.length * 20 + 8;
  ctx.fillStyle = "rgba(255,255,255,0.93)";
  ctx.fillRect(x + 4, y + 4, Math.min(w - 8, lw + 14), lh);
  let ly = y + 8;
  if (title) { ctx.fillStyle = "#3d4552"; ctx.fillText(title, x + 10, ly); ly += 22; }
  g.expressions.forEach((src, i) => {
    ctx.fillStyle = GRAPH_COLORS[i % GRAPH_COLORS.length];
    ctx.fillText(pretty(src), x + 10, ly);
    ly += 20;
  });
  ctx.strokeStyle = "#c9ced8";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : v.toFixed(1));

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const t = line ? line + " " + word : word;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = word; }
      else line = t;
    }
    out.push(line);
  }
  return out;
}

export function drawAI(ctx: CanvasRenderingContext2D, items: AIItem[], now: number, hand: string) {
  for (const it of items) {
    const age = now - it.born;
    if (age < 0) continue;
    if (it.kind === "write") {
      ctx.save();
      ctx.font = `${it.size}px ${hand}`;
      ctx.fillStyle = it.color;
      ctx.textBaseline = "alphabetic";
      const lines = wrapLines(ctx, it.text, Math.max(150, PAGE_W - it.x - 20));
      let budget = Math.floor(age / 38); // "writing" speed: chars per ms
      lines.forEach((ln, i) => {
        if (budget <= 0) return;
        const shown = ln.slice(0, budget);
        budget -= ln.length;
        ctx.fillText(shown, it.x, it.y + i * it.size * 1.15);
      });
      ctx.restore();
    } else if (it.kind === "mark") {
      const p = ease(age / 600);
      ctx.save();
      ctx.strokeStyle = MARK_RED;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      const rx = it.w / 2 + 14, ry = it.h / 2 + 10;
      ctx.ellipse(cx, cy, rx, ry, -0.04, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2.08 * p);
      ctx.stroke();
      if (it.note && age > 500) {
        ctx.font = `26px ${hand}`;
        ctx.fillStyle = MARK_RED;
        const tx = Math.min(cx + rx + 10, PAGE_W - 260);
        const ty = cx + rx + 10 > PAGE_W - 260 ? cy + ry + 30 : cy + 8;
        const lines = wrapLines(ctx, it.note, PAGE_W - tx - 15);
        let budget = Math.floor((age - 500) / 30);
        lines.forEach((ln, i) => {
          if (budget <= 0) return;
          ctx.fillText(ln.slice(0, budget), tx, ty + i * 28);
          budget -= ln.length;
        });
      }
      ctx.restore();
    } else if (it.kind === "tick") {
      const p = ease(age / 400);
      ctx.save();
      ctx.strokeStyle = TICK_GREEN;
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      const a = [it.x - 14, it.y], b = [it.x - 2, it.y + 14], c = [it.x + 24, it.y - 20];
      ctx.moveTo(a[0], a[1]);
      if (p < 0.35) ctx.lineTo(a[0] + (b[0] - a[0]) * (p / 0.35), a[1] + (b[1] - a[1]) * (p / 0.35));
      else {
        ctx.lineTo(b[0], b[1]);
        const q = (p - 0.35) / 0.65;
        ctx.lineTo(b[0] + (c[0] - b[0]) * q, b[1] + (c[1] - b[1]) * q);
      }
      ctx.stroke();
      ctx.restore();
    } else if (it.kind === "graph") {
      drawGraph(ctx, it, age / 1200);
    }
  }
}

export function isAnimating(items: AIItem[], now: number) {
  return items.some((it) => {
    const age = now - it.born;
    if (it.kind === "write") return age < it.text.length * 38 + 100;
    if (it.kind === "mark") return age < 600 + (it.note.length * 30) + 600;
    if (it.kind === "graph") return age < 1300;
    return age < 500;
  });
}
