import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { COMMANDS, createBot } from "../src/bot.js";
import * as msg from "../src/messages.js";

const ADMIN = -100123;
const cfg = {
  token: "123:test",
  adminChatId: ADMIN,
  brand: "1XBET",
  webUrl: "https://one-xbet.vercel.app",
  apkUrl: "https://one-xbet.vercel.app/downloads/onexbet-agent.apk",
  supportHours: "10:00 – 22:00 IST",
  supportHandle: null,
};

const botInfo = {
  id: 1,
  is_bot: true,
  first_name: "Test",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  can_join_groups: true,
};

let nextUpdate = 1;

/** A bot whose Telegram API is replaced by a recorder. */
function harness(config = cfg, options = {}) {
  const bot = createBot(config, { botInfo, ...options });
  const calls = [];
  const state = { adminDown: false };
  bot.api.config.use(async (_prev, method, payload) => {
    if (state.adminDown && payload.chat_id === ADMIN) throw new Error("chat gone");
    calls.push({ method, payload });
    if (method === "sendMessage") {
      return { ok: true, result: { message_id: calls.length, date: 0, chat: { id: payload.chat_id, type: "private" } } };
    }
    return { ok: true, result: true };
  });
  const user = { id: 42, is_bot: false, first_name: "Asha" };

  const send = (update) => bot.handleUpdate({ update_id: nextUpdate++, ...update });
  return {
    calls,
    state,
    sent: (method) => calls.filter((c) => c.method === method).map((c) => c.payload),
    typed: (text, extra = {}) =>
      send({
        message: {
          message_id: nextUpdate,
          date: 0,
          chat: { id: user.id, type: "private" },
          from: user,
          text,
          ...(text.startsWith("/")
            ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] }
            : {}),
          ...extra,
        },
      }),
    /** Answers the bot's "Contact support" prompt, as the reply box does. */
    answeredPrompt: (text) =>
      send({
        message: {
          message_id: nextUpdate,
          date: 0,
          chat: { id: user.id, type: "private" },
          from: user,
          text,
          reply_to_message: {
            message_id: 5,
            date: 0,
            chat: { id: user.id, type: "private" },
            from: { id: botInfo.id, is_bot: true, first_name: "Test" },
            text: msg.supportPrompt(cfg).replace(/<[^>]+>/g, ""),
          },
        },
      }),
    tapped: (data) =>
      send({
        callback_query: {
          id: String(nextUpdate),
          from: user,
          chat_instance: "x",
          data,
          message: {
            message_id: 9,
            date: 0,
            chat: { id: user.id, type: "private" },
            text: "menu",
          },
        },
      }),
    adminReplied: (text, ticketText) =>
      send({
        message: {
          message_id: nextUpdate,
          date: 0,
          chat: { id: ADMIN, type: "supergroup", title: "Support" },
          from: { id: 7, is_bot: false, first_name: "Admin" },
          text,
          reply_to_message: {
            message_id: 3,
            date: 0,
            chat: { id: ADMIN, type: "supergroup", title: "Support" },
            text: ticketText,
          },
        },
      }),
  };
}

describe("/start", () => {
  test("sends the logo with the welcome, then the menu", async () => {
    const h = harness();
    await h.typed("/start");

    const photo = h.sent("sendPhoto");
    assert.equal(photo.length, 1);
    assert.match(photo[0].caption, /Welcome, Asha/);
    assert.ok(photo[0].caption.length <= 1024, "fits a photo caption");

    const menu = h.sent("sendMessage");
    assert.equal(menu.length, 1);
    const labels = menu[0].reply_markup.inline_keyboard.flat().map((b) => b.text);
    for (const want of ["Get the app", "Web panel", "Support", "FAQ", "Security", "Contact"]) {
      assert.ok(labels.some((l) => l.includes(want)), `menu has ${want}`);
    }
  });

  test("falls back to text if the logo cannot be sent", async () => {
    const bot = createBot(cfg, { botInfo });
    const methods = [];
    bot.api.config.use(async (_p, method) => {
      methods.push(method);
      if (method === "sendPhoto") throw new Error("boom");
      return { ok: true, result: { message_id: 1, date: 0, chat: { id: 42, type: "private" } } };
    });
    await bot.handleUpdate({
      update_id: nextUpdate++,
      message: {
        message_id: 1, date: 0, chat: { id: 42, type: "private" },
        from: { id: 42, is_bot: false, first_name: "Asha" },
        text: "/start", entities: [{ type: "bot_command", offset: 0, length: 6 }],
      },
    });
    assert.deepEqual(methods.filter((m) => m !== "sendPhoto"), ["sendMessage", "sendMessage"]);
  });
});

