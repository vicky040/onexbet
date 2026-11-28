import { loadConfig, paymentQrMissing } from "./config.js";
import { configureProfile, createBot } from "./bot.js";

let cfg;
try {
  cfg = loadConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const bot = createBot(cfg);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    console.log(`${signal} received, stopping…`);
    bot.stop();
  });
}

await bot.start({
  // Drop anything sent while the bot was off, rather than replaying it.
  drop_pending_updates: true,
  onStart: async (me) => {
    await configureProfile(bot, cfg);
    console.log(`@${me.username} is running.`);
    if (paymentQrMissing(cfg)) {
      console.log("assets/payment-qr.png is missing: Request access cannot show the QR until you add it.");
    }
    if (!cfg.adminChatId) {
      console.log("ADMIN_CHAT_ID is not set: Request access will say requests are closed.");
    }
  },
});
