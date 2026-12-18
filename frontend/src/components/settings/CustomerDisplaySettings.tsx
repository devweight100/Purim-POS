'use client';

import { useCallback, useEffect, useState } from 'react';
import { Tablet } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { apiFetch } from '@/lib/api';
import { formatListDateTime } from '@/lib/utils';

interface DisplayRow {
  id: string;
  label: string;
  terminalId: string;
  terminalName: string | null;
  connected: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  lastIp: string | null;
}

const btn = 'h-9 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50';

/**
 * ตั้งค่า > เครื่องพิมพ์และลิ้นชัก: every paired customer display (iPad) — which till, connected now, last seen —
 * rename and unpair (ADMIN / MANAGER, docs/customer-display-ipad.md). Pairing itself is done on the till.
 */
export function CustomerDisplaySettings() {
  const [rows, setRows] = useState<DisplayRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [removing, setRemoving] = useState<DisplayRow | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ devices: DisplayRow[] }>('/customer-display/devices');
      setRows(r.devices ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'โหลดรายการจอลูกค้าไม่ได้');
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const on = (ev: Event) => {
      if ((ev as CustomEvent<{ entity?: string }>).detail?.entity === 'customerDisplay') void load();
    };
    window.addEventListener('purim:realtime', on);
    return () => {
      clearTimeout(first);
      window.removeEventListener('purim:realtime', on);
    };
  }, [load]);

  const saveLabel = async () => {
    if (!editing) return;
    const label = editing.label.trim();
    if (!label) return toast.error('กรุณาใส่ชื่อจอ');
    try {
      await apiFetch(`/customer-display/devices/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ label }) });
      setEditing(null);
      toast.success('เปลี่ยนชื่อจอแล้ว');
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เปลี่ยนชื่อไม่สำเร็จ');
    }
  };

  const unpair = async () => {
    if (!removing) return;
    try {
      await apiFetch(`/customer-display/devices/${removing.id}`, { method: 'DELETE' });
      toast.success(`เลิกจับคู่ "${removing.label}" แล้ว ไอแพดจะกลับไปแสดงรหัสจับคู่`);
      setRemoving(null);
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เลิกจับคู่ไม่สำเร็จ');
    }
  };

  return (
    <Card className="bg-white border-slate-200 shadow-2xs mt-4" data-testid="customer-display-settings">
      <CardHeader className="pb-3 border-b border-slate-100">
        <CardTitle className="flex items-center text-lg text-slate-900 font-bold">
          <Tablet className="w-5 h-5 mr-2.5 text-sky-600" />
          จอลูกค้า (ไอแพด)
        </CardTitle>
        <CardDescription className="text-slate-500 text-xs">
          ไอแพดเปิด <strong className="text-slate-700">http://&lt;ที่อยู่เครื่องแม่&gt;:3000/customer-display</strong> แล้วจับคู่ที่เครื่องขาย: หน้าขาย &gt; ปุ่ม &quot;จอลูกค้า&quot; &gt; พิมพ์รหัส 6 หลักจากไอแพด
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        {error && <p className="text-sm text-red-600">{error}</p>}
        {rows && rows.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีจอลูกค้าที่จับคู่</p>}
        {rows && rows.length > 0 && (
          <div className="tbl-wrap">
            <table className="tbl" data-testid="customer-display-table">
              <thead>
                <tr>
                  <th>ชื่อจอ</th>
                  <th>เครื่องขาย</th>
                  <th>สถานะ</th>
                  <th>ใช้งานล่าสุด</th>
                  <th className="text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="font-medium">{r.label}</td>
                    <td>{r.terminalName ?? `#${r.terminalId.slice(0, 6).toUpperCase()}`}</td>
                    <td className={r.connected ? 'text-emerald-700' : 'text-slate-500'}>{r.connected ? 'เชื่อมต่ออยู่' : 'ไม่ได้เชื่อมต่อ'}</td>
                    <td className="text-slate-600">
                      {r.lastSeenAt ? formatListDateTime(r.lastSeenAt) : '-'}
                      {r.lastIp && <span className="text-slate-400"> · {r.lastIp}</span>}
                    </td>
                    <td>
                      <div className="flex justify-end gap-2">
                        <button type="button" className={btn} onClick={() => setEditing({ id: r.id, label: r.label })}>เปลี่ยนชื่อ</button>
                        <button type="button" className={`${btn} hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700`} onClick={() => setRemoving(r)}>เลิกจับคู่</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="bg-white sm:max-w-md">
          <DialogTitle className="text-base font-bold text-slate-900">เปลี่ยนชื่อจอลูกค้า</DialogTitle>
          <DialogDescription className="text-sm text-slate-600">ชื่อที่ใช้ดูในรายการนี้และบนปุ่มจอลูกค้าของเครื่องขาย</DialogDescription>
          <form onSubmit={(e) => { e.preventDefault(); void saveLabel(); }} className="flex flex-col gap-3">
            <input
              autoFocus
              maxLength={60}
              value={editing?.label ?? ''}
              onChange={(e) => setEditing((p) => (p ? { ...p, label: e.target.value } : p))}
              className="h-10 rounded-xl border border-slate-300 px-3 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
              aria-label="ชื่อจอ"
            />
            <div className="flex justify-end gap-2">
              <button type="button" className={btn} onClick={() => setEditing(null)}>ยกเลิก</button>
              <button type="submit" className="h-9 rounded-lg bg-sky-600 px-4 text-sm font-bold text-white hover:bg-sky-700">บันทึก</button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={removing !== null} onOpenChange={(o) => { if (!o) setRemoving(null); }}>
        <DialogContent className="bg-white sm:max-w-md">
          <DialogTitle className="text-base font-bold text-slate-900">เลิกจับคู่ &quot;{removing?.label}&quot;?</DialogTitle>
          <DialogDescription className="text-sm text-slate-600">ไอแพดเครื่องนี้จะหยุดแสดงรายการขาย และกลับไปแสดงรหัสจับคู่ใหม่</DialogDescription>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className={btn} onClick={() => setRemoving(null)}>ยกเลิก</button>
            <button type="button" autoFocus onClick={() => void unpair()} className="h-9 rounded-lg bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700">เลิกจับคู่</button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
