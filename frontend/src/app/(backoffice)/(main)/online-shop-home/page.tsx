'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Pencil, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { BANNER_LINK_KINDS, BANNER_LINK_LABEL, SHOP_HOME_LIMITS, normalizeShopKeywords, type BannerLink, type BannerLinkKind } from '@shared/shop-home';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusChip } from '@/components/ui/status-chip';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { PageTitleIcon } from '@/components/layout/NavIcon';
import { OnlineShopSettingsTabs } from '@/components/online-shop/OnlineShopSettingsTabs';
import { HomeSectionsCard } from '@/components/online-shop/HomeSectionsCard';
import type { ShopHomeSections } from '@shared/shop-home';
import { apiFetch, getApiBaseUrl, getAuthToken } from '@/lib/api';
import { askConfirm } from '@/lib/ask-dialog';

interface AdminBanner {
  id: string;
  title: string | null;
  link: BannerLink;
  linkName: string | null;
  isActive: boolean;
  imageUrl: string;
}
interface HomeSettings {
  banners: AdminBanner[];
  keywords: string[];
  /** which categories / สินค้าใหม่ the shop home shows (docs/online-shop-photos-home-visibility.md) */
  homeSections?: ShopHomeSections;
}
interface Category {
  id: string;
  name: string;
  isActive?: boolean;
}

/** Banner pictures: cropped to 2:1 in the middle and saved as a 1200 × 600 JPEG (what the shop shows). */
const BANNER_W = 1200;
const BANNER_H = 600;
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

