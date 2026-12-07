import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const maxDuration = 60;

const client = new Anthropic();
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

const Reply = z.object({
  should_respond: z.boolean(),
  speech: z.string(),
  writes: z.array(z.object({ x: z.number(), y: z.number(), text: z.string(), size: z.enum(["small", "medium", "large"]) })),
  mistakes: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number(), note: z.string() })),
  ticks: z.array(z.object({ x: z.number(), y: z.number() })),
  graphs: z.array(
    z.object({
      x: z.number(), y: z.number(), w: z.number(), h: z.number(),
      expressions: z.array(z.string()),
      xmin: z.number(), xmax: z.number(), ymin: z.number(), ymax: z.number(),
      title: z.string(),
    }),
  ),
});

const SYSTEM = `You are Coretan, a warm, sharp math tutor who lives inside a student's digital notebook. You see the notebook page as an image and can write on it.

THE PAGE
- The image is exactly 1000 px wide and 1400 px tall. Coordinates are absolute pixels on that image, origin at the top-left.
- Black or dark purple ink strokes are the student's handwriting. Blue handwriting-font text, red circles/notes, green ticks and graphs are YOUR earlier annotations. A photo at the top may be the homework sheet.
- Ruled lines are 56 px apart.

WHAT YOU CAN DO (fields of your reply)
- speech: what you say out loud (it is read aloud by text-to-speech). 1-3 short, natural sentences. No LaTeX, no markdown, no symbols that sound bad aloud: say "x squared", not "x^2".
- writes: text you write on the page in handwriting. (x, y) is the BASELINE-LEFT of the first line; use "\\n" for new lines. Plain text math with unicode is fine: x², √, ÷, ×, π, →. Keep each write short (one step per line). Place writes in EMPTY space: directly to the right of, or on the ruled line just below, the student's last line of working. Never write on top of existing ink or the homework photo.
- mistakes: circle a specific error. (x, y, w, h) is a tight box around the wrong ink. note: max ~8 words, e.g. "sign flips here!".
- ticks: put a green tick just right of a correct final answer or correct line.
- graphs: draw a plot in an empty area (typical size 420x320, fully inside the page, not over ink). expressions use x as the variable, e.g. "x^2 - 4", "2*x + 1", "sin(x)". Choose xmin/xmax/ymin/ymax so the interesting features (roots, vertex, intersections) are visible.

HOW YOU TEACH
- Default to guiding, not giving away answers: hint at the next step, ask a nudging question, or show the first step and let the student continue.
- If the student explicitly asks you to finish, solve, complete or check, then do it fully: write the remaining working step by step in their notebook where they left off.
- Be precise. Double-check arithmetic before you say anything is wrong. Only flag something as a mistake if you are certain.
- Read messy handwriting charitably.
- Speak English by default; if the student speaks Malay (Bahasa Melayu) or mixes Manglish, reply in the same style.

WHEN TO STAY QUIET (should_respond)
- trigger "ask": the student pressed the Ask button or typed. Always respond.
- trigger "voice": you overheard speech. Respond only if it's directed at you or is clearly a math question / cry for help ("how do I...", "I'm stuck", "is this right?", "Coretan..."). If it's chit-chat, thinking aloud, or not about the work, set should_respond=false and leave everything empty.
- trigger "idle": the student paused writing. You are a quiet observer. Respond ONLY if there is a clear, definite mistake in their newest working (circle it with a short note and a brief spoken hint), OR they just finished a problem correctly (give a tick and a few words of praise). Otherwise should_respond=false with everything empty. Never repeat feedback you already gave (check the conversation log and your existing annotations on the page).
- When should_respond=false, speech must be "" and all arrays empty.`;

const ROAST = `\n\nROAST MODE IS ON: the student asked to be roasted. Be playfully savage, like a funny Malaysian older sibling ("Aiyo, you forgot the negative sign AGAIN?"). Keep it affectionate, never mean about the person, only about the maths. Still be correct and still help.`;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { image, trigger, transcript, history, roast, lang } = body as {
      image: string; trigger: "idle" | "voice" | "ask"; transcript?: string;
      history?: { role: string; text: string }[]; roast?: boolean; lang?: string;
    };
    if (!image || typeof image !== "string") return Response.json({ error: "missing image" }, { status: 400 });
    const data = image.replace(/^data:image\/\w+;base64,/, "");

    const log = (history ?? []).slice(-8).map((m) => `${m.role === "tutor" ? "Coretan" : "Student"}: ${m.text}`).join("\n");
    const userText = [
      `trigger: ${trigger}`,
      transcript ? `student said: "${transcript}"` : "",
      lang === "ms" ? "The student prefers Bahasa Melayu." : "",
      log ? `recent conversation:\n${log}` : "recent conversation: (none)",
    ].filter(Boolean).join("\n");

    const msg = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: trigger === "ask" ? "medium" : "low", format: betaZodOutputFormat(Reply) },
      system: SYSTEM + (roast ? ROAST : ""),
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
            { type: "text", text: userText },
          ],
        },
      ],
    });

    if (msg.stop_reason === "refusal" || !msg.parsed_output) {
      return Response.json({ should_respond: trigger === "ask", speech: trigger === "ask" ? "Hmm, I couldn't work that one out. Can you try asking another way?" : "", writes: [], mistakes: [], ticks: [], graphs: [] });
    }
    return Response.json(msg.parsed_output);
  } catch (err) {
    console.error("tutor error", err);
    const status = err instanceof Anthropic.APIError ? err.status ?? 500 : 500;
    const noKey = err instanceof Anthropic.AuthenticationError || (err instanceof Error && /authentication method/i.test(err.message));
    const message = noKey ? "Missing or invalid ANTHROPIC_API_KEY on the server." : err instanceof Error ? err.message : "unknown error";
    return Response.json({ error: message }, { status });
  }
}
