import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { extractJson, salvage } from "@/lib/parse";

export const maxDuration = 60;

// ILMU (YTL AI Labs) exposes an Anthropic-compatible endpoint, so the same SDK works.
// To run on Claude instead, set ANTHROPIC_API_KEY and leave ILMU_* unset.
const client = new Anthropic({
  apiKey: process.env.ILMU_API_KEY || process.env.ANTHROPIC_API_KEY,
  baseURL: process.env.ILMU_API_KEY ? process.env.ILMU_BASE_URL || "https://api.ilmu.ai/anthropic" : undefined,
});
const MODEL = process.env.ILMU_MODEL || (process.env.ILMU_API_KEY ? "ilmu-mini-v3.3" : "claude-opus-5-5");
// optional stronger model for direct questions only (the background watcher stays on the cheap one)
const ASK_MODEL = process.env.ILMU_ASK_MODEL || MODEL;

const num = z.coerce.number().int();
const Reply = z.object({
  should_respond: z.coerce.boolean().catch(false),
  speech: z.string().catch(""),
  writes: z.array(z.string()).catch([]),
  mistakes: z.array(z.object({ line: num, note: z.string().catch("") })).catch([]),
  ticks: z.array(z.object({ line: num })).catch([]),
  graphs: z.array(z.object({
    expressions: z.array(z.string()),
    xmin: z.coerce.number(), xmax: z.coerce.number(), ymin: z.coerce.number(), ymax: z.coerce.number(),
    title: z.string().catch(""),
  })).catch([]),
});
type ReplyT = z.infer<typeof Reply>;
const EMPTY: ReplyT = { should_respond: false, speech: "", writes: [], mistakes: [], ticks: [], graphs: [] };

const SYSTEM = `You are Coretan, a warm, sharp maths tutor who lives inside a student's digital notebook. You see the notebook page as an image.

THE PAGE
- Black or purple ink is the student's handwriting. Small grey numbers in the left margin (1, 2, 3...) label the student's handwritten lines, top to bottom.
- Blue handwriting-style text, red circles, green ticks and graphs are YOUR earlier annotations.
- A photo at the top may be the homework sheet with the questions. If a separate HOMEWORK SHEET image is attached, it is the worksheet the student is answering on this page.
- Handwritten x often looks like n, κ or a curly x: in maths it is almost always x. "^2" means squared.
- The page can hold several different problems, separated by gaps. They are SEPARATE questions: never carry numbers or answers from one problem into another.

REPLY FORMAT
Reply with ONLY one JSON object, no markdown, no code fences, no other text:
{"should_respond": true, "speech": "...", "writes": ["..."], "mistakes": [{"line": 2, "note": "..."}], "ticks": [{"line": 3}], "graphs": [{"expressions": ["x^2 - 4"], "xmin": -5, "xmax": 5, "ymin": -6, "ymax": 10, "title": "..."}]}

- speech: what you say out loud (read by text-to-speech). 1-2 short natural sentences. No LaTeX, no symbols that sound bad aloud: say "x squared", not "x^2".
- writes: lines you write in the notebook in handwriting, directly under the student's work. One short step per string. Use plain text maths with unicode: x², √, ÷, ×, π, →, ≠.
- mistakes: a line number (from the margin labels) containing a definite error, with a note of max 6 words, e.g. "11 − 3 = 8, not 14".
- ticks: line numbers of correct final answers.
- graphs: only when a graph genuinely helps or is asked for. expressions use x as the variable, like "2*x + 1" or "sin(x)". Pick ranges that show the roots, vertex or intersections.
- Use empty arrays for anything you don't need.

HOW YOU TEACH
- If a thick BLUE BOX is drawn on the page, the student selected that part on purpose: work ONLY on what is inside it (this overrides "most recently written line"). Your writes are placed directly under the box.
- First work out WHICH problem the student is on: it is the one containing the "most recently written line" given below. "This problem", Graph it, Hint and Check (without a blue box) ALWAYS mean that problem, even if the recent conversation was about a different question. Match it to a question on the homework sheet if there is one (by its numbers and form), and say which question when that helps ("For question 4...").
- Apply that question's hidden conditions when checking answers: log and square-root arguments must be valid (log of zero or a negative is undefined, so REJECT roots that make any log argument ≤ 0), denominators ≠ 0, lengths and counts positive, angles in the asked range. An answer that solves the algebra but breaks the original question's conditions is a mistake: mark it.
- If there is a homework sheet but no handwriting yet, the student just hasn't started: never call the page blank. Help with the question they ask about (or question 1).
- When you write working for more than one question, start each question's first line with its label, like "Q2:".
- If you cannot tell which question they are doing (no homework visible and no question written) and they ask for help, say so briefly and ask which question, instead of guessing.
- Default to guiding, not giving answers away: give a hint for the next step, or a nudging question.
- If the student asks you to finish, solve, complete or check, do it fully: put the remaining working in "writes", one step per string.
- Before replying, silently re-do every arithmetic step on the page yourself and compare. Never copy the student's numbers into your working without checking them.
- Only flag a mistake if you are certain. If you can't read a digit clearly, don't base a mistake on it. If you mark a mistake, your speech must talk about that mistake (never say "all correct" when you mark something). Never tick a line you also mark as a mistake.
- "Finish it" / "solve" means: finish the CURRENT problem from where the student stopped, using the original question's equations from the homework. Don't restart other problems.
- Read messy handwriting charitably.
- Reply in English by default. If the student speaks Malay or Manglish, reply in the same style.

WHEN TO STAY QUIET (should_respond)
- trigger "ask": the student asked you directly. Always respond.
- trigger "voice": you overheard speech. Respond only if it is a maths question or a request for help. Otherwise should_respond=false.
- trigger "idle": the student paused writing. Respond ONLY if there is a definite mistake in their newest line(s) (mark it and give a short spoken hint, writes MUST be empty: let them fix it themselves), or they just finished a problem correctly (tick + a few words of praise). Otherwise should_respond=false. Never repeat feedback you already gave.
- When should_respond is false, everything else is empty.`;

