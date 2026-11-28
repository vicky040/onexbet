# 1XBET Agent Panel — Telegram bot

A welcome, help and support bot for the agent app. Node.js 20+, built on
[grammY](https://grammy.dev).

- **`/start`** sends the logo and a welcome, then a button menu: *Get the app*,
  *Web panel*, *Support*, *FAQ*, *Security*, *Contact*. Buttons edit the
  message in place, so it feels like an app rather than a chat log.
- **Shortcuts** — the *Menu* button beside the text box lists `/menu`,
  `/download`, `/panel`, `/support`, `/faq`, `/security`, `/contact`, `/help`.
  They are registered automatically on startup.
- **Support** — every *Support* / *Ask support* button, and `/support`, opens a
  Telegram chat with **@Onexbeetttt** (change it with `SUPPORT_HANDLE`). Support
  is a person, so nothing typed into the bot is forwarded any more. Someone
  replying to the old in-bot "Contact support" prompt is pointed to that
  handle instead of being ignored.
- **Access requests** land in your admin chat. **Reply to one** and your answer
  goes back to that person. Nothing is stored; their id travels in the message.

It never creates an account itself. Accounts are made by an administrator in
the admin panel.

## Request access, with payment

**Request access** asks for a name, mobile number and email. With payment
switched on (see below) there is a fourth step: the bot sends your **payment
QR** and the person pays, then replies with the payment's reference:

| `ACCESS_PAYMENT_METHOD` | QR is | The person pays with | And replies with |
| --- | --- | --- | --- |
| `usdt` (default) | a Tron (TRC20) wallet address | a crypto wallet | the **transaction ID (TXID)**, in any format |
| `upi` | a UPI QR | any UPI app | the 12-digit **UTR** |

The reference is saved in the admin panel's database (table `AccessRequest`,
column `utr`, status `PENDING`), and the admin chat gets a notice with it.
Someone then checks it — a hash on a Tron explorer, a UTR in the bank
statement — and creates the agent by hand. A reference can only be used once;
a second attempt is refused. Hashes are stored lowercase.

To switch it on:

1. `assets/payment-qr.png` is your QR. **Check that it is the wallet you want
   paid**: with `ACCESS_PAY_ADDRESS` set, its address is also printed beside the
   QR, and the two must match. `npm run webhook` refuses to run without the image.
2. On the **admin** deployment set `BOT_API_KEY` to a long random string and
   run the migration (`npm run db:deploy` in `admin/`).
3. In the **bot** set `ACCESS_API_URL` (the admin's address) and `ACCESS_API_KEY`
   (the same string). Also useful: `ACCESS_PAY_ADDRESS` and `ACCESS_FEE`.
4. Redeploy, then run `npm run webhook -- https://<bot>.vercel.app`.

Leave `ACCESS_API_URL` empty and Request access is the plain three-question
form that only messages the admin chat.

### Telling the person the outcome

When an admin approves or rejects a request in the panel, the person gets a
message from the bot. The panel calls `POST /api/notify` on the bot with
`Authorization: Bearer <ACCESS_API_KEY>` and `{ telegramId, decision, name }`.
The wording lives here (`accessDecision` in `src/messages.js`); the panel can
only choose *approved* or *rejected*, never send its own text. If the person
has blocked the bot the decision still stands, and the panel notes on the
request that you need to contact them yourself.

It needs `BOT_NOTIFY_URL` (this bot's address) set on the **admin** project.

The bot cannot confirm a payment happened — it only records what the person
typed. Treat every row as a claim until you have matched it to your statement.

## Run it

1. In Telegram, message **@BotFather** → `/newbot` → copy the token.
2. `cp .env.example .env` and set `BOT_TOKEN`.
3. For access requests, create a private group, add the bot, send any message there,
   and get the group's id (it starts with `-100`) — for example by adding
   **@RawDataBot** briefly, or from
   `https://api.telegram.org/bot<TOKEN>/getUpdates`. Put it in `ADMIN_CHAT_ID`.
4. ```sh
   npm install
   npm start
   ```

`npm run dev` restarts on file changes. `npm test` runs the suite against a
fake Telegram API, so it needs no token.

## Making it yours

- **Wording** — `src/messages.js`
- **Buttons** — `src/keyboards.js`
- **Logo** — replace `assets/logo.png`
- **Payment QR** — replace `assets/payment-qr.png`
- **Links and hours** — `.env`

## Hosting

It uses long polling, so it needs a process that stays up — a small VPS,
Railway, Render or Fly.io. It will **not** work as a Vercel function. Run one
copy only: two copies polling the same token fight over updates.
