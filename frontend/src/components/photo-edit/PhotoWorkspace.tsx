"use client";

import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, ClipboardPaste, Copy, CopyCheck, Crop, Eraser, Eye, Pipette, Plus, Redo2, Stamp, Sticker, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConfirm } from "@/lib/ask-dialog";
import { copyEdits, DEFAULT_COVER, dragBox, isEdited, LOGO_SIZE, logoBox, logoPlace, newMarkId, withLogosOf, type Box, type CoverShape, type CoverStyle, type LogoMark, type LogoPlace, type Mark, type PhotoEdits, type PhotoTool } from "@/lib/photo-edit/ops";
import { colorAt, workSize } from "@/lib/photo-edit/render";
import { CROP_ID, PhotoStage } from "./PhotoStage";
import { LogoPanel, useLogo } from "./LogoPanel";
import { PhotoStrip } from "./PhotoStrip";
import { useLoadedImage } from "./useLoadedImage";
import type { EditorPhoto, PhotoEditsState } from "./usePhotoEdits";

const TOOLS: { id: PhotoTool; label: string; icon: typeof Eraser; hint: string }[] = [
  { id: "erase", label: "เกลี่ยสี", icon: Eraser, hint: "ลากกรอบคลุมราคา ระบบจะเกลี่ยสีรอบๆ มาทับให้ เหมาะกับพื้นหลังเรียบ เว้นขอบรอบตัวเลขไว้เล็กน้อย" },
  { id: "cover", label: "ป้ายทับ", icon: Sticker, hint: "ลากป้ายสีทึบทับราคา ใส่ข้อความเช่นชื่อร้านได้ เหมาะกับราคาที่อยู่บนตัวสินค้าหรือพื้นหลังมีลาย" },
  { id: "crop", label: "ตัดขอบ", icon: Crop, hint: "ลากกรอบส่วนที่ต้องการเก็บไว้ ส่วนที่มืดจะถูกตัดออก เหมาะกับราคาที่อยู่ริมรูป" },
  { id: "logo", label: "ลายน้ำ", icon: Stamp, hint: "กดเลือกตำแหน่งเพื่อวางโลโก้ แล้วลากย้ายหรือย่อขยายบนรูปได้" },
];
const SHAPES: { id: CoverShape; label: string }[] = [
  { id: "round", label: "มุมมน" },
  { id: "rect", label: "สี่เหลี่ยม" },
  { id: "ellipse", label: "วงรี" },
];
const COLORS = ["#ffffff", "#111827", "#dc2626", "#facc15", "#2563eb"];
/** arrow keys move / resize the chosen frame by 1% of the picture */
const STEP = 0.01;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };

/**
 * The photo editor (docs/product-photo-edit.md): picture list, picture, tools. Used by the product form's dialog and
 * the "many photos" page; saving belongs to them. Keyboard: 1 - 4 tool, Insert new frame, arrows move and
 * Shift+arrows resize it, Delete, Ctrl+Z / Ctrl+Y, Ctrl+C / Ctrl+V frames, PageUp / PageDown picture, Esc lets go.
 */
