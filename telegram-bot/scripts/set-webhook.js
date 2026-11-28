/**
 * Points Telegram at the deployed bot and refreshes its profile (menu
 * commands, description). Run after every deploy that changes either:
 *
 *   npm run webhook -- https://your-project.vercel.app
 *   npm run webhook -- --remove     # back to polling / local development
 */
import { Bot } from "grammy";

import { COMMANDS, configureProfile } from "../src/bot.js";
import { loadConfig, paymentQrMissing } from "../src/config.js";

const cfg = loadConfig();
const bot = new Bot(cfg.token);
const arg = process.argv[2];

if (arg === "--remove") {
  await bot.api.deleteWebhook({ drop_pending_updates: true });
  console.log("Webhook removed. `npm start` (polling) can run again.");
  process.exit(0);
}

if (!arg?.startsWith("https://")) {
  console.error("Usage: npm run webhook -- https://<your-deployment>.vercel.app");
  process.exit(1);
}
if (paymentQrMissing(cfg)) {
  // Better to stop here than to ship a bot that asks people to pay a QR it
  // cannot show.
  console.error("Payment is on (ACCESS_API_URL is set) but assets/payment-qr.png is missing.");
  console.error("Add your UPI QR image there, redeploy, then run this again.");
  process.exit(1);
}
const secret = process.env.WEBHOOK_SECRET?.trim();
if (!secret) {
  console.error("WEBHOOK_SECRET is not set in .env.");
  process.exit(1);
}

const url = `${arg.replace(/\/$/, "")}/api/webhook`;
await bot.api.setWebhook(url, {
  secret_token: secret,
  allowed_updates: ["message", "callback_query"],
  drop_pending_updates: true,
});
await configureProfile(bot, cfg);

const info = await bot.api.getWebhookInfo();
console.log(`Webhook set to ${info.url}`);
console.log(`${COMMANDS.length} menu shortcuts registered.`);
if (info.last_error_message) console.log("Last error:", info.last_error_message);
