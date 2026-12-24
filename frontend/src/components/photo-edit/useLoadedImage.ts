"use client";

import { useEffect, useState } from "react";
import { loadImage } from "@/lib/photo-edit/render";

/** The decoded picture of `src`: null while loading, "error" when it cannot be opened. */
export function useLoadedImage(src: string | undefined): HTMLImageElement | "error" | null {
  const [state, setState] = useState<{ src: string; img: HTMLImageElement | "error" } | null>(null);
  useEffect(() => {
    if (!src) return;
    let live = true;
    loadImage(src).then(
      (img) => { if (live) setState({ src, img }); },
      () => { if (live) setState({ src, img: "error" }); },
    );
    return () => { live = false; };
  }, [src]);
  return state && state.src === src ? state.img : null;
}
