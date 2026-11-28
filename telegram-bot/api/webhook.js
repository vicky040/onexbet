import { webhookCallback } from "grammy";

import { createBot } from "../src/bot.js";
import { loadConfig } from "../src/config.js";

/**
 * Telegram calls this URL with every update (see scripts/set-webhook.js).
 *
 * The bot is built once per warm instance and reused. WEBHOOK_SECRET makes
 * Telegram send a header that only it knows, so a stranger who finds this URL
 * cannot feed the bot fake updates.
 */
const secretToken = process.env.WEBHOOK_SECRET?.trim();
let handler;

function getHandler() {
  if (!handler) {
    const bot = createBot(loadConfig());
    handler = webhookCallback(bot, "std/http", { secretToken });
  }
  return handler;
}

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return new Response("1XBET helpdesk bot is running.", { status: 200 });
    }
    if (!secretToken) {
      // Refuse rather than accept unauthenticated updates.
      return new Response("WEBHOOK_SECRET is not set.", { status: 500 });
    }
    // Checked here, before the bot is touched, so a stranger's request never
    // causes a call to Telegram.
    if (request.headers.get("x-telegram-bot-api-secret-token") !== secretToken) {
      return new Response("Unauthorized", { status: 401 });
    }
    try {
      return await getHandler()(request);
    } catch (error) {
      console.error("Webhook failed:", error);
      // 200 stops Telegram retrying an update that will fail the same way.
      return new Response("error", { status: 200 });
    }
  },
};
