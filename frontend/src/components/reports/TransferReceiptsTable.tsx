'use client';

import { useMemo, useState } from 'react';
import { ArrowRightLeft, Download } from 'lucide-react';
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { formatCurrency, formatDocDateTime } from '@/lib/utils';
import { paymentMethodLabel } from '@/lib/receipt-mapper';
import type { TransferReceiptLine, TransferReceiptsReport } from '@/lib/reports-service';
import { downloadReport, type ExportColumn } from './report-export';

const KIND: Record<TransferReceiptLine['kind'], string> = { SALE: 'ขาย', DEBT: 'รับชำระหนี้', REFUND: 'โอนคืนเงิน' };
const ALL = '';
const UNKNOWN = '__unknown__';
const keyOf = (l: TransferReceiptLine) => l.bankAccountId ?? UNKNOWN;

/**
 * รายการเงินโอนเข้าบัญชี (owner 2026-12-30, docs/transfer-receipts-report.md): every transfer / QR of the range with
 * the customer and the account it went into, to tick off against each bank statement. Filter by account and by
 * customer / document; the shown lines and their total; Excel / CSV of what is shown.
 */
export function TransferReceiptsTable({ data, rangeLabel }: { data: TransferReceiptsReport; rangeLabel: string }) {
  const [account, setAccount] = useState(ALL);
  const [q, setQ] = useState('');

  const accounts = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const l of data.lines) {
      const k = keyOf(l);
      const cur = m.get(k) ?? { label: l.bankAccountId ? `${l.bankName} ${l.accountNumber}` : 'ไม่ระบุบัญชีธนาคาร', n: 0 };
      cur.n++;
      m.set(k, cur);
    }
    return [...m.entries()];
  }, [data.lines]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return data.lines.filter(
      (l) =>
        (account === ALL || keyOf(l) === account) &&
        (!t || [l.customerName, l.docNo, l.orderNumber, l.reference].some((v) => v && v.toLowerCase().includes(t))),
    );
  }, [data.lines, account, q]);
  const total = shown.reduce((s, l) => s + l.amount, 0);

  const exportShown = async (format: 'xlsx' | 'csv') => {
    const cols: ExportColumn<TransferReceiptLine>[] = [
      { header: 'ลำดับ', value: (_r, i) => i + 1 },
      { header: 'วันที่', value: (r) => formatDocDateTime(r.at) },
      { header: 'ประเภท', value: (r) => KIND[r.kind] },
      { header: 'เลขเอกสาร', value: (r) => r.docNo },
      { header: 'บิลขาย', value: (r) => r.orderNumber },
      { header: 'ลูกค้า', value: (r) => r.customerName },
      { header: 'ช่องทาง', value: (r) => paymentMethodLabel(r.method) },
      { header: 'ธนาคาร', value: (r) => r.bankName },
      { header: 'เลขบัญชี', value: (r) => r.accountNumber },
      { header: 'ชื่อบัญชี', value: (r) => r.accountName },
      { header: 'เลขอ้างอิง', value: (r) => r.reference },
      { header: 'ยอดเงิน', value: (r) => r.amount },
    ];
    await downloadReport(format, `รายการเงินโอนเข้าบัญชี_${rangeLabel}`, 'เงินโอนเข้าบัญชี', shown, cols);
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden" data-testid="transfer-receipts">
      <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap justify-between items-center gap-2">
        <div>
          <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
            <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
            <span>รายการเงินโอนเข้าบัญชี (ลูกค้าคนไหนโอนเข้าบัญชีไหน)</span>
          </span>
          <p className="text-xs text-slate-500 mt-0.5">ทุกครั้งที่รับโอน / QR จากการขายและรับชำระหนี้ (โอนคืนเงินเป็นยอดติดลบ) ใช้ติ๊กกับรายการเดินบัญชีของแต่ละธนาคาร</p>
        </div>
        <div className="flex w-full sm:w-auto flex-wrap items-center gap-2 print:hidden">
          <select
            aria-label="เลือกบัญชีที่รับเงิน"
            data-testid="transfer-receipts-account"
            className="h-9 w-full sm:w-auto max-w-full sm:max-w-xs rounded-md border border-slate-300 bg-white px-2 text-sm"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value={ALL}>ทุกบัญชี ({data.lines.length})</option>
            {accounts.map(([k, a]) => (
              <option key={k} value={k}>
                {a.label} ({a.n})
              </option>
            ))}
          </select>
          <Input
            aria-label="ค้นหาลูกค้า / เลขเอกสาร"
            data-testid="transfer-receipts-search"
            className="h-9 w-full sm:w-48"
            placeholder="ค้นหาลูกค้า / เลขเอกสาร"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Button type="button" variant="outline" size="sm" disabled={!shown.length} onClick={() => void exportShown('xlsx')}>
            <Download className="w-4 h-4" /> Excel
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
          <TableHeader>
            <TableRow>
              <TableHead className="text-center w-10">ลำดับ</TableHead>
              <TableHead className="text-left">วันที่</TableHead>
              <TableHead className="text-left">เอกสาร</TableHead>
              <TableHead className="text-left">ลูกค้า</TableHead>
              <TableHead data-narrow="hide" className="text-left">ช่องทาง</TableHead>
              <TableHead className="text-left">เข้าบัญชี</TableHead>
              <TableHead className="text-right">ยอดเงิน</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-slate-100">
            {shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="tbl-empty">
                  ไม่มีรายการโอนเงินในช่วงเวลาที่เลือก
                </TableCell>
              </TableRow>
            ) : (
              shown.map((l, i) => (
                <TableRow key={`${l.kind}-${l.docNo}-${i}`} data-testid="transfer-receipt-row" className="hover:bg-slate-50">
                  <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{i + 1}</td>
                  <td className="whitespace-nowrap text-fg">{formatDocDateTime(l.at)}</td>
                  <td className="text-fg">
                    <div className="doc-no whitespace-nowrap">
                      {l.docNo}
                    </div>
                    <div className="text-sub text-muted-foreground whitespace-nowrap">
                      {KIND[l.kind]}
                      {l.orderNumber ? ` · บิล ${l.orderNumber}` : ''}
                    </div>
                  </td>
                  <td className="font-medium text-fg">{l.customerName}</td>
                  <td data-narrow="hide" className="whitespace-nowrap text-fg">
                    {paymentMethodLabel(l.method)}
                    {l.reference ? <div className="text-sub text-muted-foreground">อ้างอิง {l.reference}</div> : null}
                  </td>
                  <td className="text-fg">
                    <div className="whitespace-nowrap">{l.bankName}</div>
                    {l.accountNumber && <div className="text-sub text-muted-foreground tabular-nums whitespace-nowrap">{l.accountNumber}</div>}
                  </td>
                  <td className={`text-right tabular-nums whitespace-nowrap font-medium ${l.amount < 0 ? 'text-danger' : 'text-ok'}`}>
                    {formatCurrency(l.amount)}
                  </td>
                </TableRow>
              ))
            )}
          </TableBody>
          {shown.length > 0 && (
            <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
              <tr>
                <td className="text-center text-muted-foreground">-</td>
                <td colSpan={5} className="text-fg">
                  รวม {shown.length} รายการ{account === ALL ? ' (ทุกบัญชี)' : ''}
                  {data.truncated ? ` · แสดง ${data.lines.length} รายการล่าสุดจาก ${data.total} — เลือกช่วงวันที่ให้สั้นลงเพื่อดูครบ` : ''}
                </td>
                <td className="text-right tabular-nums text-ok" data-testid="transfer-receipts-total">{formatCurrency(total)}</td>
              </tr>
            </tfoot>
          )}
        </Table>
      </div>
    </div>
  );
}
