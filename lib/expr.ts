// Tiny, safe math expression parser for graph plotting (no eval).
// Supports: numbers, x, pi, e, + - * / ^, unary minus, parentheses,
// implicit multiplication (2x, 3(x+1), x(x-1)), and common functions.

type Node =
  | { k: "num"; v: number }
  | { k: "x" }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "neg"; a: Node }
  | { k: "fn"; name: string; a: Node };

const FNS: Record<string, (v: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp,
  ln: Math.log, log: Math.log10, floor: Math.floor, ceil: Math.ceil,
};

function tokenize(src: string): string[] {
  const s = src
    .replace(/\s+/g, "")
    .replace(/\*\*/g, "^")
    .replace(/π/g, "pi")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/·|×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-");
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      out.push(s.slice(i, j));
      i = j;
    } else if (/[a-zA-Z]/.test(c)) {
      let j = i;
      while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
      let word = s.slice(i, j).toLowerCase();
      // split things like "xsin" or "2xx" into known pieces
      while (word.length) {
        const fn = Object.keys(FNS).sort((a, b) => b.length - a.length).find((f) => word.startsWith(f));
        if (fn) { out.push(fn); word = word.slice(fn.length); }
        else if (word.startsWith("pi")) { out.push("pi"); word = word.slice(2); }
        else { out.push(word[0]); word = word.slice(1); }
      }
      i = j;
    } else {
      out.push(c);
      i++;
    }
  }
  // insert implicit multiplication
  const res: string[] = [];
  for (let t = 0; t < out.length; t++) {
    const prev = res[res.length - 1];
    const cur = out[t];
    const prevIsValue = prev !== undefined && (/^[0-9.]+$/.test(prev) || prev === ")" || prev === "x" || prev === "pi" || prev === "e");
    const curStartsValue = /^[0-9.]+$/.test(cur) || cur === "(" || cur === "x" || cur === "pi" || cur === "e" || cur in FNS;
    if (prevIsValue && curStartsValue) res.push("*");
    res.push(cur);
  }
  return res;
}

export function parseExpr(src: string): Node {
  // accept "y = ..." or "f(x) = ..."
  const rhs = src.includes("=") ? src.split("=").slice(1).join("=") : src;
  const toks = tokenize(rhs);
  let p = 0;
  const peek = () => toks[p];
  const eat = (t?: string) => {
    const v = toks[p];
    if (t && v !== t) throw new Error(`Expected ${t} got ${v}`);
    p++;
    return v;
  };
  const expr = (): Node => {
    let a = term();
    while (peek() === "+" || peek() === "-") {
      const op = eat();
      a = { k: "bin", op, a, b: term() };
    }
    return a;
  };
  const term = (): Node => {
    let a = unary();
    while (peek() === "*" || peek() === "/") {
      const op = eat();
      a = { k: "bin", op, a, b: unary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek() === "-") { eat(); return { k: "neg", a: unary() }; }
    if (peek() === "+") { eat(); return unary(); }
    return power();
  };
  const power = (): Node => {
    const base = atom();
    if (peek() === "^") { eat(); return { k: "bin", op: "^", a: base, b: unary() }; }
    return base;
  };
  const atom = (): Node => {
    const t = peek();
    if (t === undefined) throw new Error("Unexpected end");
    if (t === "(") { eat(); const e = expr(); eat(")"); return e; }
    if (/^[0-9.]+$/.test(t)) { eat(); return { k: "num", v: parseFloat(t) }; }
    if (t === "x") { eat(); return { k: "x" }; }
    if (t === "pi") { eat(); return { k: "num", v: Math.PI }; }
    if (t === "e") { eat(); return { k: "num", v: Math.E }; }
    if (t in FNS) {
      eat();
      if (peek() === "(") { eat(); const e = expr(); eat(")"); return { k: "fn", name: t, a: e }; }
      return { k: "fn", name: t, a: power() };
    }
    throw new Error(`Unknown token ${t}`);
  };
  const tree = expr();
  if (p !== toks.length) throw new Error(`Unexpected ${toks[p]}`);
  return tree;
}

export function evalNode(n: Node, x: number): number {
  switch (n.k) {
    case "num": return n.v;
    case "x": return x;
    case "neg": return -evalNode(n.a, x);
    case "fn": return FNS[n.name](evalNode(n.a, x));
    case "bin": {
      const a = evalNode(n.a, x), b = evalNode(n.b, x);
      switch (n.op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return a / b;
        case "^": return Math.pow(a, b);
      }
    }
  }
  return NaN;
}

export function compile(src: string): ((x: number) => number) | null {
  try {
    const tree = parseExpr(src);
    return (x: number) => evalNode(tree, x);
  } catch {
    return null;
  }
}
