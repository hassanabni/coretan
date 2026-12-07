# Coretan: an AI maths tutor that lives inside your notebook

**Built for:** my sister, who studies maths at home and used to get stuck with nobody around to ask.
Before: screenshot the homework, AirDrop it, upload it to a chatbot, type the question, then copy the answer back.
Now: she writes in Coretan, talks out loud, and the tutor answers *on the page*.

## What it does
- **Handwriting notebook.** Pen and stylus (pressure-sensitive on iPad / Apple Pencil), eraser, undo, multiple pages, saved automatically.
- **Drop in your homework.** Snap or upload a photo (or paste a screenshot) and work underneath it.
- **Listens in the background.** Turn on the mic and talk normally ("how do I start question 2?"). Coretan only answers when you're actually asking it something.
- **Watches quietly.** When you pause writing, it looks at your page and speaks up **only** if there's a definite mistake (circled in red with a short note) or you finished correctly (green tick).
- **Writes back in handwriting.** Hints, next steps, or the full remaining working, written where you left off.
- **Draws graphs** right on the page.
- **Roast mode 🔥** for when you need some tough love. **Bahasa Melayu** supported.

## How it works
```
Browser (Next.js + canvas)
  ├─ strokes drawn with perfect-freehand on a 1000×1400 page
  ├─ Web Speech API: speech-to-text (always-on mic) + text-to-speech
  └─ on pause / question → snapshot of the page (JPEG) ──► /api/tutor
                                                             │
/api/tutor (Next.js route) ── ILMU (ilmu-glm-5.3, Malaysia's own LLM) ──┘
  returns { should_respond, speech, writes[], mistakes[{line}], ticks[{line}], graphs[] }
  the app groups strokes into numbered lines and lays everything out itself
```

## Run it
```bash
npm install
cat > .env.local <<EOF
ILMU_API_KEY=your-ilmu-key
ILMU_BASE_URL=https://api.ilmu.ai/anthropic
ILMU_MODEL=ilmu-glm-5.3
EOF
npm run dev
```
Uses ILMU's Anthropic-compatible endpoint. Optional `ILMU_ASK_MODEL` sets a different model for direct questions.

Built for ILMUcode: Jom Bina 2026.