describe("menu and shortcuts", () => {
  test("every registered command has a handler that answers", async () => {
    for (const { command } of COMMANDS) {
      if (command === "start") continue;
      const h = harness();
      await h.typed(`/${command}`);
      assert.equal(h.sent("sendMessage").length, 1, `/${command} replied`);
    }
  });

  test("buttons edit the menu message in place", async () => {
    const h = harness();
    await h.tapped("go:faq");
    const edit = h.sent("editMessageText");
    assert.equal(edit.length, 1);
    assert.match(edit[0].text, /Frequently asked/);
  });

  test("the download screen links to the APK and the web panel", async () => {
    const h = harness();
    await h.tapped("go:download");
    const urls = h.sent("editMessageText")[0].reply_markup.inline_keyboard
      .flat().map((b) => b.url).filter(Boolean);
    assert.deepEqual(urls, [cfg.apkUrl, cfg.webUrl]);
  });

  test("plain text gets pointed at the menu", async () => {
    const h = harness();
    await h.typed("hello?");
    assert.match(h.sent("sendMessage")[0].text, /didn't catch that/);
  });
});

describe("support", () => {
  test("tapping Support opens a reply box", async () => {
    const h = harness();
    await h.tapped("go:support");
    const prompt = h.sent("sendMessage")[0];
    assert.match(prompt.text, /Contact support/);
    assert.equal(prompt.reply_markup.force_reply, true);
  });

  test("a reply to the prompt reaches the admin chat with the user's id, escaped", async () => {
    const h = harness();
    await h.answeredPrompt("my <b>login</b> fails & fails");

    const toAdmin = h.sent("sendMessage").find((p) => p.chat_id === ADMIN);
    assert.ok(toAdmin, "forwarded to admin");
    assert.match(toAdmin.text, /#id42/);
    assert.match(toAdmin.text, /&lt;b&gt;login&lt;\/b&gt; fails &amp; fails/);

    const toUser = h.sent("sendMessage").find((p) => p.chat_id === 42);
    assert.match(toUser.text, /Message received/);
  });

  test("text that is not a reply to the prompt is not forwarded", async () => {
    const h = harness();
    await h.typed("hi admin");
    assert.equal(h.sent("sendMessage").filter((p) => p.chat_id === ADMIN).length, 0);
  });

  test("a reply to some other bot message is not forwarded", async () => {
    const h = harness();
    await h.typed("hello", {
      reply_to_message: {
        message_id: 5, date: 0, chat: { id: 42, type: "private" },
        from: { id: botInfo.id, is_bot: true, first_name: "Test" },
        text: "✨ 1XBET Agent Panel",
      },
    });
    assert.equal(h.sent("sendMessage").filter((p) => p.chat_id === ADMIN).length, 0);
  });

  test("a second ticket straight away is held back", async () => {
    const h = harness();
    await h.answeredPrompt("first");
    await h.answeredPrompt("second");
    assert.equal(h.sent("sendMessage").filter((p) => p.chat_id === ADMIN).length, 1);
  });

  test("an admin's reply goes back to the right user", async () => {
    const h = harness();
    const ticket = msg.adminTicket({ id: 42, first_name: "Asha" }, "help", 42);
    await h.adminReplied("Try resetting your password.", ticket);

    const back = h.sent("sendMessage").find((p) => p.chat_id === 42);
    assert.match(back.text, /Try resetting your password/);
  });

  test("a reply to something that is not a ticket is explained, not sent on", async () => {
    const h = harness();
    await h.adminReplied("hello", "just some chat message");
    const out = h.sent("sendMessage");
    assert.equal(out.length, 1);
    assert.equal(out[0].chat_id, ADMIN);
    assert.match(out[0].text, /Reply to one of the/);
  });

  test("with no admin chat configured, support says it is off", async () => {
    const h = harness({ ...cfg, adminChatId: null });
    await h.tapped("go:support");
    assert.match(h.sent("editMessageText")[0].text, /isn't switched on/);
    await h.answeredPrompt("anyone there?");
    assert.equal(h.sent("sendMessage").filter((p) => p.chat_id === ADMIN).length, 0);
  });
});

describe("request access", () => {
  /** A user's answer to one of the bot's access prompts, `lateBy` seconds after it was sent. */
  const answer = (h, promptHtml, text, lateBy = 10) =>
    h.typed(text, {
      date: 1000 + lateBy,
      reply_to_message: {
        message_id: 5,
        date: 1000,
        chat: { id: 42, type: "private" },
        from: { id: botInfo.id, is_bot: true, first_name: "Test" },
        text: promptHtml.replace(/<[^>]+>/g, ""),
      },
    });

  test("tapping the button opens step 1 in a reply box", async () => {
    const h = harness();
    await h.tapped("go:access");
    const prompt = h.sent("sendMessage")[0];
    assert.match(prompt.text, /step 1 of 3/);
    assert.equal(prompt.reply_markup.force_reply, true);
  });

  test("answers carry forward and the finished request reaches the admin", async () => {
    const h = harness();
    await answer(h, msg.accessPrompt(1), "Asha Rao");
    let next = h.sent("sendMessage").at(-1);
    assert.match(next.text, /step 2 of 3/);
    assert.match(next.text, /Name: Asha Rao/);

    await answer(h, msg.accessPrompt(2, { name: "Asha Rao" }), "+91 98765 43210");
    next = h.sent("sendMessage").at(-1);
    assert.match(next.text, /step 3 of 3/);
    assert.match(next.text, /Mobile: 9876543210/);

    await answer(h, msg.accessPrompt(3, { name: "Asha Rao", mobile: "9876543210" }), "asha@example.com");
    const toAdmin = h.sent("sendMessage").find((p) => p.chat_id === ADMIN);
    assert.match(toAdmin.text, /New access request/);
    assert.match(toAdmin.text, /Asha Rao/);
    assert.match(toAdmin.text, /9876543210/);
    assert.match(toAdmin.text, /asha@example\.com/);
    assert.match(toAdmin.text, /#id42/);
    assert.match(h.sent("sendMessage").at(-1).text, /Request sent/);
  });

  test("a bad answer is explained and the same step is asked again", async () => {
    const h = harness();
    await answer(h, msg.accessPrompt(2, { name: "Asha Rao" }), "12345");
    const again = h.sent("sendMessage").at(-1);
    assert.match(again.text, /step 2 of 3/);
    assert.match(again.text, /10-digit mobile/);
    assert.match(again.text, /Name: Asha Rao/, "earlier answers are kept");
    assert.equal(h.sent("sendMessage").filter((p) => p.chat_id === ADMIN).length, 0);
  });

  test("an answer after 5 minutes is refused and offers a fresh start", async () => {
    const h = harness();
    await answer(h, msg.accessPrompt(1), "Asha Rao", msg.ACCESS_WINDOW_SECONDS + 1);
    const out = h.sent("sendMessage").at(-1);
    assert.match(out.text, /Time's up/);
    const button = out.reply_markup.inline_keyboard.flat()[0];
    assert.equal(button.callback_data, "go:access");
  });

  test("an answer at exactly 5 minutes is still accepted", async () => {
    const h = harness();
    await answer(h, msg.accessPrompt(1), "Asha Rao", msg.ACCESS_WINDOW_SECONDS);
    assert.match(h.sent("sendMessage").at(-1).text, /step 2 of 3/);
  });

  test("odd characters in a name cannot inject markup", async () => {
    const h = harness();
    await answer(h, msg.accessPrompt(1), "<b>Hax</b>");
    assert.match(h.sent("sendMessage").at(-1).text, /letters only/);
  });

  test("with no admin chat configured, access says it is off", async () => {
    const h = harness({ ...cfg, adminChatId: null });
    await h.tapped("go:access");
    assert.match(h.sent("editMessageText")[0].text, /isn't switched on/);
  });
});

describe("request access with payment", () => {
  const payCfg = {
    ...cfg,
    accessApi: { url: "https://admin.example.com", key: "secret-key" },
    accessMethod: "upi",
    accessFee: "₹5,000",
  };
  const ADDRESS = "TBbwzuMH3nHdYMqft3vNtnvjRtGDVb7LVE";
  const usdtCfg = {
    ...payCfg,
    accessMethod: "usdt",
    accessNetwork: "TRC20 (Tron)",
    accessAddress: ADDRESS,
    accessFee: "3000 USDT",
  };
  const HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const asha = { name: "Asha Rao", mobile: "9876543210", email: "asha@example.com" };

  /** A stand-in for the admin panel's API that records what the bot sends it. */
  function fakeApi(respond = () => ({ status: 201, body: { ok: true, data: { created: true } } })) {
    const requests = [];
    const fetch = async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const reply = respond(requests.length);
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
    };
    return { requests, fetch };
  }

  /** A reply to some bot prompt; the QR prompt is a photo, so its words are a caption. */
  const reply = (h, prompt, text, { lateBy = 10, asCaption = false } = {}) =>
    h.typed(text, {
      date: 1000 + lateBy,
      reply_to_message: {
        message_id: 5,
        date: 1000,
        chat: { id: 42, type: "private" },
        from: { id: botInfo.id, is_bot: true, first_name: "Test" },
        [asCaption ? "caption" : "text"]: prompt.replace(/<[^>]+>/g, ""),
      },
    });
  const payReply = (h, text, opts) =>
    reply(h, msg.accessPaymentPrompt(payCfg, asha), text, { ...opts, asCaption: true });
  const toAdmin = (h) => h.sent("sendMessage").filter((p) => p.chat_id === ADMIN);

  test("the questions say there are four steps", async () => {
    const h = harness(payCfg);
    await h.tapped("go:access");
    assert.match(h.sent("sendMessage")[0].text, /step 1 of 4/);
  });

  test("the third answer brings up the QR and asks for the UTR, and sends nothing on yet", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    await reply(h, msg.accessPrompt(3, { name: asha.name, mobile: asha.mobile }, 4), asha.email);

    const photo = h.sent("sendPhoto");
    assert.equal(photo.length, 1);
    assert.match(photo[0].caption, /step 4 of 4/);
    assert.match(photo[0].caption, /Name: Asha Rao/);
    assert.match(photo[0].caption, /Mobile: 9876543210/);
    assert.match(photo[0].caption, /Email: asha@example\.com/);
    assert.match(photo[0].caption, /₹5,000/);
    assert.match(photo[0].caption, /12-digit UTR/);
    assert.ok(photo[0].caption.length <= 1024, "fits a photo caption");
    assert.equal(photo[0].reply_markup.force_reply, true);
    assert.equal(toAdmin(h).length, 0, "admin is told only once it is paid");
    assert.equal(api.requests.length, 0, "nothing stored before the UTR");
  });

  test("a UTR is stored in the database, then the admin is told", async () => {
    const api = fakeApi();
    const h = harness({ ...payCfg, accessFee: null }, { fetch: api.fetch });
    await payReply(h, "412345678901");

    assert.equal(api.requests.length, 1);
    const [call] = api.requests;
    assert.equal(call.url, "https://admin.example.com/api/bot/access-requests");
    assert.equal(call.headers.authorization, "Bearer secret-key");
    assert.deepEqual(call.body, {
      telegramId: "42",
      telegramUsername: null,
      ...asha,
      utr: "412345678901",
    });

    const notice = toAdmin(h)[0];
    assert.match(notice.text, /New access request/);
    assert.match(notice.text, /UTR: <code>412345678901<\/code>/);
    assert.match(notice.text, /#id42/, "the admin can still reply to the person");
    assert.match(h.sent("sendMessage").at(-1).text, /saved your UTR/);
  });

  test("spaces in a pasted UTR are ignored", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    await payReply(h, "4123 4567 8901");
    assert.equal(api.requests[0].body.utr, "412345678901");
  });

  test("a UTR that is not 12 digits is explained and asked for again", async () => {
    for (const bad of ["41234567890", "4123456789012", "41234567890a", "UTR412345678"]) {
      const api = fakeApi();
      const h = harness(payCfg, { fetch: api.fetch });
      await payReply(h, bad);
      assert.equal(api.requests.length, 0, `${bad} is not stored`);
      assert.equal(toAdmin(h).length, 0);
      const again = h.sent("sendMessage").at(-1);
      assert.match(again.text, /step 4 of 4/);
      assert.match(again.text, /exactly 12 digits/);
      assert.match(again.text, /Email: asha@example\.com/, "earlier answers are kept");
    }
  });

  test("asking again after a bad UTR can itself be answered", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    await payReply(h, "123");
    const askedAgain = h.sent("sendMessage").at(-1).text;
    await reply(h, askedAgain, "412345678901");
    assert.equal(api.requests.length, 1);
    assert.equal(api.requests[0].body.email, "asha@example.com");
  });

  test("a UTR someone else already used is refused and the admin is not bothered", async () => {
    const api = fakeApi(() => ({ status: 409, body: { ok: false } }));
    const h = harness(payCfg, { fetch: api.fetch });
    await payReply(h, "412345678901");
    assert.match(h.sent("sendMessage").at(-1).text, /already been submitted/);
    assert.equal(toAdmin(h).length, 0);
  });

  test("if the database cannot be reached the person is told to resend, and can straight away", async () => {
    let down = true;
    const api = fakeApi(() => {
      if (down) throw new Error("connect ETIMEDOUT");
      return { status: 201, body: { ok: true, data: { created: true } } };
    });
    const h = harness(payCfg, { fetch: api.fetch });
    const quiet = console.error;
    console.error = () => {};
    try {
      await payReply(h, "412345678901");
    } finally {
      console.error = quiet;
    }
    assert.match(h.sent("sendMessage").at(-1).text, /couldn't save that/);
    assert.match(h.sent("sendMessage").at(-1).text, /don't need to pay again/);
    assert.equal(toAdmin(h).length, 0, "nothing is announced that was not saved");

    down = false;
    await payReply(h, "412345678901");
    assert.equal(toAdmin(h).length, 1, "the retry was not blocked by the flood guard");
  });

  test("a server error from the API is treated the same way", async () => {
    const api = fakeApi(() => ({ status: 500, body: { ok: false, error: { message: "boom" } } }));
    const h = harness(payCfg, { fetch: api.fetch });
    const quiet = console.error;
    console.error = () => {};
    try {
      await payReply(h, "412345678901");
    } finally {
      console.error = quiet;
    }
    assert.match(h.sent("sendMessage").at(-1).text, /couldn't save that/);
    assert.equal(toAdmin(h).length, 0);
  });

  test("a repeat of the same UTR by the same person is not announced twice", async () => {
    const api = fakeApi(() => ({ status: 200, body: { ok: true, data: { created: false } } }));
    const h = harness(payCfg, { fetch: api.fetch });
    await payReply(h, "412345678901");
    assert.equal(toAdmin(h).length, 0);
    assert.match(h.sent("sendMessage").at(-1).text, /saved your UTR/);
  });

  test("if only the admin chat is down, the request is still saved and the person is told so", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    h.state.adminDown = true;
    const quiet = console.error;
    console.error = () => {};
    try {
      await payReply(h, "412345678901");
    } finally {
      console.error = quiet;
    }
    assert.equal(api.requests.length, 1);
    assert.match(h.sent("sendMessage").at(-1).text, /saved your UTR/);
  });

  test("the payment step allows 30 minutes, not 5", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    await payReply(h, "412345678901", { lateBy: 20 * 60 });
    assert.equal(api.requests.length, 1, "20 minutes in is fine");

    const late = harness(payCfg, { fetch: api.fetch });
    await payReply(late, "412345678902", { lateBy: msg.ACCESS_PAYMENT_WINDOW_SECONDS + 1 });
    assert.equal(api.requests.length, 1, "past 30 minutes is refused");
    const out = late.sent("sendMessage").at(-1);
    assert.match(out.text, /Time's up/);
    assert.match(out.text, /already paid, don't pay again/);
    const buttons = out.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(!buttons.includes("go:access"), "does not push a payer to start over");
    assert.ok(buttons.includes("go:support"));
  });

  test("a screenshot instead of a typed UTR is turned down politely", async () => {
    const api = fakeApi();
    const h = harness(payCfg, { fetch: api.fetch });
    await h.typed("", {
      text: undefined,
      photo: [{ file_id: "x", file_unique_id: "y", width: 1, height: 1 }],
      date: 1010,
      reply_to_message: {
        message_id: 5, date: 1000, chat: { id: 42, type: "private" },
        from: { id: botInfo.id, is_bot: true, first_name: "Test" },
        caption: msg.accessPaymentPrompt(payCfg, asha).replace(/<[^>]+>/g, ""),
      },
    });
    assert.match(h.sent("sendMessage").at(-1).text, /type your answer as text/);
    assert.equal(api.requests.length, 0);
  });

  test("if the QR cannot be sent, the person is told and nothing is stored", async () => {
    const api = fakeApi();
    const bot = createBot(payCfg, { botInfo, fetch: api.fetch });
    const calls = [];
    bot.api.config.use(async (_p, method, payload) => {
      calls.push({ method, payload });
      if (method === "sendPhoto") throw new Error("file missing");
      return { ok: true, result: { message_id: 1, date: 0, chat: { id: 42, type: "private" } } };
    });
    const quiet = console.error;
    console.error = () => {};
    try {
      await bot.handleUpdate({
        update_id: nextUpdate++,
        message: {
          message_id: 1, date: 1010, chat: { id: 42, type: "private" },
          from: { id: 42, is_bot: false, first_name: "Asha" },
          text: asha.email,
          reply_to_message: {
            message_id: 5, date: 1000, chat: { id: 42, type: "private" },
            from: { id: botInfo.id, is_bot: true, first_name: "Test" },
            text: msg.accessPrompt(3, asha, 4).replace(/<[^>]+>/g, ""),
          },
        },
      });
    } finally {
      console.error = quiet;
    }
    const last = calls.filter((c) => c.method === "sendMessage").at(-1);
    assert.match(last.payload.text, /couldn't load the payment QR/);
    assert.equal(api.requests.length, 0);
  });

  describe("paying in USDT", () => {
    const usdtReply = (h, text, opts) =>
      reply(h, msg.accessPaymentPrompt(usdtCfg, asha), text, { ...opts, asCaption: true });

    test("the QR caption names the network, shows the address and warns about the chain", () => {
      const caption = msg.accessPaymentPrompt(usdtCfg, asha);
      assert.match(caption, /Pay in USDT on TRC20 \(Tron\)/);
      assert.match(caption, /crypto wallet/);
      assert.doesNotMatch(caption, /UPI/);
      assert.match(caption, /Amount: <b>3000 USDT<\/b>/);
      assert.ok(caption.includes(`<code>${ADDRESS}</code>`), "address is copyable text");
      assert.match(caption, /only USDT<\/b> on <b>TRC20 \(Tron\)/);
      assert.match(caption, /transaction ID \(TXID\)/);
    });

    test("USDT is what you get when no method is chosen", () => {
      const caption = msg.accessPaymentPrompt({ ...usdtCfg, accessMethod: undefined }, asha);
      assert.match(caption, /Pay in USDT/);
    });

    test("the caption still fits Telegram's limit with the longest allowed answers", () => {
      const longest = { name: "A".repeat(80), mobile: "9876543210", email: `${"e".repeat(100)}@example.com` };
      assert.ok(msg.accessPaymentPrompt(usdtCfg, longest).length <= 1024);
    });

    test("a transaction ID is stored, lowercased, and the admin sees it as a TXID", async () => {
      const api = fakeApi();
      const h = harness(usdtCfg, { fetch: api.fetch });
      await usdtReply(h, ` ${HASH.toUpperCase()} `);

      assert.equal(api.requests.length, 1);
      assert.equal(api.requests[0].body.utr, HASH, "stored lowercase, trimmed");
      const notice = toAdmin(h)[0];
      assert.match(notice.text, new RegExp(`TXID: <code>${HASH}</code>`));
      assert.match(notice.text, /Tron explorer/);
      assert.match(h.sent("sendMessage").at(-1).text, /saved your transaction ID/);
    });

    test("a transaction ID in any format is accepted — there is no length or character rule", async () => {
      const odd = [
        HASH.slice(1),                // 63 characters, not the usual 64
        `${HASH}0`,                   // 65
        `0x${HASH}`,                  // Ethereum style prefix
        "abc",                        // very short
        "412345678901",               // a UPI-style number
        "TXN-2026/11 28_x#7",         // punctuation and mixed case
        "ünïcode-tx-ID",              // not even ASCII
        "x".repeat(msg.MAX_REFERENCE_LENGTH), // right at the ceiling
      ];
      for (const text of odd) {
        const api = fakeApi();
        const h = harness(usdtCfg, { fetch: api.fetch });
        await usdtReply(h, text);
        assert.equal(api.requests.length, 1, `${text.slice(0, 20)}… is stored`);
        assert.equal(toAdmin(h).length, 1, "and the admin is told");
        assert.match(h.sent("sendMessage").at(-1).text, /saved your transaction ID/);
      }
    });

    test("only an empty answer or an absurdly long one is turned away, and the ask is repeated", async () => {
      const tooLong = "x".repeat(msg.MAX_REFERENCE_LENGTH + 1);
      for (const text of [tooLong, " \n\t "]) {
        const api = fakeApi();
        const h = harness(usdtCfg, { fetch: api.fetch });
        await usdtReply(h, text);
        assert.equal(api.requests.length, 0, "not stored");
        const again = h.sent("sendMessage").at(-1);
        assert.match(again.text, /send your transaction ID \(TXID\), up to 256 characters/);
        assert.match(again.text, /step 4 of 4/);
        assert.doesNotMatch(again.text, /64/, "no 64-character rule is mentioned any more");
      }
    });

    test("the UPI method still insists on a 12-digit UTR", async () => {
      const api = fakeApi();
      const h = harness(payCfg, { fetch: api.fetch });
      await reply(h, msg.accessPaymentPrompt(payCfg, asha), HASH, { asCaption: true });
      assert.equal(api.requests.length, 0);
      assert.match(h.sent("sendMessage").at(-1).text, /exactly 12 digits/);
    });

    test("an ID someone else used is refused", async () => {
      const api = fakeApi(() => ({ status: 409, body: { ok: false } }));
      const h = harness(usdtCfg, { fetch: api.fetch });
      await usdtReply(h, HASH);
      assert.match(h.sent("sendMessage").at(-1).text, /transaction ID has already been submitted/);
      assert.equal(toAdmin(h).length, 0);
    });

    test("the expiry notice tells a payer not to pay twice and asks for the ID", async () => {
      const api = fakeApi();
      const h = harness(usdtCfg, { fetch: api.fetch });
      await usdtReply(h, HASH, { lateBy: msg.ACCESS_PAYMENT_WINDOW_SECONDS + 1 });
      assert.match(h.sent("sendMessage").at(-1).text, /don't pay again.*transaction ID/s);
      assert.equal(api.requests.length, 0);
    });
  });

  test("the safety advice stays true when payment is on", () => {
    assert.match(msg.security(payCfg), /never<\/b> ask you to pay in a chat/);
    assert.match(msg.security(payCfg), /only payment QR/);
    assert.match(msg.faq(payCfg), /pay by UPI/);
    assert.match(msg.security(cfg), /never<\/b> ask you to send money/, "unchanged when off");
  });

  test("fee text and answers cannot inject markup into the QR caption", () => {
    const caption = msg.accessPaymentPrompt(
      { ...payCfg, accessFee: "<b>1</b>" },
      { ...asha, name: "A<i>sha" },
    );
    assert.doesNotMatch(caption, /<i>sha/);
    assert.match(caption, /&lt;b&gt;1&lt;\/b&gt;/);
  });
});

describe("config", () => {
  const keep = { ...process.env };
  const withEnv = (vars, fn) => {
    for (const k of ["BOT_TOKEN", "ADMIN_CHAT_ID", "ACCESS_API_URL", "ACCESS_API_KEY", "ACCESS_FEE",
      "ACCESS_PAYMENT_METHOD", "ACCESS_PAY_NETWORK", "ACCESS_PAY_ADDRESS"]) delete process.env[k];
    Object.assign(process.env, { BOT_TOKEN: "1:t", ...vars });
    try { return fn(); } finally { process.env = { ...keep }; }
  };

  test("payment is off unless both the API address and key are set", async () => {
    const { loadConfig } = await import("../src/config.js");
    assert.equal(withEnv({}, loadConfig).accessApi, null);
    const on = withEnv({ ACCESS_API_URL: "https://admin.example.com/", ACCESS_API_KEY: "k", ACCESS_FEE: " ₹5,000 " }, loadConfig);
    assert.deepEqual(on.accessApi, { url: "https://admin.example.com", key: "k" });
    assert.equal(on.accessFee, "₹5,000");
  });

  test("the payment method defaults to USDT on TRC20, and bad values are refused", async () => {
    const { loadConfig } = await import("../src/config.js");
    const c = withEnv({}, loadConfig);
    assert.equal(c.accessMethod, "usdt");
    assert.equal(c.accessNetwork, "TRC20 (Tron)");
    assert.equal(c.accessAddress, null);
    assert.equal(withEnv({ ACCESS_PAYMENT_METHOD: " UPI " }, loadConfig).accessMethod, "upi");
    assert.throws(() => withEnv({ ACCESS_PAYMENT_METHOD: "bitcoin" }, loadConfig), /"usdt" or "upi"/);
    assert.equal(
      withEnv({ ACCESS_PAY_ADDRESS: "TBbwzuMH3nHdYMqft3vNtnvjRtGDVb7LVE" }, loadConfig).accessAddress,
      "TBbwzuMH3nHdYMqft3vNtnvjRtGDVb7LVE",
    );
    for (const typo of ["TBbwzuMH3nHdYMqft3vNtnvjRtGDVb7LV", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "TBbwzuMH3nHdYMqft3vNtnvjRtGDVb7LV0"]) {
      assert.throws(() => withEnv({ ACCESS_PAY_ADDRESS: typo }, loadConfig), /Tron \(TRC20\) address/);
    }
  });

  test("setting only one of the two is an error, not a silent half-setup", async () => {
    const { loadConfig } = await import("../src/config.js");
    assert.throws(() => withEnv({ ACCESS_API_URL: "https://admin.example.com" }, loadConfig), /set together/);
    assert.throws(() => withEnv({ ACCESS_API_KEY: "k" }, loadConfig), /set together/);
  });
});

describe("telling the person how their request went", () => {
  const notifyCfg = { token: "123:test", accessApi: { url: "https://admin.example.com", key: "shared-key" } };
  const call = (body, { key = "shared-key", method = "POST", raw } = {}) =>
    new Request("https://bot.example.com/api/notify", {
      method,
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      ...(method === "POST" ? { body: raw ?? JSON.stringify(body) } : {}),
    });
  const fakeTelegram = (fail) => {
    const sent = [];
    return { sent, sendMessage: async (chatId, text, extra) => { if (fail) throw fail; sent.push({ chatId, text, extra }); } };
  };
  const good = { telegramId: "42", decision: "APPROVED", name: "Asha Rao" };
  const run = async (req, api = fakeTelegram(), cfg = notifyCfg) => {
    const { handleNotify } = await import("../src/notify.js");
    const res = await handleNotify(req, cfg, api);
    return { status: res.status, json: await res.json(), api };
  };

  test("an approval is sent to that person, with fixed wording", async () => {
    const { status, json, api } = await run(call(good));
    assert.equal(status, 200);
    assert.equal(json.delivered, true);
    assert.equal(api.sent.length, 1);
    assert.equal(api.sent[0].chatId, "42");
    assert.match(api.sent[0].text, /Payment verified/);
    assert.match(api.sent[0].text, /Hi Asha Rao/);
    assert.equal(api.sent[0].extra.parse_mode, "HTML");
  });

  test("a rejection says so and offers Support, never a refund or a promise to pay back", async () => {
    const { api } = await run(call({ ...good, decision: "REJECTED" }));
    assert.match(api.sent[0].text, /couldn't verify your payment/);
    const buttons = api.sent[0].extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(buttons.includes("go:support"));
    assert.doesNotMatch(api.sent[0].text, /refund/i);
  });

  test("the name cannot inject markup", async () => {
    const { api } = await run(call({ ...good, name: "<b>Hax</b> & co" }));
    assert.match(api.sent[0].text, /Hi &lt;b&gt;Hax&lt;\/b&gt; &amp; co/);
  });

  test("a wrong, missing or differently-long key is refused and nothing is sent", async () => {
    for (const key of ["wrong", "shared-key-but-longer", "", null]) {
      const { status, api } = await run(call(good, { key }));
      assert.equal(status, 401, `key ${JSON.stringify(key)}`);
      assert.equal(api.sent.length, 0);
    }
  });

  test("with no key configured the endpoint is off, not open", async () => {
    const { status, api } = await run(call(good), fakeTelegram(), { token: "1:t", accessApi: null });
    assert.equal(status, 503);
    assert.equal(api.sent.length, 0);
  });

  test("it only takes a POST", async () => {
    assert.equal((await run(call(null, { method: "GET" }))).status, 405);
  });

  test("bad input is refused: free text cannot be smuggled in", async () => {
    const bad = [
      { ...good, decision: "PENDING" },
      { ...good, decision: "approved" },
      { ...good, telegramId: "abc" },
      { ...good, telegramId: 42 },
      { ...good, telegramId: "1".repeat(21) },
      { ...good, name: "" },
      { ...good, name: "x".repeat(81) },
      { telegramId: "42", decision: "APPROVED" },
      { ...good, text: "send money to me" }, // an extra field is ignored, never sent
    ];
    for (const body of bad.slice(0, -1)) {
      const { status, api } = await run(call(body));
      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(api.sent.length, 0);
    }
    const { api } = await run(call(bad.at(-1)));
    assert.doesNotMatch(api.sent[0].text, /send money/, "an extra `text` field is ignored");
    assert.equal((await run(call(null, { raw: "not json" }))).status, 400);
  });

  test("a person who blocked the bot, or never started it, is reported as undeliverable, not an error", async () => {
    const { GrammyError } = await import("grammy");
    for (const code of [403, 400]) {
      const err = new GrammyError("x", { ok: false, error_code: code, description: "Forbidden" }, "sendMessage", {});
      const { status, json } = await run(call(good), fakeTelegram(err));
      assert.equal(status, 200);
      assert.deepEqual({ ...json }, { ok: true, delivered: false, reason: "undeliverable" });
    }
  });

  test("any other Telegram failure is a 502 so the panel knows to say so", async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
      const { status, json } = await run(call(good), fakeTelegram(new Error("socket hang up")));
      assert.equal(status, 502);
      assert.equal(json.delivered, false);
    } finally {
      console.error = quiet;
    }
  });
});

describe("messages", () => {
  test("esc neutralises HTML", () => {
    assert.equal(msg.esc("<a>&"), "&lt;a&gt;&amp;");
  });

  test("ticketUserId round-trips", () => {
    assert.equal(msg.ticketUserId(msg.adminTicket({ first_name: "A" }, "x", 987)), 987);
    assert.equal(msg.ticketUserId("nothing here"), null);
  });

  test("nothing in the bot asks anyone for money", () => {
    const all = [msg.welcome(cfg, "A"), msg.faq(), msg.security(), msg.contact(cfg), msg.help()].join("\n");
    assert.doesNotMatch(all, /\bUSDT\b|TRC20|wallet address|setup fee|security deposit/i);
    assert.match(msg.security(), /never<\/b> ask you to send money/);
  });
});
