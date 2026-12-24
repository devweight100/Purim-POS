"use client";

import { FormSection } from "./FormSection";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Crown, Eraser, ImagePlus, Info, Plus, Trash2, Upload } from "lucide-react";
import { MAX_PRODUCT_IMAGES, PRODUCT_IMAGES_VISIBLE, windowStartFor } from "@shared/product-images";
import { PhotoEditDialog, type EditedPhotos } from "@/components/photo-edit/PhotoEditDialog";
import { compressImage, generateId } from "../product-helpers";
import { imageSrc, type ProductImageItem, type SetForm } from "../types";

const THUMB_PX = 240;

/**
 * Frames in the strip: up to 3 photos = the 3 frames as before (photos, the add frame, empty ones; no arrows); more
 * than 3 = every photo plus the add frame until 8, seen 3 at a time with ‹ ›.
 */
const tilesFor = (n: number) => (n <= PRODUCT_IMAGES_VISIBLE ? PRODUCT_IMAGES_VISIBLE : n + (n < MAX_PRODUCT_IMAGES ? 1 : 0));

/**
 * Up to 8 product photos (docs/product-photos.md): drag & drop or the file picker, compressed to JPEG data URLs; one
 * is the cover. 3 frames at a time; ‹ › move through the rest; "เพิ่มรูป" is always next to the arrows.
 */
