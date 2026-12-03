/**
 * Defective (claim) stock adjustment rule (ปรับสต๊อกของเสีย, docs/claim-stock-supplier-and-adjust.md), used by the
 * server (ClaimStockAdjustService) and the adjust dialog's preview:
 *   ADD  +qty,  SUB  -qty (both qty > 0),  SET  counted qty (>= 0) -> the difference to the current stock;
 * the defective stock of a product + supplier never goes below 0. Quantities in base units, 2 decimals (qty.ts).
 */
import { fromHund, toHund } from './qty';

export type ClaimStockAdjustKind = 'ADD' | 'SUB' | 'SET';
export const CLAIM_STOCK_ADJUST_KINDS: readonly ClaimStockAdjustKind[] = ['ADD', 'SUB', 'SET'];

export interface ClaimStockAdjustResult {
  /** signed change in base units */
  delta: number;
  /** defective stock after the adjustment */
  after: number;
  /** Thai message when the adjustment is not allowed */
  error?: string;
}

export function claimStockAdjust(kind: ClaimStockAdjustKind, current: number, baseQty: number, unit = 'ชิ้น'): ClaimStockAdjustResult {
  const curH = toHund(current);
  const qH = toHund(baseQty);
  if (!Number.isFinite(Number(baseQty)) || qH < 0) return { delta: 0, after: fromHund(curH), error: 'จำนวนต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป' };
  if (kind !== 'SET' && qH === 0) return { delta: 0, after: fromHund(curH), error: kind === 'ADD' ? 'จำนวนปรับเพิ่มต้องมากกว่า 0' : 'จำนวนปรับลดต้องมากกว่า 0' };
  const deltaH = kind === 'ADD' ? qH : kind === 'SUB' ? -qH : qH - curH;
  const afterH = curH + deltaH;
  if (afterH < 0) {
    return { delta: fromHund(deltaH), after: fromHund(afterH), error: `สต๊อกของเสียไม่พอให้ปรับลด (คงเหลือ ${fromHund(curH)} ${unit} ต้องการลด ${fromHund(-deltaH)})` };
  }
  return { delta: fromHund(deltaH), after: fromHund(afterH) };
}

/** preset reasons of the adjust dialog (the user may also type another one) */
export const CLAIM_STOCK_REASONS: Record<ClaimStockAdjustKind, readonly string[]> = {
  ADD: ['พบสินค้าชำรุดในชั้นวาง / คลัง', 'สินค้าชำรุดระหว่างขนส่ง', 'ลูกค้านำของเสียมาคืน (ไม่ได้เปิดใบเคลม)', 'ปรับยอดเริ่มต้น'],
  SUB: ['ทิ้ง / ทำลาย', 'นับผิด / บันทึกซ้ำ', 'ซ่อมแล้วนำกลับไปขาย', 'ผู้จำหน่ายรับคืนโดยไม่มีใบส่งคืน'],
  SET: ['ตรวจนับสต๊อกของเสียประจำงวด', 'ตรวจนับพบยอดไม่ตรง'],
};
