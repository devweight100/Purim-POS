'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Monitor, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DraftNumberInput } from '@/components/ui/draft-number-input';
import { apiFetch } from '@/lib/api';
import { askConfirm } from '@/lib/ask-dialog';
import { errorText } from '@/lib/api-error';
import { ROW_NAV_CLASS, useRowNav } from '@/lib/use-row-nav';
import type { ApiStoreSettings } from '@/lib/types';
import { displayMediaService, isVideoKind, MEDIA_ACCEPT, moveId, type DisplayMediaItem } from '@/lib/customer-display/media-service';

const DEFAULT_IDLE_SEC = 30;

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * ตั้งค่า > จอลูกค้า (ADMIN / MANAGER): the ads the customer display (Android second screen) plays while the till is
 * idle, plus the idle delay and "ads beside the cart during a sale". Everything saves as soon as it is changed.
 * Keyboard: ↑/↓ between rows, Alt+↑ / Alt+↓ moves the row, Tab reaches each row's fields and buttons.
 */
export function CustomerDisplaySettings() {
  const [items, setItems] = useState<DisplayMediaItem[] | null>(null);
  const [idleSec, setIdleSec] = useState(DEFAULT_IDLE_SEC);
  const [adsDuringSale, setAdsDuringSale] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const nav = useRowNav(items?.length ?? 0, () => {});

  const reload = useCallback(async () => {
    try {
      setItems((await displayMediaService.list()).items);
    } catch (e) {
      toast.error(errorText(e) || 'โหลดรายการโฆษณาไม่สำเร็จ');
      setItems((cur) => cur ?? []);
    }
  }, []);

  useEffect(() => {
    displayMediaService.list().then(
      (r) => setItems(r.items),
      (e) => {
        toast.error(errorText(e) || 'โหลดรายการโฆษณาไม่สำเร็จ');
        setItems([]);
      },
    );
    apiFetch<ApiStoreSettings>('/settings').then(
      (s) => {
        if (typeof s.customerDisplayIdleSec === 'number') setIdleSec(s.customerDisplayIdleSec);
        if (typeof s.customerDisplayAdsDuringSale === 'boolean') setAdsDuringSale(s.customerDisplayAdsDuringSale);
      },
      (e) => toast.error(errorText(e) || 'โหลดการตั้งค่าไม่สำเร็จ'),
    );
  }, []);

  const saveSetting = async (patch: { customerDisplayIdleSec?: number; customerDisplayAdsDuringSale?: boolean }) => {
    try {
      await displayMediaService.saveSettings(patch);
      toast.success('บันทึกการตั้งค่าจอลูกค้าแล้ว');
    } catch (e) {
      toast.error(`บันทึกไม่สำเร็จ: ${errorText(e) || ''}`);
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        try {
          await displayMediaService.upload(file);
          toast.success(`เพิ่มโฆษณา ${file.name} แล้ว`);
        } catch (e) {
          toast.error(errorText(e) || `อัปโหลด ${file.name} ไม่สำเร็จ`);
        }
      }
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
      await reload();
    }
  };

  const patchItem = async (id: string, patch: { durationSec?: number; isActive?: boolean }) => {
    setItems((cur) => cur?.map((m) => (m.id === id ? { ...m, ...patch } : m)) ?? cur);
    try {
      await displayMediaService.update(id, patch);
    } catch (e) {
      toast.error(errorText(e) || 'บันทึกไม่สำเร็จ');
      await reload();
    }
  };

  const move = async (index: number, delta: -1 | 1) => {
    if (!items) return;
    const ids = moveId(items.map((m) => m.id), index, delta);
    if (ids.every((id, i) => id === items[i].id)) return;
    setItems(ids.map((id) => items.find((m) => m.id === id)!));
    nav.setActiveIndex(index + delta);
    try {
      await displayMediaService.reorder(ids);
    } catch (e) {
      toast.error(errorText(e) || 'เปลี่ยนลำดับไม่สำเร็จ');
      await reload();
    }
  };

  const remove = async (item: DisplayMediaItem) => {
    if (!(await askConfirm({ title: `ลบโฆษณา "${item.originalName}"?`, description: 'ไฟล์จะถูกลบออกจากเครื่องแม่ข่าย ย้อนกลับไม่ได้', confirmLabel: 'ลบโฆษณา', danger: true }))) return;
    try {
      await displayMediaService.remove(item.id);
      await reload();
    } catch (e) {
      toast.error(errorText(e) || 'ลบไม่สำเร็จ');
    }
  };

  const rowKeys = (index: number) => {
    const props = nav.rowProps(index);
    return {
      ...props,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        if (e.altKey && e.target === e.currentTarget && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          void move(index, e.key === 'ArrowUp' ? -1 : 1);
          return;
        }
        props.onKeyDown(e);
      },
    };
  };

  return (
    <div className="max-w-5xl space-y-5" role="tabpanel" data-testid="cd-settings">
      <Card className="bg-white border-slate-200 shadow-2xs">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="flex items-center gap-2 text-lg text-slate-900 font-bold">
            <Monitor className="w-5 h-5 text-sky-600" /> จอลูกค้า (หน้าจอที่สองของเครื่องคิดเงิน Android)
          </CardTitle>
          <CardDescription className="text-slate-500 text-xs">มีผลกับทุกเครื่องทันทีที่เปลี่ยน ไม่ต้องกดบันทึก</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-4 text-sm">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <label className="flex items-center gap-2 font-semibold text-slate-800">
              <span>เริ่มแสดงโฆษณาเมื่อไม่มีการใช้งาน (วินาที)</span>
              <DraftNumberInput
                aria-label="เริ่มแสดงโฆษณาเมื่อไม่มีการใช้งาน (วินาที)"
                data-testid="cd-idle-sec"
                className="w-24 text-right"
                value={idleSec}
                min={5}
                max={3600}
                integer
                onCommit={(v) => {
                  setIdleSec(v);
                  void saveSetting({ customerDisplayIdleSec: v });
                }}
              />
            </label>
            <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                data-testid="cd-ads-during-sale"
                checked={adsDuringSale}
                onChange={(e) => {
                  setAdsDuringSale(e.target.checked);
                  void saveSetting({ customerDisplayAdsDuringSale: e.target.checked });
                }}
                className="w-5 h-5 rounded text-sky-600 focus:ring-sky-500"
              />
              แสดงโฆษณาระหว่างคิดเงิน
            </label>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-white border-slate-200 shadow-2xs">
        <CardHeader className="pb-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <CardTitle className="text-lg text-slate-900 font-bold">โฆษณาบนจอลูกค้า</CardTitle>
              <CardDescription className="text-slate-500 text-xs">
                รูป JPG / PNG / WebP ไม่เกิน 10 MB · วิดีโอ MP4 ไม่เกิน 100 MB (เล่นแบบไม่มีเสียง) · ↑/↓ เลือกแถว · Alt+↑ / Alt+↓ ย้ายลำดับ
              </CardDescription>
            </div>
            <div>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept={MEDIA_ACCEPT}
                data-testid="cd-upload-input"
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => void upload(e.target.files)}
              />
              <Button type="button" disabled={uploading} onClick={() => fileInput.current?.click()} data-testid="cd-upload" className="bg-sky-600 hover:bg-sky-700 text-white gap-2 cursor-pointer">
                <Upload className="w-4 h-4" /> {uploading ? 'กำลังอัปโหลด…' : 'เพิ่มรูป / วิดีโอ'}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <table className="tbl w-full">
            <thead>
              <tr>
                <th className="text-left">ตัวอย่าง</th>
                <th className="text-left">ชนิด</th>
                <th className="text-left">เวลาแสดง</th>
                <th className="text-center">เปิดใช้</th>
                <th className="text-center">ลำดับ</th>
                <th className="text-right">
                  <span className="sr-only">ลบ</span>
                </th>
              </tr>
            </thead>
            <tbody {...nav.bodyProps}>
              {items === null && (
                <tr><td colSpan={6} className="tbl-empty">กำลังโหลด...</td></tr>
              )}
              {items?.length === 0 && (
                <tr><td colSpan={6} className="tbl-empty">ยังไม่มีโฆษณา กดปุ่ม “เพิ่มรูป / วิดีโอ” เพื่ออัปโหลด</td></tr>
              )}
              {items?.map((m, i) => {
                const video = isVideoKind(m.kind);
                return (
                  <tr
                    key={m.id}
                    data-testid="cd-row"
                    data-name={m.originalName}
                    {...rowKeys(i)}
                    className={`${ROW_NAV_CLASS} ${m.isActive ? '' : 'text-slate-500'}`}
                  >
                    <td>
                      <div className="flex items-center gap-3 min-w-0">
                        {video ? (
                          <video src={m.url} muted preload="metadata" className="h-12 w-20 shrink-0 rounded border border-slate-200 bg-slate-100 object-cover" />
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element -- ad file served by the API, size unknown
                          <img src={m.url} alt="" className="h-12 w-20 shrink-0 rounded border border-slate-200 bg-slate-100 object-cover" />
                        )}
                        <span className="min-w-0">
                          <span className="block truncate max-w-64 font-medium text-slate-800">{m.originalName}</span>
                          <span className="block text-xs text-slate-500">{formatSize(m.sizeBytes)}</span>
                        </span>
                      </div>
                    </td>
                    <td>{video ? 'วิดีโอ' : 'รูปภาพ'}</td>
                    <td>
                      {video ? (
                        <span className="text-slate-500">ตามความยาววิดีโอ</span>
                      ) : (
                        <span className="flex items-center gap-2">
                          <DraftNumberInput
                            aria-label="เวลาแสดง (วินาที)"
                            className="w-20 text-right"
                            value={m.durationSec}
                            min={3}
                            max={120}
                            integer
                            onCommit={(v) => void patchItem(m.id, { durationSec: v })}
                          />
                          วินาที
                        </span>
                      )}
                    </td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label="เปิดใช้"
                        checked={m.isActive}
                        onChange={(e) => void patchItem(m.id, { isActive: e.target.checked })}
                        className="w-5 h-5 rounded text-sky-600 focus:ring-sky-500"
                      />
                    </td>
                    <td>
                      <div className="flex justify-center gap-2">
                        <Button type="button" variant="outline" size="icon" aria-label="เลื่อนขึ้น" title="เลื่อนขึ้น (Alt+↑)" disabled={i === 0} onClick={() => void move(i, -1)}>
                          <ArrowUp className="w-4 h-4" />
                        </Button>
                        <Button type="button" variant="outline" size="icon" aria-label="เลื่อนลง" title="เลื่อนลง (Alt+↓)" disabled={i === items.length - 1} onClick={() => void move(i, 1)}>
                          <ArrowDown className="w-4 h-4" />
                        </Button>
                      </div>
                    </td>
                    <td>
                      <div className="flex justify-end">
                        <Button type="button" variant="outline" size="icon" aria-label="ลบ" title="ลบโฆษณา" className="text-rose-700 border-rose-300" onClick={() => void remove(m)}>
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
