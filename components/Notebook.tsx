"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AI_INK, drawAI, drawPaper, drawStroke, isAnimating } from "@/lib/render";
import { contentBottom, inkLines, latestLine, leftEdge, nextBaseline } from "@/lib/layout";
import { AIItem, ChatMsg, Page, PAGE_H, PAGE_W, pageH, Point, Stroke, Trigger, TutorReply } from "@/lib/types";

const uid = () => Math.random().toString(36).slice(2, 10);
const newPage = (title?: string): Page => ({ id: uid(), title, h: PAGE_H, bg: null, bgRect: null, strokes: [], ai: [] });
const topicName = (p: Page | undefined, i: number) => p?.title?.trim() || `Topic ${i + 1}`;
const STORE_KEY = "coretan.v1";
const IDLE_MS = 5000; // pause before the watcher looks
const MIN_GAP_MS = 12000; // never check more often than this (saves API credits)
const MIN_NEW_STROKES = 3; // only look again after real new writing
// speech that is clearly meant for the tutor (EN + BM + Manglish)
const DIRECT_RE = /\b(coretan|tutor|help|stuck|check|hint|solve|finish|graph|explain|tolong|bantu|semak|periksa|selesaikan|siapkan|habiskan|graf|lukis|petunjuk|cikgu|jawapan|ajar)\b/i;
const QUESTION_RE = /\b(how|what|why|which|where|when|is this|is it|can you|could you|should i|do i|don'?t (understand|get)|confused|macam ?mana|camne|camana|bagaimana|apa|apakah|kenapa|mengapa|betul (tak|ke|kah)|salah (tak|ke)|tak (faham|paham|tahu|reti)|tidak faham|boleh|nak buat|soalan|berapa|cara)\b/i;

// iPad reports a fingertip as ~30-70px wide; a resting palm is much bigger
const PALM = 90;

const PEN_COLORS = ["#1b1b1f", "#6a2c91"];

/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/refs, react-hooks/set-state-in-effect, react-hooks/purity */
type SR = any;

function loadState(): { pages: Page[]; chat: ChatMsg[] } {
  if (typeof window === "undefined") return { pages: [newPage()], chat: [] };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (Array.isArray(s.pages) && s.pages.length) {
        // animation clocks restart on reload: mark saved annotations as fully drawn
        const pages = (s.pages as Page[]).map((p) => ({ ...p, ai: p.ai.map((a) => ({ ...a, born: -1e9 })) }));
        return { pages, chat: s.chat ?? [] };
      }
    }
  } catch {}
  return { pages: [newPage()], chat: [] };
}

