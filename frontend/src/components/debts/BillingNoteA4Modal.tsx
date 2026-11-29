'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Building2, Download, ExternalLink, FileText, MapPin, Phone, Printer, User } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import { fetchDebtPage } from '@/lib/debt-service';
import { buildA4Pdf, exportElementToPdf, printDocumentIframe } from '@/lib/pdf-print-service';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { formatCurrency, formatDocDate, formatDocDateTime, thaiBahtText } from '@/lib/utils';
import { A4FooterText, A4StoreHeader } from '@/components/common/A4StoreHeader';
import type { DebtRecord } from '@/lib/types';

interface OwingCustomerOption {
  customerId: string;
  name: string;
  phone: string;
  owed: number;
  bills: number;
}

interface BillingNoteA4ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialCustomerId?: string | null;
  initialCustomerName?: string | null;
  billedByName?: string;
}

const FIRST_PAGE_CAPACITY = 18;
const CONT_PAGE_CAPACITY = 26;
const SUMMARY_WEIGHT = 8;

export function paginateBillingBills(bills: DebtRecord[]): DebtRecord[][] {
  if (bills.length === 0) return [[]];
  const pages: DebtRecord[][] = [[]];
  let cap = FIRST_PAGE_CAPACITY;
  let used = 0;
  for (const b of bills) {
    if (pages[pages.length - 1].length > 0 && used + 1 > cap) {
      pages.push([]);
      cap = CONT_PAGE_CAPACITY;
      used = 0;
    }
    pages[pages.length - 1].push(b);
    used += 1;
  }
  if (used + SUMMARY_WEIGHT > cap && pages[pages.length - 1].length > 0) {
    pages.push([]);
  }
  return pages;
}