const ROAST = `\n\nROAST MODE IS ON: the student asked to be roasted. Be playfully savage, like a funny Malaysian older sibling ("Aiyo, you forgot the negative sign AGAIN?"). Tease the maths, never the person. Still be correct and still help.`;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { image, homework, focus, trigger, transcript, history, roast, lang, lineCount, latestLine } = body as {
      image: string; homework?: string; focus?: boolean; trigger: "idle" | "voice" | "ask"; transcript?: string;
      history?: { role: string; text: string }[]; roast?: boolean; lang?: string; lineCount?: number; latestLine?: number;
    };
    if (!image || typeof image !== "string") return Response.json({ error: "missing image" }, { status: 400 });
    const data = image.replace(/^data:image\/\w+;base64,/, "");

    const log = (history ?? []).slice(-6).map((m) => `${m.role === "tutor" ? "Coretan" : "Student"}: ${m.text}`).join("\n");
    const userText = [
      `trigger: ${trigger}`,
      `the student has ${lineCount ?? 0} handwritten line(s) on this page`,
      latestLine ? `most recently written line: ${latestLine}` : "",
      focus ? "The student selected part of the page: it is inside the thick blue box. Work only on that." : "",
      transcript ? `student said: "${transcript}"` : "",
      lang === "ms" ? "The student prefers Bahasa Melayu: speak and write in Malay. The student may speak Malay or Manglish; understand it." : "",
      log ? `recent conversation:\n${log}` : "",
      "Reply with the JSON object only.",
    ].filter(Boolean).join("\n");

    const msg = await client.messages.create({
      model: trigger === "ask" ? ASK_MODEL : MODEL,
      max_tokens: trigger === "ask" ? 3500 : 900, // "solve all 5" needs room; a cut-off reply can't be parsed
      system: SYSTEM + (roast ? ROAST : ""),
      messages: [{
        role: "user",
        content: [
          ...(homework ? [
            { type: "text" as const, text: "HOMEWORK SHEET (the questions the student is answering):" },
            { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: homework.replace(/^data:image\/\w+;base64,/, "") } },
            { type: "text" as const, text: "THE NOTEBOOK PAGE:" },
          ] : []),
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
          { type: "text", text: userText },
        ],
      }],
    });

    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const parsed = Reply.safeParse(extractJson(text));
    let out: ReplyT;
    if (parsed.success) out = parsed.data;
    else {
      const rescued = salvage(text) as ReplyT | null;
      if (rescued) out = rescued;
      else if (trigger === "ask" && text.trim() && !text.trim().startsWith("{")) out = { ...EMPTY, should_respond: true, speech: text.trim().slice(0, 400) };
      else out = trigger === "ask" ? { ...EMPTY, should_respond: true, speech: "Sorry, I got muddled there. Can you ask me again?" } : EMPTY;
    }
    if (trigger === "ask") out.should_respond = true;
    const wrong = new Set(out.mistakes.map((m) => m.line));
    out.ticks = out.ticks.filter((t) => !wrong.has(t.line)); // never tick and circle the same line
    if (!out.should_respond) out = EMPTY;
    return Response.json({ ...out, usage: msg.usage });
  } catch (err) {
    console.error("tutor error", err);
    const status = err instanceof Anthropic.APIError ? err.status ?? 500 : 500;
    const noKey = err instanceof Anthropic.AuthenticationError || (err instanceof Error && /authentication method/i.test(err.message));
    const message = noKey ? "Missing or invalid API key on the server (ILMU_API_KEY)." : err instanceof Error ? err.message : "unknown error";
    return Response.json({ error: message }, { status });
  }
}
