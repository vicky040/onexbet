import { requireBot } from "@/lib/bot-auth";
import { prisma } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { ok, readBody, withRoute } from "@/lib/http";
import { createAccessRequestSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

/**
 * Called by the Telegram bot when someone has paid and typed in their UTR.
 *
 * Idempotent for the same person: sending the same UTR again (a retry, a
 * double tap) answers 200 with the stored row and `created: false`. The same
 * UTR from a different Telegram account is a 409, because one payment can
 * only buy one account.
 */
export const POST = withRoute(async (request: Request) => {
  requireBot(request);
  const input = await readBody(request, createAccessRequestSchema);

  const existing = await prisma.accessRequest.findUnique({
    where: { utr: input.utr },
  });
  if (existing) return alreadyHave(existing, input.telegramId);

  try {
    const created = await prisma.accessRequest.create({
      data: {
        telegramId: input.telegramId,
        telegramUsername: input.telegramUsername ?? null,
        name: input.name,
        mobile: input.mobile,
        email: input.email,
        utr: input.utr,
      },
    });
    return ok(shape(created, true), { status: 201 });
  } catch (error) {
    // Two requests with the same UTR raced past the check above; the
    // database's unique index decided, so answer as if we had seen it.
    if ((error as { code?: string }).code === "P2002") {
      const winner = await prisma.accessRequest.findUnique({
        where: { utr: input.utr },
      });
      if (winner) return alreadyHave(winner, input.telegramId);
    }
    throw error;
  }
});

function alreadyHave(
  row: { id: string; telegramId: string; status: string; utr: string },
  telegramId: string,
) {
  if (row.telegramId !== telegramId) {
    throw ApiError.conflict("This UTR has already been submitted");
  }
  return ok(shape(row, false));
}

function shape(
  row: { id: string; status: string; utr: string },
  created: boolean,
) {
  return {
    id: row.id,
    utr: row.utr,
    status: row.status,
    created,
  };
}
