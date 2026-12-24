"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CopyCheck, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LOGO_SIZE, type LogoPlace } from "@/lib/photo-edit/ops";
import { loadImage } from "@/lib/photo-edit/render";
import { loadStoreSettings } from "@/lib/store-settings-storage";

const FALLBACK = "/brand/purim-logo.png";
const SPOTS = ["ซ้ายบน", "กลางบน", "ขวาบน", "ซ้ายกลาง", "กลางรูป", "ขวากลาง", "ซ้ายล่าง", "กลางล่าง", "ขวาล่าง"]
  .map((label, i) => ({ label, ax: (i % 3) / 2, ay: Math.floor(i / 3) / 2 }));

/** The logo to use: the shop's (ตั้งค่าร้าน, else the Purim one) until another picture is chosen from the computer. */
export function useLogo() {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    let live = true;
    const use = (img: HTMLImageElement) => { if (live) setImage((now) => now ?? img); };
    loadImage(loadStoreSettings().logoUrl || FALLBACK).catch(() => loadImage(FALLBACK)).then(use, () => undefined);
    return () => { live = false; };
  }, []);
  return { image, setImage };
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Settings of the logo watermark (docs/product-photo-edit.md). */
export function LogoPanel({ logo, shown, place, opacity, onPlace, onOpacity, onImage, onAll }: {
  logo: ReturnType<typeof useLogo>;
  /** the logo on this picture, or the one a click would put there */
  shown: HTMLImageElement | null;
  /** null = this picture has no logo yet */
  place: LogoPlace | null;
  opacity: number;
  onPlace: (change: Partial<LogoPlace>, group?: string) => void;
  onOpacity: (opacity: number) => void;
  onImage: (image: HTMLImageElement) => void;
  onAll?: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      const image = await loadImage(await readFile(file));
      logo.setImage(image);
      onImage(image);
    } catch {
      toast.error("เปิดไฟล์โลโก้นี้ไม่ได้ ใช้ไฟล์ PNG หรือ JPG");
    }
  };
  const at = (v: number, spot: number) => Math.abs(v - spot) < 0.02;
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 p-3" data-testid="photo-logo-panel">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 p-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- upload / file from the computer */}
          {shown && <img src={shown.src} alt="โลโก้ที่ใช้" className="max-h-full max-w-full object-contain" />}
        </div>
        <Button variant="outline" size="sm" className="flex-1" onClick={() => fileRef.current?.click()} title="ใช้โลโก้ไฟล์อื่น แนะนำ PNG พื้นหลังโปร่งใส" data-testid="photo-logo-choose">
          <ImagePlus /> ใช้โลโก้อื่น
        </Button>
        <input
          ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="photo-logo-file"
          onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }}
        />
      </div>
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="ตำแหน่งโลโก้">
        {SPOTS.map((s) => {
          const on = !!place && at(place.ax, s.ax) && at(place.ay, s.ay);
          return (
            <button key={s.label} type="button" aria-pressed={on} disabled={!shown} onClick={() => onPlace({ ax: s.ax, ay: s.ay })}
              className={`h-8 rounded-lg border text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary ${on ? "border-primary bg-primary/10 text-primary" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}>
              {s.label}
            </button>
          );
        })}
      </div>
      <Slider label="ขนาด" value={Math.round((place?.size ?? LOGO_SIZE.start) * 100)} min={LOGO_SIZE.min * 100} max={LOGO_SIZE.max * 100} disabled={!shown} onChange={(v) => onPlace({ size: v / 100 }, "logoSize")} />
      <Slider label="ความเข้ม" value={Math.round(opacity * 100)} min={10} max={100} disabled={!shown} onChange={(v) => onOpacity(v / 100)} />
      {onAll && (
        <Button variant="outline" size="sm" className="w-full" onClick={onAll} disabled={!place} title="ใส่โลโก้แบบเดียวกันให้ทุกรูป กรอบปิดราคาของแต่ละรูปไม่เปลี่ยน" data-testid="photo-logo-on-all">
          <CopyCheck /> ใส่โลโก้ทุกรูป
        </Button>
      )}
    </div>
  );
}

function Slider({ label, value, min, max, disabled, onChange }: { label: string; value: number; min: number; max: number; disabled: boolean; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-slate-700">
      <span className="w-14 shrink-0">{label}</span>
      <input type="range" min={min} max={max} step={5} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}
        aria-label={`${label}โลโก้`} className="h-6 min-w-0 flex-1 accent-primary" />
      <span className="w-9 shrink-0 text-right tabular-nums">{value}%</span>
    </label>
  );
}
