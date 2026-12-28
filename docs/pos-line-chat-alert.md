# POS: alert when a customer chats with the shop's LINE OA

## Owner request (2026-12-28)

The LINE OA app on the shop's Android phone rings too softly. Customers' messages go unheard. Offered: phone settings,
or the POS alerts. Answer: "ให้ POS เตือนแชตลูกค้า".

## What the sales screen shows

`components/pos/PosLineChatAlert.tsx`, under the online-order bar on `/pos`:

- A green bar (`role="alert"`, testid `pos-line-chat-alert`) while customers' chats wait for an answer.
  - First line: "ลูกค้าทักแชต LINE รอตอบ N คน".
  - Second line, the newest message: name · preview · time ("เมื่อสักครู่", "5 นาทีที่แล้ว", or the clock),
    plus "และอีก N คน".
- The chime (the same as for online orders) plays when a message comes in, and again every 2 minutes while the bar is up
  (`LINE_CHAT_REMIND_MS`).
- **"ตอบแล้ว" (Alt+L)** clears the bar on every POS.
  - Only what was on screen is cleared: a message that arrived meanwhile keeps waiting.
  - Alt+L works anywhere on the sales screen except while a dialog is open.
- **"เปิดแชต LINE OA"** opens LINE OA Manager's chat (https://chat.line.biz/) in a new window. The shop replies there or
  in the LINE OA app, as before.
- Who sees it: users with POS_SELL.
- Updates arrive in real time (`lineChat` events), with a 60 s poll as a fallback.

Name shown:

1. the member linked to that LINE account;
2. else the LINE name seen in the online shop;
3. else LINE's profile name (needs the Messaging API token);
4. else "ลูกค้า LINE".

Preview: text up to 120 characters. Other message kinds show "[รูปภาพ]", "[สติกเกอร์]", "[วิดีโอ]", "[ข้อความเสียง]",
"[ไฟล์]" or "[ตำแหน่ง]".

## How it works

- The Messaging API webhook (`POST /api/public/line/webhook`, signature checked) already reaches the server for the
  staff group (`LineStaffService`).
- Message events from a person's 1:1 chat (`source.type = "user"`) are now recorded by `LineChatService.record`.
  - Table `line_chats`, one row per LINE user: name, last preview, time, last message id, `waiting` count, `seen_at`.
  - A re-sent event (same message id) is counted once.
  - Group messages are not customer chats.
  - A failure here never fails the webhook.
- The server never replies, pushes or reads the chat history. The reply token is not used, so the shop's chat in OA
  Manager is not touched.
- `GET /online-shop/line-chats/waiting` and `POST /online-shop/line-chats/seen` (`{ lineUserId?, before? }`), both POS_SELL.
- Additive migration `20270108000000_line_chats`.

## LINE OA settings

Nothing new, as long as the staff-group alerts already work (they use the same webhook). To check, in
LINE Official Account Manager → ตั้งค่า → การตอบกลับ (Response settings):

- **แชท (Chat)**: on. The shop keeps chatting in OA Manager / the LINE OA app.
- **Webhook**: on. In LINE Developers the Messaging API channel has "Use webhook" on, with the shop's webhook URL from
  ตั้งค่า > ร้านออนไลน์.

Both can be on together. Auto-reply and greeting messages are not affected.

## Not covered

The webhook does not tell the server when the shop answers in OA Manager, so the bar stays until "ตอบแล้ว" is pressed.

## Tests

- Backend e2e `store-flow` "customer chats (1:1)":
  - a forged call records nothing; name from the profile; re-sent event counted once;
  - sticker / image previews; group messages ignored; member name for a linked account;
  - no push to the customer; "ตอบแล้ว" one / all and `before`; POS_SELL only.
- Vitest `line-chats.test.ts`.
- Playwright `95-pos-line-chat-alert.spec.ts`:
  - the bar appears from a signed webhook without a reload; second customer;
  - no sideways scroll at the three sizes; Alt+L and the button clear it.

## Update notes

Server and frontend update, with one new table. No `desktop/` change.
