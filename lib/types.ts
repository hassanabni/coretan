// Logical page size. Everything (strokes, AI annotations, snapshots) lives in
// this coordinate space, so coordinates Claude returns map 1:1 onto the page.
export const PAGE_W = 1000;
export const PAGE_H = 1400;

export type Point = [number, number, number]; // x, y, pressure

export type Stroke = {
  id: string;
  points: Point[];
  color: string;
  size: number;
};

export type AIWrite = { kind: "write"; id: string; x: number; y: number; text: string; size: number; color: string; born: number };
export type AIMark = { kind: "mark"; id: string; x: number; y: number; w: number; h: number; note: string; born: number };
export type AITick = { kind: "tick"; id: string; x: number; y: number; born: number };
export type AIGraph = {
  kind: "graph"; id: string; x: number; y: number; w: number; h: number;
  expressions: string[]; xmin: number; xmax: number; ymin: number; ymax: number;
  title: string; born: number;
};
export type AIItem = AIWrite | AIMark | AITick | AIGraph;

export type Page = {
  id: string;
  bg: string | null; // dataURL of uploaded homework
  bgRect: { x: number; y: number; w: number; h: number } | null;
  strokes: Stroke[];
  ai: AIItem[];
};

export type ChatMsg = { role: "student" | "tutor"; text: string; at: number };

// What the API returns
export type TutorReply = {
  should_respond: boolean;
  speech: string;
  writes: { x: number; y: number; text: string; size: "small" | "medium" | "large" }[];
  mistakes: { x: number; y: number; w: number; h: number; note: string }[];
  ticks: { x: number; y: number }[];
  graphs: {
    x: number; y: number; w: number; h: number;
    expressions: string[]; xmin: number; xmax: number; ymin: number; ymax: number; title: string;
  }[];
};

export type Trigger = "idle" | "voice" | "ask";
