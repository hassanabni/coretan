"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AI_INK, drawAI, drawPaper, drawStroke, isAnimating } from "@/lib/render";
import { contentBottom, inkLines, latestLine, leftEdge, nextBaseline } from "@/lib/layout";
import { AIItem, ChatMsg, Page, PAGE_H, PAGE_W, Point, Stroke, Trigger, TutorReply } from "@/lib/types";

const uid = () => Math.random().toString(36).slice(2, 10);
const newPage = (): Page => ({ id: uid(), bg: null, bgRect: null, strokes: [], ai: [] });
const STORE_KEY = "coretan.v1";
const IDLE_MS = 5000; // pause before the watcher looks
const MIN_GAP_MS = 12000; // never check more often than this (saves API credits)
const MIN_NEW_STROKES = 3; // only look again after real new writing
// speech that is clearly meant for the tutor (EN + BM + Manglish)
const DIRECT_RE = /\b(coretan|tutor|help|stuck|check|hint|solve|finish|graph|explain|tolong|bantu|semak|periksa|selesaikan|siapkan|habiskan|graf|lukis|petunjuk|cikgu|jawapan|ajar)\b/i;
const QUESTION_RE = /\b(how|what|why|which|where|when|is this|is it|can you|could you|should i|do i|don'?t (understand|get)|confused|macam ?mana|camne|camana|bagaimana|apa|apakah|kenapa|mengapa|betul (tak|ke|kah)|salah (tak|ke)|tak (faham|paham|tahu|reti)|tidak faham|boleh|nak buat|soalan|berapa|cara)\b/i;

const PEN_COLORS = ["#1b1b1f", "#6a2c91"];

/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/refs, react-hooks/set-state-in-effect */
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
  const [tool, setTool] = useState<"pen" | "eraser">("pen");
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
  const [scale, setScale] = useState(0.6);
  const [panelOpen, setPanelOpen] = useState(true);
  const [loaded, setLoaded] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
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
  const undoRef = useRef<Map<string, { strokes: Stroke[]; ai: AIItem[] }[]>>(new Map());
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
  }, []);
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
      setScale(Math.max(0.2, Math.min((r.width - 16) / PAGE_W, (r.height - 16) / PAGE_H)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => { dirtyRef.current = true; }, [pages, pi, scale]);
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
      if (cv.width !== Math.round(PAGE_W * s)) { cv.width = Math.round(PAGE_W * s); cv.height = Math.round(PAGE_H * s); }
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      drawPaper(ctx, p, getBg(p));
      for (const st of p.strokes) drawStroke(ctx, st);
      if (drawingRef.current) drawStroke(ctx, drawingRef.current);
      drawAI(ctx, p.ai, now, handFont.current);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [getBg]);

  /* ---------- page mutation helpers ---------- */
  const pushUndo = (p: Page) => {
    const st = undoRef.current.get(p.id) ?? [];
    st.push({ strokes: p.strokes, ai: p.ai });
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
    setPages((ps) => ps.map((q, i) => (i === piRef.current ? { ...q, strokes: prev.strokes, ai: prev.ai } : q)));
    versionRef.current++;
  };

  /* ---------- pointer input ---------- */
  const toPage = (e: React.PointerEvent): Point => {
    const r = canvasRef.current!.getBoundingClientRect();
    const pressure = e.pointerType === "pen" ? (e.pressure || 0.5) : 0.5;
    return [((e.clientX - r.left) / r.width) * PAGE_W, ((e.clientY - r.top) / r.height) * PAGE_H, pressure];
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
    e.pointerType === "touch" && (penOnlyRef.current || !e.isPrimary || Math.max(e.width || 0, e.height || 0) > 40);

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    if (e.pointerType === "pen") {
      if (!penOnlyRef.current) setPenMode(true);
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
    drawingRef.current = { id: uid(), points: [pt], color, size: 5 };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (e.pointerId !== activePtrRef.current) return; // palms, hovering pencil, other fingers
    e.preventDefault();
    if (!(e.buttons & 1) && e.pointerType === "mouse") return;
    if (tool === "eraser") { if (e.buttons) eraseAt(toPage(e)); return; }
    const s = drawingRef.current;
    if (!s) return;
    const co = (e.nativeEvent as PointerEvent).getCoalescedEvents?.();
    const evs = co && co.length ? co : [e.nativeEvent as PointerEvent];
    const r = canvasRef.current!.getBoundingClientRect();
    for (const ev of evs) {
      s.points.push([((ev.clientX - r.left) / r.width) * PAGE_W, ((ev.clientY - r.top) / r.height) * PAGE_H, ev.pointerType === "pen" ? ev.pressure || 0.5 : 0.5]);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (e.pointerId !== activePtrRef.current) return; // a palm lifting must not end the pen stroke
    activePtrRef.current = null;
    const s = drawingRef.current;
    drawingRef.current = null;
    if (!s) return;
    if (s.points.length === 1) s.points.push([s.points[0][0] + 0.5, s.points[0][1] + 0.5, s.points[0][2]]);
    updatePage((p) => ({ ...p, strokes: [...p.strokes, s] }));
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
  const snapshot = (p: Page): string => {
    const k = 1; // full 1000x1400: small handwritten digits need the resolution
    const c = document.createElement("canvas");
    c.width = PAGE_W * k; c.height = PAGE_H * k;
    const ctx = c.getContext("2d")!;
    ctx.scale(k, k);
    drawPaper(ctx, p, getBg(p));
    for (const st of p.strokes) drawStroke(ctx, st);
    drawAI(ctx, p.ai, Number.MAX_SAFE_INTEGER, handFont.current);
    // label each handwritten line in the margin so the tutor can say "line 2"
    ctx.fillStyle = "#8a93a3";
    ctx.font = "bold 26px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const l of inkLines(p.strokes)) ctx.fillText(String(l.n), 34, l.y + l.h / 2);
    return c.toDataURL("image/jpeg", 0.85);
  };

  const applyReply = (r: TutorReply) => {
    const p = pagesRef.current[piRef.current];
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
    // tutor writing goes on the ruled lines right under everything already on the page
    const SIZE = 40;
    let x = leftEdge(lines);
    let y = nextBaseline(contentBottom({ ...p, ai: [...p.ai, ...items] }, lines));
    const writeLines = r.writes.flatMap((w) => w.split("\n")).map((w) => w.trim()).filter(Boolean);
    if (y + (writeLines.length - 1) * 56 > PAGE_H - 30) {
      // page is full underneath: use the right-hand column next to the latest work
      x = 560;
      y = nextBaseline(Math.max(120, (lines[lines.length - 1]?.y ?? 200) - 60));
    }
    for (const text of writeLines) {
      items.push({ kind: "write", id: uid(), x, y: Math.min(y, PAGE_H - 20), text, size: SIZE, color: AI_INK, born: t });
      t += text.length * 38 + 150;
      y += 56;
    }
    for (const g of r.graphs) {
      const w = 440, h = 320;
      let gx = leftEdge(lines), gy = y - 30;
      if (gy + h > PAGE_H - 20) { gx = PAGE_W - w - 20; gy = Math.max(20, PAGE_H - h - 20); }
      items.push({ kind: "graph", id: uid(), x: gx, y: gy, w, h, expressions: g.expressions, xmin: g.xmin, xmax: g.xmax, ymin: g.ymin, ymax: g.ymax, title: g.title, born: t });
      t += 1300;
      y = gy + h + 60;
    }
    if (items.length) updatePage((q) => ({ ...q, ai: [...q.ai, ...items] }));
  };

  const callTutor = useCallback(async (trigger: Trigger, transcript?: string) => {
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
    if (!p.bg) {
      const ps = pagesRef.current, i0 = piRef.current;
      for (let i = i0 - 1; i >= 0 && !homework; i--) if (ps[i].bg) homework = ps[i].bg!;
      for (let i = i0 + 1; i < ps.length && !homework; i++) if (ps[i].bg) homework = ps[i].bg!;
    }
    const lines = inkLines(p.strokes);
    try {
      const res = await fetch("/api/tutor", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image: snapshot(p),
          trigger,
          transcript,
          history: chatRef.current.slice(-8).map(({ role, text }) => ({ role, text })),
          roast: settingsRef.current.roast,
          lang: settingsRef.current.lang,
          lineCount: lines.length,
          latestLine: latestLine(p.strokes, lines),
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
        applyReply(r);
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
          setPages((ps) => [...ps, { ...newPage(), bg: url, bgRect }]);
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

  /* ---------- UI ---------- */

  return (
    <div className="h-dvh w-full flex flex-col bg-[#eef0f3] text-zinc-900 select-none">
      {/* top bar */}
      <header className="flex items-center gap-2 px-3 py-2 bg-white/80 backdrop-blur border-b border-zinc-200 flex-wrap">
        <div className="flex items-center gap-2 mr-2">
          <span className="text-2xl" style={{ fontFamily: "var(--font-hand)" }}>Coretan</span>
          <span className="hidden md:inline text-xs text-zinc-500">your AI maths buddy, inside your notebook</span>
        </div>
        <div className="flex items-center gap-1">
          {PEN_COLORS.map((c) => (
            <button key={c} title="Pen" onClick={() => { setTool("pen"); setColor(c); }}
              className={`h-8 w-8 rounded-full border-2 ${tool === "pen" && color === c ? "border-blue-500 scale-110" : "border-white"} shadow`} style={{ background: c }} />
          ))}
          <Btn on={tool === "eraser"} onClick={() => setTool("eraser")} title="Eraser (E)">Eraser</Btn>
          <Btn on={penOnly} onClick={() => setPenMode(!penOnly)} title="Pencil only: your hand can rest on the screen. Turns on automatically when you use an Apple Pencil.">{penOnly ? "✍️ Pencil only" : "👆 Finger draws"}</Btn>
          <Btn onClick={undo} title="Undo (Ctrl+Z)">Undo</Btn>
          <Btn onClick={() => { if (confirmClear()) { updatePage((p) => ({ ...p, strokes: [], ai: [] })); versionRef.current++; checkedVersionRef.current = versionRef.current; } }}>Clear</Btn>
        </div>
        <div className="flex items-center gap-1">
          <Btn onClick={() => fileRef.current?.click()} title="Upload a photo of your homework">📷 Homework</Btn>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) addHomework(f); e.target.value = ""; }} />
        </div>
        <div className="flex items-center gap-1">
          <Btn onClick={() => setPi((i) => Math.max(0, i - 1))}>‹</Btn>
          <span className="text-sm tabular-nums w-14 text-center">{pi + 1} / {pages.length}</span>
          <Btn onClick={() => setPi((i) => Math.min(pages.length - 1, i + 1))}>›</Btn>
          <Btn onClick={() => { setPages((ps) => [...ps, newPage()]); setPi(pages.length); }} title="New page">+ Page</Btn>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Btn on={panelOpen} onClick={() => setPanelOpen((o) => !o)}>Tutor</Btn>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* page */}
        <div ref={wrapRef} className="flex-1 min-w-0 flex items-center justify-center p-2 relative" style={{ touchAction: "none" }}>
          <canvas
            ref={canvasRef}
            style={{ width: PAGE_W * scale, height: PAGE_H * scale, touchAction: "none", cursor: tool === "eraser" ? "cell" : "crosshair" }}
            className="rounded-md shadow-[0_6px_30px_rgba(0,0,0,0.12)] bg-white"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onLostPointerCapture={onPointerUp}
            onPointerLeave={(e) => { if (e.pointerType === "mouse") onPointerUp(e); }}
          />
          {(busy || heard) && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-zinc-900/90 text-white text-sm px-4 py-2 rounded-full shadow-lg max-w-[80%] truncate">
              {busy ? "✍️ Coretan is thinking…" : `🎙️ ${heard}`}
            </div>
          )}
        </div>

        {/* tutor panel */}
        {panelOpen && (
          <aside className="w-[340px] max-w-[45vw] shrink-0 bg-white border-l border-zinc-200 flex flex-col">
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
                  <p className="font-medium text-zinc-700">Hi! I&apos;m Coretan 👋</p>
                  <p>1. Snap your homework with 📷, or just start writing.</p>
                  <p>2. Turn on the mic and talk to me normally, like &quot;how do I start question 1?&quot;</p>
                  <p>3. Keep working. I&apos;ll stay quiet unless you make a mistake or ask for help.</p>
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
                  ["Graph it", "Draw a graph for this problem."],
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
