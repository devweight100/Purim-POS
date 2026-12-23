# Transfer payment and stock adjust windows fit the screen (2026-12-23)

Owner: "หน้าต่างรับชำระเงินโอน แก้ไขให้ไม่ต้อง scroll ขึ้นลงให้หน่อย จัดให้พอดีหน้า / หน้าต่างปรับสต๊อก แก้ไขให้ไม่ต้อง scroll
ขึ้นลงให้หน่อย จัดให้พอดีหน้า และจัดระยะห่างระหว่างขอบหน้าต่างกับปุ่มกดด้านล่างให้หน่อยมันชิดเกินไป".

Sizes: 1366x768, 1920x1080 and the cashier screen 1093x614 (AGENTS.md).

## POS transfer payment (`components/pos/PaymentModal.tsx`, step PROCESS + QR)
Before: scrolled on 1093x614; with several receiving accounts also on 1366x768.
- Tighter padding / gaps in this step only (other steps unchanged).
- The QR card measures its own height (`container-type: size` on lg+) and the PromptPay QR takes it:
  QR left, amount / account name / PromptPay ID right (`lg:[&>svg]:w-[clamp(110px,calc(100cqh-7rem),17rem)]`),
  so two rows of accounts only make the QR smaller, never the window scroll. Uploaded QR pictures use the same rule.
- More than 6 accounts: 4 per row, one line each (bank + number, full details in the tooltip), so even 12
  accounts fit 1093x614; the right column hides its instructions when it is short (container query).
- No account picked yet: a small "เลือกบัญชี…" box instead of a QR-sized placeholder.
- Screens 700 px tall or less: one line per account (bank + number), the instructions box hidden, the
  "(กดช่องนี้เพื่อเปิด Numpad)" hint hidden, buttons 48 / 40 px.
- Keyboard unchanged (1-9 / arrows pick the account, Enter confirms).

## Stock adjust (`app/(backoffice)/(main)/inventory/page.tsx`)
Before: scrolled on 1366x768 and 1093x614; the footer used `DialogFooter`'s default `-mx-6 -mb-6` inside a `p-0`
window, so the buttons were pushed past the bottom edge (cut off, no margin).
- Footer `mx-0 mb-0`, 16 px from the bottom edge, buttons right-aligned.
- Window 720 px wide, `max-h-[calc(100dvh-2rem)]`; product picker and current stock side by side; type buttons
  one line each; amount and the "after" preview side by side; reasons in 3 columns.

## Tests
Playwright `e2e/89-dialogs-fit.spec.ts`: at the 3 sizes, no scrolling element and no box spilling its content, window
inside the screen, main button inside the window (stock adjust: >= 12 px from the edge), QR >= 110 px; stock
adjust in its tallest state (decrease + "other" text) and still saves; transfer with 4+ accounts (two rows), before and
after picking the PromptPay account. `FIT_SHOT_DIR=<dir>` saves screenshots at DSF 2.
No migration, no API change.
