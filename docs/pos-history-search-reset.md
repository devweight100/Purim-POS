# POS sales history: the search is cleared on close (2027-01-02)

> "หน้าประวัติในหน้าขาย: คำค้นหายังค้างอยู่เมื่อออกแล้วเข้ามาใหม่ ให้ล้างคำค้นหาทุกครั้งที่ปิดหน้าต่าง"

- `components/pos/OrderHistoryModal.tsx` (POS › ประวัติการขาย, Ctrl+H): closing the window (Esc, ✕, the button)
  clears the search box; opening it again shows every bill of the chosen range. Tab / date range are unchanged.
- Test: Playwright `51-bill-history-priority` (type a search, close, reopen: empty, the bill is listed again).
