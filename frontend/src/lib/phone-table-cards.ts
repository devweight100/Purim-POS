/**
 * Phone table cards (owner 2026-12-15: "every page must show everything on a phone").
 *
 * Below 640 px a back-office table with 4 or more columns is shown as one card per row: the row's main cell
 * (name / customer / document number) is the card title, and every other cell is a line "column name ... value".
 * The column names come from the table's own header, copied onto each body cell as `data-label` by
 * PhoneTableCards (components/layout). The look is in globals.css ("Phone table cards").
 *
 * A table can choose: `data-phone="table"` keeps it a table (a small grid that fits), `data-phone="card"` makes it
 * cards whatever its column count. These pure helpers decide labels and the card title; they are unit tested.
 */

/** Phone width: the same breakpoint as the phone type scale in globals.css (Tailwind `sm` minus one). */
export const PHONE_TABLE_QUERY = '(max-width: 639.98px)';

/** Tables with this many columns or more become cards on a phone. */
export const CARD_MIN_COLUMNS = 4;

export interface HeadCell {
  /** visible header text (screen-reader-only text excluded) */
  text: string;
  colSpan: number;
}

export interface BodyCell {
  colSpan: number;
  /** a tight helper column (checkbox, chevron, row actions): never the card title */
  tight: boolean;
  /** hidden on every screen size by a utility class: skipped */
  hidden: boolean;
}

/** One line, single spaces: header texts are often split over a label and a sub-label ("ราคา 1" + "ปลีก"). */
export function cleanLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The header label of every column slot (a header spanning two columns labels both). */
export function headerSlots(head: HeadCell[]): string[] {
  const slots: string[] = [];
  for (const h of head) {
    const span = Math.max(1, h.colSpan || 1);
    const label = cleanLabel(h.text);
    for (let i = 0; i < span; i += 1) slots.push(label);
  }
  return slots;
}

/**
 * Cards or a table: 4+ columns, or a smaller table that is still wider than its box on the phone (long names /
 * amounts). A table with fewer than CARD_MIN_COLUMNS that fits stays a table.
 */
export function shouldUseCards(slotCount: number, mode: string | undefined, overflows = false): boolean {
  if (mode === 'table') return false;
  if (mode === 'card') return true;
  return slotCount >= CARD_MIN_COLUMNS || overflows;
}

/**
 * Labels of one body row's cells. A cell spanning several columns (a "total" label, an empty-state row) gets no
 * label: it is shown across the card. A cell whose column has no visible header text (checkbox, actions) gets none.
 */
export function rowLabels(slots: string[], cells: BodyCell[]): (string | null)[] {
  const out: (string | null)[] = [];
  let slot = 0;
  for (const c of cells) {
    const span = Math.max(1, c.colSpan || 1);
    out.push(span === 1 && slot < slots.length && slots[slot] ? slots[slot] : null);
    slot += span;
  }
  return out;
}

/** A running-number column ("#", "ลำดับ"): left out of a card (the cards are already in order). */
export function isIndexLabel(label: string | null): boolean {
  return !!label && /^(#|ลำดับ|ลำดับที่|ที่|no\.?)$/i.test(label.trim());
}

/** The card title: the first visible, labelled, non-tight cell that is not a running number (name / customer / doc no). */
export function titleIndex(labels: (string | null)[], cells: BodyCell[]): number {
  for (let i = 0; i < cells.length; i += 1) {
    if (!cells[i].hidden && !cells[i].tight && labels[i] && !isIndexLabel(labels[i])) return i;
  }
  return -1;
}
