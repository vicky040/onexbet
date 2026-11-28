import { loadConfig } from "../src/config.js";
import { handleNotify } from "../src/notify.js";

/**
 * Called by the admin panel when it approves or rejects an access request.
 * See src/notify.js for what it accepts and why it is safe to expose.
 */
export default {
  async fetch(request) {
    try {
      return await handleNotify(request, loadConfig());
    } catch (error) {
      // Unlike the Telegram webhook, a 500 is right here: the panel is the
      // caller, and it needs to know the notice did not go out.
      console.error("Notify failed:", error.message);
      return new Response(JSON.stringify({ ok: false, error: "Server error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
  },
};
