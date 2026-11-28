/**
 * All user-facing copy, in Telegram HTML. Kept apart from the handlers so the
 * wording can be changed without touching logic.
 *
 * Anything that comes from a user or from config goes through `esc()` before
 * it is placed in a message.
 */

const LINE = "━━━━━━━━━━━━━━━━━━━━";

export function esc(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * What people pay with decides the wording and what a valid payment
 * reference looks like. Picked by ACCESS_PAYMENT_METHOD; USDT is the default
 * because that is what the platform's joining deposits are in.
 */
/**
 * The longest payment reference accepted. Not a format rule — just a ceiling
 * so a pasted essay cannot reach the database or an admin message. A Tron
 * hash is 64 characters, so this leaves a lot of room. Keep in step with the
 * admin API's `utr` limit.
 */
export const MAX_REFERENCE_LENGTH = 256;

const METHODS = {
  upi: {
    payWord: "pay by UPI",
    /** What the person is asked for, and what we call it afterwards. */
    ref: "UTR",
    askFor: "<b>12-digit UTR</b> — the UPI reference number on your payment receipt",
    placeholder: "12-digit UTR",
    invalid: "A UTR is exactly 12 digits — you'll find it on your payment receipt in your UPI app.",
    valid: (v) => /^\d{12}$/.test(v),
    normalize: (v) => v.replace(/\s/g, ""),
    adminNote: "💳 Paid by UPI — check it against the bank statement.",
  },
  usdt: {
    payWord: "pay in USDT",
    ref: "transaction ID",
    askFor: "<b>transaction ID (TXID)</b> — copy it from your wallet or exchange's transaction details",
    placeholder: "Transaction ID (TXID)",
    // No format is enforced: wallets and exchanges all write a TXID
    // differently, so the admin is the one who checks it. Only an empty or
    // absurdly long message is refused.
    invalid: `Please send your transaction ID (TXID), up to ${MAX_REFERENCE_LENGTH} characters — copy it from your wallet or exchange.`,
    valid: (v) => v.length > 0 && v.length <= MAX_REFERENCE_LENGTH,
    normalize: (v) => v.replace(/\s/g, "").toLowerCase(),
    adminNote: "💳 Paid in USDT (TRC20) — look the transaction up on a Tron explorer and check the amount and address.",
  },
};

export function paymentMethod(cfg) {
  return METHODS[cfg?.accessMethod] ?? METHODS.usdt;
}

/** Sent with the logo, so it has to fit a 1024-character caption. */
export function welcome(cfg, firstName) {
  const name = firstName ? esc(firstName) : "there";
  return [
    `👋 <b>Welcome, ${name}!</b>`,
    "",
    `This is the official assistant for the <b>${esc(cfg.brand)} Agent Panel</b>.`,
    LINE,
    "📲 <b>Get the app</b> — Android download and web panel",
    "💬 <b>Support</b> — message our team, we reply here",
    "❓ <b>FAQ</b> — answers to common questions",
    "🔑 <b>Request access</b> — ask for an account",
    "🔐 <b>Security</b> — keep your account safe",
    LINE,
    "Choose an option below, or tap <b>Menu</b> beside the text box for shortcuts.",
  ].join("\n");
}

export function mainMenu(cfg) {
  return [
    `✨ <b>${esc(cfg.brand)} Agent Panel</b>`,
    LINE,
    "What would you like to do?",
  ].join("\n");
}

export function download(cfg) {
  const lines = [
    "📲 <b>Get the app</b>",
    LINE,
    "<b>Android</b> — download the APK and open it to install.",
    "<i>If Android asks, allow installs from your browser for this one file.</i>",
    "",
    "<b>Web panel</b> — works in any browser, nothing to install.",
  ];
  if (!cfg.apkUrl) lines.splice(2, 3, "The Android download isn't available right now.");
  return lines.join("\n");
}

export function faq(cfg) {
  return [
    "❓ <b>Frequently asked</b>",
    LINE,
    "<b>How do I get an account?</b>",
    cfg?.accessApi
      ? `Tap <b>Request access</b>, answer the questions and ${paymentMethod(cfg).payWord}. An administrator creates your account once the payment is verified.`
      : "Accounts are created by your administrator. There is no public sign-up.",
    "",
    "<b>I forgot my password.</b>",
    "Tap <b>Forgot password?</b> on the sign-in screen, or message support.",
    "",
    "<b>The app says it can't connect.</b>",
    "Check your internet, then update to the latest app from <b>Get the app</b>.",
    "",
    "<b>Where do I see my payins and payouts?</b>",
    "Open the app and use the <b>Payins</b> and <b>Payouts</b> tabs.",
  ].join("\n");
}

export function security(cfg) {
  return [
    "🔐 <b>Keep your account safe</b>",
    LINE,
    "• Never share your password or reset codes with anyone — including support.",
    "• Only use the links and app from this bot or your administrator.",
    cfg?.accessApi
      ? "• We will <b>never</b> ask you to pay in a chat. The only payment QR is the one this bot shows in <b>Request access</b> — never pay an address, number or UPI ID that someone messages you."
      : "• We will <b>never</b> ask you to send money, crypto or a “fee” in a chat.",
    "• Unsure about a message? Ask support before you act on it.",
  ].join("\n");
}

export function supportPrompt(cfg) {
  return [
    "💬 <b>Contact support</b>",
    LINE,
    "Type your message now and send it — include your registered mobile number and what went wrong.",
    "",
    `🕒 Support hours: <b>${esc(cfg.supportHours)}</b>`,
    "",
    "<i>Reply to this message. Ignore it if you'd rather not send anything.</i>",
  ].join("\n");
}

/** Recognises the prompt above when a user replies to it. */
export function isSupportPrompt(text) {
  return typeof text === "string" && text.startsWith("💬 Contact support");
}

export function supportUnavailable(cfg) {
  const handle = cfg.supportHandle
    ? ` You can reach us at @${esc(cfg.supportHandle)}.`
    : "";
  return `💬 Support chat isn't switched on right now.${handle}`;
}

export function supportReceived() {
  return [
    "✅ <b>Message received</b>",
    "",
    "Our team will reply right here. You don't need to send it again.",
  ].join("\n");
}

// ---- request access ------------------------------------------------------
// A short form. Each step is a reply to the previous prompt, and the answers
// so far are written into that prompt, so no state is stored.
//
// Three questions, then — when payment is switched on — a fourth step that
// shows the payment QR and asks for the reference of the payment (a UTR for
// UPI, a transaction hash for USDT).

/** How long a user has to answer each question, in seconds. */
export const ACCESS_WINDOW_SECONDS = 5 * 60;

/** Paying means opening a wallet or UPI app, so this step gets longer. */
export const ACCESS_PAYMENT_WINDOW_SECONDS = 30 * 60;

export const ACCESS_PAYMENT_STEP = 4;

const ACCESS_STEP = /^🔑 Request access · step (\d) of (\d)/;

function knownAnswers(step, answers) {
  const known = [];
  if (step > 1) known.push(`Name: ${answers.name}`);
  if (step > 2) known.push(`Mobile: ${answers.mobile}`);
  if (step > 3) known.push(`Email: ${answers.email}`);
  return known;
}

/** `total` is 4 when the payment step follows, otherwise 3. */
export function accessPrompt(step, answers = {}, total = 3, cfg = undefined) {
  const known = knownAnswers(step, answers);
  const question = {
    1: "What's your <b>full name</b>?",
    2: "Your <b>10-digit mobile number</b>?",
    3: "Your <b>email address</b>?",
    // Only used to ask again after a bad reference; the first ask is the QR photo.
    4: `Reply with the ${paymentMethod(cfg).askFor}.`,
  }[step];
  return [
    `🔑 <b>Request access · step ${step} of ${total}</b>`,
    ...known.map(esc),
    LINE,
    question,
    "",
    step === ACCESS_PAYMENT_STEP
      ? `⏱ Reply within <b>${ACCESS_PAYMENT_WINDOW_SECONDS / 60} minutes</b>.`
      : "⏱ Reply within <b>5 minutes</b>. We use this only to set up your account.",
  ].join("\n");
}

/**
 * The payment step. It is the caption of the QR photo, so it has to fit
 * Telegram's 1024-character limit; the three answers it repeats come to
 * about 300 characters at most.
 */
export function accessPaymentPrompt(cfg, answers) {
  const minutes = ACCESS_PAYMENT_WINDOW_SECONDS / 60;
  return [
    `🔑 <b>Request access · step ${ACCESS_PAYMENT_STEP} of ${ACCESS_PAYMENT_STEP}</b>`,
    ...knownAnswers(ACCESS_PAYMENT_STEP, answers).map(esc),
    LINE,
    ...(cfg.accessMethod === "upi"
      ? ["💳 <b>Scan this QR with any UPI app and pay.</b>"]
      : [
          `💳 <b>Pay in USDT on ${esc(cfg.accessNetwork ?? "TRC20 (Tron)")}</b>`,
          "Scan this QR with your crypto wallet.",
        ]),
    cfg.accessFee
      ? `Amount: <b>${esc(cfg.accessFee)}</b>`
      : "Pay the amount your administrator told you.",
    // Shown as text too, so it can be compared with what the wallet decoded.
    ...(cfg.accessMethod !== "upi" && cfg.accessAddress
      ? [`Address: <code>${esc(cfg.accessAddress)}</code>`]
      : []),
    ...(cfg.accessMethod !== "upi"
      ? [`⚠️ Send <b>only USDT</b> on <b>${esc(cfg.accessNetwork ?? "TRC20 (Tron)")}</b>. Any other coin or network is lost.`]
      : []),
    "",
    `Then <b>reply to this message</b> with the ${paymentMethod(cfg).askFor}.`,
    "",
    `⏱ Reply within <b>${minutes} minutes</b>. Pay only to this QR, and only once.`,
  ].join("\n");
}

/** Which step a bot message is, and what was answered before it. */
export function parseAccessPrompt(text) {
  const match = ACCESS_STEP.exec(text ?? "");
  if (!match) return null;
  return {
    step: Number(match[1]),
    total: Number(match[2]),
    name: /^Name: (.+)$/m.exec(text)?.[1] ?? null,
    mobile: /^Mobile: (\d+)$/m.exec(text)?.[1] ?? null,
    email: /^Email: (\S+)$/m.exec(text)?.[1] ?? null,
  };
}

export const accessRules = {
  name: (v) => /^[\p{L} .'-]{2,80}$/u.test(v),
  mobile: (v) => /^[6-9]\d{9}$/.test(v),
  email: (v) => /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(v) && v.length <= 120,
  /** UPI: exactly 12 digits. USDT: any non-empty transaction ID. */
  utr: (v, cfg) => paymentMethod(cfg).valid(paymentMethod(cfg).normalize(v)),
};

/** The form of a payment reference that the rules above accept, tidied. */
export const normalizeReference = (cfg, v) => paymentMethod(cfg).normalize(v);

export function accessInvalid(step, cfg) {
  return {
    1: "That doesn't look like a name — letters only, please.",
    2: "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.",
    3: "That doesn't look like an email address.",
    4: paymentMethod(cfg).invalid,
  }[step];
}

export function accessDuplicateUtr(cfg) {
  return `That ${paymentMethod(cfg).ref} has already been submitted. Check it against your payment receipt, or use Support if you think this is a mistake.`;
}

export function accessQrUnavailable() {
  return "Sorry, we couldn't load the payment QR just now. Please try again in a moment, or use Support.";
}

export function accessExpired({ paying = false, cfg } = {}) {
  if (paying) {
    return [
      "⏱ <b>Time's up</b>",
      "",
      "That took longer than 30 minutes, so the form was closed.",
      `<b>If you have already paid, don't pay again</b> — open Support and send us your ${paymentMethod(cfg).ref}, name and mobile number.`,
    ].join("\n");
  }
  return "⏱ <b>Time's up</b>\n\nThat took longer than 5 minutes, so the form was closed. Tap below to start again.";
}

export function accessDone({ paid = false, cfg } = {}) {
  return [
    "✅ <b>Request sent</b>",
    "",
    paid
      ? `We've saved your ${paymentMethod(cfg).ref}. Our team will verify the payment and set up your account. You'll hear back right here.`
      : "Our team will review it and set up your account. You'll hear back right here.",
  ].join("\n");
}

/**
 * What the person is told when an admin decides their request. Fixed wording
 * only: the admin panel sends a decision and a name, never text of its own.
 */
export function accessDecision(decision, name) {
  const who = esc(name);
  if (decision === "APPROVED") {
    return [
      "✅ <b>Payment verified</b>",
      "",
      `Hi ${who}, we've checked your payment.`,
      "Our team is setting up your account and will contact you right here with your login details.",
    ].join("\n");
  }
  return [
    "❌ <b>We couldn't verify your payment</b>",
    "",
    `Hi ${who}, your access request wasn't approved because we couldn't match your payment.`,
    "If you think this is a mistake, tap <b>Support</b> and send us your transaction ID.",
  ].join("\n");
}

export function adminAccessRequest(from, a, id, cfg) {
  const handle = from.username ? ` (@${esc(from.username)})` : "";
  return [
    "🔑 <b>New access request</b>",
    `🆔 #id${id}${handle}`,
    LINE,
    `Name: ${esc(a.name)}`,
    `Mobile: ${esc(a.mobile)}`,
    `Email: ${esc(a.email)}`,
    ...(a.utr
      ? [
          `${cfg?.accessMethod === "upi" ? "UTR" : "TXID"}: <code>${esc(a.utr)}</code>`,
          paymentMethod(cfg).adminNote,
        ]
      : []),
    LINE,
    "<i>Create the agent in the admin panel, then reply to this message to tell them.</i>",
  ].join("\n");
}

export function supportCancelled() {
  return "Okay, cancelled. Nothing was sent.";
}

export function contact(cfg) {
  const lines = [
    "📞 <b>Contact</b>",
    LINE,
    `🕒 Support hours: <b>${esc(cfg.supportHours)}</b>`,
  ];
  if (cfg.supportHandle) lines.push(`💬 Telegram: @${esc(cfg.supportHandle)}`);
  lines.push("", "Or use <b>Support</b> in the menu to message us here.");
  return lines.join("\n");
}

export function help() {
  return [
    "🧭 <b>Shortcuts</b>",
    LINE,
    "/start — welcome and main menu",
    "/menu — show the menu again",
    "/download — get the app",
    "/panel — open the web panel",
    "/access — request an account",
    "/support — message our team",
    "/faq — common questions",
    "/security — stay safe",
    "/contact — support hours and details",
    "/help — this list",
  ].join("\n");
}

export function unknownText() {
  return "I didn't catch that. Use the menu below, or /help for the list of shortcuts.";
}

/** What the admin sees. The #id line is how a reply finds its way back. */
export function adminTicket(from, text, id) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || "Unknown";
  const handle = from.username ? ` (@${esc(from.username)})` : "";
  return [
    "📩 <b>New support message</b>",
    `👤 ${esc(name)}${handle}`,
    `🆔 #id${id}`,
    LINE,
    esc(text),
    LINE,
    "<i>Reply to this message to answer them.</i>",
  ].join("\n");
}

export function supportReply(text) {
  return [`💬 <b>Support</b>`, LINE, esc(text)].join("\n");
}

/** Pulls the user id back out of an admin ticket message. */
export function ticketUserId(ticketText) {
  const match = /#id(\d+)/.exec(ticketText ?? "");
  return match ? Number(match[1]) : null;
}
