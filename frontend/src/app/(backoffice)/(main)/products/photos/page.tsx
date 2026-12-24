"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Download, FolderOpen, Save, X } from "lucide-react";
import { PageTitleIcon } from "@/components/layout/NavIcon";
import { PhotoWorkspace } from "@/components/photo-edit/PhotoWorkspace";
import { usePhotoEdits, type EditorPhoto } from "@/components/photo-edit/usePhotoEdits";
import { errorMessage } from "@/components/products/product-helpers";
import { ProductSearchPicker } from "@/components/products/ProductSearchPicker";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { askConfirm } from "@/lib/ask-dialog";
import { NO_EDITS, type PhotoEdits } from "@/lib/photo-edit/ops";
import { exportJpeg, exportPhoto, loadImage } from "@/lib/photo-edit/render";
import { getPhotoEditProducts, setPhotoEditProducts } from "@/lib/photo-edit/selection";
import { makeZip } from "@/lib/photo-edit/zip";
import { useProductStore } from "@/lib/store/product-store";

interface SavedPhoto { id: string; url: string; thumbUrl: string }
interface ProductPhotos { id: string; name: string; sku: string; images: SavedPhoto[] }

/** `productId`: a photo of a product (saved back to it); without it: a picture file from this computer (download only) */
interface PagePhoto extends EditorPhoto { productId?: string; fileName: string }

/** POST /products/photos takes up to 500 products */
const CHUNK = 500;
let fileSeq = 0;

async function fetchPhotos(ids: string[]): Promise<{ photos: PagePhoto[]; without: number }> {
  const rows: ProductPhotos[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    rows.push(...await apiFetch<ProductPhotos[]>("/products/photos", { method: "POST", body: JSON.stringify({ ids: ids.slice(i, i + CHUNK) }) }));
  }
  return {
    without: rows.filter((p) => p.images.length === 0).length,
    photos: rows.flatMap((p) => p.images.map((img, i) => ({
      id: img.id, src: img.url, thumb: img.thumbUrl, productId: p.id,
      label: p.images.length > 1 ? `${p.name} (รูปที่ ${i + 1})` : p.name,
      fileName: `${p.name}${p.images.length > 1 ? ` ${i + 1}` : ""}.jpg`,
    }))),
  };
}

