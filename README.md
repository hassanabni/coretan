# ✏️ Coretan: a proactive maths agent that lives inside your notebook

> *Coretan* (Malay): scribbles, rough working. The messy page where the real maths happens.

**Live app:** https://coretan-nine.vercel.app (no login: tap **📄 Demo worksheet** and **❓ How it works** in the side panel)
**Demo video (2 min):** https://drive.google.com/file/d/17-0gH7rTO0AHlTwCMbPJTYQ5Z6L0-42W/view
**Built for:** my sister, who revises maths at home with nobody around to ask when she gets stuck.
**Powered by:** [ILMU](https://ilmu.ai), Malaysia's own LLM (`ilmu-glm-5.3`).

> *"It's really useful. Before, I had to go to ChatGPT, take screenshots, and then ask for help or the correct answer. Now I can do it more easily, and even store this permanently in notes."*
> (my sister, after using Coretan for her maths homework)

---

## The problem

When my sister gets stuck on a maths question, the "AI help" loop looks like this:

1. Take a photo of the homework
2. Send it to her laptop
3. Open a chatbot, upload it, type out the question
4. Read a wall of text that gives away the whole answer
5. Copy it back into her book without really understanding it

It's slow, it breaks her focus, and it teaches her to copy instead of think.

## The idea

**Put an agent inside the notebook.** Not a chatbot you have to feed screenshots, but an agent that works *with* her on the page:

- **Perceives:** it reads her live handwriting (numbered into lines), the worksheet and what she says out loud.
- **Decides:** on every pause it decides on its own *whether* to intervene: a definite mistake, a finished answer, or stay silent.
- **Acts:** it acts directly on the page through a small set of actions: circle a line, tick a line, write working, plot a graph, speak a hint.
- **Grounded and safe:** the model chooses *which line* and *what to do*; deterministic app code decides *where*, plots graphs exactly and validates every reply.

She writes the way she always does. Coretan only speaks up when it matters:

| She does this | Coretan does this |
|---|---|
| Writes her working and pauses | Looks at the page. If there's a **definite mistake**, it **circles it in red** with a short note and says a one-line hint out loud. If the working is correct, it adds a **green tick**. Otherwise it stays silent. |
| Says *"how do I start question 2?"* | The always-on mic hears a question, so it answers with a hint, spoken and written on the page. Normal chatter is ignored. |
| Taps **Check my work** | Re-does every step itself and marks exactly which line went wrong. |
| Taps **Finish it** | Writes the remaining working **in handwriting**, right under hers, one step per line. |
| Taps **Graph it** | Draws the graph on the page: curves, roots, turning points, intersections. |
| Turns on **Roast mode 🔥** | Same help, delivered like a savage Malaysian older sibling. *"Aiyo, the negative sign AGAIN?"* |
| Switches to **BM** | Speaks and writes in Bahasa Melayu. |

The default is **guide, don't give away.** It only writes full solutions when she explicitly asks.

## Features

- **Real notebook feel.** Pressure-sensitive ink (Apple Pencil on iPad) with palm rejection ("Pencil only", like GoodNotes), ruled paper, pens, eraser, undo. Everything is saved locally on her device.
- **Topics that scroll.** One notebook per topic ("Probability", "Differentiation"…). Scroll down like a real exercise book; a new page is added automatically as she writes, and the tutor's answers always go *below* the work, never on top of it.
- **Select, move, duplicate.** Drag a box over any writing (like a Mac screenshot) to move it, copy a question to practise it again, or delete it. Tap **Solve this / Check / Hint** to get help on just that box: the answer is written right under it.
- **Homework on the page.** Upload or paste a photo of the worksheet and work underneath it.
- **Background listening** with Web Speech (English / Malay). The AI is only called when what she says sounds like a question or a request.
- **Spoken replies** via text-to-speech, plus a chat log in the side panel.
- **Handwritten replies, red circles, ticks and graphs**, all animated as if someone is writing them.

## How it works

```
┌──────────────────────── Browser (Next.js, client) ─────────────────────────┐
│  canvas notebook (perfect-freehand strokes on a 1000×1400 logical page)    │
│  Web Speech API: speech-to-text (always-on mic) + text-to-speech           │
│                                                                            │
│  trigger: she pauses writing │ asks out loud │ taps a button               │
│        │                                                                   │
│        ▼                                                                   │
│  1. group her strokes into handwriting lines, number them 1..N             │
│  2. render a snapshot of the page with the line numbers in the margin      │
└────────┬───────────────────────────────────────────────────────────────────┘
         │ JPEG + trigger + transcript + recent chat
         ▼
┌──────────── /api/tutor (Next.js route) ────────────┐      ┌───────────────┐
│ system prompt: tutor rules, when to stay quiet,    │ ───► │ ILMU          │
│ JSON-only reply format                             │ ◄─── │ ilmu-glm-5.3  │
│ validates the reply with zod                       │      │ (vision)      │
└────────┬───────────────────────────────────────────┘      └───────────────┘
         │ { should_respond, speech, writes[], mistakes[{line,note}],
         │   ticks[{line}], graphs[{expressions, ranges}] }
         ▼
  the app does the layout: circles go around "line 2", ticks after "line 5",
  handwriting starts on the next free ruled line, graphs are plotted locally
  with a safe expression parser (no eval)
```

### Design decisions

- **The AI says *which line*; the app decides *where*.** Vision models are good at reading maths but bad at pixel coordinates. So Coretan numbers the handwriting lines itself and the model only answers "line 3 has the mistake". Placement is then always exact.
- **Graphs are computed, not drawn by the model.** The model returns expressions like `x^3 - 6x^2 + 9x + 1` plus a viewing window. The app plots them precisely with its own parser (`lib/expr.ts`).
- **Quiet by default.** A tutor that talks every 5 seconds is annoying, and it's expensive too. The watcher only fires after a 5-second pause, at most once every 12 seconds, and only if she has written something new. The model is told to return `should_respond: false` unless there's a definite mistake or a finished answer.
- **Cheap on credits.** One JPEG snapshot of only the part of the page she is working on, short JSON replies, voice calls gated by keywords ("macam mana", "how", "check", "tolong", …), and only the last 6 chat messages are sent.
- **Never trust the student's arithmetic.** The prompt makes the model re-do every step itself before marking, and its spoken words must agree with what it circled.

## Tech stack

| Layer | Choice |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4 |
| Ink | HTML canvas + [perfect-freehand](https://github.com/steveruizok/perfect-freehand), Pointer Events (pressure, palm rejection) |
| Voice | Web Speech API (SpeechRecognition + speechSynthesis), `en-US` / `ms-MY` |
| AI | ILMU `ilmu-glm-5.3` via its Anthropic-compatible endpoint, called with `@anthropic-ai/sdk` |
| Validation | zod |
| Hosting | Vercel |

## Project structure

```
app/
  page.tsx              entry: renders the notebook (client-only)
  api/tutor/route.ts    the tutor: prompt, ILMU call, JSON validation
components/
  ClientNotebook.tsx    loads the notebook in the browser only
  Notebook.tsx          canvas, pens, pages, watcher, mic, chat panel
lib/
  layout.ts             groups strokes into numbered lines, finds free space
  render.ts             paper, ink, animated handwriting, circles, ticks, graphs
  expr.ts               safe maths expression parser for graphs
  parse.ts              pulls the JSON out of a reply (and rescues a cut-off one)
  types.ts              shared types
```

## Try it as a judge (30 seconds)

1. Open https://coretan-nine.vercel.app. The **How it works** guide opens on the first visit.
2. Tap **📄 Load demo worksheet**.
3. Under it, write `(x + 3)(x − 3) = 16`, then `x² = 25`, then `x = 5 or x = −5`. Stop writing for ~5 seconds: the agent circles x = −5 (log of a negative).
4. Tap **Select**, drag a box around a question, tap **✨ Solve this**. Then try **Graph it** and **Bahasa Melayu**.

## Run it locally

```bash
git clone https://github.com/hassanabni/coretan.git
cd coretan
npm install
cat > .env.local <<'EOF'
ILMU_API_KEY=your-ilmu-console-key
ILMU_BASE_URL=https://api.ilmu.ai/anthropic
ILMU_MODEL=ilmu-glm-5.3
EOF
npm run dev        # http://localhost:3000
```

Optional: `ILMU_ASK_MODEL` uses a different ILMU model for direct questions only (the background watcher stays on `ILMU_MODEL`).

## Best on

- **iPad + Apple Pencil in Safari.** Add it to the Home Screen for a full-screen notebook.
- Chrome on a laptop works too (mouse/trackpad). The mic needs Chrome or Safari and microphone permission.

## Privacy

Pages are stored only in the browser (localStorage). A snapshot of the current page is sent to the tutor **only** when it's triggered. Coretan never uploads audio itself: speech is transcribed by the browser's built-in speech service, and only the text of a question is sent to the tutor.

## Tested by the person it's for

My sister used Coretan on her real maths homework on an iPad with Apple Pencil. Everything she ran into was fixed during the build:

- her palm drew on the page and scrolled it → **Pencil-only mode with palm rejection**
- toolbar buttons ignored Pencil taps while her hand rested on the screen → **buttons react on pointer-up**
- answers overlapped the worksheet → **answers always go below the work, and the page grows**
- the tutor accepted x = −5 in a log equation → **it now checks each question's hidden conditions**
- Malay voice questions were missed → **Malay trigger words and an `ms-MY` voice**
- fingers wouldn't draw in Finger mode → **fixed fingertip detection**

## Limitations and what's next

- Replies take 5–25 s (the model reasons before answering). Next step: stream the speech first and the handwriting after.
- Very messy handwriting can be misread. Coretan is told to read charitably and only flag mistakes it is sure about.
- Next: SPM topic tracking ("you keep dropping negative signs in differentiation"), a parent/teacher summary, and offline handwriting recognition to cut API calls further.

---

Built in a day for **ILMUcode: Jom Bina 2026** 🇲🇾
