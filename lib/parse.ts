// Parsing the tutor's reply text into JSON, tolerant of fences and cut-off output.
export type Salvaged = { should_respond: boolean; speech: string; writes: string[]; mistakes: never[]; ticks: never[]; graphs: never[] };

// If the JSON was cut off or malformed, rescue what we can so raw JSON is never shown or read aloud.
export function salvage(text: string): Salvaged | null {
  const str = (re: RegExp) => { const m = text.match(re); try { return m ? (JSON.parse(`"${m[1]}"`) as string) : ""; } catch { return m?.[1] ?? ""; } };
  const speech = str(/"speech"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const wm = text.match(/"writes"\s*:\s*\[([\s\S]*)/);
  const writes: string[] = [];
  if (wm) {
    for (const m of wm[1].matchAll(/"((?:[^"\\]|\\.)*)"\s*([,\]])/g)) {
      try { writes.push(JSON.parse(`"${m[1]}"`)); } catch { writes.push(m[1]); }
      if (m[2] === "]") break;
    }
  }
  if (!speech && !writes.length) return null;
  return { should_respond: true, speech, writes, mistakes: [], ticks: [], graphs: [] };
}

export function extractJson(text: string): unknown {
  const s = text.replace(/```(?:json)?/gi, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