function download(data: Uint8Array<ArrayBuffer>, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * ปิดราคา / แต่งรูปหลายใบ (docs/product-photo-edit.md): photos of the products ticked on /products (or searched here),
 * or picture files from the computer. Product photos are saved back one by one; any of them can be downloaded.
 */
export default function ProductPhotosPage() {
  const router = useRouter();
  const [photos, setPhotos] = useState<PagePhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const state = usePhotoEdits();

  const edited = photos.filter((p) => state.editedIds.includes(p.id));
  const toSave = edited.filter((p) => p.productId);

  const add = useCallback((list: PagePhoto[]) =>
    setPhotos((prev) => [...prev, ...list.filter((n) => !prev.some((p) => p.id === n.id))]), []);

  useEffect(() => {
    let live = true;
    const ids = getPhotoEditProducts();
    (ids.length ? fetchPhotos(ids) : Promise.resolve({ photos: [], without: 0 }))
      .then((r) => {
        if (!live) return;
        add(r.photos);
        if (r.without) toast.info(`ข้ามสินค้าที่ยังไม่มีรูป ${r.without.toLocaleString()} รายการ`);
      })
      .catch((err) => { if (live) toast.error(`เปิดรูปสินค้าไม่สำเร็จ: ${errorMessage(err) || "เกิดข้อผิดพลาด"}`); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [add]);

  // keep unsaved work: ask before leaving the browser tab
  const dirty = edited.length > 0;
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [dirty]);

  const confirmDrop = async () => !dirty || askConfirm({
    title: "ทิ้งที่แต่งไว้?", description: `มี ${edited.length.toLocaleString()} รูปที่แต่งแล้วแต่ยังไม่ได้บันทึก`, confirmLabel: "ทิ้ง", cancelLabel: "แต่งต่อ", danger: true,
  });

  const addProduct = async (id: string, name: string) => {
    try {
      const r = await fetchPhotos([id]);
      if (!r.photos.length) { toast.info(`${name} ยังไม่มีรูป`); return; }
      setPhotoEditProducts([...new Set([...getPhotoEditProducts(), id])]);
      add(r.photos);
    } catch (err) {
      toast.error(`เปิดรูปสินค้าไม่สำเร็จ: ${errorMessage(err) || "เกิดข้อผิดพลาด"}`);
    }
  };

  const addFiles = (files: FileList | null) => {
    const pictures = Array.from(files ?? []).filter((f) => f.type.startsWith("image/"));
    add(pictures.map((f) => {
      const src = URL.createObjectURL(f);
      return { id: `file-${++fileSeq}`, src, thumb: src, label: f.name, fileName: `${f.name.replace(/\.[^.]+$/, "")}.jpg` };
    }));
  };

  const clear = async () => {
    if (!(await confirmDrop())) return;
    photos.forEach((p) => { if (!p.productId) URL.revokeObjectURL(p.src); });
    state.forget(photos.map((p) => p.id));
    setPhotos([]);
    setPhotoEditProducts([]);
  };

  const save = async () => {
    if (busy || !toSave.length) return;
    const ok = await askConfirm({
      title: `บันทึกรูปที่แต่งแล้ว ${toSave.length.toLocaleString()} รูป?`,
      description: "รูปใหม่จะแทนรูปเดิมของสินค้าทันที ทั้งหน้าขายและร้านออนไลน์\nรูปเดิมจะเรียกคืนจากระบบไม่ได้ ถ้าอยากเก็บไว้ ให้กด \"เก็บรูปเดิม\" ก่อน",
      confirmLabel: "บันทึก",
    });
    if (!ok) return;
    let saved = 0;
    const failed: string[] = [];
    for (const [i, p] of toSave.entries()) {
      setBusy(`กำลังบันทึก ${i + 1}/${toSave.length}`);
      try {
        const body = exportPhoto(await loadImage(p.src), state.of(p.id));
        const now = await apiFetch<SavedPhoto>(`/products/photos/${encodeURIComponent(p.id)}/replace`, { method: "POST", body: JSON.stringify(body) });
        state.forget([p.id]);
        setPhotos((prev) => prev.map((x) => (x.id === p.id ? { ...x, id: now.id, src: now.url, thumb: now.thumbUrl } : x)));
        saved++;
      } catch (err) {
        failed.push(`${p.label}: ${errorMessage(err) || "เกิดข้อผิดพลาด"}`);
      }
    }
    setBusy(null);
    if (saved) {
      toast.success(`บันทึกรูปแล้ว ${saved.toLocaleString()} รูป`);
      void useProductStore.getState().refreshIfLoaded();
    }
    if (failed.length) toast.error(`บันทึกไม่สำเร็จ ${failed.length.toLocaleString()} รูป (ยังอยู่ในรายการ กดบันทึกอีกครั้งได้)`, { description: failed.slice(0, 3).join("\n"), duration: 15_000 });
  };

  /** The given pictures as one JPEG, or a ZIP when there are several. */
  const saveFiles = async (list: PagePhoto[], editsOf: (id: string) => PhotoEdits, zipName: string) => {
    if (busy || !list.length) return;
    try {
      const files: { name: string; data: Uint8Array }[] = [];
      for (const [i, p] of list.entries()) {
        setBusy(`กำลังเตรียมไฟล์ ${i + 1}/${list.length}`);
        files.push({ name: p.fileName, data: await exportJpeg(await loadImage(p.src), editsOf(p.id)) });
      }
      if (files.length === 1) download(new Uint8Array(files[0].data), "image/jpeg", files[0].name);
      else download(makeZip(files), "application/zip", zipName);
      toast.success(`ดาวน์โหลด ${files.length.toLocaleString()} รูปแล้ว`);
    } catch (err) {
      toast.error(`ดาวน์โหลดไม่สำเร็จ: ${errorMessage(err) || "เกิดข้อผิดพลาด"}`);
    } finally {
      setBusy(null);
    }
  };

  // Ctrl+S = บันทึก
  const saveRef = useRef(save);
  useEffect(() => { saveRef.current = save; });
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyS") { e.preventDefault(); void saveRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      className="page-shell flex flex-col lg:h-dvh"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title"><PageTitleIcon href="/products" /> ปิดราคา / แต่งรูปหลายใบ</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => void confirmDrop().then((ok) => { if (ok) router.push("/products"); })} disabled={!!busy}><ArrowLeft /> กลับหน้าสินค้า</Button>
          <Button variant="outline" onClick={() => void saveFiles(edited, () => NO_EDITS, "รูปเดิมก่อนแต่ง.zip")} disabled={!dirty || !!busy} title="ดาวน์โหลดรูปเดิมของรูปที่แต่งแล้ว เก็บไว้ในเครื่อง" data-testid="photo-download-original"><Download /> เก็บรูปเดิม</Button>
          <Button variant="outline" onClick={() => void saveFiles(edited, state.of, "รูปที่แต่งแล้ว.zip")} disabled={!dirty || !!busy} title="ดาวน์โหลดรูปที่แต่งแล้วลงเครื่อง" data-testid="photo-download"><Download /> ดาวน์โหลดรูปที่แต่ง</Button>
          <Button onClick={() => void save()} disabled={!toSave.length || !!busy} title="บันทึกกลับไปที่สินค้า (Ctrl+S)" data-testid="photo-save"><Save /> {busy ?? `บันทึกเข้าสินค้า (${toSave.length.toLocaleString()})`}</Button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="min-w-[240px] max-w-xl flex-1">
          <ProductSearchPicker testId="photo-add-product" label="เพิ่มรูปจากสินค้า" placeholder="เพิ่มรูปจากสินค้า: ชื่อ / รหัส / บาร์โค้ด" onPick={(p) => void addProduct(p.id, p.name)} />
        </div>
        <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!!busy} data-testid="photo-add-files"><FolderOpen /> เลือกรูปจากเครื่อง</Button>
        {photos.length > 0 && <Button variant="outline" onClick={() => void clear()} disabled={!!busy} data-testid="photo-clear"><X /> ล้างรายการ</Button>}
        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" data-testid="photo-file-input" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
      </div>

      <div className={`flex min-h-0 flex-1 flex-col rounded-2xl border bg-white p-4 ${dragOver ? "border-primary ring-2 ring-primary" : "border-slate-200"}`} inert={!!busy}>
        {photos.length > 0 ? <PhotoWorkspace photos={photos} state={state} />
          : loading ? <p className="m-auto text-muted-foreground">กำลังเปิดรูป...</p>
          : (
            <div className="m-auto max-w-xl space-y-3 py-8 text-slate-700">
              <h2 className="section-title">เริ่มจากเลือกรูป</h2>
              <ul className="list-disc space-y-1.5 pl-5">
                <li><b className="font-medium">รูปของสินค้าในระบบ:</b> ค้นหาสินค้าด้านบน หรือไปหน้าสินค้า ติ๊กหลายรายการ แล้วกด &quot;ปิดราคา / แต่งรูป&quot;</li>
                <li><b className="font-medium">รูปในเครื่อง:</b> กด &quot;เลือกรูปจากเครื่อง&quot; หรือลากไฟล์มาวางที่หน้านี้ แต่งเสร็จแล้วดาวน์โหลดเก็บไว้ใช้</li>
              </ul>
            </div>
          )}
      </div>
    </div>
  );
}
