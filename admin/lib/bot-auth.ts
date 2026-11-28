import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors";
import { bearerFrom } from "./tokens";

/**
 * The Telegram bot is not an agent or an admin, so it has no login. It
 * presents one shared secret (BOT_API_KEY) instead, and can only reach the
 * routes under /api/bot.
 *
 * Both sides are hashed first, so the comparison is constant-time whatever
 * the lengths are.
 */
export function requireBot(request: Request): void {
  const expected = process.env.BOT_API_KEY?.trim();
  if (!expected) {
    // Switched off rather than open: with no key set, nobody gets in.
    console.error("[bot-api] BOT_API_KEY is not set, so the bot API is disabled.");
    throw new ApiError("server_error", "The bot API is not switched on.");
  }

  const presented = bearerFrom(request);
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!presented || !timingSafeEqual(digest(presented), digest(expected))) {
    throw ApiError.unauthorized("Invalid bot key");
  }
}