export function ProductImagesSection({ images, setForm }: { images: ProductImageItem[]; setForm: SetForm }) {
  const imgInputRef = useRef<HTMLInputElement>(null);
  const [imgDragOver, setImgDragOver] = useState(false);
  const [start, setStart] = useState(0);
  const [editing, setEditing] = useState(false);

  const full = images.length >= MAX_PRODUCT_IMAGES;
  const tileCount = tilesFor(images.length);
  const maxStart = Math.max(0, tileCount - PRODUCT_IMAGES_VISIBLE);
  const first = Math.min(start, maxStart);
  const pickFiles = () => imgInputRef.current?.click();

  const handleImageFiles = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const remaining = MAX_PRODUCT_IMAGES - images.length;
    if (remaining <= 0) { toast.warning(`เพิ่มรูปได้สูงสุด ${MAX_PRODUCT_IMAGES} รูป`); return; }
    const picked = Array.from(files).filter(f => f.type.startsWith("image/"));
    if (picked.length > remaining) toast.warning(`เพิ่มได้อีก ${remaining} รูป (สูงสุด ${MAX_PRODUCT_IMAGES} รูป) ใช้ ${remaining} รูปแรก`);
    let added = 0;
    for (const file of picked.slice(0, remaining)) {
      try {
        const dataUrl = await compressImage(file);
        // small copy for product lists / POS cards (served as GET /api/product-images/:id?size=thumb)
        const thumbDataUrl = await compressImage(file, THUMB_PX).catch(() => undefined);
        setForm(prev => ({
          ...prev,
          images: [...prev.images, { id: generateId(), dataUrl, ...(thumbDataUrl ? { thumbDataUrl } : {}), name: file.name, isCover: prev.images.length === 0 }],
        }));
        added++;
      } catch { toast.error(`ไม่สามารถโหลดรูป ${file.name}`); }
    }
    // show the last photo added (and the add frame after it while there is room)
    const count = images.length + added;
    if (added) setStart(windowStartFor(tilesFor(count) > count ? count : count - 1, tilesFor(count)));
  }, [images.length, setForm]);

  const setCoverImage = (id: string) =>
    setForm(prev => ({ ...prev, images: prev.images.map(img => ({ ...img, isCover: img.id === id })) }));

  const removeImage = (id: string) =>
    setForm(prev => {
      const remaining = prev.images.filter(img => img.id !== id);
      if (remaining.length > 0 && !remaining.some(img => img.isCover)) remaining[0] = { ...remaining[0], isCover: true };
      return { ...prev, images: remaining };
    });

  // an edited photo is a new upload in the same place (the server keeps the others by id)
  const applyEdits = (edited: EditedPhotos) => {
    setForm(prev => ({
      ...prev,
      images: prev.images.map(img => (edited[img.id] ? { id: img.id, name: img.name, isCover: img.isCover, ...edited[img.id] } : img)),
    }));
    setEditing(false);
  };

  const arrow = "h-10 w-10 shrink-0 self-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm flex items-center justify-center hover:bg-slate-50 disabled:opacity-30 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
  const tiles = Array.from({ length: PRODUCT_IMAGES_VISIBLE }, (_, k) => first + k);

  return (
    <FormSection id="images" icon={<ImagePlus />} title="รูปภาพสินค้า" note={`${images.length} / ${MAX_PRODUCT_IMAGES} รูป`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-btn">
        <p className="text-xs text-slate-500" data-testid="product-images-range" aria-live="polite">
          {images.length > PRODUCT_IMAGES_VISIBLE
            ? `รูปที่ ${first + 1}–${Math.min(first + PRODUCT_IMAGES_VISIBLE, images.length)} จาก ${images.length} · กดลูกศรเพื่อดูรูปอื่น`
            : `ใส่ได้สูงสุด ${MAX_PRODUCT_IMAGES} รูป (เช่น สินค้าหลายลาย)`}
        </p>
        <div className="flex flex-wrap items-center gap-btn">
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={images.length === 0}
            data-testid="product-images-edit"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Eraser className="h-4 w-4" aria-hidden /> ปิดราคา / แต่งรูป
          </button>
          <button
            type="button"
            onClick={pickFiles}
            disabled={full}
            data-testid="product-images-add"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-3 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Plus className="h-4 w-4" aria-hidden /> เพิ่มรูป
          </button>
        </div>
      </div>
      {/* 3 frames at a time; ‹ › when there are more */}
      <div className="mb-3 flex items-stretch gap-btn">
        {maxStart > 0 && (
          <button type="button" className={arrow} onClick={() => setStart(Math.max(0, first - 1))} disabled={first === 0} aria-label="รูปก่อนหน้า" data-testid="product-images-prev">
            <ChevronLeft className="h-5 w-5" aria-hidden />
          </button>
        )}
        <div
          className={`grid min-w-0 flex-1 grid-cols-3 gap-3 transition-all rounded-xl ${
            imgDragOver ? "ring-2 ring-primary ring-offset-2 bg-primary/5" : ""
          }`}
          data-testid="product-images-strip"
          onDragOver={e => { e.preventDefault(); setImgDragOver(true); }}
          onDragLeave={() => setImgDragOver(false)}
          onDrop={e => { e.preventDefault(); setImgDragOver(false); handleImageFiles(e.dataTransfer.files); }}
        >
          {tiles.map(i => {
            const img = images[i];
            if (img) {
              return (
                <div key={img.id} data-testid="product-image-tile" data-index={i} className="relative group aspect-square rounded-xl overflow-hidden border-2 border-slate-200">
                  {/* eslint-disable-next-line @next/next/no-img-element -- base64 preview of a new upload or the saved photo's API URL, next/image cannot optimise them */}
                  <img src={imageSrc(img)} alt={img.name} className="w-full h-full object-cover" />
                  <span className="absolute bottom-2 right-2 rounded-full bg-black/55 px-1.5 text-[10px] font-semibold text-white">{i + 1}</span>
                  {/* Cover badge */}
                  {img.isCover && (
                    <div className="absolute top-2 left-2 flex items-center gap-1 bg-amber-400 text-amber-900 text-[10px] font-bold px-1.5 py-0.5 rounded-full shadow">
                      <Crown className="w-2.5 h-2.5" /> หน้าปก
                    </div>
                  )}
                  {/* Hover overlay */}
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity flex items-center justify-center gap-2">
                    {!img.isCover && (
                      <button type="button" onClick={() => setCoverImage(img.id)} className="w-8 h-8 rounded-full bg-amber-400 hover:bg-amber-500 flex items-center justify-center shadow" title="ตั้งเป็นหน้าปก" aria-label={`ตั้งรูปที่ ${i + 1} เป็นหน้าปก`}>
                        <Crown className="w-4 h-4 text-amber-900" />
                      </button>
                    )}
                    <button type="button" onClick={() => removeImage(img.id)} className="w-8 h-8 rounded-full bg-rose-500 hover:bg-rose-600 flex items-center justify-center shadow" title="ลบรูป" aria-label={`ลบรูปที่ ${i + 1}`}>
                      <Trash2 className="w-4 h-4 text-white" />
                    </button>
                  </div>
                </div>
              );
            }
            if (i === images.length && !full) {
              return (
                <button
                  key="add"
                  type="button"
                  onClick={pickFiles}
                  data-testid="product-images-add-tile"
                  className="aspect-square rounded-xl border-2 border-dashed border-slate-300 hover:border-primary hover:bg-primary/5 flex flex-col items-center justify-center gap-2 text-slate-400 hover:text-primary transition-colors cursor-pointer"
                >
                  <Upload className="w-7 h-7" />
                  <span className="text-xs font-medium">{images.length === 0 ? "เพิ่มรูปภาพ" : "เพิ่มรูปอีก"}</span>
                  <span className="text-[10px]">{MAX_PRODUCT_IMAGES - images.length} ช่องเหลือ</span>
                </button>
              );
            }
            return <div key={`empty-${i}`} className="aspect-square rounded-xl border-2 border-dashed border-slate-100 bg-slate-50/50" />;
          })}
        </div>
        {maxStart > 0 && (
          <button type="button" className={arrow} onClick={() => setStart(Math.min(maxStart, first + 1))} disabled={first >= maxStart} aria-label="รูปถัดไป" data-testid="product-images-next">
            <ChevronRight className="h-5 w-5" aria-hidden />
          </button>
        )}
      </div>

      <input
        ref={imgInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={e => { handleImageFiles(e.target.files); e.target.value = ""; }}
      />

      <div className="flex items-start gap-2 rounded-lg bg-sky-50 border border-sky-100 px-3 py-2 text-xs text-sky-700">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <p>ลากวางรูปที่นี่ได้เลย · รูปถูกบีบอัดและบันทึกลงฐานข้อมูลเมื่อกดบันทึกสินค้า</p>
      </div>
      {editing && (
        <PhotoEditDialog
          photos={images.map((img, i) => ({ id: img.id, src: imageSrc(img) ?? "", thumb: img.thumbDataUrl || img.thumbUrl || imageSrc(img) || "", label: img.name || `รูปที่ ${i + 1}` }))}
          onApply={applyEdits}
          onClose={() => setEditing(false)}
        />
      )}
    </FormSection>
  );
}