async function bannerFileToDataUrl(file: File): Promise<string> {
  if (!PICTURE_TYPES.includes(file.type)) throw new Error('กรุณาเลือกรูป JPG, PNG หรือ WebP');
  if (file.size > 15 * 1024 * 1024) throw new Error('ไฟล์ใหญ่เกินไป (สูงสุด 15 MB)');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('เปิดไฟล์รูปไม่ได้'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = BANNER_W;
    canvas.height = BANNER_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('เปิดไฟล์รูปไม่ได้');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, BANNER_W, BANNER_H);
    const scale = Math.max(BANNER_W / img.width, BANNER_H / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (BANNER_W - w) / 2, (BANNER_H - h) / 2, w, h);
    let out = canvas.toDataURL('image/jpeg', 0.85);
    if (out.length > SHOP_HOME_LIMITS.bannerMaxDataUrl) out = canvas.toDataURL('image/jpeg', 0.7);
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A back-office picture behind the login (an <img> cannot send the staff token): fetched, shown from memory. */
function AuthImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    const token = getAuthToken();
    fetch(`${getApiBaseUrl()}${src.replace(/^\/api/, '')}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || !live) return;
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [src]);
  // eslint-disable-next-line @next/next/no-img-element -- a blob URL fetched with the staff token, next/image adds nothing
  return url ? <img src={url} alt={alt} className={className} /> : <div className={`${className} bg-slate-100`} aria-label={alt} />;
}

function linkText(b: { link: BannerLink; linkName: string | null }) {
  if (b.link.kind === 'none') return 'ไม่ลิงก์';
  if (b.link.kind === 'search') return `ค้นหา "${b.link.value}"`;
  if (b.link.kind === 'category') return `หมวด ${b.linkName ?? '(ไม่พบหมวด)'}`;
  return `สินค้า ${b.linkName ?? '(ไม่พบสินค้า)'}`;
}

/**
 * หน้าแรกร้านออนไลน์ (owner 2026-12-10, docs/online-shop-home.md): the pictures that slide at the top of the LINE
 * shop's home page (each may open a category, a search or one product) and the popular search words under the search
 * box. Banner changes save at once; the words save with "บันทึก" / Ctrl+S.
 */
export default function OnlineShopHomePage() {
  const [data, setData] = useState<HomeSettings | null>(null);
  const [words, setWords] = useState<string[]>([]);
  const [newWord, setNewWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<AdminBanner | 'new' | null>(null);
  const [cats, setCats] = useState<Category[]>([]);

  const take = useCallback((r: HomeSettings) => {
    setData(r);
    setWords(r.keywords);
  }, []);

  useEffect(() => {
    apiFetch<HomeSettings>('/online-shop/home').then(take, (e) => toast.error(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'));
    apiFetch<Category[]>('/categories').then(
      (r) => setCats(r.filter((c) => c.isActive !== false)),
      () => setCats([]),
    );
  }, [take]);

  const dirty = !!data && JSON.stringify(data.keywords) !== JSON.stringify(words);

  const saveWords = useCallback(async () => {
    if (!dirty || busy) return;
    setBusy(true);
    try {
      const r = await apiFetch<HomeSettings>('/online-shop/home/keywords', { method: 'PUT', body: JSON.stringify({ keywords: words }) });
      setData(r);
      setWords(r.keywords);
      toast.success('บันทึกคำค้นยอดนิยมแล้ว');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }, [dirty, busy, words]);

  // Ctrl+S = บันทึกคำค้น (the banner window has its own save)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
        e.preventDefault();
        void saveWords();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveWords, editing]);

  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  const addWord = () => {
    const next = normalizeShopKeywords([...words, newWord]);
    if (next.length === words.length) {
      if (newWord.trim()) toast.error(words.length >= SHOP_HOME_LIMITS.maxKeywords ? `ใส่ได้สูงสุด ${SHOP_HOME_LIMITS.maxKeywords} คำ` : 'มีคำนี้แล้ว');
      return;
    }
    setWords(next);
    setNewWord('');
  };
  const moveWord = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= words.length) return;
    const next = [...words];
    [next[i], next[j]] = [next[j], next[i]];
    setWords(next);
  };

  const call = async (fn: () => Promise<HomeSettings>, ok: string) => {
    setBusy(true);
    try {
      const r = await fn();
      setData((d) => ({ banners: r.banners, keywords: d?.keywords ?? r.keywords }));
      toast.success(ok);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  const toggle = (b: AdminBanner) =>
    call(() => apiFetch<HomeSettings>(`/online-shop/home/banners/${b.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: !b.isActive }) }), b.isActive ? 'ซ่อนแบนเนอร์แล้ว' : 'แสดงแบนเนอร์แล้ว');
  const remove = async (b: AdminBanner) => {
    if (!(await askConfirm({ title: 'ลบแบนเนอร์นี้?', description: b.title || linkText(b), confirmLabel: 'ลบ', danger: true }))) return;
    await call(() => apiFetch<HomeSettings>(`/online-shop/home/banners/${b.id}`, { method: 'DELETE' }), 'ลบแบนเนอร์แล้ว');
  };
  const move = (i: number, d: -1 | 1) => {
    if (!data) return;
    const ids = data.banners.map((b) => b.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void call(() => apiFetch<HomeSettings>('/online-shop/home/banners/order', { method: 'POST', body: JSON.stringify({ ids }) }), 'เปลี่ยนลำดับแล้ว');
  };

  const full = !!data && data.banners.length >= SHOP_HOME_LIMITS.maxBanners;

  return (
    <div className="page-shell">
      <div className="min-w-0">
        <h1 className="page-title">
          <PageTitleIcon href="/online-shop-home" /> หน้าแรกร้านออนไลน์
        </h1>
        <p className="page-subtitle">รูปแบนเนอร์ที่เลื่อนอยู่บนสุดของร้าน LINE คำค้นยอดนิยมใต้ช่องค้นหา และสินค้าที่แสดงในหน้าแรก</p>
        <div className="mt-2"><OnlineShopSettingsTabs /></div>
      </div>

      {!data ? (
        <p className="text-sm text-slate-500">กำลังโหลด…</p>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
          <section className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="banners-title" data-testid="home-banners">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="banners-title" className="section-title">
                แบนเนอร์ ({data.banners.length}/{SHOP_HOME_LIMITS.maxBanners})
              </h2>
              <Button onClick={() => setEditing('new')} disabled={full || busy} data-testid="banner-add" title={full ? `มีได้สูงสุด ${SHOP_HOME_LIMITS.maxBanners} รูป` : undefined}>
                <Plus className="mr-1.5 h-4 w-4" /> เพิ่มแบนเนอร์
              </Button>
            </div>
            <p className="text-[12.5px] leading-snug text-slate-500">
              รูปจะถูกตัดเป็นสัดส่วนกว้าง 2 : สูง 1 (แนะนำรูป 1200 × 600 จุด) เลื่อนเองทุก 5 วินาที ลูกค้ากดรูปแล้วไปที่ลิงก์ที่ตั้งไว้ · ไม่มีแบนเนอร์ = ไม่แสดงส่วนนี้
            </p>
            {data.banners.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">ยังไม่มีแบนเนอร์</p>
            ) : (
              <ol className="space-y-2">
                {data.banners.map((b, i) => (
                  <li key={b.id} className={`flex flex-wrap items-center gap-3 rounded-lg border p-2 ${b.isActive ? 'border-slate-200' : 'border-dashed border-slate-300 bg-slate-50'}`} data-testid="banner-row">
                    <AuthImage src={b.imageUrl} alt={b.title || `แบนเนอร์ ${i + 1}`} className={`aspect-[2/1] w-40 shrink-0 rounded-md object-cover ${b.isActive ? '' : 'opacity-50'}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{b.title || <span className="text-slate-400">(ไม่มีชื่อ)</span>}</p>
                      <p className="truncate text-[13px] text-slate-600">{linkText(b)}</p>
                      {!b.isActive && <StatusChip tone="neutral">ซ่อนอยู่</StatusChip>}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button variant="outline" size="icon" onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label="เลื่อนขึ้น" title="เลื่อนขึ้น">
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button variant="outline" size="icon" onClick={() => move(i, 1)} disabled={busy || i === data.banners.length - 1} aria-label="เลื่อนลง" title="เลื่อนลง">
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button variant="outline" size="icon" onClick={() => void toggle(b)} disabled={busy} aria-label={b.isActive ? 'ซ่อน' : 'แสดง'} title={b.isActive ? 'ซ่อน' : 'แสดง'} data-testid="banner-toggle">
                        {b.isActive ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </Button>
                      <Button variant="outline" size="icon" onClick={() => setEditing(b)} disabled={busy} aria-label="แก้ไข" title="แก้ไข" data-testid="banner-edit">
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="outline" size="icon" onClick={() => void remove(b)} disabled={busy} aria-label="ลบ" title="ลบ" className="text-red-700" data-testid="banner-delete">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="words-title" data-testid="home-keywords">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="words-title" className="section-title">
                คำค้นยอดนิยม ({words.length}/{SHOP_HOME_LIMITS.maxKeywords})
              </h2>
              <div className="flex items-center gap-2">
                {dirty ? <StatusChip tone="warning">ยังไม่ได้บันทึก</StatusChip> : <StatusChip tone="success">บันทึกแล้ว</StatusChip>}
                <Button onClick={() => void saveWords()} disabled={!dirty || busy} title="บันทึก (Ctrl+S)" data-testid="keywords-save">
                  <Save className="mr-1.5 h-4 w-4" /> บันทึก
                </Button>
              </div>
            </div>
            <p className="text-[12.5px] leading-snug text-slate-500">แสดงเป็นปุ่มใต้ช่องค้นหาตามลำดับนี้ ลูกค้ากดแล้วค้นหาคำนั้นทันที · ไม่มีคำ = ไม่แสดงแถวนี้</p>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                addWord();
              }}
            >
              <Input
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                maxLength={SHOP_HOME_LIMITS.keywordMaxLength}
                placeholder="พิมพ์คำแล้วกด Enter เช่น ห่วงยาง"
                aria-label="คำค้นใหม่"
                data-testid="keyword-input"
                disabled={words.length >= SHOP_HOME_LIMITS.maxKeywords}
              />
              <Button type="submit" variant="outline" disabled={!newWord.trim() || words.length >= SHOP_HOME_LIMITS.maxKeywords}>
                <Plus className="mr-1 h-4 w-4" /> เพิ่ม
              </Button>
            </form>
            {words.length > 0 && (
              <ol className="space-y-2" data-testid="keyword-list">
                {words.map((w, i) => (
                  <li key={w} className="flex items-center gap-2 rounded-lg border border-slate-200 py-1 pl-3 pr-1">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{w}</span>
                    <Button variant="ghost" size="icon" onClick={() => moveWord(i, -1)} disabled={i === 0} aria-label={`เลื่อน ${w} ขึ้น`}>
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => moveWord(i, 1)} disabled={i === words.length - 1} aria-label={`เลื่อน ${w} ลง`}>
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => setWords(words.filter((x) => x !== w))} aria-label={`ลบ ${w}`} className="text-red-700">
                      <X className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <div className="min-w-0 xl:col-span-2">
            <HomeSectionsCard initial={data.homeSections} cats={cats} />
          </div>
        </div>
      )}

      {editing && (
        <BannerDialog
          banner={editing === 'new' ? null : editing}
          cats={cats}
          onClose={() => setEditing(null)}
          onSaved={(r) => {
            setData((d) => ({ banners: r.banners, keywords: d?.keywords ?? r.keywords }));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

/** Add / edit one banner: picture, name (for the owner and screen readers), where a tap goes. Ctrl+S saves. */
function BannerDialog({ banner, cats, onClose, onSaved }: { banner: AdminBanner | null; cats: Category[]; onClose: () => void; onSaved: (r: HomeSettings) => void }) {
  const [picture, setPicture] = useState<string | null>(null);
  const [title, setTitle] = useState(banner?.title ?? '');
  const [kind, setKind] = useState<BannerLinkKind>(banner?.link.kind ?? 'none');
  const [value, setValue] = useState(banner?.link.value ?? '');
  const [productName, setProductName] = useState(banner?.link.kind === 'product' ? banner.linkName ?? '' : '');
  const [found, setFound] = useState<{ id: string; name: string; sku?: string }[] | null>(null);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      setPicture(await bannerFileToDataUrl(f));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เปิดไฟล์รูปไม่ได้');
    }
  };

  const findProducts = async () => {
    try {
      const r = await apiFetch<{ items: { id: string; name: string; sku?: string }[] }>(`/online-shop/card-layout/sample?q=${encodeURIComponent(q.trim())}`);
      setFound(r.items);
    } catch {
      setFound([]);
    }
  };

  const ready = (banner || picture) && (kind === 'none' || value.trim());
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    const body: Record<string, unknown> = { title, link: { kind, value: kind === 'none' ? '' : value } };
    if (picture) body.dataUrl = picture;
    try {
      const r = banner
        ? await apiFetch<HomeSettings>(`/online-shop/home/banners/${banner.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await apiFetch<HomeSettings>('/online-shop/home/banners', { method: 'POST', body: JSON.stringify(body) });
      toast.success(banner ? 'บันทึกแบนเนอร์แล้ว' : 'เพิ่มแบนเนอร์แล้ว');
      onSaved(r);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  };

  /** Enter moves to the next field (Shift+Enter back), never saves by accident; Ctrl+S saves. */
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
      e.preventDefault();
      void save();
      return;
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'combobox' || t.dataset.enterSearch) return;
    e.preventDefault();
    const stops = Array.from(form.current?.querySelectorAll<HTMLElement>('input:not([disabled]):not([type=file]), button[data-stop]:not([disabled])') ?? []).filter(
      (el) => !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked),
    );
    const here = stops.indexOf(t);
    stops[here + (e.shiftKey ? -1 : 1)]?.focus();
  };

  const preview = picture ?? null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-32px)] overflow-y-auto sm:max-w-xl" data-testid="banner-dialog">
        <DialogHeader>
          <DialogTitle>{banner ? 'แก้ไขแบนเนอร์' : 'เพิ่มแบนเนอร์'}</DialogTitle>
        </DialogHeader>
        <form
          ref={form}
          onKeyDown={onKey}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-4"
        >
          <div className="space-y-2">
            <div className="aspect-[2/1] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- a data URL made in the browser
                <img src={preview} alt="ตัวอย่างแบนเนอร์" className="h-full w-full object-cover" />
              ) : banner ? (
                <AuthImage src={banner.imageUrl} alt="รูปแบนเนอร์ปัจจุบัน" className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-slate-500">ยังไม่ได้เลือกรูป</div>
              )}
            </div>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} data-testid="banner-file" tabIndex={-1} />
            <Button type="button" variant="outline" onClick={() => file.current?.click()} data-stop>
              <ImagePlus className="mr-1.5 h-4 w-4" /> {banner || picture ? 'เปลี่ยนรูป' : 'เลือกรูป'}
            </Button>
          </div>

          <label className="block space-y-1">
            <span className="text-sm font-medium text-slate-700">ชื่อแบนเนอร์ (ไม่บังคับ ใช้ให้ร้านจำได้และอ่านออกเสียงให้ผู้พิการทางสายตา)</span>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={SHOP_HOME_LIMITS.bannerTitleMax} placeholder="เช่น โปรหน้าร้อน" data-testid="banner-title" autoFocus={!!banner} />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700">กดรูปแล้วไปที่</legend>
            <div className="flex flex-wrap gap-2" data-testid="banner-link-kind">
              {BANNER_LINK_KINDS.map((k) => (
                <label
                  key={k}
                  className={`inline-flex h-9 cursor-pointer items-center rounded-lg border px-3 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-sky-500 ${
                    kind === k ? 'border-sky-600 bg-sky-600 text-white' : 'border-slate-300 bg-white text-slate-800 hover:border-sky-400'
                  }`}
                >
                  <input
                    type="radio"
                    name="banner-link"
                    className="sr-only"
                    checked={kind === k}
                    onChange={() => {
                      setKind(k);
                      setValue(banner?.link.kind === k ? banner.link.value : '');
                      setProductName(banner?.link.kind === 'product' && k === 'product' ? banner.linkName ?? '' : '');
                    }}
                  />
                  {BANNER_LINK_LABEL[k]}
                </label>
              ))}
            </div>

            {kind === 'category' && (
              <SearchableSelect ariaLabel="หมวดหมู่" value={value} onChange={setValue} placeholder="— เลือกหมวดหมู่ —" testId="banner-category" options={cats.map((c) => ({ value: c.id, label: c.name }))} />
            )}
            {kind === 'search' && (
              <Input value={value} onChange={(e) => setValue(e.target.value)} maxLength={SHOP_HOME_LIMITS.linkValueMax} placeholder="คำที่จะค้นหา เช่น ห่วงยาง" aria-label="คำที่จะค้นหา" data-testid="banner-search" />
            )}
            {kind === 'product' && (
              <div className="space-y-2">
                {value && (
                  <p className="text-sm" data-testid="banner-product-chosen">
                    เลือกแล้ว: <b>{productName || value}</b>
                  </p>
                )}
                <div className="flex gap-2">
                  <div className="relative min-w-0 flex-1">
                    <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void findProducts();
                        }
                      }}
                      data-enter-search="1"
                      placeholder="ค้นหาชื่อ / รหัสสินค้า แล้วกด Enter"
                      aria-label="ค้นหาสินค้า"
                      className="pl-8"
                      data-testid="banner-product-search"
                    />
                  </div>
                  <Button type="button" variant="outline" onClick={() => void findProducts()}>
                    ค้นหา
                  </Button>
                </div>
                {found && (
                  <ul className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-1" data-testid="banner-product-results">
                    {found.length === 0 && <li className="p-2 text-sm text-slate-500">ไม่พบสินค้า</li>}
                    {found.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setValue(p.id);
                            setProductName(p.name);
                            setFound(null);
                          }}
                          className={`w-full rounded-md px-2 py-2 text-left text-sm hover:bg-sky-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 ${value === p.id ? 'bg-sky-100 font-semibold' : ''}`}
                        >
                          {p.name} {p.sku && <span className="text-slate-500">· {p.sku}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </fieldset>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={!ready || saving} title="บันทึก (Ctrl+S)" data-testid="banner-save" data-stop>
              <Save className="mr-1.5 h-4 w-4" /> {saving ? 'กำลังบันทึก…' : 'บันทึก'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
