"use client";

import { useEffect, useRef } from "react";
import { Check } from "lucide-react";
import { isEdited, type PhotoEdits } from "@/lib/photo-edit/ops";
import { renderEdited } from "@/lib/photo-edit/render";
import type { EditorPhoto } from "./usePhotoEdits";
import { useLoadedImage } from "./useLoadedImage";

/** Every picture with its frames already applied, so the results can be looked over before saving. */
export function PhotoStrip({ photos, editsOf, index, onPick }: {
  photos: EditorPhoto[];
  editsOf: (id: string) => PhotoEdits;
  index: number;
  onPick: (index: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);
  return (
    <div
      ref={ref}
      data-scroll-x
      data-testid="photo-strip"
      className="flex shrink-0 gap-2 overflow-x-auto p-1 lg:w-[116px] lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto"
    >
      {photos.map((p, i) => {
        const edits = editsOf(p.id);
        const edited = isEdited(edits);
        return (
          <button
            key={p.id}
            type="button"
            // PageUp / PageDown walk the pictures; Tab goes past the list
            tabIndex={i === index ? 0 : -1}
            aria-current={i === index}
            aria-label={`รูปที่ ${i + 1}: ${p.label}${edited ? " (แต่งแล้ว)" : ""}`}
            data-testid="photo-strip-item"
            data-edited={edited}
            onClick={() => onPick(i)}
            className={`relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border-2 bg-white lg:h-[92px] lg:w-[92px] ${i === index ? "border-primary" : "border-slate-200 hover:border-slate-400"}`}
          >
            <StripPicture thumb={p.thumb} edits={edits} />
            <span className="absolute bottom-1 right-1 rounded-full bg-black/60 px-1.5 text-xs font-medium text-white">{i + 1}</span>
            {edited && (
              <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white">
                <Check className="h-3.5 w-3.5" aria-hidden />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function StripPicture({ thumb, edits }: { thumb: string; edits: PhotoEdits }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const edited = isEdited(edits);
  const img = useLoadedImage(edited ? thumb : undefined);
  useEffect(() => {
    if (!canvas.current || !img || img === "error") return;
    const done = renderEdited(img, edits, 240);
    canvas.current.width = done.width;
    canvas.current.height = done.height;
    canvas.current.getContext("2d")?.drawImage(done, 0, 0);
  }, [img, edits]);
  return edited && img && img !== "error"
    ? <canvas ref={canvas} className="h-full w-full object-contain" />
    // eslint-disable-next-line @next/next/no-img-element -- photo API URL / base64 data, next/image cannot optimise them
    : <img src={thumb} alt="" loading="lazy" className="h-full w-full object-contain" />;
}
