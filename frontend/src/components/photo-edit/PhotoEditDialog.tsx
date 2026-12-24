"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { askConfirm } from "@/lib/ask-dialog";
import { exportPhoto, loadImage } from "@/lib/photo-edit/render";
import { PhotoWorkspace } from "./PhotoWorkspace";
import { usePhotoEdits, type EditorPhoto } from "./usePhotoEdits";

export type EditedPhotos = Record<string, { dataUrl: string; thumbDataUrl: string }>;

/** Edit the photos of one product inside the product form; the result goes back to the form (saved with the form). */
export function PhotoEditDialog({ photos, onApply, onClose }: {
  photos: EditorPhoto[];
  onApply: (edited: EditedPhotos) => void;
  onClose: () => void;
}) {
  const state = usePhotoEdits();
  const stageRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const count = state.editedIds.length;

  const close = async () => {
    if (busy) return;
    if (count && !(await askConfirm({ title: "ทิ้งที่แต่งไว้?", description: `แต่งไว้ ${count} รูป ยังไม่ได้กด "ใช้รูปที่แต่ง"`, confirmLabel: "ทิ้ง", cancelLabel: "แต่งต่อ", danger: true }))) return;
    onClose();
  };

  const apply = async () => {
    setBusy(true);
    try {
      const out: EditedPhotos = {};
      for (const p of photos) if (state.editedIds.includes(p.id)) out[p.id] = exportPhoto(await loadImage(p.src), state.of(p.id));
      onApply(out);
      toast.success(`แต่งรูปแล้ว ${count} รูป กดบันทึกสินค้าเพื่อเก็บ`);
    } catch {
      toast.error("แต่งรูปไม่สำเร็จ: เปิดรูปไม่ได้ กรุณาลองใหม่");
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) void close(); }}>
      <DialogContent
        data-testid="photo-edit-dialog"
        initialFocus={stageRef}
        // Enter here must not reach the product form behind (React events pass through portals)
        onKeyDown={(e) => { if (e.key === "Enter") e.stopPropagation(); }}
        className="flex h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto bg-white p-4 text-slate-900 sm:max-w-6xl lg:overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-10 text-lg font-bold">
            <ImageIcon className="h-5 w-5 text-primary" aria-hidden /> ปิดราคา / แต่งรูปสินค้า
          </DialogTitle>
        </DialogHeader>
        <PhotoWorkspace photos={photos} state={state} stageRef={stageRef} />
        <DialogFooter className="mx-0 mb-0 shrink-0 flex-row items-center justify-end gap-btn border-0 bg-transparent p-0">
          <Button variant="outline" onClick={() => void close()} disabled={busy}>ยกเลิก</Button>
          <Button onClick={() => void apply()} disabled={!count || busy} data-testid="photo-apply">
            {busy ? "กำลังแต่งรูป..." : `ใช้รูปที่แต่ง${count ? ` (${count})` : ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
