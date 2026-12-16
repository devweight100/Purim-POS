"use client";

/**
 * Restore from a backup file (ตั้งค่า > ระบบ > สำรองข้อมูล), docs/full-backup-restore.md.
 * 1. a file chosen on this computer is uploaded first (progress bar);
 * 2. the server tells what the file holds, the admin types their password and ticks the warning;
 * 3. progress of every step until the server is back; then everyone signs in again.
 * Keyboard: the password field has the focus, Enter starts (only once the warning is ticked), Esc closes
 * (not while the restore runs).
 */
import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Loader2, MinusCircle, RotateCcw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  formatBytes,
  fullBackupService,
  type RestoreInspect,
  type RestoreStatus,
  type RestoreStep,
} from "@/lib/backup-service";
import { formatListDateTime } from "@/lib/utils";
import { useAuthStore } from "@/lib/store/auth-store";
import { clearCachedProducts } from "@/lib/offline-db";

export type RestoreSource = { fileName: string } | { file: File };

type Phase = "upload" | "loading" | "confirm" | "running" | "done" | "failed";

const COUNT_LABELS: [string, string][] = [
  ["products", "สินค้า"],
  ["orders", "บิลขาย"],
  ["customers", "ลูกค้า"],
  ["suppliers", "ผู้จำหน่าย"],
  ["purchaseOrders", "ใบสั่งซื้อ"],
  ["users", "ผู้ใช้"],
];

function StepIcon({ state }: { state: RestoreStep["state"] }) {
  if (state === "done") return <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />;
  if (state === "running") return <Loader2 className="w-4 h-4 text-sky-600 animate-spin shrink-0" />;
  if (state === "failed") return <XCircle className="w-4 h-4 text-rose-600 shrink-0" />;
  if (state === "skipped") return <MinusCircle className="w-4 h-4 text-slate-400 shrink-0" />;
  return <Circle className="w-4 h-4 text-slate-300 shrink-0" />;
}

