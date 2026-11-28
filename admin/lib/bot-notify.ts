/**
 * Asks the Telegram bot to tell someone how their access request went.
 *
 * The bot owns the Telegram token and the wording; this only says who and
 * which decision. It never throws: the decision is already saved by the time
 * this runs, and a failed notice must not undo or hide it.
 */

const TIMEOUT_MS = 8000;

export type NotifyResult =
  | { delivered: true }
  | { delivered: false; reason: string };

export async function notifyRequester(input: {
  telegramId: string;
  name: string;
  decision: "APPROVED" | "REJECTED";
}): Promise<NotifyResult> {
  const base = process.env.BOT_NOTIFY_URL?.trim().replace(/\/$/, "");
  const key = process.env.BOT_API_KEY?.trim();
  if (!base || !key) {
    return { delivered: false, reason: "notifications are not set up" };
  }

  try {
    const response = await fetch(`${base}/api/notify`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const body = (await response.json().catch(() => null)) as {
      delivered?: boolean;
      reason?: string;
    } | null;

    if (response.ok && body?.delivered === true) return { delivered: true };
    if (response.ok && body?.reason === "undeliverable") {
      return { delivered: false, reason: "they have blocked or never started the bot" };
    }
    console.error("[bot-notify] the bot answered", response.status, body?.reason);
    return { delivered: false, reason: "the bot could not send it" };
  } catch (error) {
    console.error("[bot-notify] could not reach the bot", (error as Error).message);
    return { delivered: false, reason: "the bot could not be reached" };
  }
}