export function PhotoWorkspace({ photos, state, stageRef }: {
  photos: EditorPhoto[];
  state: PhotoEditsState;
  /** the element with the shortcuts (first focus of a dialog) */
  stageRef?: RefObject<HTMLDivElement | null>;
}) {
  const [picked, setPicked] = useState(0);
  const [tool, setTool] = useState<PhotoTool>("erase");
  const [cover, setCover] = useState<CoverStyle>(DEFAULT_COVER);
  const logo = useLogo();
  const [opacity, setOpacity] = useState(0.5);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [original, setOriginal] = useState(false);
  const [copied, setCopied] = useState<PhotoEdits | null>(null);
  const ownRef = useRef<HTMLDivElement>(null);
  const root = stageRef ?? ownRef;

  // pictures can be removed from the list while it is open
  const index = Math.min(picked, photos.length - 1);
  const photo = photos[index];
  const img = useLoadedImage(photo?.src);
  const edits = state.of(photo?.id ?? "");
  const selected = edits.marks.find((m) => m.id === selectedId);
  const selectedBox: Box | null = tool === "crop" ? (selectedId === CROP_ID ? edits.crop : null) : selected?.box ?? null;
  const look: CoverStyle = selected?.kind === "cover" ? selected : cover;

  // the logo the panel works on: the chosen one, else the last one of this picture
  const logoMark = selected?.kind === "logo" ? selected : edits.marks.findLast((m): m is LogoMark => m.kind === "logo");

  const go = (i: number) => {
    setPicked(Math.max(0, Math.min(photos.length - 1, i)));
    setSelectedId(null);
    setPicking(false);
  };
  const commit = (next: PhotoEdits, group?: string) => state.commit(photo.id, next, group && `${group}:${selectedId}`);
  const setBox = (box: Box) =>
    commit(tool === "crop" ? { ...edits, crop: box } : { ...edits, marks: edits.marks.map((m) => (m.id === selectedId ? { ...m, box } : m)) }, "keys");

  const chooseTool = (t: PhotoTool) => {
    setTool(t);
    setPicking(false);
    setOriginal(false);
    // the crop frame has handles at once; frames of the other tools are chosen by a click
    setSelectedId(t === "crop" && edits.crop ? CROP_ID : null);
  };
  const makeMark = (id: string, box: Box): Mark | null => {
    if (tool === "cover") return { id, kind: "cover", box, ...cover };
    if (tool === "logo") return logo.image && { id, kind: "logo", box, image: logo.image, opacity };
    return { id, kind: "erase", box };
  };
  /** Move / resize the logo of this picture, or put the first one on it. */
  const placeLogo = (change: Partial<LogoPlace>, group?: string) => {
    const image = logoMark?.image ?? logo.image;
    if (!image || !img || img === "error") return;
    setOriginal(false);
    const photoSize = workSize(img);
    const place = logoMark ? logoPlace(logoMark.box, photoSize, edits.crop) : { ax: 1, ay: 1, size: LOGO_SIZE.start };
    const box = logoBox({ ...place, ...change }, { w: image.naturalWidth, h: image.naturalHeight }, photoSize, edits.crop);
    const mark: LogoMark = logoMark ? { ...logoMark, box } : { id: newMarkId(), kind: "logo", box, image, opacity };
    commit({ ...edits, marks: [...edits.marks.filter((m) => m.id !== mark.id), mark] }, group);
    setSelectedId(mark.id);
  };
  const restyleLogo = (change: Partial<Pick<LogoMark, "image" | "opacity">>, group?: string) => {
    if (change.opacity !== undefined) setOpacity(change.opacity);
    if (logoMark) commit({ ...edits, marks: edits.marks.map((m) => (m.id === logoMark.id ? { ...logoMark, ...change } : m)) }, group);
  };
  const logoOnAll = () => {
    const others = photos.filter((p) => p.id !== photo.id);
    others.forEach((p) => state.commit(p.id, withLogosOf(edits, state.of(p.id))));
    toast.success(`ใส่โลโก้ให้อีก ${others.length.toLocaleString()} รูปแล้ว กรอบอื่นของแต่ละรูปยังอยู่เหมือนเดิม`);
  };
  const addFrame = () => {
    if (!img || img === "error") return;
    if (tool === "logo") { placeLogo({}); return; }
    setOriginal(false);
    if (tool === "crop") {
      commit({ ...edits, crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } });
      setSelectedId(CROP_ID);
      return;
    }
    const box = { x: 0.35, y: 0.42, w: 0.3, h: 0.16 };
    const id = newMarkId();
    const mark = makeMark(id, box);
    if (!mark) return;
    commit({ ...edits, marks: [...edits.marks, mark] });
    setSelectedId(id);
  };
  const removeSelected = () => {
    if (!selectedBox) return;
    commit(tool === "crop" ? { ...edits, crop: null } : { ...edits, marks: edits.marks.filter((m) => m.id !== selectedId) });
    setSelectedId(null);
  };
  const restyle = (change: Partial<CoverStyle>, group?: string) => {
    setCover((c) => ({ ...c, ...change }));
    if (selected?.kind === "cover") commit({ ...edits, marks: edits.marks.map((m) => (m.id === selected.id ? { ...m, ...change } : m)) }, group);
  };
  const undo = () => { state.undo(photo.id); setSelectedId(null); };
  const redo = () => { state.redo(photo.id); setSelectedId(null); };

  const copy = () => {
    if (!isEdited(edits)) { toast.info("รูปนี้ยังไม่มีกรอบให้คัดลอก"); return; }
    setCopied(edits);
    toast.success("คัดลอกกรอบแล้ว ไปรูปอื่นแล้วกด \"วาง\" (Ctrl+V)");
  };
  const paste = () => {
    if (!copied) { toast.info("ยังไม่ได้คัดลอกกรอบ"); return; }
    commit(copyEdits(copied));
    setSelectedId(null);
  };
  const applyToAll = async () => {
    const others = photos.filter((p) => p.id !== photo.id);
    const done = others.filter((p) => isEdited(state.of(p.id))).length;
    if (done && !(await askConfirm({
      title: `ใช้กรอบของรูปนี้กับอีก ${others.length.toLocaleString()} รูป?`,
      description: `มี ${done.toLocaleString()} รูปที่แต่งไว้แล้ว กรอบเดิมของรูปเหล่านั้นจะถูกแทนที่ (กดย้อนกลับทีละรูปได้)`,
      confirmLabel: "ใช้กับทุกรูป",
    }))) return;
    others.forEach((p) => state.commit(p.id, copyEdits(edits)));
    toast.success(`ใส่กรอบให้อีก ${others.length.toLocaleString()} รูปแล้ว ตรวจดูแต่ละรูปก่อนบันทึก`);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !root.current?.contains(e.target as Node)) return;
    const slider = e.target instanceof HTMLInputElement && e.target.type === "range";
    const typing = e.target instanceof HTMLInputElement && !slider;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "PageDown") { done(); go(index + 1); return; }
    if (e.key === "PageUp") { done(); go(index - 1); return; }
    if (e.key === "Escape") {
      // first lets go of the frame / colour picker; the next Esc closes the dialog
      if (picking) { done(); setPicking(false); } else if (selectedId) { done(); setSelectedId(null); }
      return;
    }
    if (typing || !photo) return;
    // physical keys: the same with the Thai layout
    if (e.ctrlKey || e.metaKey) {
      if (e.code === "KeyZ") { done(); if (e.shiftKey) redo(); else undo(); }
      else if (e.code === "KeyY") { done(); redo(); }
      else if (e.code === "KeyC") { done(); copy(); }
      else if (e.code === "KeyV") { done(); paste(); }
      return;
    }
    const digit = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
    if (digit) { done(); chooseTool(TOOLS[Number(digit[1]) - 1].id); return; }
    if (e.key === "Insert") { done(); addFrame(); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && selectedBox) { done(); removeSelected(); return; }
    const arrow = ARROWS[e.key];
    if (arrow && selectedBox && !slider) { done(); setBox(dragBox(selectedBox, e.shiftKey ? "se" : "move", ...arrow)); }
  };

  if (!photo) return null;
  const current = TOOLS.find((t) => t.id === tool)!;
  return (
    <div
      ref={root}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-testid="photo-workspace"
      className="photo-editor flex min-h-0 flex-1 flex-col gap-3 outline-none lg:flex-row"
    >
      {photos.length > 1 && <PhotoStrip photos={photos} editsOf={state.of} index={index} onPick={go} />}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div
          tabIndex={0}
          role="group"
          aria-label="รูปที่กำลังแต่ง: ลากเพื่อวาดกรอบ ลูกศรเลื่อนกรอบ Shift+ลูกศรปรับขนาด"
          data-testid="photo-stage"
          className="relative h-[52dvh] min-h-[240px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-primary lg:h-auto lg:flex-1"
        >
          {img === "error" ? <p className="absolute inset-0 flex items-center justify-center text-danger">เปิดรูปนี้ไม่ได้</p>
            : !img ? <p className="absolute inset-0 flex items-center justify-center text-muted-foreground">กำลังเปิดรูป...</p>
            : (
              <PhotoStage
                key={photo.id}
                img={img}
                edits={edits}
                tool={tool}
                makeMark={makeMark}
                selectedId={selectedId}
                picking={picking}
                original={original}
                onSelect={setSelectedId}
                onCommit={commit}
                onPickColor={(x, y) => { restyle({ color: colorAt(img, { x, y }) }); setPicking(false); }}
              />
            )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {photos.length > 1 && (
            <Button variant="outline" size="sm" onClick={() => go(index - 1)} disabled={index === 0} aria-label="รูปก่อนหน้า" title="รูปก่อนหน้า (Page Up)" data-testid="photo-prev">
              <ChevronLeft />
            </Button>
          )}
          <p className="min-w-0 flex-1 truncate text-center text-sub text-muted-foreground" data-testid="photo-caption">
            {photos.length > 1 && <b className="font-medium text-fg">{index + 1} / {photos.length} · </b>}{photo.label}
          </p>
          {photos.length > 1 && (
            <Button variant="outline" size="sm" onClick={() => go(index + 1)} disabled={index === photos.length - 1} aria-label="รูปถัดไป" title="รูปถัดไป (Page Down)" data-testid="photo-next">
              <ChevronRight />
            </Button>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-3 p-1 lg:w-[268px] lg:overflow-y-auto" data-testid="photo-tools">
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="เครื่องมือ">
          {TOOLS.map((t, i) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tool === t.id}
              title={`${t.label} (กด ${i + 1})`}
              data-testid={`photo-tool-${t.id}`}
              onClick={() => chooseTool(t.id)}
              className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary ${tool === t.id ? "border-primary bg-primary/10 text-primary" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
            >
              <t.icon className="h-5 w-5" aria-hidden />
              {t.label}
            </button>
          ))}
        </div>
        <p className="text-sub text-muted-foreground">{current.hint}</p>

        {tool === "cover" && (
          <div className="space-y-2 rounded-xl border border-slate-200 p-3">
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="รูปทรงป้าย">
              {SHAPES.map((s) => (
                <button key={s.id} type="button" aria-pressed={look.shape === s.id} onClick={() => restyle({ shape: s.id })}
                  className={`h-8 rounded-lg border text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary ${look.shape === s.id ? "border-primary bg-primary/10 text-primary" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="สีป้าย">
              {COLORS.map((c) => (
                <button key={c} type="button" aria-label={`สีป้าย ${c}`} aria-pressed={look.color === c}
                  onClick={() => restyle({ color: c, textColor: c === "#ffffff" || c === "#facc15" ? "#111827" : "#ffffff" })}
                  className={`h-7 w-7 rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${look.color === c ? "border-primary ring-2 ring-primary" : "border-slate-300"}`} style={{ backgroundColor: c }} />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <ColorField label="ป้าย" value={look.color} onChange={(color) => restyle({ color }, "color")} />
              <ColorField label="ตัวอักษร" value={look.textColor} onChange={(textColor) => restyle({ textColor }, "textColor")} />
              <Button variant="outline" size="sm" className="ml-auto" aria-pressed={picking} onClick={() => setPicking((v) => !v)} title="คลิกแล้วไปคลิกบนรูป เพื่อใช้สีจากรูปเป็นสีป้าย" data-testid="photo-pick-color">
                <Pipette /> {picking ? "คลิกบนรูป" : "ดูดสี"}
              </Button>
            </div>
            <Input
              value={look.text}
              maxLength={60}
              onChange={(e) => restyle({ text: e.target.value }, "text")}
              placeholder="ข้อความบนป้าย เช่น ชื่อร้าน"
              aria-label="ข้อความบนป้าย"
            />
          </div>
        )}

        {tool === "logo" && (
          <LogoPanel
            logo={logo}
            shown={logoMark?.image ?? logo.image}
            place={logoMark && img && img !== "error" ? logoPlace(logoMark.box, workSize(img), edits.crop) : null}
            opacity={logoMark?.opacity ?? opacity}
            onPlace={placeLogo}
            onOpacity={(v) => restyleLogo({ opacity: v }, "opacity")}
            onImage={(image) => restyleLogo({ image })}
            onAll={photos.length > 1 ? logoOnAll : undefined}
          />
        )}

        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" size="sm" onClick={addFrame} title="เพิ่มกรอบกลางรูป (Insert) แล้วใช้ลูกศรเลื่อน" data-testid="photo-add-frame"><Plus /> เพิ่มกรอบ</Button>
          <Button variant="outline" size="sm" onClick={removeSelected} disabled={!selectedBox} title="ลบกรอบที่เลือก (Delete)" data-testid="photo-remove-frame"><Trash2 /> ลบกรอบ</Button>
          <Button variant="outline" size="sm" onClick={undo} disabled={!state.canUndo(photo.id)} title="ย้อนกลับ (Ctrl+Z)" data-testid="photo-undo"><Undo2 /> ย้อนกลับ</Button>
          <Button variant="outline" size="sm" onClick={redo} disabled={!state.canRedo(photo.id)} title="ทำซ้ำ (Ctrl+Y)"><Redo2 /> ทำซ้ำ</Button>
          <Button variant="outline" size="sm" className="col-span-2" aria-pressed={original} onClick={() => setOriginal((v) => !v)} disabled={!isEdited(edits)} data-testid="photo-original">
            <Eye /> {original ? "กลับไปรูปที่แต่ง" : "ดูรูปเดิมเทียบ"}
          </Button>
        </div>

        {photos.length > 1 && (
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3">
            <p className="col-span-2 text-sub text-muted-foreground">ราคาอยู่ตำแหน่งเดียวกันหลายรูป ใช้กรอบเดิมซ้ำได้</p>
            <Button variant="outline" size="sm" onClick={copy} disabled={!isEdited(edits)} title="คัดลอกกรอบของรูปนี้ (Ctrl+C)" data-testid="photo-copy"><Copy /> คัดลอก</Button>
            <Button variant="outline" size="sm" onClick={paste} disabled={!copied} title="วางกรอบลงรูปนี้ แทนกรอบเดิม (Ctrl+V)" data-testid="photo-paste"><ClipboardPaste /> วาง</Button>
            <Button variant="outline" size="sm" className="col-span-2" onClick={() => void applyToAll()} disabled={!isEdited(edits)} data-testid="photo-use-on-all"><CopyCheck /> ใช้กับทุกรูป ({photos.length.toLocaleString()})</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-slate-700">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`สี${label}`} className="h-7 w-8 cursor-pointer rounded border border-slate-300 bg-white p-0.5" />
      {label}
    </label>
  );
}
