import { Bot, InputFile } from "grammy";
import { fileURLToPath } from "node:url";

import { saveAccessRequest } from "./access-api.js";
import { PAYMENT_QR } from "./config.js";
import * as keyboards from "./keyboards.js";
import * as msg from "./messages.js";

const { esc } = msg;

const LOGO = fileURLToPath(new URL("../assets/logo.png", import.meta.url));
const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };

const MAX_SUPPORT_CHARS = 2000;
/** Stops one person flooding the admin chat. */
const SUPPORT_COOLDOWN_MS = 5 * 1000;

export const COMMANDS = [
  { command: "start", description: "Welcome and main menu" },
  { command: "menu", description: "Show the menu" },
  { command: "download", description: "Get the app" },
  { command: "panel", description: "Open the web panel" },
  { command: "access", description: "Request an account" },
  { command: "support", description: "Message our team" },
  { command: "faq", description: "Common questions" },
  { command: "security", description: "Keep your account safe" },
  { command: "contact", description: "Support hours and details" },
  { command: "help", description: "List of shortcuts" },
];

/**
 * Builds the bot without starting it, so tests can feed it updates.
 * `botInfo` and `fetch` are only passed by tests: the first skips the getMe
 * call, the second stands in for the admin panel's API.
 */
export function createBot(cfg, { botInfo, fetch: fetchImpl } = {}) {
  const bot = new Bot(cfg.token, botInfo ? { botInfo } : undefined);
  /** Questions before the payment step; 4 once paying is switched on. */
  const accessTotal = cfg.accessApi ? msg.ACCESS_PAYMENT_STEP : 3;

  /**
   * user id -> when they last sent a ticket. In-memory, so on a serverless host
   * it only holds while the instance stays warm — a best-effort flood guard.
   * Nothing else is remembered between updates: whether a message is a support
   * message is read from what it replies to, not from stored state.
   */
  const lastTicketAt = new Map();

  // ---- screens -----------------------------------------------------------

  /**
   * Shows a screen. From a button it edits the message in place, which feels
   * like navigating rather than scrolling; from a command it sends a new one.
   */
  async function show(ctx, text, reply_markup) {
    if (ctx.callbackQuery?.message) {
      try {
        await ctx.editMessageText(text, { ...HTML, reply_markup });
        return;
      } catch (error) {
        // Tapping the same button twice re-sends identical text; that is fine.
        if (/message is not modified/i.test(error.description ?? "")) return;
        // The message can no longer be edited (too old, or a photo): send anew.
      }
    }
    await ctx.reply(text, { ...HTML, reply_markup });
  }

  const screens = {
    home: (ctx) => show(ctx, msg.mainMenu(cfg), keyboards.mainKeyboard(cfg)),
    download: (ctx) => show(ctx, msg.download(cfg), keyboards.downloadKeyboard(cfg)),
    panel: (ctx) =>
      show(
        ctx,
        "🌐 <b>Web panel</b>\n━━━━━━━━━━━━━━━━━━━━\nSign in from any browser — nothing to install.",
        keyboards.panelKeyboard(cfg),
      ),
    faq: (ctx) => show(ctx, msg.faq(cfg), keyboards.backWithSupport()),
    security: (ctx) => show(ctx, msg.security(cfg), keyboards.backWithSupport()),
    contact: (ctx) => show(ctx, msg.contact(cfg), keyboards.backWithSupport()),
    help: (ctx) => show(ctx, msg.help(), keyboards.backKeyboard()),
    access: async (ctx) => {
      if (!cfg.adminChatId) {
        return show(ctx, msg.supportUnavailable(cfg), keyboards.backKeyboard());
      }
      return ctx.reply(msg.accessPrompt(1, {}, accessTotal), {
        ...HTML,
        reply_markup: { force_reply: true, input_field_placeholder: "Your full name" },
      });
    },
    support: async (ctx) => {
      if (!cfg.adminChatId) {
        return show(ctx, msg.supportUnavailable(cfg), keyboards.backKeyboard());
      }
      // A fresh message with a reply box. The user's answer arrives as a reply
      // to it, which is how the bot recognises a support message.
      return ctx.reply(msg.supportPrompt(cfg), {
        ...HTML,
        reply_markup: {
          force_reply: true,
          input_field_placeholder: "Describe the problem…",
        },
      });
    },
  };

  // ---- commands ----------------------------------------------------------

  bot.command("start", async (ctx) => {
    // Logo with the welcome as its caption, then the menu as its own message
    // so the buttons can be edited in place.
    try {
      await ctx.replyWithPhoto(new InputFile(LOGO), {
        caption: msg.welcome(cfg, ctx.from.first_name),
        ...HTML,
      });
    } catch (error) {
      console.error("Could not send the logo, sending text only:", error.message);
      await ctx.reply(msg.welcome(cfg, ctx.from.first_name), HTML);
    }
    await ctx.reply(msg.mainMenu(cfg), {
      ...HTML,
      reply_markup: keyboards.mainKeyboard(cfg),
    });
  });

  bot.command("access", (ctx) => screens.access(ctx));

  for (const name of ["menu", "download", "panel", "faq", "security", "contact", "help"]) {
    bot.command(name, (ctx) => screens[name === "menu" ? "home" : name](ctx));
  }
  bot.command("support", (ctx) => screens.support(ctx));

  bot.command("cancel", (ctx) => ctx.reply(msg.supportCancelled()));

  // ---- buttons -----------------------------------------------------------

  bot.callbackQuery(/^go:(\w+)$/, async (ctx) => {
    // Answer first so the button stops spinning even if the edit is slow.
    await ctx.answerCallbackQuery();
    const target = ctx.match[1];

    const screen = screens[target];
    if (screen) return screen(ctx);
  });

  /** True when the message answers the bot's "Contact support" prompt. */
  function isSupportReply(ctx) {
    const original = ctx.message?.reply_to_message;
    return (
      original?.from?.id === ctx.me.id && msg.isSupportPrompt(original.text)
    );
  }

  // ---- support: user -> admin -------------------------------------------

  async function forwardToAdmin(ctx) {
    const text = ctx.message.text.trim();
    if (!text) return;
    if (text.length > MAX_SUPPORT_CHARS) {
      return ctx.reply(
        `That's a bit long (${text.length} characters). Please keep it under ${MAX_SUPPORT_CHARS}.`,
      );
    }

    const since = Date.now() - (lastTicketAt.get(ctx.from.id) ?? 0);
    if (since < SUPPORT_COOLDOWN_MS) {
      return ctx.reply("One moment — please wait a few seconds before sending another.");
    }
    lastTicketAt.set(ctx.from.id, Date.now());

    try {
      await ctx.api.sendMessage(
        cfg.adminChatId,
        msg.adminTicket(ctx.from, text, ctx.from.id),
        HTML,
      );
    } catch (error) {
      console.error("Could not reach the admin chat:", error.message);
      lastTicketAt.delete(ctx.from.id);
      return ctx.reply(
        "Sorry, we couldn't deliver that just now. Please try again in a moment.",
      );
    }
    await ctx.reply(msg.supportReceived(), {
      ...HTML,
      reply_markup: keyboards.backKeyboard(),
    });
  }

  // ---- request access: three replies, then one message to the admin ----------

  const ACCESS_FIELDS = { 1: "name", 2: "mobile", 3: "email", 4: "utr" };
  const askAgain = (ctx, step, answers, problem) =>
    ctx.reply(`${msg.accessPrompt(step, answers, accessTotal, cfg)}\n\n⚠️ ${esc(problem)}`, {
      ...HTML,
      reply_markup: { force_reply: true },
    });

  /** Stops one person sending requests in a burst. */
  async function claimAccessSlot(ctx) {
    const key = `access:${ctx.from.id}`;
    const since = Date.now() - (lastTicketAt.get(key) ?? 0);
    if (since < 30 * 1000) {
      await ctx.reply("You've just sent a request — please wait a moment before sending another.");
      return null;
    }
    lastTicketAt.set(key, Date.now());
    return () => lastTicketAt.delete(key);
  }

  /** Step 3 answered, payment on: show the QR and ask for the payment reference. */
  async function sendPaymentQr(ctx, answers) {
    try {
      await ctx.replyWithPhoto(new InputFile(PAYMENT_QR), {
        caption: msg.accessPaymentPrompt(cfg, answers),
        parse_mode: "HTML",
        reply_markup: { force_reply: true, input_field_placeholder: msg.paymentMethod(cfg).placeholder },
      });
    } catch (error) {
      // Nothing to pay to, so the form cannot go on. They can start again.
      console.error("Could not send the payment QR:", error.message);
      return ctx.reply(msg.accessQrUnavailable(), {
        ...HTML,
        reply_markup: keyboards.backWithSupport(),
      });
    }
  }

  /** Without payment: the three answers go to the admin chat and that is all. */
  async function submitAccessRequest(ctx, answers) {
    const release = await claimAccessSlot(ctx);
    if (!release) return;
    try {
      await ctx.api.sendMessage(
        cfg.adminChatId,
        msg.adminAccessRequest(ctx.from, answers, ctx.from.id),
        HTML,
      );
    } catch (error) {
      console.error("Could not reach the admin chat:", error.message);
      release();
      return ctx.reply("Sorry, we couldn't send that just now. Please try again in a moment.");
    }
    await ctx.reply(msg.accessDone(), { ...HTML, reply_markup: keyboards.backKeyboard() });
  }

  /**
   * With payment: the UTR is stored in the admin panel's database first, and
   * only then is the admin chat told. If the database is out of reach the
   * person is asked to send the UTR again; the prompt stays replyable.
   */
  async function submitPaidRequest(ctx, answers) {
    const release = await claimAccessSlot(ctx);
    if (!release) return;

    let saved;
    try {
      saved = await saveAccessRequest(
        cfg.accessApi,
        {
          telegramId: String(ctx.from.id),
          telegramUsername: ctx.from.username ?? null,
          name: answers.name,
          mobile: answers.mobile,
          email: answers.email,
          utr: answers.utr,
        },
        fetchImpl,
      );
    } catch (error) {
      console.error("Could not store the access request:", error.message);
      release();
      return ctx.reply(
        `Sorry, we couldn't save that just now. Please send the ${msg.paymentMethod(cfg).ref} again in a moment — you don't need to pay again.`,
      );
    }

    if (saved.duplicate) {
      release();
      return ctx.reply(msg.accessDuplicateUtr(cfg));
    }

    // Stored. Telling the admin is a courtesy; a failure here must not make
    // the person think their request was lost.
    if (saved.created) {
      try {
        await ctx.api.sendMessage(
          cfg.adminChatId,
          msg.adminAccessRequest(ctx.from, answers, ctx.from.id, cfg),
          HTML,
        );
      } catch (error) {
        console.error("Request stored, but the admin chat could not be told:", error.message);
      }
    }
    await ctx.reply(msg.accessDone({ paid: true, cfg }), {
      ...HTML,
      reply_markup: keyboards.backKeyboard(),
    });
  }

  async function handleAccessReply(ctx, prompt) {
    const original = ctx.message.reply_to_message;
    const paying = prompt.step === msg.ACCESS_PAYMENT_STEP;

    // A payment prompt from a deployment that had payment on, now answered by
    // one that has it off, has nowhere to send the UTR.
    if (paying && !cfg.accessApi) {
      return ctx.reply(msg.accessExpired(), {
        ...HTML,
        reply_markup: keyboards.startAgainKeyboard(),
      });
    }

    // The prompt carries its own send time, so the window needs no storage.
    const windowSeconds = paying ? msg.ACCESS_PAYMENT_WINDOW_SECONDS : msg.ACCESS_WINDOW_SECONDS;
    if (ctx.message.date - original.date > windowSeconds) {
      return ctx.reply(msg.accessExpired({ paying, cfg }), {
        ...HTML,
        // Starting over is the wrong nudge for someone who may have paid.
        reply_markup: paying ? keyboards.backWithSupport() : keyboards.startAgainKeyboard(),
      });
    }

    const field = ACCESS_FIELDS[prompt.step];
    let value = ctx.message.text.trim().replace(/\s+/g, " ");
    if (field === "mobile") value = value.replace(/[\s-]/g, "").replace(/^\+?91(?=\d{10}$)/, "");
    if (field === "utr") value = msg.normalizeReference(cfg, value);
    const answers = { name: prompt.name, mobile: prompt.mobile, email: prompt.email };

    if (!msg.accessRules[field](value, cfg)) {
      return askAgain(ctx, prompt.step, answers, msg.accessInvalid(prompt.step, cfg));
    }
    answers[field] = value;

    if (prompt.step < 3) {
      return ctx.reply(msg.accessPrompt(prompt.step + 1, answers, accessTotal), {
        ...HTML,
        reply_markup: { force_reply: true },
      });
    }
    if (prompt.step === 3) {
      return cfg.accessApi ? sendPaymentQr(ctx, answers) : submitAccessRequest(ctx, answers);
    }
    return submitPaidRequest(ctx, answers);
  }

  // ---- support: admin -> user -------------------------------------------

  async function relayAdminReply(ctx) {
    const original = ctx.message.reply_to_message;
    const userId = msg.ticketUserId(original?.text);
    if (!userId) {
      return ctx.reply("Reply to one of the “New support message” notices to answer a user.");
    }
    try {
      await ctx.api.sendMessage(userId, msg.supportReply(ctx.message.text), HTML);
      await ctx.react("👍");
    } catch (error) {
      // Typically: the user blocked the bot.
      await ctx.reply(`Couldn't deliver that reply: ${error.description ?? error.message}`);
    }
  }

  // ---- plain text --------------------------------------------------------

  bot.on("message:text", async (ctx) => {
    // The admin chat: a reply to a ticket goes back to the user.
    if (cfg.adminChatId && ctx.chat.id === cfg.adminChatId) {
      if (ctx.message.reply_to_message) return relayAdminReply(ctx);
      return;
    }
    if (ctx.chat.type !== "private") return;

    const replied = ctx.message.reply_to_message;
    if (replied?.from?.id === ctx.me.id) {
      // The payment step is a photo, so its words are in `caption`.
      const prompt = msg.parseAccessPrompt(replied.text ?? replied.caption);
      if (prompt) return handleAccessReply(ctx, prompt);
    }
    if (isSupportReply(ctx)) return forwardToAdmin(ctx);

    await ctx.reply(msg.unknownText(), {
      ...HTML,
      reply_markup: keyboards.mainKeyboard(cfg),
    });
  });

  // Photos, stickers and the rest are not supported in support chat or the
  // request form. A payment screenshot is the likely one: the UTR is typed.
  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    const replied = ctx.message.reply_to_message;
    const isAccessReply =
      replied?.from?.id === ctx.me.id &&
      msg.parseAccessPrompt(replied.text ?? replied.caption);
    if (isSupportReply(ctx) || isAccessReply) {
      await ctx.reply(
        isAccessReply
          ? `Please type your answer as text. For the payment, that's the ${msg.paymentMethod(cfg).ref} — a screenshot can't be read.`
          : "Please send your message as text.",
      );
    }
  });

  bot.catch((error) => {
    console.error(`Update ${error.ctx.update.update_id} failed:`, error.error);
  });

  return bot;
}

/** One-time profile setup: the menu button's command list and the intro text. */
export async function configureProfile(bot, cfg) {
  await bot.api.setMyCommands(COMMANDS);
  await bot.api.setMyShortDescription(
    `Official ${cfg.brand} Agent Panel assistant — app, support and help.`,
  );
  await bot.api.setMyDescription(
    `Welcome to the ${cfg.brand} Agent Panel assistant.\n\n` +
      "Get the app, open the web panel, read the FAQ or message our support team.\n\n" +
      "Tap START to begin.",
  );
}