export default function Notebook() {
  const [pages, setPages] = useState<Page[]>(() => [newPage()]);
  const [pi, setPi] = useState(0);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [tool, setToolRaw] = useState<"pen" | "eraser" | "select">("pen");
  // lasso selection: which strokes / tutor items are selected, and their bounding box
  // rectangle selection, like Cmd+Shift+4 on a Mac: drag corner to corner, then drag inside to move
  type Rect = { x: number; y: number; w: number; h: number };
  type Sel = { strokes: Set<string>; ai: Set<string>; box: Rect; area: Rect };
  const [sel, setSelState] = useState<Sel | null>(null);
  const selRef = useRef<Sel | null>(null);
  const setSel = (v: Sel | null) => { selRef.current = v; setSelState(v); };
  const marqueeRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const moveRef = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const setTool = (t: "pen" | "eraser" | "select") => { setToolRaw(t); if (t !== "select") { setSel(null); marqueeRef.current = null; } };
  const [color, setColor] = useState(PEN_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [watching, setWatching] = useState(true);
  const [roast, setRoast] = useState(false);
  const [lang, setLang] = useState<"en" | "ms">("en");
  const [voiceOn, setVoiceOn] = useState(true);
  const [heard, setHeard] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [fitScale, setFitScale] = useState(0.6);
  const [zoom, setZoom] = useState(1);
  const scale = fitScale * zoom;
  const [delMenu, setDelMenu] = useState(false);
  const [delArmed, setDelArmed] = useState<"page" | "topic" | null>(null);
  const [sheetArmed, setSheetArmed] = useState<number | null>(null);
  useEffect(() => { if (sheetArmed === null) return; const t = setTimeout(() => setSheetArmed(null), 3500); return () => clearTimeout(t); }, [sheetArmed]);
  const [viewH, setViewH] = useState(800);
  const [scrollInfo, setScrollInfo] = useState({ frac: 0, can: false });
  const [panelOpen, setPanelOpen] = useState(true);
  const [guideOpen, setGuideOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null); // the scrolling notebook
  const sheetRef = useRef<HTMLDivElement>(null); // full-height page box (canvas is sticky inside it)
  const scrollGestureRef = useRef<{ id: number; y: number; top: number; x: number; left: number } | null>(null);
  const lastPenAtRef = useRef(0);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // mutable refs used by the render loop / async callbacks
  const pagesRef = useRef(pages); pagesRef.current = pages;
  const piRef = useRef(pi); piRef.current = pi;
  const chatRef = useRef(chat); chatRef.current = chat;
  const settingsRef = useRef({ roast, lang, watching, voiceOn, listening });
  settingsRef.current = { roast, lang, watching, voiceOn, listening };
  const busyRef = useRef(false);
  const idleAbortRef = useRef<AbortController | null>(null);
  const drawingRef = useRef<Stroke | null>(null);
  // "Pencil only" (like GoodNotes / Notability): once an Apple Pencil is used, fingers and palms never draw.
  const [penOnly, setPenOnly] = useState(() => typeof localStorage !== "undefined" && localStorage.getItem("coretan.penOnly") === "1");
  const penOnlyRef = useRef(penOnly);
  penOnlyRef.current = penOnly;
  const choosePenMode = (on: boolean) => { try { localStorage.setItem("coretan.penManual", "1"); } catch {} setPenMode(on); };
  const setPenMode = (on: boolean) => { setPenOnly(on); penOnlyRef.current = on; try { localStorage.setItem("coretan.penOnly", on ? "1" : "0"); } catch {} };
  const activePtrRef = useRef<number | null>(null); // the one pointer allowed to draw right now
  const dirtyRef = useRef(true);
  const imgCache = useRef(new Map<string, HTMLImageElement>());
  const handFont = useRef("cursive");
  const versionRef = useRef(0); // bumps on each student edit
  const checkedVersionRef = useRef(0);
  const strokesAtCheckRef = useRef(0);
  const lastInkAtRef = useRef(0);
  const lastCallAtRef = useRef(0);
  const undoRef = useRef<Map<string, Pick<Page, "strokes" | "ai" | "h" | "bg" | "bgRect">[]>>(new Map());
  const recogRef = useRef<SR>(null);
  const speakingRef = useRef(false);
  const utterBuf = useRef("");
  const utterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ---------- persistence ---------- */
  useEffect(() => {
    const s = loadState();
    setPages(s.pages);
    setChat(s.chat);
    setLoaded(true);
    try { if (!localStorage.getItem("coretan.seenGuide")) setGuideOpen(true); } catch {}
  }, []);
  const closeGuide = () => { setGuideOpen(false); try { localStorage.setItem("coretan.seenGuide", "1"); } catch {} };
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => {
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ pages, chat: chat.slice(-60) })); } catch {}
    }, 400);
    return () => clearTimeout(t);
  }, [pages, chat, loaded]);

  /* ---------- font for tutor handwriting ---------- */
  useEffect(() => {
    const fam = getComputedStyle(document.documentElement).getPropertyValue("--font-hand").trim();
    if (fam) handFont.current = fam;
    document.fonts.load(`40px ${handFont.current}`).then(() => { dirtyRef.current = true; }).catch(() => {});
  }, []);

  /* ---------- fit page to available space ---------- */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setFitScale(Math.max(0.2, Math.min((r.width - 16) / PAGE_W, (r.height - 16) / PAGE_H))); // a whole sheet fits on screen
      setViewH(r.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => { dirtyRef.current = true; }, [pages, pi, scale, viewH, sel, moving]);
  useEffect(() => { wrapRef.current?.scrollTo({ top: 0 }); setSel(null); }, [pi]); // new topic opens at the top
  const syncScroll = () => {
    const w = wrapRef.current;
    if (!w) return;
    const max = w.scrollHeight - w.clientHeight;
    setScrollInfo({ frac: max > 0 ? w.scrollTop / max : 0, can: max > 4 });
  };
  useEffect(() => { const t = setTimeout(syncScroll, 50); return () => clearTimeout(t); }, [pages, pi, scale, viewH]);

  /* ---------- zoom: toolbar buttons (pencil) or two-finger pinch ---------- */
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const ZMIN = 0.6, ZMAX = 3;
  // keep the page point under the fingers / screen centre fixed while the scale changes
  const zoomAnchor = useRef<{ px: number; py: number; sx: number; sy: number } | null>(null);
  const applyAnchor = () => {
    const a = zoomAnchor.current, w = wrapRef.current, sh = sheetRef.current;
    if (!a || !w || !sh) return;
    const k = sh.getBoundingClientRect().width / PAGE_W;
    w.scrollLeft = sh.offsetLeft + a.px * k - a.sx;
    w.scrollTop = sh.offsetTop + a.py * k - a.sy;
  };
  useLayoutEffect(() => { applyAnchor(); dirtyRef.current = true; syncScroll(); }, [scale]);
  const zoomAt = (z: number, cx: number, cy: number) => {
    const w = wrapRef.current, sh = sheetRef.current;
    if (!w || !sh) return;
    const nz = Math.max(ZMIN, Math.min(ZMAX, z));
    const r = sh.getBoundingClientRect(), wr = w.getBoundingClientRect(), k = r.width / PAGE_W;
    zoomAnchor.current = { px: (cx - r.left) / k, py: (cy - r.top) / k, sx: cx - wr.left, sy: cy - wr.top };
    if (nz === zoomRef.current) applyAnchor(); else setZoom(nz);
  };
  const zoomButton = (f: number) => {
    const w = wrapRef.current;
    if (!w) return;
    const wr = w.getBoundingClientRect();
    zoomAt(f === 0 ? 1 : zoomRef.current * f, wr.left + wr.width / 2, wr.top + wr.height / 2);
  };
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ d0: number; z0: number; px: number; py: number } | null>(null);
  const pinchInfo = () => {
    const [a, b] = [...touchesRef.current.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };

  /* ---------- delete: the page you're looking at, or the whole topic ---------- */
  const visibleSheet = () => {
    const w = wrapRef.current, sh = sheetRef.current, p = pagesRef.current[piRef.current];
    if (!w || !sh || !p) return 0;
    const k = sh.getBoundingClientRect().width / PAGE_W;
    const y = (w.scrollTop + w.clientHeight / 2 - sh.offsetTop) / k;
    return Math.max(0, Math.min(Math.ceil(pageH(p) / PAGE_H) - 1, Math.floor(y / PAGE_H)));
  };
  const deleteSheet = (k: number) => {
    const y0 = k * PAGE_H, y1 = y0 + PAGE_H;
    const midY = (a: AIItem) => (a.kind === "mark" || a.kind === "graph" ? a.y + a.h / 2 : a.y);
    const strokeY = (st: Stroke) => { let lo = Infinity, hi = -Infinity; for (const q of st.points) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); } return (lo + hi) / 2; };
    updatePage((p) => {
      const H = pageH(p);
      const strokes = p.strokes.filter((st) => { const y = strokeY(st); return y < y0 || y >= y1; })
        .map((st) => (strokeY(st) >= y1 ? { ...st, points: st.points.map(([x, y, pr]) => [x, y - PAGE_H, pr] as Point) } : st));
      const ai = p.ai.filter((a) => { const y = midY(a); return y < y0 || y >= y1; })
        .map((a) => (midY(a) >= y1 ? { ...a, y: a.y - PAGE_H } : a));
      const bgHere = p.bgRect && p.bgRect.y + p.bgRect.h / 2 >= y0 && p.bgRect.y + p.bgRect.h / 2 < y1;
      return { ...p, strokes, ai, h: Math.max(PAGE_H, H - PAGE_H), bg: bgHere ? null : p.bg, bgRect: bgHere ? null : p.bgRect };
    });
    versionRef.current++;
    checkedVersionRef.current = versionRef.current;
  };
  const deleteTopic = () => {
    const n = pagesRef.current.length, i0 = piRef.current;
    undoRef.current.delete(pagesRef.current[i0].id);
    setPages((ps) => (ps.length > 1 ? ps.filter((_, i) => i !== i0) : [newPage()]));
    setPi(Math.max(0, Math.min(i0, n - 2)));
  };

  // floating scroll handle: drag it (pencil or finger) to move through the topic, or tap the arrows
  const THUMB = 52;
  const handleDrag = useRef<{ id: number; y: number; top: number } | null>(null);
  const onHandleDown = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const w = wrapRef.current;
    if (!w) return;
    handleDrag.current = { id: e.pointerId, y: e.clientY, top: w.scrollTop };
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch {}
  };
  const onHandleMove = (e: React.PointerEvent) => {
    const d = handleDrag.current, w = wrapRef.current;
    if (!d || !w || d.id !== e.pointerId) return;
    const track = w.clientHeight - 140 - THUMB; // the handle travels from the top to just above the arrows
    const max = w.scrollHeight - w.clientHeight;
    w.scrollTop = d.top + ((e.clientY - d.y) / Math.max(1, track)) * max;
  };
  const onHandleUp = (e: React.PointerEvent) => { if (handleDrag.current?.id === e.pointerId) handleDrag.current = null; };
  const scrollBy = (dir: 1 | -1) => { const w = wrapRef.current; w?.scrollBy({ top: dir * w.clientHeight * 0.7, behavior: "smooth" }); };
  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [chat, busy]);

  /* ---------- render loop ---------- */
  const getBg = useCallback((p: Page) => {
    if (!p.bg) return null;
    let img = imgCache.current.get(p.bg);
    if (!img) {
      img = new Image();
      img.onload = () => { dirtyRef.current = true; };
      img.src = p.bg;
      imgCache.current.set(p.bg, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }, []);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const cv = canvasRef.current;
      const p = pagesRef.current[piRef.current];
      if (!cv || !p) return;
      const now = performance.now();
      if (!dirtyRef.current && !drawingRef.current && !isAnimating(p.ai, now)) return;
      dirtyRef.current = false;
      const dpr = window.devicePixelRatio || 1;
      const s = (cv.clientWidth / PAGE_W) * dpr;
      const bw = Math.round(cv.clientWidth * dpr), bh = Math.round(cv.clientHeight * dpr);
      if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
      // the canvas is only as tall as the screen; shift the drawing by how far we've scrolled
      const sheet = sheetRef.current;
      const offY = sheet ? (cv.getBoundingClientRect().top - sheet.getBoundingClientRect().top) / (cv.clientWidth / PAGE_W) : 0;
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(s, 0, 0, s, 0, -offY * s);
      drawPaper(ctx, p, getBg(p));
      const sl = selRef.current, mv = moveRef.current;
      if (sl && mv && (mv.dx || mv.dy)) {
        for (const st of p.strokes) if (!sl.strokes.has(st.id)) drawStroke(ctx, st);
        drawAI(ctx, p.ai.filter((a) => !sl.ai.has(a.id)), now, handFont.current);
        ctx.save(); ctx.translate(mv.dx, mv.dy);
        for (const st of p.strokes) if (sl.strokes.has(st.id)) drawStroke(ctx, st);
        drawAI(ctx, p.ai.filter((a) => sl.ai.has(a.id)), now, handFont.current);
        ctx.restore();
      } else {
        for (const st of p.strokes) drawStroke(ctx, st);
        drawAI(ctx, p.ai, now, handFont.current);
      }
      if (drawingRef.current) drawStroke(ctx, drawingRef.current);
      const mq = marqueeRef.current;
      const drawRect = (r: { x: number; y: number; w: number; h: number }, dim: boolean) => {
        ctx.save();
        if (dim) { // grey out everything outside the rectangle, like the Mac screenshot tool
          ctx.fillStyle = "rgba(20,24,33,0.10)";
          ctx.beginPath(); ctx.rect(0, 0, PAGE_W, pageH(p)); ctx.rect(r.x, r.y, r.w, r.h); ctx.fill("evenodd");
        }
        ctx.fillStyle = "rgba(43,89,195,0.07)"; ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = "#2b59c3"; ctx.lineWidth = 2.5; ctx.setLineDash(dim ? [] : [12, 7]); ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.setLineDash([]); ctx.fillStyle = "#fff";
        for (const [cx, cy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
          ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      };
      if (mq) drawRect({ x: Math.min(mq.x0, mq.x1), y: Math.min(mq.y0, mq.y1), w: Math.abs(mq.x1 - mq.x0), h: Math.abs(mq.y1 - mq.y0) }, true);
      if (sl) { const a = sl.area; drawRect({ x: a.x + (mv?.dx ?? 0), y: a.y + (mv?.dy ?? 0), w: a.w, h: a.h }, false); }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [getBg]);

  /* ---------- page mutation helpers ---------- */
  const pushUndo = (p: Page) => {
    const st = undoRef.current.get(p.id) ?? [];
    st.push({ strokes: p.strokes, ai: p.ai, h: p.h, bg: p.bg, bgRect: p.bgRect });
    if (st.length > 60) st.shift();
    undoRef.current.set(p.id, st);
  };
  const updatePage = (fn: (p: Page) => Page, recordUndo = true) => {
    setPages((ps) => ps.map((p, i) => {
      if (i !== piRef.current) return p;
      if (recordUndo) pushUndo(p);
      return fn(p);
    }));
  };
  const undo = () => {
    const p = pagesRef.current[piRef.current];
    const st = undoRef.current.get(p.id);
    const prev = st?.pop();
    if (!prev) return;
    setPages((ps) => ps.map((q, i) => (i === piRef.current ? { ...q, ...prev } : q)));
    versionRef.current++;
  };

  /* ---------- pointer input ---------- */
  const toPage = (e: React.PointerEvent): Point => {
    const r = sheetRef.current!.getBoundingClientRect();
    const k = r.width / PAGE_W;
    const pressure = e.pointerType === "pen" ? (e.pressure || 0.5) : 0.5;
    return [(e.clientX - r.left) / k, (e.clientY - r.top) / k, pressure];
  };

  /* ---------- select: lasso, move, duplicate, delete ---------- */
  const strokeBox = (st: Stroke) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of st.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return { x0, y0, x1, y1 };
  };
  const aiBox = (a: AIItem) => {
    if (a.kind === "write") return { x0: a.x, y0: a.y - a.size * 0.8, x1: a.x + a.text.length * a.size * 0.42, y1: a.y + a.size * 0.3 };
    if (a.kind === "tick") return { x0: a.x - 16, y0: a.y - 22, x1: a.x + 26, y1: a.y + 16 };
    return { x0: a.x, y0: a.y, x1: a.x + a.w, y1: a.y + a.h };
  };
  const boxOf = (p: Page, strokes: Set<string>, ai: Set<string>) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (b: { x0: number; y0: number; x1: number; y1: number }) => { x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); };
    for (const st of p.strokes) if (strokes.has(st.id)) add(strokeBox(st));
    for (const a of p.ai) if (ai.has(a.id)) add(aiBox(a));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const finishMarquee = (m: { x0: number; y0: number; x1: number; y1: number }) => {
    const p = pagesRef.current[piRef.current];
    const r = { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1), w: Math.abs(m.x1 - m.x0), h: Math.abs(m.y1 - m.y0) };
    if (r.w < 12 || r.h < 12) { setSel(null); return; } // just a tap
    const inR = (x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    // a stroke is selected when most of it is inside the rectangle
    const strokes = new Set(p.strokes.filter((st) => st.points.filter(([x, y]) => inR(x, y)).length >= st.points.length * 0.5).map((st) => st.id));
    const ai = new Set(p.ai.filter((a) => { const b = aiBox(a); return inR((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2); }).map((a) => a.id));
    if (!strokes.size && !ai.size) { setSel(null); return; }
    const box = boxOf(p, strokes, ai);
    // the rectangle shown (and grabbed to move) covers both what she drew and what got selected
    const x0 = Math.min(r.x, box.x - 10), y0 = Math.min(r.y, box.y - 10), x1 = Math.max(r.x + r.w, box.x + box.w + 10), y1 = Math.max(r.y + r.h, box.y + box.h + 10);
    setSel({ strokes, ai, box, area: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
  };
  const shiftItems = (p: Page, sl: Sel, dx: number, dy: number, copy: boolean): Page => {
    const mvS = (st: Stroke): Stroke => ({ ...st, id: copy ? uid() : st.id, points: st.points.map(([x, y, pr]) => [x + dx, y + dy, pr] as Point) });
    const mvA = (a: AIItem): AIItem => ({ ...a, id: copy ? uid() : a.id, x: a.x + dx, y: a.y + dy, born: copy ? -1e9 : a.born });
    const strokes = copy ? [...p.strokes, ...p.strokes.filter((st) => sl.strokes.has(st.id)).map(mvS)] : p.strokes.map((st) => (sl.strokes.has(st.id) ? mvS(st) : st));
    const ai = copy ? [...p.ai, ...p.ai.filter((a) => sl.ai.has(a.id)).map(mvA)] : p.ai.map((a) => (sl.ai.has(a.id) ? mvA(a) : a));
    const bottom = sl.box.y + sl.box.h + dy;
    return { ...p, strokes, ai, h: Math.max(pageH(p), Math.ceil((bottom + 300) / PAGE_H) * PAGE_H) };
  };
  const duplicateSel = () => {
    const sl = selRef.current;
    if (!sl) return;
    const p = pagesRef.current[piRef.current];
    // the copy goes on fresh lines under everything on the page, ready to work on again
    const target = nextBaseline(contentBottom(p, inkLines(p.strokes))) + 6; // a clear line below the last work
    const dy = Math.max(sl.box.h + 40, target - sl.box.y);
    const before = new Set([...p.strokes.map((q) => q.id), ...p.ai.map((q) => q.id)]);
    updatePage((q) => shiftItems(q, sl, 0, dy, true));
    versionRef.current++;
    // select the new copy so it can be moved straight away
    setTimeout(() => {
      const q = pagesRef.current[piRef.current];
      const strokes = new Set(q.strokes.filter((st) => !before.has(st.id)).map((st) => st.id));
      const ai = new Set(q.ai.filter((a) => !before.has(a.id)).map((a) => a.id));
      const box = boxOf(q, strokes, ai);
      setSel({ strokes, ai, box, area: { ...sl.area, y: sl.area.y + dy } });
      scrollToPageY(sl.box.y + dy);
    }, 60);
  };
  const deleteSel = () => {
    const sl = selRef.current;
    if (!sl) return;
    updatePage((p) => ({ ...p, strokes: p.strokes.filter((st) => !sl.strokes.has(st.id)), ai: p.ai.filter((a) => !sl.ai.has(a.id)) }));
    versionRef.current++;
    setSel(null);
  };

  const eraseAt = (pt: Point) => {
    const R = 22;
    const p = pagesRef.current[piRef.current];
    const hitStroke = (s: Stroke) => s.points.some(([x, y]) => (x - pt[0]) ** 2 + (y - pt[1]) ** 2 < R * R);
    const hitAI = (a: AIItem) => {
      const [x, y] = pt;
      if (a.kind === "tick") return Math.abs(x - a.x) < 30 && Math.abs(y - a.y) < 30;
      if (a.kind === "write") {
        const lines = a.text.split("\n");
        const w = Math.max(...lines.map((l) => l.length)) * a.size * 0.42;
        return x > a.x && x < a.x + w && y > a.y - a.size && y < a.y + lines.length * a.size * 1.15;
      }
      return x > a.x - 15 && x < a.x + a.w + 15 && y > a.y - 15 && y < a.y + a.h + 15;
    };
    if (p.strokes.some(hitStroke) || p.ai.some(hitAI)) {
      updatePage((q) => ({ ...q, strokes: q.strokes.filter((s) => !hitStroke(s)), ai: q.ai.filter((a) => !hitAI(a)) }));
      versionRef.current++;
      lastInkAtRef.current = Date.now();
    }
  };

  // a touch is ignored if Pencil-only is on, or if it's big (a palm) or a second finger
  const rejectTouch = (e: React.PointerEvent) =>
    e.pointerType === "touch" && (penOnlyRef.current || !e.isPrimary);

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    if (e.pointerType === "touch" && Math.max(e.width || 0, e.height || 0) <= PALM) {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchesRef.current.size === 2) {
        // two fingers = pinch zoom: cancel any finger scroll / finger stroke that just started
        scrollGestureRef.current = null;
        if (drawingRef.current && activePtrRef.current !== null && touchesRef.current.has(activePtrRef.current)) { drawingRef.current = null; activePtrRef.current = null; dirtyRef.current = true; }
        const { d, mx, my } = pinchInfo();
        const sh = sheetRef.current!.getBoundingClientRect(), k = sh.width / PAGE_W;
        pinchRef.current = { d0: Math.max(10, d), z0: zoomRef.current, px: (mx - sh.left) / k, py: (my - sh.top) / k };
        try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {}
        return;
      }
      if (touchesRef.current.size > 2) return;
    }
    // Pencil-only: one finger scrolls the notebook (palms, i.e. big touches, and touches right after
    // the pencil was writing are ignored so a resting hand doesn't scroll the page)
    if (e.pointerType === "touch" && penOnlyRef.current) {
      const palm = Math.max(e.width || 0, e.height || 0) > PALM;
      if (!palm && e.isPrimary && activePtrRef.current === null && Date.now() - lastPenAtRef.current > 400 && wrapRef.current) {
        scrollGestureRef.current = { id: e.pointerId, y: e.clientY, top: wrapRef.current.scrollTop, x: e.clientX, left: wrapRef.current.scrollLeft };
        try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {}
      }
      return;
    }
    if (e.pointerType === "pen") {
      lastPenAtRef.current = Date.now();
      if (!penOnlyRef.current && localStorage.getItem("coretan.penManual") !== "1") setPenMode(true);
      // a palm that landed first and started a stroke: throw that stroke away, the pen wins
      if (activePtrRef.current !== null && activePtrRef.current !== e.pointerId) { drawingRef.current = null; activePtrRef.current = null; }
    }
    if (rejectTouch(e)) return;
    if (activePtrRef.current !== null) return; // already drawing with another pointer
    unlockSpeech();
    activePtrRef.current = e.pointerId;
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {}
    const pt = toPage(e);
    if (tool === "eraser") { eraseAt(pt); return; }
    if (tool === "select") {
      const a = selRef.current?.area;
      if (a && pt[0] > a.x - 20 && pt[0] < a.x + a.w + 20 && pt[1] > a.y - 20 && pt[1] < a.y + a.h + 20) {
        moveRef.current = { x: pt[0], y: pt[1], dx: 0, dy: 0 }; // grab anywhere inside and drag
        setMoving(true);
      } else { setSel(null); marqueeRef.current = { x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] }; }
      return;
    }
    drawingRef.current = { id: uid(), points: [pt], color, size: 5 };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (touchesRef.current.has(e.pointerId)) touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pz = pinchRef.current;
    if (pz && touchesRef.current.has(e.pointerId)) {
      if (touchesRef.current.size < 2) return;
      const { d, mx, my } = pinchInfo();
      const w = wrapRef.current!, wr = w.getBoundingClientRect();
      zoomAnchor.current = { px: pz.px, py: pz.py, sx: mx - wr.left, sy: my - wr.top }; // also pans with the fingers
      const nz = Math.max(ZMIN, Math.min(ZMAX, pz.z0 * (d / pz.d0)));
      if (Math.abs(nz - zoomRef.current) < 0.005) applyAnchor(); else setZoom(nz);
      return;
    }
    const sg = scrollGestureRef.current;
    if (sg && e.pointerId === sg.id) {
      if (activePtrRef.current !== null) { scrollGestureRef.current = null; return; } // pencil started: stop scrolling
      wrapRef.current!.scrollTop = sg.top - (e.clientY - sg.y);
      wrapRef.current!.scrollLeft = sg.left - (e.clientX - sg.x);
      return;
    }
    if (e.pointerId !== activePtrRef.current) return; // palms, hovering pencil, other fingers
    if (e.pointerType === "pen") lastPenAtRef.current = Date.now();
    e.preventDefault();
    if (!(e.buttons & 1) && e.pointerType === "mouse") return;
    if (tool === "eraser") { if (e.buttons) eraseAt(toPage(e)); return; }
    if (tool === "select") {
      const pt = toPage(e);
      if (moveRef.current) { moveRef.current.dx = pt[0] - moveRef.current.x; moveRef.current.dy = pt[1] - moveRef.current.y; }
      else if (marqueeRef.current) { marqueeRef.current.x1 = pt[0]; marqueeRef.current.y1 = pt[1]; }
      dirtyRef.current = true;
      return;
    }
    const s = drawingRef.current;
    if (!s) return;
    const co = (e.nativeEvent as PointerEvent).getCoalescedEvents?.();
    const evs = co && co.length ? co : [e.nativeEvent as PointerEvent];
    const r = sheetRef.current!.getBoundingClientRect();
    const k = r.width / PAGE_W;
    for (const ev of evs) {
      s.points.push([(ev.clientX - r.left) / k, (ev.clientY - r.top) / k, ev.pointerType === "pen" ? ev.pressure || 0.5 : 0.5]);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (touchesRef.current.delete(e.pointerId) && pinchRef.current) {
      if (touchesRef.current.size < 2) { pinchRef.current = null; touchesRef.current.clear(); }
      return;
    }
    if (scrollGestureRef.current?.id === e.pointerId) { scrollGestureRef.current = null; return; }
    if (e.pointerId !== activePtrRef.current) return; // a palm lifting must not end the pen stroke
    if (e.pointerType === "pen") lastPenAtRef.current = Date.now();
    activePtrRef.current = null;
    if (moveRef.current) {
      const { dx, dy } = moveRef.current, sl = selRef.current;
      moveRef.current = null;
      setMoving(false);
      if (sl && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
        updatePage((p) => shiftItems(p, sl, dx, dy, false));
        versionRef.current++;
        lastInkAtRef.current = Date.now();
        setSel({ ...sl, box: { ...sl.box, x: sl.box.x + dx, y: sl.box.y + dy }, area: { ...sl.area, x: sl.area.x + dx, y: sl.area.y + dy } });
      }
      dirtyRef.current = true;
      return;
    }
    if (marqueeRef.current) { const m = marqueeRef.current; marqueeRef.current = null; finishMarquee(m); dirtyRef.current = true; return; }
    const s = drawingRef.current;
    drawingRef.current = null;
    if (!s) return;
    if (s.points.length === 1) s.points.push([s.points[0][0] + 0.5, s.points[0][1] + 0.5, s.points[0][2]]);
    const maxY = Math.max(...s.points.map((q) => q[1]));
    updatePage((p) => ({ ...p, strokes: [...p.strokes, s], h: maxY > pageH(p) - 420 ? pageH(p) + PAGE_H : pageH(p) }));
    versionRef.current++;
    lastInkAtRef.current = Date.now();
  };

  // iPad: Safari drops the "click" when a palm is resting on the screen, so pencil/finger taps on
  // buttons fire on pointerup instead, and the late native click (if any) is swallowed.
  useEffect(() => {
    let downBtn: HTMLButtonElement | null = null, fired: HTMLButtonElement | null = null, firedAt = 0, synth = false;
    const btnOf = (t: EventTarget | null) => (t instanceof Element ? (t.closest("button") as HTMLButtonElement | null) : null);
    const down = (e: PointerEvent) => { downBtn = e.pointerType === "mouse" ? null : btnOf(e.target); };
    const up = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || !downBtn) return;
      const b = btnOf(document.elementFromPoint(e.clientX, e.clientY)) ?? btnOf(e.target);
      if (b === downBtn && !b.disabled) { fired = b; firedAt = Date.now(); synth = true; b.click(); synth = false; }
      downBtn = null;
    };
    const click = (e: MouseEvent) => {
      if (synth) return;
      if (fired && btnOf(e.target) === fired && Date.now() - firedAt < 800) { e.stopPropagation(); e.preventDefault(); fired = null; }
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("click", click, true);
    };
  }, []);

  // iPad Safari: stop the page from scrolling, zooming, selecting text or showing the magnifier
  // when a palm or finger rests anywhere outside the chat / text box.
  useEffect(() => {
    const scrollable = (t: EventTarget | null) => t instanceof Element && !!t.closest("[data-scroll],input,textarea");
    const block = (e: Event) => { if (!scrollable(e.target)) e.preventDefault(); };
    const noGesture = (e: Event) => e.preventDefault();
    document.addEventListener("touchmove", block, { passive: false });
    document.addEventListener("gesturestart", noGesture);
    document.addEventListener("gesturechange", noGesture);
    document.addEventListener("contextmenu", block);
    document.addEventListener("selectstart", block);
    document.addEventListener("dblclick", block);
    return () => {
      document.removeEventListener("touchmove", block);
      document.removeEventListener("gesturestart", noGesture);
      document.removeEventListener("gesturechange", noGesture);
      document.removeEventListener("contextmenu", block);
      document.removeEventListener("selectstart", block);
      document.removeEventListener("dblclick", block);
    };
  }, []);

  /* ---------- speech out ---------- */
  const speechUnlocked = useRef(false);
  const unlockSpeech = () => {
    if (speechUnlocked.current || typeof speechSynthesis === "undefined") return;
    speechUnlocked.current = true;
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
  };
  const pickVoice = (l: "en" | "ms") => {
    const vs = speechSynthesis.getVoices();
    if (l === "ms") return vs.find((v) => v.lang.startsWith("ms")) ?? vs.find((v) => v.lang.startsWith("id"));
    return vs.find((v) => /en-(GB|AU|US)/.test(v.lang) && /Samantha|Karen|Daniel|Google|Natural/i.test(v.name)) ?? vs.find((v) => v.lang.startsWith("en"));
  };
  const say = (text: string) => {
    if (!text || !settingsRef.current.voiceOn || typeof speechSynthesis === "undefined") return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(settingsRef.current.lang);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = 1.03;
    speakingRef.current = true;
    u.onend = u.onerror = () => { setTimeout(() => { speakingRef.current = false; }, 400); };
    speechSynthesis.speak(u);
  };

  /* ---------- snapshot + tutor call ---------- */
  // the tutor sees one sheet-sized window of the long page, ending a little below the latest work
  const snapWindow = (p: Page, focus?: Rect) => {
    const H = pageH(p);
    if (focus) { // keep the whole selected box in view, with room for context above it
      const y0 = Math.max(0, Math.min(H - PAGE_H, focus.y + focus.h + 250 - PAGE_H, focus.y - 40));
      return { y0, h: Math.min(PAGE_H, H) };
    }
    const lines = inkLines(p.strokes);
    const n = latestLine(p.strokes, lines);
    const l = lines.find((q) => q.n === n);
    const anchor = l ? l.y + l.h : 0;
    const y0 = Math.max(0, Math.min(H - PAGE_H, anchor - 1050));
    return { y0, h: Math.min(PAGE_H, H) };
  };
  const snapshot = (p: Page, focus?: Rect): string => {
    const { y0, h } = snapWindow(p, focus);
    const c = document.createElement("canvas");
    c.width = PAGE_W; c.height = h; // full resolution: small handwritten digits need it
    const ctx = c.getContext("2d")!;
    ctx.translate(0, -y0);
    drawPaper(ctx, p, getBg(p));
    for (const st of p.strokes) drawStroke(ctx, st);
    drawAI(ctx, p.ai, Number.MAX_SAFE_INTEGER, handFont.current);
    // label each handwritten line in the margin so the tutor can say "line 2"
    ctx.fillStyle = "#8a93a3";
    ctx.font = "bold 26px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const l of inkLines(p.strokes)) ctx.fillText(String(l.n), 34, l.y + l.h / 2);
    if (focus) { // the part the student selected
      ctx.strokeStyle = "#1d4ed8"; ctx.lineWidth = 5; ctx.setLineDash([]);
      ctx.strokeRect(focus.x - 6, focus.y - 6, focus.w + 12, focus.h + 12);
    }
    return c.toDataURL("image/jpeg", 0.85);
  };

  // split tutor text into lines that fit the page width, in the tutor's handwriting font
  const measureCtx = useRef<CanvasRenderingContext2D | null>(null);
  const wrapText = (text: string, size: number, maxW: number): string[] => {
    if (!measureCtx.current) measureCtx.current = document.createElement("canvas").getContext("2d");
    const m = measureCtx.current!;
    m.font = `${size}px ${handFont.current}`;
    const out: string[] = [];
    let line = "";
    for (const word of text.split(/\s+/)) {
      const t = line ? line + " " + word : word;
      if (m.measureText(t).width > maxW && line) { out.push(line); line = word; } else line = t;
    }
    if (line) out.push(line);
    return out;
  };

  const scrollToPageY = (y: number) => {
    const w = wrapRef.current, sh = sheetRef.current;
    if (!w || !sh) return;
    const k = sh.getBoundingClientRect().width / PAGE_W;
    const top = sh.offsetTop + y * k;
    if (top < w.scrollTop + 40 || top > w.scrollTop + w.clientHeight - 120) w.scrollTo({ top: Math.max(0, top - w.clientHeight * 0.3), behavior: "smooth" });
  };

  const applyReply = (r: TutorReply, focus?: Rect) => {
    let p = pagesRef.current[piRef.current];
    const SIZE = 30, GAP = 56;
    let below: number | null = null, fx = 0;
    if (focus && (r.writes.length || r.graphs.length)) {
      // make room under the selected box: push everything below it down, like inserting lines
      fx = Math.max(80, focus.x + 4);
      const nWrite = r.writes.flatMap((w) => w.split("\n")).map((w) => w.trim()).filter(Boolean).flatMap((w) => wrapText(w, SIZE, PAGE_W - fx - 40)).length;
      const need = Math.ceil((nWrite * GAP + r.graphs.length * 360 + 70) / GAP) * GAP;
      below = focus.y + focus.h;
      const cut = below + 4;
      const top = (st: Stroke) => { let m = Infinity; for (const q of st.points) m = Math.min(m, q[1]); return m; };
      p = {
        ...p,
        strokes: p.strokes.map((st) => (top(st) > cut ? { ...st, points: st.points.map(([x, y, pr]) => [x, y + need, pr] as Point) } : st)),
        ai: p.ai.map((a) => ((a.kind === "write" ? a.y - a.size * 0.8 : a.y) > cut ? { ...a, y: a.y + need } : a)),
        bgRect: p.bgRect && p.bgRect.y > cut ? { ...p.bgRect, y: p.bgRect.y + need } : p.bgRect,
        h: pageH(p) + need,
      };
    }
    const lines = inkLines(p.strokes);
    const byN = (n: number) => lines.find((l) => l.n === n) ?? lines[lines.length - 1];
    let t = performance.now() + 150;
    const items: AIItem[] = [];
    for (const m of r.mistakes) {
      const l = byN(m.line);
      if (!l || p.ai.some((a) => a.kind === "mark" && Math.abs(a.x - l.x) < 12 && Math.abs(a.y - l.y) < 12)) continue; // already circled
      items.push({ kind: "mark", id: uid(), x: l.x, y: l.y, w: Math.max(30, l.w), h: Math.max(30, l.h), note: m.note, born: t });
      t += 600 + m.note.length * 30;
    }
    for (const k of r.ticks) {
      const l = byN(k.line);
      if (!l || p.ai.some((a) => a.kind === "tick" && Math.abs(a.y - (l.y + l.h / 2)) < 20)) continue; // already ticked
      items.push({ kind: "tick", id: uid(), x: Math.min(PAGE_W - 40, l.x + l.w + 40), y: l.y + l.h / 2, born: t });
      t += 400;
    }
    // tutor writing goes on the ruled lines under EVERYTHING already on the page (homework, her work,
    // earlier answers). Never beside it, so nothing overlaps. The page grows a sheet at a time to fit.
    const x = below !== null ? fx : leftEdge(lines);
    let y = below !== null ? nextBaseline(below) : nextBaseline(contentBottom({ ...p, ai: [...p.ai, ...items] }, lines));
    const firstY = y;
    const writeLines = r.writes.flatMap((w) => w.split("\n")).map((w) => w.trim()).filter(Boolean)
      .flatMap((w) => wrapText(w, SIZE, PAGE_W - x - 40));
    for (const text of writeLines) {
      items.push({ kind: "write", id: uid(), x, y, text, size: SIZE, color: AI_INK, born: t });
      t += text.length * 38 + 150;
      y += GAP;
    }
    for (const g of r.graphs) {
      const w = 440, h = 320;
      const gy = y - 20;
      items.push({ kind: "graph", id: uid(), x: Math.min(x, PAGE_W - w - 20), y: gy, w, h, expressions: g.expressions, xmin: g.xmin, xmax: g.xmax, ymin: g.ymin, ymax: g.ymax, title: g.title, born: t });
      t += 1300;
      y = nextBaseline(gy + h + 10);
    }
    const need = y + 200;
    if (items.length || below !== null) {
      const shifted = p;
      updatePage((q) => ({ ...q, strokes: shifted.strokes, bgRect: shifted.bgRect, ai: [...shifted.ai, ...items], h: Math.max(pageH(shifted), Math.ceil(need / PAGE_H) * PAGE_H) }));
    }
    if (items.length) {
      const firstMark = items.find((it) => it.kind === "mark");
      setTimeout(() => scrollToPageY(firstMark ? firstMark.y : writeLines.length || r.graphs.length ? firstY - 60 : items[0].y), 120);
    }
  };

  const callTutor = useCallback(async (trigger: Trigger, transcript?: string, focus?: Rect) => {
    if (busyRef.current) {
      // a button press / question must never be swallowed by a background check in flight
      if (trigger === "ask" && idleAbortRef.current) { idleAbortRef.current.abort(); idleAbortRef.current = null; busyRef.current = false; }
      else return;
    }
    busyRef.current = true;
    const ctrl = new AbortController();
    if (trigger === "idle") idleAbortRef.current = ctrl;
    setBusy(trigger !== "idle");
    setError("");
    lastCallAtRef.current = Date.now();
    const p = pagesRef.current[piRef.current];
    const versionAtCall = versionRef.current;
    if (transcript && trigger === "ask") setChat((c) => [...c, { role: "student", text: transcript, at: Date.now() }]);
    // the worksheet usually lives on an earlier page: send it along so the tutor knows the question
    let homework: string | undefined;
    if (p.bg && p.bgRect && p.bgRect.y + p.bgRect.h * 0.6 < snapWindow(p, focus).y0) homework = p.bg;
    const lines = inkLines(p.strokes);
    try {
      const res = await fetch("/api/tutor", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image: snapshot(p, focus),
          focus: !!focus,
          trigger,
          transcript,
          history: chatRef.current.slice(-8).map(({ role, text }) => ({ role, text })),
          roast: settingsRef.current.roast,
          lang: settingsRef.current.lang,
          lineCount: lines.length,
          latestLine: focus ? (lines.filter((l) => l.y + l.h / 2 > focus.y && l.y + l.h / 2 < focus.y + focus.h).pop()?.n ?? latestLine(p.strokes, lines)) : latestLine(p.strokes, lines),
          homework,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const r = data as TutorReply;
      checkedVersionRef.current = versionAtCall;
      if (r.should_respond || trigger === "ask") {
        if (transcript && trigger === "voice") setChat((c) => [...c, { role: "student", text: transcript, at: Date.now() }]);
        if (r.speech) setChat((c) => [...c, { role: "tutor", text: r.speech, at: Date.now() }]);
        applyReply(r, focus);
        say(r.speech);
      }
    } catch (e) {
      if (ctrl.signal.aborted) return; // replaced by a direct question; that call owns the busy state now
      setError(e instanceof Error ? e.message : String(e));
      checkedVersionRef.current = versionAtCall; // don't hammer on failure
    } finally {
      if (!ctrl.signal.aborted) {
        if (idleAbortRef.current === ctrl) idleAbortRef.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- background watcher: the "agent" ---------- */
  useEffect(() => {
    const iv = setInterval(() => {
      const s = settingsRef.current;
      if (!s.watching || busyRef.current || drawingRef.current) return;
      const now = Date.now();
      if (versionRef.current === checkedVersionRef.current) return;
      if (now - lastInkAtRef.current < IDLE_MS) return;
      if (now - lastCallAtRef.current < MIN_GAP_MS) return;
      const p = pagesRef.current[piRef.current];
      if (!p || p.strokes.length < 3) return;
      if (Math.abs(p.strokes.length - strokesAtCheckRef.current) < MIN_NEW_STROKES) return;
      strokesAtCheckRef.current = p.strokes.length;
      callTutor("idle");
    }, 800);
    return () => clearInterval(iv);
  }, [callTutor]);

  /* ---------- voice in: always-on listening ---------- */
  const startListening = () => {
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) { setError("Voice needs Chrome, Edge or Safari. You can still type below."); return; }
    unlockSpeech();
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = settingsRef.current.lang === "ms" ? "ms-MY" : "en-US";
    rec.onresult = (ev: any) => {
      if (speakingRef.current) return; // don't listen to ourselves
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) utterBuf.current += " " + r[0].transcript;
        else interim += r[0].transcript;
      }
      setHeard((utterBuf.current + " " + interim).trim());
      if (utterTimer.current) clearTimeout(utterTimer.current);
      utterTimer.current = setTimeout(() => {
        const text = utterBuf.current.trim();
        utterBuf.current = "";
        setHeard("");
        // only spend an API call on speech that sounds like it's meant for the tutor
        const direct = DIRECT_RE.test(text);
        const question = QUESTION_RE.test(text);
        if (text.split(/\s+/).length >= 2 && (direct || question)) callTutor(direct ? "ask" : "voice", text);
        else if (text) { setHeard(`${text}  (not a question, ignored)`); setTimeout(() => setHeard((h) => (h.startsWith(text) ? "" : h)), 2500); }
      }, 1300);
    };
    rec.onerror = (ev: any) => {
      if (ev.error === "not-allowed") { setError("Microphone permission was blocked."); setListening(false); }
    };
    rec.onend = () => {
      if (settingsRef.current.listening && recogRef.current === rec) { try { rec.start(); } catch {} }
    };
    recogRef.current = rec;
    try { rec.start(); } catch {}
    setListening(true);
  };
  const stopListening = () => {
    const rec = recogRef.current;
    recogRef.current = null;
    setListening(false);
    setHeard("");
    try { rec?.stop(); } catch {}
  };
  useEffect(() => {
    if (listening) { stopListening(); setTimeout(startListening, 300); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  /* ---------- demo worksheet (for first-time visitors and judges) ---------- */
  const loadDemo = async () => {
    closeGuide();
    try {
      const blob = await (await fetch("/demo-worksheet.png")).blob();
      addHomework(blob);
      setTimeout(() => setChat((cc) => [...cc, { role: "tutor", text: "Try this: under the worksheet, write Q4 as (x + 3)(x − 3) = 16, then x² = 25, then x = 5 or x = −5, and stop writing for a few seconds. Watch what I do. Then box Q2 with Select and tap ✨ Solve this.", at: Date.now() }]), 400);
    } catch { setError("Couldn't load the demo worksheet. Check your connection."); }
  };

  /* ---------- homework upload / paste ---------- */
  const addHomework = (file: Blob) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 960, maxH = 760;
        const k = Math.min(maxW / img.width, maxH / img.height, 1.5);
        const w = img.width * k, h = img.height * k;
        // downscale the stored image to keep localStorage small
        const c = document.createElement("canvas");
        const store = Math.min(1, 1400 / Math.max(img.width, img.height));
        c.width = img.width * store; c.height = img.height * store;
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        const url = c.toDataURL("image/jpeg", 0.82);
        const bgRect = { x: (PAGE_W - w) / 2, y: 20, w, h };
        const cur = pagesRef.current[piRef.current];
        const blank = !cur.bg && !cur.strokes.length && !cur.ai.length;
        if (blank) updatePage((p) => ({ ...p, bg: url, bgRect }));
        else {
          setPages((ps) => [...ps, { ...newPage("Homework"), bg: url, bgRect }]);
          setPi(pagesRef.current.length);
        }
        setChat((cc) => [...cc, { role: "tutor", text: "Got your homework! Start writing below it. Ask me anything, or just work and I'll keep an eye out.", at: Date.now() }]);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith("image/"));
      if (f) { e.preventDefault(); addHomework(f); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- keyboard shortcuts ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); undo(); }
      if (e.key === "e") setTool("eraser");
      if (e.key === "p") setTool("pen");
      if (e.key === "s") setTool("select");
      if (selRef.current && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); deleteSel(); }
      if (selRef.current && (e.metaKey || e.ctrlKey) && e.key === "d") { e.preventDefault(); duplicateSel(); }
      if (e.key === "Escape") setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendTyped = () => {
    const t = typed.trim();
    if (!t) return;
    setTyped("");
    callTutor("ask", t);
  };

  const quick = (q: string) => callTutor("ask", q);
  const askAboutSel = (q: string) => {
    const sl = selRef.current;
    if (!sl) return;
    const area = sl.area;
    setSel(null);
    callTutor("ask", q, area);
  };

  /* ---------- UI ---------- */

  return (
    <div className="h-dvh w-full flex flex-col bg-[#eef0f3] text-zinc-900 select-none">
      {guideOpen && <Guide onClose={closeGuide} onDemo={loadDemo} />}
      {/* top bar */}
      <header className="relative z-30 flex items-center gap-2 px-3 py-2 bg-white/80 backdrop-blur border-b border-zinc-200 flex-wrap">
        <div className="flex items-center gap-2 mr-2">
          <span className="text-2xl" style={{ fontFamily: "var(--font-hand)" }}>Coretan</span>
          <span className="hidden 2xl:inline text-xs text-zinc-500">an AI maths agent that lives in your notebook</span>
        </div>
        <div className="flex items-center gap-1">
          {PEN_COLORS.map((c) => (
            <button key={c} title="Pen" onClick={() => { setTool("pen"); setColor(c); }}
              className={`h-8 w-8 rounded-full border-2 ${tool === "pen" && color === c ? "border-blue-500 scale-110" : "border-white"} shadow`} style={{ background: c }} />
          ))}
          <Btn on={tool === "eraser"} onClick={() => setTool("eraser")} title="Eraser (E)">Eraser</Btn>
          <Btn on={tool === "select"} onClick={() => setTool("select")} title="Select (S): drag a box over writing, then drag inside the box to move it">⬚ Select</Btn>
          <Btn on={penOnly} onClick={() => choosePenMode(!penOnly)} title="Pencil only: your hand can rest on the screen. Turns on automatically when you use an Apple Pencil.">{penOnly ? "✍️ Pencil only" : "👆 Finger draws"}</Btn>
          <Btn onClick={undo} title="Undo (Ctrl+Z)">Undo</Btn>
          <Btn onClick={() => { if (confirmClear()) { updatePage((p) => ({ ...p, strokes: [], ai: [] })); versionRef.current++; checkedVersionRef.current = versionRef.current; } }}>Clear</Btn>
        </div>
        <div className="flex items-center gap-1">
          <div className="relative">
            <Btn on={delMenu} onClick={() => { setDelMenu((o) => !o); setDelArmed(null); }} title="Delete a page or this topic">🗑 Delete</Btn>
            {delMenu && (
              <div className="absolute left-0 top-12 z-40 w-64 rounded-2xl bg-white border border-zinc-200 shadow-xl p-2 space-y-1">
                {(() => {
                  const k = visibleSheet(), total = Math.ceil(pageH(pages[pi] ?? newPage()) / PAGE_H);
                  return (
                    <button onClick={() => { if (delArmed === "page") { deleteSheet(k); setDelMenu(false); setDelArmed(null); } else setDelArmed("page"); }}
                      className={`w-full text-left px-3 py-2.5 rounded-xl text-sm ${delArmed === "page" ? "bg-red-600 text-white" : "hover:bg-zinc-100"}`}>
                      {delArmed === "page" ? "Tap again to delete" : `Delete page ${k + 1}${total > 1 ? ` of ${total}` : ""}`}
                      <div className={`text-xs ${delArmed === "page" ? "text-red-100" : "text-zinc-500"}`}>The page you&apos;re looking at. Undo can bring it back.</div>
                    </button>
                  );
                })()}
                <button onClick={() => { if (delArmed === "topic") { deleteTopic(); setDelMenu(false); setDelArmed(null); } else setDelArmed("topic"); }}
                  className={`w-full text-left px-3 py-2.5 rounded-xl text-sm ${delArmed === "topic" ? "bg-red-600 text-white" : "hover:bg-zinc-100"}`}>
                  {delArmed === "topic" ? "Tap again to delete the topic" : `Delete topic "${topicName(pages[pi], pi)}"`}
                  <div className={`text-xs ${delArmed === "topic" ? "text-red-100" : "text-zinc-500"}`}>All its pages. This can&apos;t be undone.</div>
                </button>
                <button onClick={() => { setDelMenu(false); setDelArmed(null); }} className="w-full px-3 py-2 rounded-xl text-sm text-zinc-500 hover:bg-zinc-100">Cancel</button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Btn onClick={() => zoomButton(1 / 1.25)} title="Zoom out (or pinch with two fingers)">−</Btn>
            <Btn onClick={() => zoomButton(0)} title="Reset zoom">{Math.round(zoom * 100)}%</Btn>
            <Btn onClick={() => zoomButton(1.25)} title="Zoom in (or pinch with two fingers)">+</Btn>
          </div>
          <Btn onClick={() => fileRef.current?.click()} title="Upload a photo of your homework">📷 Homework</Btn>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) addHomework(f); e.target.value = ""; }} />
        </div>
        <div className="flex items-center gap-1">
          <Btn onClick={() => setPi((i) => Math.max(0, i - 1))} title="Previous topic">‹</Btn>
          <input
            value={pages[pi]?.title ?? ""}
            placeholder={topicName(undefined, pi)}
            onChange={(e) => { const v = e.target.value; setPages((ps) => ps.map((q, i) => (i === pi ? { ...q, title: v } : q))); }}
            title="Topic name: tap to rename (e.g. Probability)"
            className="h-10 w-36 px-2 rounded-xl border border-zinc-200 bg-white text-sm text-center font-medium outline-none focus:border-zinc-400 select-text"
          />
          <span className="text-xs tabular-nums text-zinc-500 w-9 text-center">{pi + 1}/{pages.length}</span>
          <Btn onClick={() => setPi((i) => Math.min(pages.length - 1, i + 1))} title="Next topic">›</Btn>
          <Btn onClick={() => {
            const H = pageH(pagesRef.current[piRef.current]);
            updatePage((q) => ({ ...q, h: H + PAGE_H }), false);
            setTimeout(() => scrollToPageY(H + 20), 60);
          }} title="Add a blank page at the bottom of this topic">+ Page</Btn>
          <Btn onClick={() => { setPages((ps) => [...ps, newPage()]); setPi(pages.length); }} title="Start a new topic">+ Topic</Btn>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Btn on={panelOpen} onClick={() => setPanelOpen((o) => !o)}>Tutor</Btn>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* page */}
        <div className="flex-1 min-w-0 relative">
        <div ref={wrapRef} id="notebook-scroll" data-scroll className="absolute inset-0 overflow-auto no-scrollbar" style={{ touchAction: "pan-y" }} onScroll={() => { dirtyRef.current = true; syncScroll(); }}>
          <div ref={sheetRef} className="relative mx-auto my-2 rounded-md shadow-[0_6px_30px_rgba(0,0,0,0.12)] bg-[#fffdf7]"
            style={{ width: PAGE_W * scale, height: pageH(pages[pi] ?? newPage()) * scale }}>
          <canvas
            ref={canvasRef}
            style={{ position: "sticky", top: 0, display: "block", width: PAGE_W * scale, height: Math.min(viewH, pageH(pages[pi] ?? newPage()) * scale), touchAction: "none", cursor: tool === "eraser" ? "cell" : tool === "select" ? (moving ? "grabbing" : sel ? "move" : "crosshair") : "crosshair" }}
            className="rounded-md"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onLostPointerCapture={onPointerUp}
            onPointerLeave={(e) => { if (e.pointerType === "mouse") onPointerUp(e); }}
          />
          {sel && !moving && (
            <div className="absolute z-20 flex gap-1 rounded-2xl bg-zinc-900/90 p-1 shadow-xl"
              style={{ left: Math.max(4, Math.min((PAGE_W * scale) - 560, sel.area.x * scale)), top: sel.area.y * scale > 60 ? sel.area.y * scale - 56 : (sel.area.y + sel.area.h) * scale + 8 }}>
              <button disabled={busy} onClick={() => askAboutSel("Solve the question inside the blue box completely, step by step.")} className="h-10 px-3 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50">✨ Solve this</button>
              <button disabled={busy} onClick={() => askAboutSel("Check only the working inside the blue box and mark anything wrong.")} className="h-10 px-3 rounded-xl text-sm text-white hover:bg-white/15 disabled:opacity-50">✓ Check</button>
              <button disabled={busy} onClick={() => askAboutSel("Give me a hint for the next step of the question inside the blue box.")} className="h-10 px-3 rounded-xl text-sm text-white hover:bg-white/15 disabled:opacity-50">💡 Hint</button>
              <span className="w-px bg-white/20 my-1" />
              <button onClick={duplicateSel} className="h-10 px-3 rounded-xl text-sm text-white hover:bg-white/15">⧉ Duplicate</button>
              <button onClick={deleteSel} className="h-10 px-3 rounded-xl text-sm text-white hover:bg-white/15">🗑 Delete</button>
              <button onClick={() => setSel(null)} className="h-10 px-3 rounded-xl text-sm text-white/80 hover:bg-white/15">Done</button>
            </div>
          )}
          {(() => {
            const p = pages[pi];
            const n = p ? Math.ceil(pageH(p) / PAGE_H) : 1;
            if (!p || n < 2) return null;
            const used = (k: number) => {
              const y0 = k * PAGE_H, y1 = y0 + PAGE_H;
              return p.strokes.some((st) => st.points.some((q) => q[1] >= y0 && q[1] < y1)) ||
                p.ai.some((a) => a.y >= y0 && a.y < y1) || (!!p.bgRect && p.bgRect.y < y1 && p.bgRect.y + p.bgRect.h > y0);
            };
            return Array.from({ length: n }, (_, k) => {
              const armed = sheetArmed === k, empty = !used(k);
              return (
                <button key={k}
                  onClick={() => { if (armed) { deleteSheet(k); setSheetArmed(null); } else setSheetArmed(k); }}
                  title={`Delete page ${k + 1}`}
                  className={`absolute z-10 h-9 rounded-full text-sm shadow-md border transition ${armed ? "bg-red-600 text-white border-red-600 px-3" : empty ? "bg-white/95 text-zinc-500 border-zinc-200 px-3" : "bg-white/90 text-zinc-500 border-zinc-200 w-9"}`}
                  style={{ top: k * PAGE_H * scale + 8, right: 8 }}>
                  {armed ? `Delete page ${k + 1}?` : empty ? "🗑 empty page" : "🗑"}
                </button>
              );
            });
          })()}
          </div>
        </div>
          {scrollInfo.can && (
            <>
              <div
                role="scrollbar" aria-controls="notebook-scroll" aria-valuenow={Math.round(scrollInfo.frac * 100)} aria-label="Scroll the notebook"
                onPointerDown={onHandleDown} onPointerMove={onHandleMove} onPointerUp={onHandleUp} onPointerCancel={onHandleUp}
                className="absolute right-3 z-20 rounded-full bg-zinc-900/85 text-white shadow-lg flex items-center justify-center select-none cursor-grab active:scale-110 transition-transform"
                style={{ width: THUMB, height: THUMB, top: 12 + scrollInfo.frac * Math.max(0, viewH - 140 - THUMB - 12), touchAction: "none" }}
                title="Drag to scroll"
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 9l4-4 4 4M8 15l4 4 4-4" /></svg>
              </div>
              <div className="absolute right-3 bottom-4 z-20 flex flex-col gap-2">
                <button onClick={() => scrollBy(-1)} aria-label="Scroll up" className="h-12 w-12 rounded-full bg-white/95 border border-zinc-200 shadow-md text-lg active:scale-95">▲</button>
                <button onClick={() => scrollBy(1)} aria-label="Scroll down" className="h-12 w-12 rounded-full bg-white/95 border border-zinc-200 shadow-md text-lg active:scale-95">▼</button>
              </div>
            </>
          )}
          {(busy || heard) && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-zinc-900/90 text-white text-sm px-4 py-2 rounded-full shadow-lg max-w-[80%] truncate">
              {busy ? "✍️ Coretan is thinking…" : `🎙️ ${heard}`}
            </div>
          )}
        </div>

        {/* tutor panel */}
        {panelOpen && (
          <aside className="w-[340px] max-w-[45vw] shrink-0 bg-white border-l border-zinc-200 flex flex-col">
            <div className="px-3 pt-3 grid grid-cols-2 gap-2">
              <button onClick={() => setGuideOpen(true)} className="h-10 rounded-xl bg-blue-600 text-white text-sm font-medium shadow-sm active:scale-95">❓ How it works</button>
              <button onClick={loadDemo} className="h-10 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 text-sm font-medium active:scale-95">📄 Demo worksheet</button>
            </div>
            <div className="p-3 border-b border-zinc-100 grid grid-cols-2 gap-2">
              <Toggle on={listening} onClick={() => (listening ? stopListening() : startListening())} label={listening ? "🎙️ Listening" : "🎙️ Mic off"} hint="Talk to me any time" />
              <Toggle on={watching} onClick={() => setWatching((w) => !w)} label={watching ? "👀 Watching" : "👀 Not watching"} hint="I'll flag mistakes as you write" />
              <Toggle on={roast} onClick={() => setRoast((r) => !r)} label={roast ? "🔥 Roast ON" : "🔥 Roast off"} hint="Savage mode" />
              <Toggle on={voiceOn} onClick={() => { setVoiceOn((v) => !v); speechSynthesis?.cancel(); }} label={voiceOn ? "🔊 Voice on" : "🔇 Muted"} hint="Read replies aloud" />
              <div className="col-span-2 flex items-center gap-2 text-xs text-zinc-500">
                Language:
                <button onClick={() => setLang("en")} className={`px-2 py-1 rounded-lg ${lang === "en" ? "bg-zinc-900 text-white" : "bg-zinc-100"}`}>English</button>
                <button onClick={() => setLang("ms")} className={`px-2 py-1 rounded-lg ${lang === "ms" ? "bg-zinc-900 text-white" : "bg-zinc-100"}`}>Bahasa Melayu</button>
              </div>
            </div>

            <div data-scroll className="flex-1 overflow-y-auto p-3 space-y-2 select-text">
              {chat.length === 0 && (
                <div className="text-sm text-zinc-500 space-y-2">
                  <p className="font-medium text-zinc-700">Hi! I&apos;m Coretan, your maths agent 👋</p>
                  <p>1. Tap 📄 <b>Demo worksheet</b> (or snap your own with 📷).</p>
                  <p>2. Write your working under it. When you pause, I read the page and decide whether to step in.</p>
                  <p>3. Stuck? Box a question with <b>Select</b> and tap ✨ <b>Solve this</b>, or just ask me out loud.</p>
                  <p>New here? Tap ❓ <b>How it works</b>.</p>
                </div>
              )}
              {chat.map((m, i) => (
                <div key={i} className={`text-sm px-3 py-2 rounded-2xl max-w-[90%] ${m.role === "tutor" ? "bg-blue-50 text-blue-950" : "bg-zinc-100 ml-auto"}`}>
                  {m.text}
                </div>
              ))}
              {busy && <div className="text-sm text-zinc-400 animate-pulse">Coretan is looking at your page…</div>}
              {error && <div className="text-xs text-red-600 bg-red-50 rounded-lg p-2">{error}</div>}
              <div ref={chatEndRef} />
            </div>

            <div className="p-3 border-t border-zinc-100 space-y-2">
              <div className="flex flex-wrap gap-1">
                {[
                  ["Hint", "Give me a hint for the next step."],
                  ["Check my work", "Check my working so far and mark anything wrong."],
                  ["Finish it", "Finish the calculation for me in my notebook, step by step."],
                  ["Graph it", "Draw a graph for the problem I just wrote."],
                ].map(([l, q]) => (
                  <button key={l} disabled={busy} onClick={() => quick(q)} className="text-xs px-2.5 py-1.5 rounded-full bg-zinc-100 hover:bg-zinc-200 disabled:opacity-50">{l}</button>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && sendTyped()}
                  placeholder="Ask anything…"
                  className="flex-1 h-10 px-3 rounded-xl border border-zinc-200 text-sm outline-none focus:border-zinc-400 select-text"
                />
                <button disabled={busy} onClick={sendTyped} className="h-10 px-4 rounded-xl bg-blue-600 text-white text-sm font-medium disabled:opacity-50">Ask</button>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function confirmClear() {
  // window.confirm is fine for a real user; keeps accidental wipes away
  return typeof window !== "undefined" ? window.confirm("Clear this page?") : false;
}

const GUIDE_STEPS: [string, string, string][] = [
  ["📄", "Load a worksheet", "Tap Demo worksheet below (or 📷 Homework for your own). It sits at the top of the page like a printed sheet."],
  ["✏️", "Write like on paper", "Work underneath with Apple Pencil, a finger or a mouse. Pencil only mode rejects your palm, so you can rest your hand."],
  ["👀", "The agent watches", "Each time you pause, Coretan reads the page, works out which question you are on and re-does every step itself."],
  ["🔴", "It decides when to step in", "Definite mistake? It circles the exact line in red and says a one-line hint. Correct answer? A green tick. Otherwise it stays quiet."],
  ["⬚", "Stuck? Select → Solve this", "Drag a box around any question, then tap ✨ Solve this, ✓ Check or 💡 Hint. The working is handwritten right under it."],
  ["📈", "Graph it, ask out loud, BM", "Graph it plots the curve on your page. Turn on the mic and ask normally, in English or Bahasa Melayu."],
];

function Guide({ onClose, onDemo }: { onClose: () => void; onDemo: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-zinc-900/40 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-[640px] max-h-[92dvh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
      <div data-scroll className="flex-1 overflow-y-auto p-6 pb-2 select-text">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-semibold tracking-widest text-blue-600 uppercase">How it works</div>
            <h2 className="text-2xl font-semibold mt-1">Coretan: a maths agent inside your notebook</h2>
            <p className="text-sm text-zinc-500 mt-1">It perceives your handwriting, decides when to help, and acts directly on the page. Powered by ILMU.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="h-9 w-9 shrink-0 rounded-full bg-zinc-100 text-zinc-600 active:scale-95">✕</button>
        </div>
        <ol className="mt-5 space-y-3">
          {GUIDE_STEPS.map(([icon, title, text], i) => (
            <li key={title} className="flex gap-3 items-start">
              <div className="h-9 w-9 shrink-0 rounded-xl bg-blue-50 grid place-items-center text-lg">{icon}</div>
              <div><div className="font-medium text-sm"><span className="text-blue-600 mr-1">{i + 1}.</span>{title}</div><div className="text-sm text-zinc-600">{text}</div></div>
            </li>
          ))}
        </ol>
        <div className="mt-5 rounded-2xl bg-amber-50 border border-amber-200 p-4 text-sm">
          <div className="font-semibold text-amber-900">Try it in 30 seconds</div>
          <div className="text-amber-900/80 mt-1">Load the demo worksheet, then write under it:</div>
          <div className="mt-2 font-mono text-[13px] text-zinc-800 leading-6">(x + 3)(x − 3) = 16<br />x² = 25<br />x = 5 or x = −5</div>
          <div className="text-amber-900/80 mt-2">Stop writing for ~5 seconds. The agent catches the trap in question 4 (a log can&apos;t take a negative) and circles it.</div>
        </div>
        <div className="mt-4 rounded-2xl bg-zinc-50 border border-zinc-200 p-4 text-xs text-zinc-600">
          <span className="font-semibold text-zinc-800">Under the hood: perceive → decide → act.</span> Coretan numbers your handwritten lines and sends a page snapshot to ILMU (ilmu-glm-5.3). The model decides <i>whether</i> to intervene and replies with structured actions: circle line 3, tick line 5, write these steps, plot this curve, say this hint. The app executes them precisely on the page.
        </div>
      </div>
        <div className="flex gap-2 justify-end px-6 py-4 border-t border-zinc-100 bg-white">
          <button onClick={onClose} className="h-11 px-5 rounded-xl bg-zinc-100 text-sm font-medium active:scale-95">Start writing</button>
          <button onClick={onDemo} className="h-11 px-5 rounded-xl bg-blue-600 text-white text-sm font-medium shadow active:scale-95">📄 Load demo worksheet</button>
        </div>
      </div>
    </div>
  );
}

function Toggle({ on, onClick, label, hint }: { on: boolean; onClick: () => void; label: string; hint: string }) {
  return (
    <button onClick={onClick} title={hint}
      className={`text-left px-3 py-2 rounded-xl border text-sm transition ${on ? "bg-blue-600 text-white border-blue-600" : "bg-white text-zinc-600 border-zinc-200 hover:bg-zinc-50"}`}>
      <div className="font-medium leading-tight">{label}</div>
      <div className={`text-[11px] leading-tight ${on ? "text-blue-100" : "text-zinc-400"}`}>{hint}</div>
    </button>
  );
}

function Btn({ on, onClick, children, title }: { on?: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={`h-10 min-w-10 px-3 rounded-xl text-sm font-medium transition border ${on ? "bg-zinc-900 text-white border-zinc-900" : "bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50"}`}
    >
      {children}
    </button>
  );
}
