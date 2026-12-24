"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { boxFromDrag, dragBox, newMarkId, type Box, type Handle, type Mark, type PhotoEdits, type PhotoTool } from "@/lib/photo-edit/ops";
import { drawEdits, workSize } from "@/lib/photo-edit/render";

const HANDLES: { id: Handle; style: CSSProperties }[] = [
  { id: "nw", style: { left: 0, top: 0, cursor: "nwse-resize" } },
  { id: "n", style: { left: "50%", top: 0, cursor: "ns-resize" } },
  { id: "ne", style: { left: "100%", top: 0, cursor: "nesw-resize" } },
  { id: "e", style: { left: "100%", top: "50%", cursor: "ew-resize" } },
  { id: "se", style: { left: "100%", top: "100%", cursor: "nwse-resize" } },
  { id: "s", style: { left: "50%", top: "100%", cursor: "ns-resize" } },
  { id: "sw", style: { left: 0, top: "100%", cursor: "nesw-resize" } },
  { id: "w", style: { left: 0, top: "50%", cursor: "ew-resize" } },
];

const pct = (b: Box): CSSProperties => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
const NAMES: Record<Mark["kind"], string> = { erase: "กรอบเกลี่ยสี", cover: "ป้ายทับ", logo: "โลโก้" };
/** key of the crop frame where a mark id is expected */
export const CROP_ID = "crop";

type Drag =
  | { kind: "draw"; x: number; y: number }
  | { kind: "frame"; id: string; handle: Handle; x: number; y: number; start: Box };

/**
 * The picture with its frames. Drag on the picture = a new frame of the chosen tool; drag a frame = move it; drag a
 * handle = resize. While dragging the change is only drawn here; it becomes one undo step on release.
 */
export function PhotoStage({ img, edits, tool, makeMark, selectedId, picking, original, onSelect, onCommit, onPickColor }: {
  img: HTMLImageElement;
  edits: PhotoEdits;
  tool: PhotoTool;
  /** a new frame of the chosen tool; null = not possible yet (no logo) */
  makeMark: (id: string, box: Box) => Mark | null;
  selectedId: string | null;
  /** the next click picks a colour from the picture */
  picking: boolean;
  /** show the untouched picture (compare) */
  original: boolean;
  onSelect: (id: string | null) => void;
  onCommit: (next: PhotoEdits) => void;
  onPickColor: (x: number, y: number) => void;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  /** the change while dragging, and the frame it is about */
  const [draft, setDraft] = useState<{ edits: PhotoEdits; id: string } | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const shown = draft?.edits ?? edits;

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const watch = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (canvasRef.current) drawEdits(canvasRef.current, img, original ? [] : shown.marks);
  }, [img, shown.marks, original]);

  const size = workSize(img);
  const scale = Math.min(area.w / size.w, area.h / size.h, 4);

  const at = (e: ReactPointerEvent) => {
    const r = frameRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const withBox = (id: string, box: Box): PhotoEdits =>
    id === CROP_ID ? { ...edits, crop: box } : { ...edits, marks: edits.marks.map((m) => (m.id === id ? { ...m, box } : m)) };

  const withNew = (box: Box, id: string): PhotoEdits | null => {
    if (tool === "crop") return { ...edits, crop: box };
    const mark = makeMark(id, box);
    return mark && { ...edits, marks: [...edits.marks, mark] };
  };

  const newId = useRef("");
  const down = (e: ReactPointerEvent, target?: { id: string; handle: Handle; box: Box }) => {
    if (e.button !== 0 || original) return;
    e.stopPropagation();
    const p = at(e);
    if (picking) { onPickColor(p.x, p.y); return; }
    frameRef.current!.setPointerCapture(e.pointerId);
    if (target) {
      drag.current = { kind: "frame", id: target.id, handle: target.handle, ...p, start: target.box };
      onSelect(target.id);
    } else {
      drag.current = { kind: "draw", ...p };
      newId.current = tool === "crop" ? CROP_ID : newMarkId();
      onSelect(null);
    }
  };

  const next = (e: ReactPointerEvent): PhotoEdits | null => {
    const d = drag.current;
    if (!d) return null;
    const p = at(e);
    if (d.kind === "frame") return p.x === d.x && p.y === d.y ? null : withBox(d.id, dragBox(d.start, d.handle, p.x - d.x, p.y - d.y));
    const box = boxFromDrag(d.x, d.y, p.x, p.y);
    return box && withNew(box, newId.current);
  };

  const up = (e: ReactPointerEvent) => {
    const result = next(e);
    const drawn = drag.current?.kind === "draw";
    drag.current = null;
    setDraft(null);
    if (!result) return;
    onCommit(result);
    if (drawn) onSelect(newId.current);
  };

  const frames: { id: string; box: Box; name: string; active: boolean }[] = original ? [] : [
    ...shown.marks.map((m, i) => ({ id: m.id, box: m.box, name: `${NAMES[m.kind]} ${i + 1}`, active: tool !== "crop" })),
    ...(shown.crop ? [{ id: CROP_ID, box: shown.crop, name: "กรอบตัดขอบ", active: tool === "crop" }] : []),
  ];

  return (
    <div ref={areaRef} className="absolute inset-3 flex items-center justify-center">
      <div
        ref={frameRef}
        className="relative shrink-0 touch-none select-none shadow-sm"
        style={{ width: Math.max(0, size.w * scale), height: Math.max(0, size.h * scale), cursor: original ? "default" : "crosshair" }}
        onPointerDown={(e) => down(e)}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const changed = next(e);
          setDraft(changed && { edits: changed, id: d.kind === "draw" ? newId.current : d.id });
        }}
        onPointerUp={up}
        onPointerCancel={() => { drag.current = null; setDraft(null); }}
      >
        <canvas ref={canvasRef} data-testid="photo-canvas" className="block h-full w-full" />
        {!original && shown.crop && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <div className="absolute" style={{ ...pct(shown.crop), boxShadow: "0 0 0 9999px rgb(15 23 42 / 0.6)" }} />
          </div>
        )}
        {frames.map((f) => {
          const selected = f.active && f.id === (draft?.id ?? selectedId);
          return (
            <div
              key={f.id}
              data-testid="photo-frame"
              data-selected={selected}
              title={f.name}
              // the white line outside keeps the frame visible on dark and blue pictures
              className={`absolute border-2 ring-1 ring-white/80 ${selected ? "border-primary" : "border-dashed border-primary/70"} ${f.active && !picking ? "cursor-move" : "pointer-events-none"}`}
              style={pct(f.box)}
              onPointerDown={(e) => down(e, { id: f.id, handle: "move", box: f.box })}
            >
              {selected && HANDLES.map((h) => (
                <span
                  key={h.id}
                  data-handle={h.id}
                  // 24 px to hit with a finger, 12 px to look at
                  className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                  style={h.style}
                  onPointerDown={(e) => down(e, { id: f.id, handle: h.id, box: f.box })}
                >
                  <span className="h-3 w-3 rounded-full border-2 border-primary bg-white" />
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
