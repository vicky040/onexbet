/**
 * Everything configurable lives in the environment (see .env.example), so
 * the bot has no secrets or addresses written into the source.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The QR people pay to (a USDT wallet or a UPI QR). Supplied by the owner; see the README. */
export const PAYMENT_QR = fileURLToPath(new URL("../assets/payment-qr.png", import.meta.url));

/** True when payment is switched on but there is no QR image to show. */
export function paymentQrMissing(cfg) {
  return Boolean(cfg.accessApi) && !existsSync(PAYMENT_QR);
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function optionalUrl(name, fallback) {
  const value = (process.env[name] ?? fallback ?? "").trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new Error(`${name} must be a full http(s) URL, got "${value}".`);
  }
}

export function loadConfig() {
  const adminChatId = process.env.ADMIN_CHAT_ID?.trim();
  if (adminChatId && !/^-?\d+$/.test(adminChatId)) {
    throw new Error("ADMIN_CHAT_ID must be a numeric Telegram chat id.");
  }

  // Paying for access needs somewhere to store the UTR, so the two settings
  // that reach the admin panel's database come as a pair.
  const accessApiUrl = optionalUrl("ACCESS_API_URL");
  const accessApiKey = process.env.ACCESS_API_KEY?.trim();
  if (Boolean(accessApiUrl) !== Boolean(accessApiKey)) {
    throw new Error("ACCESS_API_URL and ACCESS_API_KEY must be set together, or both left empty.");
  }

  const accessMethod = (process.env.ACCESS_PAYMENT_METHOD?.trim().toLowerCase()) || "usdt";
  if (accessMethod !== "usdt" && accessMethod !== "upi") {
    throw new Error('ACCESS_PAYMENT_METHOD must be "usdt" or "upi".');
  }
  // Optional, but if given it is shown to people, so a typo must not slip by.
  const accessAddress = process.env.ACCESS_PAY_ADDRESS?.trim() || null;
  if (accessAddress && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(accessAddress)) {
    throw new Error("ACCESS_PAY_ADDRESS must be a Tron (TRC20) address, starting with T.");
  }

  const supportHandle = (process.env.SUPPORT_HANDLE?.trim().replace(/^@/, "")) || "Onexbeetttt";
  if (!/^\w{5,32}$/.test(supportHandle)) {
    throw new Error("SUPPORT_HANDLE must be a Telegram username (5–32 letters, digits or underscores).");
  }

  return {
    token: required("BOT_TOKEN"),
    /**
     * Where a paid access request is stored (the admin panel's /api/bot).
     * When unset, Request access stays a plain three-question form with no
     * payment step.
     */
    accessApi: accessApiUrl ? { url: accessApiUrl, key: accessApiKey } : null,
    /** What the QR is for: "usdt" (a wallet address) or "upi". */
    accessMethod,
    /** Shown beside the payment QR, e.g. "3000 USDT". Optional. */
    accessFee: process.env.ACCESS_FEE?.trim() || null,
    /** USDT only: the chain the QR's address is on, and the address itself. */
    accessNetwork: process.env.ACCESS_PAY_NETWORK?.trim() || "TRC20 (Tron)",
    accessAddress,
    /**
     * Where access requests are announced, and where the admin's replies to
     * them are relayed back to the person. Request access is off when unset.
     */
    adminChatId: adminChatId ? Number(adminChatId) : null,
    brand: process.env.BRAND_NAME?.trim() || "1XBET",
    webUrl: optionalUrl("WEB_URL", "https://one-xbet.vercel.app"),
    apkUrl: optionalUrl(
      "APK_URL",
      "https://one-xbet.vercel.app/downloads/onexbet-agent.apk",
    ),
    supportHours: process.env.SUPPORT_HOURS?.trim() || "10:00 – 22:00 IST",
    /** Support is a person on Telegram; every Support button opens a chat with them. */
    supportHandle,
    supportUrl: `https://t.me/${supportHandle}`,
  };
}
