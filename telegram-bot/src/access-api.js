/**
 * Stores a paid access request in the admin panel's database. The bot has no
 * database of its own, so this is its only way to remember a UTR.
 */

const TIMEOUT_MS = 8000;

/** Thrown when the request could not be stored, for any reason but a duplicate. */
export class AccessApiError extends Error {}

/**
 * Resolves `{ duplicate: false, created }` once the request is stored, or
 * `{ duplicate: true }` when that UTR was already submitted by someone else.
 * Anything else — a network failure, a bad key, a 5xx — throws, so the caller
 * can tell the person to try again rather than pretend it worked.
 *
 * `fetchImpl` is only replaced by tests.
 */
export async function saveAccessRequest(api, request, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`${api.url}/api/bot/access-requests`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${api.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new AccessApiError(`Could not reach the admin API: ${error.message}`);
  }

  if (response.status === 409) return { duplicate: true };

  if (!response.ok) {
    // Never log the request body: it holds the person's contact details.
    const body = await response.json().catch(() => null);
    const why = body?.error?.message ?? "no details";
    throw new AccessApiError(`The admin API answered ${response.status}: ${why}`);
  }

  const body = await response.json().catch(() => null);
  return { duplicate: false, created: body?.data?.created !== false };
}
