'use client';

import { useEffect } from 'react';
import {
  CARD_MIN_COLUMNS, headerSlots, isIndexLabel, PHONE_TABLE_QUERY, rowLabels, shouldUseCards, titleIndex, type BodyCell, type HeadCell,
} from '@/lib/phone-table-cards';

/** Visible text of a header cell: screen-reader-only text and form controls left out, text pieces spaced. */
function headText(th: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { parts.push(node.textContent || ''); return; }
    if (!(node instanceof Element)) return;
    if (node.classList.contains('sr-only') || node.matches('input, select, textarea, svg')) return;
    node.childNodes.forEach(walk);
    parts.push(' ');
  };
  th.childNodes.forEach(walk);
  return parts.join('');
}

function bodyCell(td: HTMLTableCellElement): BodyCell {
  // a column hidden only on narrower screens ("hidden xl:table-cell", data-mid / data-narrow) comes back as a card line
  const responsive = /(^|\s)[a-z0-9]+:table-cell(\s|$)/.test(td.className);
  const secondary = responsive || td.matches('[data-narrow="hide"], [data-mid="hide"]');
  return {
    colSpan: td.colSpan || 1,
    tight: secondary || td.classList.contains('cell-tight'),
    hidden: td.classList.contains('hidden') && !responsive,
  };
}

function setAttr(el: Element, name: string, value: string | null) {
  if (value === null) { if (el.hasAttribute(name)) el.removeAttribute(name); }
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/** Label one table's body / footer cells from its header and mark it as a card table (or not). */
function labelTable(table: HTMLTableElement) {
  const headRows = table.tHead?.rows;
  const headRow = headRows && headRows.length ? headRows[headRows.length - 1] : null;
  if (!headRow) return;
  const head: HeadCell[] = Array.from(headRow.cells).map((c) => ({ text: headText(c), colSpan: c.colSpan || 1 }));
  const slots = headerSlots(head);
  // a small table wider than its box: measured as a table, then kept as cards ("fit") - in card mode it fits
  const overflows = table.hasAttribute('data-phone-card')
    ? table.getAttribute('data-phone-card') === 'fit'
    : table.offsetWidth > (table.parentElement?.clientWidth ?? Infinity) + 1;
  const cards = shouldUseCards(slots.length, table.dataset.phone, overflows);
  setAttr(table, 'data-phone-card', cards ? (slots.length >= CARD_MIN_COLUMNS || table.dataset.phone === 'card' ? '' : 'fit') : null);
  if (!cards) return;
  const rows = [...Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)), ...Array.from(table.tFoot?.rows || [])];
  for (const tr of rows) {
    const tds = Array.from(tr.cells);
    const cells = tds.map(bodyCell);
    const labels = rowLabels(slots, cells);
    const title = titleIndex(labels, cells);
    tds.forEach((td, i) => {
      setAttr(td, 'data-label', i === title ? null : labels[i]);
      setAttr(td, 'data-phone-title', i === title ? '' : null);
      setAttr(td, 'data-phone-index', isIndexLabel(labels[i]) ? '' : null);
    });
  }
}

/**
 * Phone table cards (lib/phone-table-cards.ts): on a phone, copies every back-office table's column names onto its
 * cells so globals.css can show each row as a card. Watches the page (tables load, re-render, open in dialogs);
 * does nothing at all above phone width.
 */
export function PhoneTableCards() {
  useEffect(() => {
    const mq = window.matchMedia(PHONE_TABLE_QUERY);
    let observer: MutationObserver | null = null;
    let frame = 0;
    const run = () => {
      frame = 0;
      document.querySelectorAll<HTMLTableElement>('table.tbl').forEach(labelTable);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(run); };
    const start = () => {
      if (observer) return;
      observer = new MutationObserver(schedule);
      observer.observe(document.body, { childList: true, subtree: true });
      schedule();
    };
    const stop = () => {
      observer?.disconnect();
      observer = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      document.querySelectorAll('table.tbl[data-phone-card]').forEach((t) => t.removeAttribute('data-phone-card'));
    };
    const sync = () => (mq.matches ? start() : stop());
    sync();
    mq.addEventListener('change', sync);
    return () => { mq.removeEventListener('change', sync); stop(); };
  }, []);
  return null;
}
