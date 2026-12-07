"use client";

import dynamic from "next/dynamic";

// The notebook is canvas + browser APIs only, so skip server rendering.
const Notebook = dynamic(() => import("./Notebook"), {
  ssr: false,
  loading: () => <div className="h-dvh grid place-items-center text-zinc-400">Opening your notebook…</div>,
});

export default function ClientNotebook() {
  return <Notebook />;
}