export function RestoreDialog({ source, onClose }: { source: RestoreSource | null; onClose: (changed: boolean) => void }) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [sent, setSent] = useState({ done: 0, total: 0 });
  const [info, setInfo] = useState<RestoreInspect | null>(null);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState<RestoreStatus | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const logout = useAuthStore((s) => s.logout);

  // a new source: upload it (when it is a file on this computer), then ask the server what it holds
  const [seen, setSeen] = useState<RestoreSource | null>(null);
  if (source !== seen) {
    setSeen(source);
    setPhase("file" in (source || {}) ? "upload" : "loading");
    setInfo(null);
    setError("");
    setPassword("");
    setAgreed(false);
    setStatus(null);
    setSent({ done: 0, total: 0 });
  }

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    const run = async () => {
      try {
        let fileName: string;
        if ("file" in source) {
          fileName = await fullBackupService.upload(source.file, (done, total) => {
            if (!cancelled) setSent({ done, total });
          });
          if (cancelled) return;
          setPhase("loading");
        } else {
          fileName = source.fileName;
        }
        const res = await fullBackupService.inspect(fileName);
        if (cancelled) return;
        setInfo(res);
        setPhase("confirm");
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "อ่านไฟล์สำรองไม่ได้");
        setPhase("failed");
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [source]);

  useEffect(() => {
    if (phase === "confirm") setTimeout(() => passwordRef.current?.focus(), 50);
  }, [phase]);

  // follow the restore; the server is briefly unreachable while it restarts at the end
  useEffect(() => {
    if (phase !== "running") return;
    let stop = false;
    const tick = async () => {
      const st = await fullBackupService.status();
      if (stop) return;
      if (st) {
        setStatus(st);
        if (st.state === "done" && !st.restarting) {
          setPhase("done");
          return;
        }
        if (st.state === "failed") {
          setError(st.message);
          setPhase("failed");
          return;
        }
      }
      setTimeout(tick, 1500);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [phase]);

  const canStart = phase === "confirm" && !!info && !info.newerThanProgram && agreed && password.length > 0 && !starting;

  const start = async () => {
    if (!canStart || !info) return;
    setStarting(true);
    setError("");
    try {
      await fullBackupService.start(info.fileName, password);
      setPhase("running");
    } catch (err) {
      setError(err instanceof Error ? err.message : "เริ่มกู้คืนไม่สำเร็จ");
      setPassword("");
      passwordRef.current?.focus();
    } finally {
      setStarting(false);
    }
  };

  const signInAgain = async () => {
    await clearCachedProducts().catch(() => undefined); // the product list on this machine is from before
    logout();
    window.location.replace("/login"); // full reload: every store on this page holds data from before
  };

  const busy = phase === "upload" || phase === "running";
  const pct = sent.total ? Math.floor((sent.done / sent.total) * 100) : 0;

  return (
    <Dialog
      open={!!source}
      onOpenChange={(open) => {
        if (!open && !busy && phase !== "done") onClose(phase === "failed" && !!status);
      }}
    >
      <DialogContent
        className="sm:max-w-lg bg-white border border-slate-200 p-6 rounded-2xl shadow-xl"
        data-testid="restore-dialog"
        showCloseButton={!busy && phase !== "done"}
      >
        <DialogHeader className="space-y-2">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <RotateCcw className="w-5 h-5 text-amber-600" /> กู้คืนข้อมูลจากไฟล์สำรอง
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-600">
            {"fileName" in (source || {}) ? (source as { fileName: string }).fileName : (source as { file?: File } | null)?.file?.name}
          </DialogDescription>
        </DialogHeader>

        {phase === "upload" && (
          <div className="space-y-2 py-2" data-testid="restore-upload">
            <div className="text-sm text-slate-700">กำลังส่งไฟล์ไปที่เครื่องแม่... {pct}%</div>
            <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} />
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {formatBytes(sent.done)} / {formatBytes(sent.total)}
            </div>
          </div>
        )}

        {phase === "loading" && (
          <div className="flex items-center gap-2 py-4 text-sm text-slate-600">
            <Loader2 className="w-4 h-4 animate-spin" /> กำลังตรวจไฟล์...
          </div>
        )}

        {phase === "confirm" && info && (
          <div className="space-y-3 py-1">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5" data-testid="restore-info">
              <div className="font-bold text-slate-800">
                {info.kind === "full" ? "ไฟล์สำรองข้อมูลทั้งหมด (ฐานข้อมูล + รูปสินค้า + การตั้งค่า)" : "ไฟล์สำรองฐานข้อมูลอย่างเดียว"}
              </div>
              <div className="text-slate-600">
                สำรองเมื่อ <span className="font-bold tabular-nums">{formatListDateTime(info.createdAt)}</span> • {formatBytes(info.sizeBytes)}
                {info.appVersion ? ` • โปรแกรม ${info.appVersion}` : ""}
              </div>
              {info.kind === "full" && (
                <>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-700">
                    {COUNT_LABELS.filter(([k]) => info.counts?.[k] !== undefined).map(([k, label]) => (
                      <span key={k}>
                        {label} <span className="font-bold tabular-nums">{info.counts?.[k]?.toLocaleString("th-TH")}</span>
                      </span>
                    ))}
                    <span>
                      รูป <span className="font-bold tabular-nums">{(info.photoCount ?? 0).toLocaleString("th-TH")}</span>
                    </span>
                  </div>
                  {info.lastSaleAt && (
                    <div className="text-slate-600">
                      บิลขายล่าสุดในไฟล์: <span className="font-bold tabular-nums">{formatListDateTime(info.lastSaleAt)}</span>
                    </div>
                  )}
                </>
              )}
              {info.kind === "database" && <div className="text-slate-600">รูปสินค้าและการตั้งค่าของเครื่องนี้จะคงเดิม</div>}
            </div>

            {info.newerThanProgram ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 font-bold" data-testid="restore-newer">
                ไฟล์นี้มาจากโปรแกรมเวอร์ชันใหม่กว่าเครื่องนี้ — อัปเดตโปรแกรมก่อน (มอนิเตอร์ร้าน &gt; อัปเดตระบบ) แล้วค่อยกู้คืน
              </div>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="w-4 h-4" /> ข้อมูลปัจจุบันทั้งหมดจะถูกแทนที่ด้วยข้อมูลในไฟล์นี้
                </div>
                <div>
                  ระหว่างกู้คืน (ประมาณ 1-10 นาที) ทุกเครื่องขายใช้งานกับเซิร์ฟเวอร์ไม่ได้ — ควรทำตอนร้านปิด ระบบจะสำรองข้อมูลปัจจุบันไว้ให้ก่อนเสมอ
                  (ย้อนกลับได้จากไฟล์ &quot;ก่อนกู้คืน&quot;) เสร็จแล้วทุกคนต้องเข้าสู่ระบบใหม่
                </div>
              </div>
            )}

            {!info.newerThanProgram && (
              <>
                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 w-4 h-4 accent-rose-600"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    data-testid="restore-agree"
                  />
                  เข้าใจแล้ว ต้องการแทนที่ข้อมูลปัจจุบันด้วยไฟล์นี้
                </label>
                <div className="space-y-1">
                  <label htmlFor="restore-password" className="text-xs font-bold text-slate-700 block">
                    รหัสผ่านของคุณ (ยืนยันตัวตน)
                  </label>
                  <Input
                    id="restore-password"
                    ref={passwordRef}
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void start();
                      }
                    }}
                  />
                </div>
              </>
            )}
            {error && <div className="text-xs font-bold text-rose-600">{error}</div>}
          </div>
        )}

        {(phase === "running" || phase === "done" || (phase === "failed" && status)) && (
          <div className="space-y-2 py-1" data-testid="restore-progress">
            <ul className="space-y-1.5">
              {(status?.steps || []).map((s) => (
                <li key={s.key} className="flex items-start gap-2 text-sm">
                  <StepIcon state={s.state} />
                  <div className="min-w-0">
                    <div className={s.state === "pending" ? "text-slate-400" : "text-slate-800"}>{s.label}</div>
                    {s.message && <div className="text-xs text-slate-500 break-all">{s.message}</div>}
                  </div>
                </li>
              ))}
            </ul>
            {phase === "running" && !status && (
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin" /> กำลังเริ่ม...
              </div>
            )}
            {phase === "running" && <div className="text-xs text-slate-500">ห้ามปิดเครื่องแม่ระหว่างนี้ หน้าจอนี้จะแจ้งเมื่อเสร็จ</div>}
          </div>
        )}

        {phase === "done" && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 font-bold" data-testid="restore-done">
            กู้คืนข้อมูลเสร็จแล้ว — กดเข้าสู่ระบบใหม่ (เครื่องขายอื่นๆ ให้เข้าสู่ระบบใหม่ด้วย)
          </div>
        )}
        {phase === "failed" && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 font-bold" data-testid="restore-failed">
            {error || "กู้คืนไม่สำเร็จ"}
          </div>
        )}

        <DialogFooter className="flex sm:justify-between gap-2 pt-2">
          {phase === "done" ? (
            <Button className="w-full sm:w-auto sm:ml-auto bg-emerald-600 hover:bg-emerald-700 text-white" onClick={signInAgain} autoFocus>
              เข้าสู่ระบบใหม่
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={() => onClose(phase === "failed" && !!status)} className="w-full sm:w-auto">
                {phase === "failed" ? "ปิด" : "ยกเลิก"}
              </Button>
              {(phase === "confirm" || phase === "loading") && (
                <Button
                  variant="destructive"
                  disabled={!canStart}
                  onClick={start}
                  className="w-full sm:w-auto bg-rose-600 hover:bg-rose-700 text-white gap-1.5 disabled:opacity-50"
                  data-testid="restore-start"
                >
                  {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                  เริ่มกู้คืน
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