export function BillingNoteA4Modal({
  open,
  onOpenChange,
  initialCustomerId,
  billedByName = 'เจ้าหน้าที่ร้าน',
}: BillingNoteA4ModalProps) {
  const printRef = useRef<HTMLDivElement>(null);
  const customerSelectRef = useRef<HTMLSelectElement>(null);
  const [storeSettings] = useState(() => loadStoreSettings());
  const [customers, setCustomers] = useState<OwingCustomerOption[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [bills, setBills] = useState<DebtRecord[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(new Set());
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [loadedForCustomer, setLoadedForCustomer] = useState<string | null>(null);
  const loadingBills = Boolean(selectedCustomerId && loadedForCustomer !== selectedCustomerId);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCopy, setIsCopy] = useState(false);
  const [appointmentDate, setAppointmentDate] = useState('');
  const [note, setNote] = useState('');

  const [wasOpen, setWasOpen] = useState(false);
  if (open && !wasOpen) {
    setWasOpen(true);
    setIsCopy(false);
    setAppointmentDate('');
    setNote('');
    setLoadingCustomers(true);
    setLoadedForCustomer(null);
    setSelectedCustomerId(initialCustomerId || '');
    if (!initialCustomerId) {
      setBills([]);
      setSelectedOrderIds(new Set());
    }
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  // Load owing customers when opened
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch<{ data?: OwingCustomerOption[] }>('/debts/owing-customers?limit=200');
        if (cancelled) return;
        const list = Array.isArray(res?.data) ? res.data : [];
        setCustomers(list);
        const preferred =
          (initialCustomerId && list.some((c) => c.customerId === initialCustomerId) ? initialCustomerId : null) ||
          initialCustomerId ||
          list[0]?.customerId ||
          '';
        if (!preferred) {
          setBills([]);
          setSelectedOrderIds(new Set());
        }
        setSelectedCustomerId(preferred);
      } catch {
        if (!cancelled) {
          setCustomers([]);
          setSelectedCustomerId(initialCustomerId || '');
        }
      } finally {
        if (!cancelled) setLoadingCustomers(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, initialCustomerId]);

  // Load unpaid bills of the chosen customer
  useEffect(() => {
    if (!open || !selectedCustomerId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchDebtPage({
          page: 1,
          limit: 200,
          statusGroup: 'owing',
          customerId: selectedCustomerId,
          stats: false,
        });
        if (cancelled) return;
        const sorted = [...res.rows].sort(
          (a, b) => new Date(a.orderDate).getTime() - new Date(b.orderDate).getTime(),
        );
        setBills(sorted);
        setSelectedOrderIds(new Set(sorted.map((b) => b.orderId)));
      } catch {
        if (!cancelled) {
          setBills([]);
          setSelectedOrderIds(new Set());
          toast.error('ไม่สามารถโหลดรายการบิลค้างชำระของลูกหนี้ได้');
        }
      } finally {
        if (!cancelled) setLoadedForCustomer(selectedCustomerId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, selectedCustomerId]);

  const chosenBills = useMemo(
    () => bills.filter((b) => selectedOrderIds.has(b.orderId)),
    [bills, selectedOrderIds],
  );

  const pages = useMemo(() => paginateBillingBills(chosenBills), [chosenBills]);
  const pageCount = pages.length;
  const pageOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = 0;
    for (const p of pages) {
      offsets.push(acc);
      acc += p.length;
    }
    return offsets;
  }, [pages]);

  const firstBill = chosenBills[0] || bills[0] || null;
  const activeCustomerOpt = customers.find((c) => c.customerId === selectedCustomerId);
  const customerDisplayName =
    firstBill?.companyName || firstBill?.customerName || activeCustomerOpt?.name || 'ลูกหนี้';
  const customerContactName =
    firstBill?.companyName && firstBill?.customerName && firstBill.companyName !== firstBill.customerName
      ? firstBill.customerName
      : '';
  const customerAddress = firstBill?.taxAddress || '';
  const customerTaxId = firstBill?.taxId || '';
  const customerPhone = firstBill?.customerPhone || activeCustomerOpt?.phone || '';

  const totalFullAmount = useMemo(
    () => Math.round(chosenBills.reduce((s, b) => s + b.totalAmount, 0) * 100) / 100,
    [chosenBills],
  );
  const totalPaidAmount = useMemo(
    () => Math.round(chosenBills.reduce((s, b) => s + b.paidAmount, 0) * 100) / 100,
    [chosenBills],
  );
  const totalRemaining = useMemo(
    () => Math.round(chosenBills.reduce((s, b) => s + b.remainingDebt, 0) * 100) / 100,
    [chosenBills],
  );

  const issueDate = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const docNo = useMemo(() => {
    const y = issueDate.getFullYear();
    const m = String(issueDate.getMonth() + 1).padStart(2, '0');
    const d = String(issueDate.getDate()).padStart(2, '0');
    const code = (firstBill?.customerCode || selectedCustomerId.slice(0, 4) || '0001').toUpperCase();
    return `BN${String(y).slice(-2)}${m}${d}-${code}`;
  }, [issueDate, firstBill?.customerCode, selectedCustomerId]);

  const toggleBill = (orderId: string) => {
    setSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const toggleAllBills = () => {
    if (selectedOrderIds.size === bills.length) setSelectedOrderIds(new Set());
    else setSelectedOrderIds(new Set(bills.map((b) => b.orderId)));
  };

  const handlePrint = () => {
    if (!printRef.current || chosenBills.length === 0) return;
    printDocumentIframe(printRef.current, `ใบวางบิลรวม - ${customerDisplayName} (${docNo})`, 'a4');
  };

  const handleDownloadPdf = async () => {
    if (!printRef.current || chosenBills.length === 0) return;
    setIsGenerating(true);
    toast.loading('กำลังสร้างไฟล์ PDF ใบวางบิล...', { id: 'billing-note-pdf' });
    try {
      const ok = await exportElementToPdf(printRef.current, `BillingNote_${docNo}${isCopy ? '_COPY' : ''}.pdf`, 'a4');
      if (ok) toast.success('ดาวน์โหลดไฟล์ PDF ใบวางบิลเรียบร้อยแล้ว', { id: 'billing-note-pdf' });
      else toast.error('ไม่สามารถสร้างไฟล์ PDF ใบวางบิลได้', { id: 'billing-note-pdf' });
    } catch {
      toast.error('เกิดข้อผิดพลาดในการสร้าง PDF', { id: 'billing-note-pdf' });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleOpenTab = async () => {
    if (!printRef.current || chosenBills.length === 0) return;
    setIsGenerating(true);
    toast.loading('กำลังจัดเตรียมใบวางบิล A4...', { id: 'billing-note-tab' });
    try {
      const pdf = await buildA4Pdf(printRef.current);
      window.open(pdf.output('bloburl'), '_blank');
      toast.success('เปิดใบวางบิลในแท็บใหม่แล้ว', { id: 'billing-note-tab' });
    } catch {
      toast.error('ไม่สามารถเปิดแท็บ PDF ได้', { id: 'billing-note-tab' });
      handlePrint();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        initialFocus={customerSelectRef}
        data-testid="billing-note-a4-modal"
        className="w-[96vw] max-w-[1140px] sm:max-w-[1140px] max-h-[95vh] bg-slate-100 border-slate-300 text-slate-900 rounded-3xl p-4 sm:p-5 shadow-2xl flex flex-col overflow-hidden"
      >
        <DialogHeader className="pb-3 pr-12 border-b border-slate-200 shrink-0">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
            <div>
              <DialogTitle className="text-lg sm:text-xl font-extrabold flex items-center gap-2 text-slate-900">
                <FileText className="w-5 h-5 text-amber-600 shrink-0" />
                <span>เอกสารใบวางบิล / ใบแจ้งหนี้รวมหลายบิล (ขนาด A4)</span>
              </DialogTitle>
              <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-2">
                <span>เลือกลูกหนี้และติ๊กบิลค้างชำระที่ต้องการรวมในใบวางบิล</span>
                {pageCount > 1 && <span className="font-bold text-slate-800">({pageCount} หน้า)</span>}
                <span className="inline-flex rounded-md border border-slate-300 overflow-hidden align-middle">
                  {([false, true] as const).map((copy) => (
                    <button
                      key={String(copy)}
                      type="button"
                      onClick={() => setIsCopy(copy)}
                      className={`px-2 py-0.5 text-[11px] font-bold ${isCopy === copy ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'}`}
                    >
                      {copy ? 'สำเนา' : 'ต้นฉบับ'}
                    </button>
                  ))}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isGenerating || chosenBills.length === 0}
                onClick={handleOpenTab}
                className="h-9 px-3 text-xs font-bold border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>เปิดแท็บใหม่</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isGenerating || chosenBills.length === 0}
                onClick={handleDownloadPdf}
                className="h-9 px-3 text-xs font-bold border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>ดาวน์โหลด PDF</span>
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="billing-note-print-btn"
                disabled={isGenerating || chosenBills.length === 0}
                onClick={handlePrint}
                className="h-9 px-4 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-xl gap-1.5 shadow-sm"
              >
                <Printer className="w-4 h-4" />
                <span>พิมพ์ใบวางบิล A4 ({chosenBills.length} บิล)</span>
              </Button>
            </div>
          </div>
        </DialogHeader>

        {/* Controls Bar: Customer picker + Bill checklist + Appointment date / Note */}
        <div className="bg-white border border-slate-200 rounded-2xl p-3 my-2 shrink-0 space-y-2.5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
            <label className="md:col-span-5 block space-y-1">
              <span className="font-bold text-slate-700">เลือกลูกหนี้ที่ต้องการวางบิล</span>
              <select
                ref={customerSelectRef}
                aria-label="เลือกลูกหนี้ที่ต้องการวางบิล"
                data-testid="billing-note-customer-select"
                value={selectedCustomerId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedCustomerId(val);
                  if (!val) {
                    setBills([]);
                    setSelectedOrderIds(new Set());
                  }
                }}
                className="h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-bold text-slate-900 outline-none focus:border-amber-500"
              >
                {customers.length === 0 && (
                  <option value="">{loadingCustomers ? 'กำลังโหลดรายชื่อลูกหนี้...' : 'ไม่มีลูกหนี้ค้างชำระในระบบ'}</option>
                )}
                {customers.map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {c.name} ({c.bills} บิล · ค้าง {formatCurrency(c.owed)})
                  </option>
                ))}
              </select>
            </label>

            <label className="md:col-span-3 block space-y-1">
              <span className="font-bold text-slate-700">วันที่นัดรับชำระ (ถ้ามี)</span>
              <Input
                type="date"
                aria-label="วันที่นัดรับชำระ"
                value={appointmentDate}
                onChange={(e) => setAppointmentDate(e.target.value)}
                className="h-9 text-xs bg-white"
              />
            </label>

            <label className="md:col-span-4 block space-y-1">
              <span className="font-bold text-slate-700">หมายเหตุวางบิล (ถ้ามี)</span>
              <Input
                type="text"
                placeholder="เช่น โอนเข้าบัญชีกสิกรไทย / วางบิลประจำเดือน..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="h-9 text-xs bg-white"
              />
            </label>
          </div>

          {bills.length > 0 && (
            <div className="pt-1 border-t border-slate-100 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleAllBills}
                className="px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-bold text-[11px] text-slate-700"
              >
                {selectedOrderIds.size === bills.length ? 'ยกเลิกเลือกทั้งหมด' : `เลือกครบทุกบิล (${bills.length})`}
              </button>
              <div className="flex flex-wrap items-center gap-1.5 max-h-16 overflow-y-auto">
                {bills.map((b) => {
                  const checked = selectedOrderIds.has(b.orderId);
                  return (
                    <label
                      key={b.orderId}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer select-none ${
                        checked
                          ? 'border-amber-400 bg-amber-50 text-amber-950'
                          : 'border-slate-200 bg-white text-slate-500'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBill(b.orderId)}
                        className="accent-amber-600"
                      />
                      <span className="font-mono font-bold">{b.orderNumber}</span>
                      <span>({formatCurrency(b.remainingDebt)})</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* A4 Sheet Preview */}
        <div className="flex-1 overflow-y-auto overflow-x-auto p-2 sm:p-4 flex justify-center bg-slate-200/70 rounded-2xl border border-slate-300/80">
          {loadingBills ? (
            <div className="self-center text-sm font-bold text-slate-500 py-16">กำลังจัดเตรียมเอกสารใบวางบิล...</div>
          ) : chosenBills.length === 0 ? (
            <div className="self-center text-sm font-bold text-slate-500 py-16">
              กรุณาเลือกลูกหนี้และติ๊กบิลค้างชำระอย่างน้อย 1 บิลเพื่อแสดงใบวางบิล A4
            </div>
          ) : (
            <div ref={printRef} className="a4-preview-stack flex flex-col gap-4">
              {pages.map((pageBills, pageIdx) => {
                const isFirst = pageIdx === 0;
                const isLast = pageIdx === pageCount - 1;
                const copyBadge = (
                  <span className={`inline-block text-white text-[9.5px] font-bold px-1.5 py-0.5 rounded ${isCopy ? 'bg-slate-700' : 'bg-amber-700'}`}>
                    {isCopy ? 'สำเนา (COPY)' : 'ต้นฉบับ (ORIGINAL)'}
                  </span>
                );
                const emptyPadRows = pageCount === 1 && pageBills.length < 5 ? 5 - pageBills.length : 0;

                return (
                  <div
                    key={pageIdx}
                    className="a4-page a4-container w-[210mm] max-w-[210mm] shrink-0 min-h-[297mm] bg-white p-[10mm] shadow-xl text-slate-900 font-sans border border-slate-300 rounded-sm flex flex-col justify-between box-border"
                    style={{ width: '210mm', maxWidth: '210mm', minHeight: '297mm', boxSizing: 'border-box' }}
                  >
                    <div className="space-y-3">
                      {isFirst ? (
                        <>
                          <div className="flex flex-row justify-between items-start gap-4 pb-2.5 border-b-2 border-slate-800">
                            <A4StoreHeader settings={storeSettings} className="max-w-[440px]" />
                            <div className="text-right border-2 border-amber-700 bg-amber-50/70 p-2.5 rounded-xl min-w-[225px]">
                              <h3 className="text-base font-black text-amber-950 uppercase tracking-tight">ใบวางบิล / ใบแจ้งหนี้</h3>
                              <span className="text-[10.5px] font-extrabold text-amber-800 block">BILLING NOTE / STATEMENT</span>
                              <div className="flex gap-1 justify-end mt-1">
                                <span className="inline-block bg-slate-800 text-white text-[9.5px] font-bold px-1.5 py-0.5 rounded">
                                  รวม {chosenBills.length} บิล
                                </span>
                                {copyBadge}
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3 text-xs">
                            <div className="border border-slate-300 rounded-xl p-2.5 bg-slate-50/50 space-y-0.5">
                              <div className="font-extrabold text-slate-900 border-b border-slate-200 pb-1 flex items-center gap-1.5">
                                {firstBill?.customerType === 'COMPANY' ? (
                                  <Building2 className="w-3.5 h-3.5 text-indigo-600" />
                                ) : (
                                  <User className="w-3.5 h-3.5 text-sky-600" />
                                )}
                                <span className="text-[11px]">ลูกหนี้ / ผู้รับวางบิล (Customer)</span>
                              </div>
                              <div className="pt-0.5 space-y-0.5">
                                <div className="text-xs font-bold text-slate-900 break-words" data-testid="billing-note-customer-name">
                                  {customerDisplayName}
                                </div>
                                {customerContactName && (
                                  <div className="text-[10.5px] text-slate-700">ผู้ติดต่อ: {customerContactName}</div>
                                )}
                                {customerAddress && (
                                  <div className="text-slate-600 leading-tight flex items-start gap-1 text-[10.5px]">
                                    <MapPin className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                                    <span className="break-words">{customerAddress}</span>
                                  </div>
                                )}
                                {customerTaxId && (
                                  <div className="text-slate-700 text-[10.5px]">
                                    <b>เลขผู้เสียภาษี:</b> <span className="font-mono">{customerTaxId}</span>
                                  </div>
                                )}
                                {customerPhone && (
                                  <div className="text-slate-700 flex items-center gap-1 text-[10.5px]">
                                    <Phone className="w-3 h-3 text-slate-400" />
                                    <span>โทร: {customerPhone}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="border border-slate-300 rounded-xl p-2.5 bg-slate-50/50 space-y-0.5">
                              <div className="font-extrabold text-slate-900 border-b border-slate-200 pb-1 flex items-center gap-1.5">
                                <FileText className="w-3.5 h-3.5 text-amber-700" />
                                <span className="text-[11px]">รายละเอียดใบวางบิล (Billing Info)</span>
                              </div>
                              <div className="pt-0.5 space-y-1 text-[11px]">
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-semibold">เลขที่ใบวางบิล:</span>
                                  <span className="font-mono font-bold text-slate-900">{docNo}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-semibold">วันที่ออกใบวางบิล:</span>
                                  <span className="font-bold text-slate-800">{formatDocDateTime(issueDate)}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-semibold">จำนวนบิลที่วางบิล:</span>
                                  <span className="font-bold text-slate-900">{chosenBills.length} ใบ</span>
                                </div>
                                {appointmentDate && (
                                  <div className="flex justify-between">
                                    <span className="text-slate-500 font-semibold">กำหนดนัดชำระ:</span>
                                    <span className="font-bold text-amber-800">{formatDocDate(appointmentDate)}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-row justify-between items-end gap-4 pb-1.5 border-b-2 border-slate-800">
                          <div>
                            <h2 className="text-base font-black text-slate-900 leading-none">
                              {storeSettings.storeName || 'ร้านปุริม (Purim POS)'}
                            </h2>
                            <span className="text-[10.5px] text-slate-600">
                              ใบวางบิล <b className="font-mono">{docNo}</b> · ลูกหนี้: <b>{customerDisplayName}</b>
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10.5px] font-bold text-slate-700">(ต่อ) หน้า {pageIdx + 1}/{pageCount}</span>
                            {copyBadge}
                          </div>
                        </div>
                      )}

                      {pageBills.length > 0 && (
                        <div className="border border-slate-300 rounded-xl overflow-hidden bg-white">
                          <table className="w-full table-fixed text-left border-collapse text-[11px]">
                            <thead className="bg-slate-800 text-white font-bold">
                              <tr>
                                <th className="py-2 px-2 text-center w-[38px] border-r border-slate-700">#</th>
                                <th className="py-2 px-2.5 w-[130px] border-r border-slate-700">เลขที่บิลอ้างอิง</th>
                                <th className="py-2 px-2 text-center w-[92px] border-r border-slate-700">วันที่ซื้อ</th>
                                <th className="py-2 px-2 text-center w-[92px] border-r border-slate-700">วันครบกำหนด</th>
                                <th className="py-2 px-2 text-right w-[112px] border-r border-slate-700">ยอดเต็มตามบิล</th>
                                <th className="py-2 px-2 text-right w-[108px] border-r border-slate-700">ชำระแล้ว</th>
                                <th className="py-2 px-2.5 text-right">ยอดค้างชำระ (บาท)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200">
                              {pageBills.map((b, rowIdx) => {
                                const rowNumber = (pageOffsets[pageIdx] || 0) + rowIdx + 1;
                                return (
                                  <tr key={b.orderId} className={rowNumber % 2 === 1 ? 'bg-white' : 'bg-slate-50/60'} data-testid="billing-note-row">
                                    <td className="py-1.5 px-2 text-center text-slate-500 font-semibold border-r border-slate-200 tabular-nums">
                                      {rowNumber}
                                    </td>
                                    <td className="py-1.5 px-2.5 font-mono font-bold text-slate-900 border-r border-slate-200 break-all">
                                      {b.orderNumber}
                                    </td>
                                    <td className="py-1.5 px-2 text-center text-slate-700 border-r border-slate-200 tabular-nums">
                                      {formatDocDate(b.orderDate)}
                                    </td>
                                    <td className="py-1.5 px-2 text-center text-slate-700 border-r border-slate-200 tabular-nums">
                                      {b.dueDate ? formatDocDate(b.dueDate) : '-'}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-slate-800 border-r border-slate-200 tabular-nums">
                                      {formatCurrency(b.totalAmount)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-emerald-700 border-r border-slate-200 tabular-nums">
                                      {b.paidAmount > 0 ? formatCurrency(b.paidAmount) : '-'}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-right font-mono font-extrabold text-slate-900 tabular-nums">
                                      {formatCurrency(b.remainingDebt)}
                                    </td>
                                  </tr>
                                );
                              })}
                              {Array.from({ length: emptyPadRows }).map((_, idx) => (
                                <tr key={`pad-${idx}`} className="h-7">
                                  <td className="border-r border-slate-200" />
                                  <td className="border-r border-slate-200" />
                                  <td className="border-r border-slate-200" />
                                  <td className="border-r border-slate-200" />
                                  <td className="border-r border-slate-200" />
                                  <td className="border-r border-slate-200" />
                                  <td />
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {isLast && (
                        <div className="grid grid-cols-12 gap-3 text-xs pt-1 break-inside-avoid">
                          <div className="col-span-6 space-y-2">
                            <div className="bg-amber-50/70 p-2.5 rounded-xl border border-amber-200">
                              <span className="text-[10px] font-bold text-amber-900 block">
                                รวมยอดวางบิลตัวอักษร (Total Amount Due in Words):
                              </span>
                              <span className="text-xs font-black text-slate-900 leading-snug">
                                ({thaiBahtText(totalRemaining)})
                              </span>
                            </div>
                            <div className="border border-slate-200 rounded-xl p-2.5 bg-slate-50 text-[10.5px] text-slate-700 space-y-0.5">
                              {note.trim() && (
                                <p className="font-bold text-slate-900 break-words">หมายเหตุ: {note.trim()}</p>
                              )}
                              <p>
                                • ได้รับใบวางบิลตามรายการข้างต้นไว้ตรวจสอบถูกต้องแล้ว (เอกสารฉบับนี้ยังไม่ใช่ใบเสร็จรับเงิน)
                              </p>
                            </div>
                          </div>

                          <div className="col-span-6 border-2 border-slate-300 rounded-xl p-2.5 bg-slate-50/90 space-y-1 text-xs">
                            <div className="flex justify-between text-slate-700">
                              <span className="font-semibold">ยอดรวมตามบิลทั้งหมด ({chosenBills.length} บิล):</span>
                              <span className="font-mono font-bold text-slate-900">{formatCurrency(totalFullAmount)}</span>
                            </div>
                            <div className="flex justify-between text-emerald-700">
                              <span>หัก ยอดชำระแล้วสะสม:</span>
                              <span className="font-mono font-semibold">-{formatCurrency(totalPaidAmount)}</span>
                            </div>
                            <div className="flex justify-between items-center text-slate-900 pt-1.5 mt-1 border-t-2 border-slate-800 bg-white p-2.5 rounded-lg border border-amber-300 shadow-2xs">
                              <div>
                                <span className="text-xs font-black text-amber-950 block">รวมยอดวางบิลสุทธิ</span>
                                <span className="text-[9.5px] font-bold text-slate-500 block">TOTAL AMOUNT DUE</span>
                              </div>
                              <span className="font-mono text-xl font-black text-rose-700" data-testid="billing-note-grand-total">
                                {formatCurrency(totalRemaining)}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="pt-2 space-y-2">
                      {isLast && (
                        <>
                          <div className="pt-3 border-t border-slate-300 grid grid-cols-2 gap-8 text-xs text-center break-inside-avoid">
                            <div className="space-y-1.5">
                              <p className="text-slate-700 font-bold text-[11px]">ผู้รับวางบิล (Received By)</p>
                              <div className="pt-6 border-b border-slate-400 mx-auto w-3/4 border-dashed" />
                              <div className="text-[10px] text-slate-600 space-y-0.5">
                                <p>(....................................................................)</p>
                                <p>
                                  วันที่รับวางบิล: ...../...../....... · นัดชำระ:{' '}
                                  {appointmentDate ? formatDocDate(appointmentDate) : '...../...../.......'}
                                </p>
                              </div>
                            </div>
                            <div className="space-y-1.5">
                              <p className="text-slate-700 font-bold text-[11px]">ผู้วางบิล (Billed By)</p>
                              <div className="pt-6 border-b border-slate-400 mx-auto w-3/4 border-dashed" />
                              <div className="text-[10px] text-slate-600 space-y-0.5">
                                <p>({billedByName})</p>
                                <p>วันที่วางบิล: {formatDocDate(issueDate)}</p>
                              </div>
                            </div>
                          </div>
                          <A4FooterText settings={storeSettings} className="text-center text-[10px] text-slate-600" />
                        </>
                      )}
                      {pageCount > 1 && (
                        <div className="text-right text-[10px] text-slate-500 font-semibold">
                          หน้า {pageIdx + 1} / {pageCount}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-slate-200 flex justify-end shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="h-9 px-5 border-slate-300 text-slate-700 font-bold rounded-xl"
          >
            ปิดหน้าต่าง
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
