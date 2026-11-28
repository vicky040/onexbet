import { InlineKeyboard } from "grammy";

/** The home screen: two buttons a row, so it reads as a tidy grid. */
export function mainKeyboard(cfg) {
  const kb = new InlineKeyboard()
    .text("📲 Get the app", "go:download")
    .text("🌐 Web panel", "go:panel")
    .row()
    .text("💬 Support", "go:support")
    .text("❓ FAQ", "go:faq")
    .row()
    .text("🔐 Security", "go:security")
    .text("📞 Contact", "go:contact")
    .row()
    .text("🔑 Request access", "go:access");
  return kb;
}

export function downloadKeyboard(cfg) {
  const kb = new InlineKeyboard();
  if (cfg.apkUrl) kb.url("⬇️ Download for Android", cfg.apkUrl).row();
  if (cfg.webUrl) kb.url("🌐 Open web panel", cfg.webUrl).row();
  return kb.text("⬅️ Back", "go:home");
}

export function panelKeyboard(cfg) {
  const kb = new InlineKeyboard();
  if (cfg.webUrl) kb.url("🌐 Open web panel", cfg.webUrl).row();
  return kb.text("⬅️ Back", "go:home");
}

export function startAgainKeyboard() {
  return new InlineKeyboard().text("🔑 Start again", "go:access");
}

export function backKeyboard() {
  return new InlineKeyboard().text("⬅️ Back", "go:home");
}

/** FAQ and security lead naturally to support, so offer it. */
export function backWithSupport() {
  return new InlineKeyboard()
    .text("💬 Ask support", "go:support")
    .text("⬅️ Back", "go:home");
}

