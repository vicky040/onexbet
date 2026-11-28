/**
 * Lets the admin panel tell a person how their access request went.
 *
 * The bot owns the Telegram token and the wording, so the panel only says
 * "this person, approved or rejected" and the bot does the rest. It cannot be
 * made to send anything else: the text is fixed, and the only inputs are a
 * decision and a name.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Api, GrammyError } from "grammy";

import * as keyboards from "./keyboards.js";
import * as msg from "./messages.js";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Constant-time, whatever the lengths are. */
function sameSecret(a, b) {
  const digest = (v) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Answers 200 with `{ delivered }` whenever it could decide; the panel treats
 * `delivered: false` as "tell them yourself". `api` is only replaced by tests.
 */
export async function handleNotify(request, cfg, api = new Api(cfg.token)) {
  if (request.method !== "POST") return json({ ok: false, error: "POST only" }, 405);

  // Shares the key the bot already uses to reach the panel. With no key set,
  // nobody gets in.
  const key = cfg.accessApi?.key;
  if (!key) return json({ ok: false, error: "Notifications are switched off" }, 503);

  const presented = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim();
  if (!presented || !sameSecret(presented, key)) {
    return json({ ok: false, error: "Invalid key" }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Body must be JSON" }, 400);
  }
  const { telegramId, decision, name } = body ?? {};
  if (
    typeof telegramId !== "string" ||
    !/^\d{1,20}$/.test(telegramId) ||
    (decision !== "APPROVED" && decision !== "REJECTED") ||
    typeof name !== "string" ||
    name.trim().length < 1 ||
    name.length > 80
  ) {
    return json({ ok: false, error: "Send { telegramId, decision, name }" }, 400);
  }

  try {
    await api.sendMessage(telegramId, msg.accessDecision(decision, name.trim()), {
      ...HTML,
      reply_markup:
        decision === "REJECTED" ? keyboards.backWithSupport(cfg) : keyboards.backKeyboard(),
    });
    return json({ ok: true, delivered: true });
  } catch (error) {
    // 403: they blocked the bot. 400 "chat not found": they never started it.
    // Neither is something a retry fixes.
    if (error instanceof GrammyError && (error.error_code === 403 || error.error_code === 400)) {
      return json({ ok: true, delivered: false, reason: "undeliverable" });
    }
    console.error("Could not send the decision notice:", error.message);
    return json({ ok: false, delivered: false, reason: "telegram_error" }, 502);
  }
}
