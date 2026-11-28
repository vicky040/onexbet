import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { ApiError } from "./errors";
import {
  depositReference,
  payinReference,
  payoutReference,
  referralCode,
  withUniqueReference,
} from "./ids";
import {
  commissionOf,
  D,
  money,
  toNumber,
  type Money,
  type Numeric,
} from "./money";
import type { Deposit, Payin, Payout } from "./types";
import { writeAudit } from "./audit";
import { notifyRequester } from "./bot-notify";

/**
 * Every balance change in the system goes through this module.
 *
 * The ledger model, taken from how the Flutter app presents each record:
 *
 *   deposit  — the agent funds their platform balance:
 *              balance += amount            (on approval)
 *   payin    — a player paid money into the agent's bank, and the platform
 *              credited that player, so the agent's float is spent:
 *              balance += commission - amount
 *   payout   — the agent paid a player out of their own bank, so the
 *              platform owes them the money back plus commission:
 *              balance += amount + commission   (on settlement)
 *
 * Balances are therefore never allowed below zero, and every change is
 * applied with a single atomic UPDATE ... RETURNING rather than a
 * read-modify-write, so two concurrent operations can never lose one
 * another's update.
 */

type Tx = Prisma.TransactionClient;

type BalanceChange = {
  previousBalance: Prisma.Decimal;
  newBalance: Prisma.Decimal;
};

/**
 * Adds `delta` (which may be negative) to the agent's balance atomically and
 * reports the balance either side of the change.
 */
async function applyBalanceDelta(
  tx: Tx,
  agentId: string,
  delta: Numeric,
): Promise<BalanceChange> {
  const amount = money(delta);
  const rows = await tx.$queryRaw<{ balance: string | number }[]>`
    UPDATE "Agent"
       SET balance = balance + ${amount.toFixed(2)}::numeric,
           "updatedAt" = now()
     WHERE id = ${agentId}
    RETURNING balance
  `;

  if (rows.length === 0) throw ApiError.notFound("Agent");

  const newBalance = money(rows[0].balance);
  if (newBalance.isNegative()) {
    throw new ApiError(
      "insufficient_balance",
      "This would take the agent's balance below zero",
      { shortfall: toNumber(newBalance.abs()) },
    );
  }

  return { previousBalance: money(newBalance.sub(amount)), newBalance };
}

/** Queues an in-app notification; used by the operations below. */
async function notifyAgent(
  tx: Tx,
  input: {
    agentId: string;
    title: string;
    body: string;
    createdById?: string | null;
    broadcastId?: string | null;
  },
) {
  return tx.notification.create({
    data: {
      agentId: input.agentId,
      title: input.title,
      body: input.body,
      createdById: input.createdById ?? null,
      broadcastId: input.broadcastId ?? null,
    },
  });
}

const inr = (value: Numeric) =>
  `₹${toNumber(value).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

// ---------------------------------------------------------------------------
// Deposits
// ---------------------------------------------------------------------------

/**
 * An agent submits a deposit request. Nothing is credited until approved.
 *
 * A USDT deposit is converted to rupees here, at the rate configured when it
 * is submitted — the client sends what it sent, never what it is worth. The
 * rate is stored on the record so a later change cannot alter history.
 */
export async function createDeposit(input: {
  agentId: string;
  amount: Numeric;
  currency?: "INR" | "USDT";
  usdtRate?: Numeric;
  /** Set when this deposit buys a joining plan rather than topping up. */
  plan?: "AGENT" | "MASTER";
  utr: string;
  proofUrl?: string | null;
  autoApprove?: boolean;
}): Promise<Deposit> {
  const currency = input.currency ?? "INR";
  const sent = money(input.amount);

  if (currency === "USDT" && !input.usdtRate) {
    throw new ApiError(
      "server_error",
      "No USDT rate is configured. Ask an admin to set one.",
    );
  }

  // The balance is always in rupees.
  const amount =
    currency === "USDT" ? money(D(sent).mul(D(input.usdtRate!))) : sent;

  return prisma.$transaction(async (tx) => {
    const agent = await tx.agent.findUnique({
      where: { id: input.agentId },
      select: { balance: true },
    });
    if (!agent) throw ApiError.notFound("Agent");

    const deposit = await withUniqueReference(
      (reference) =>
        tx.deposit.create({
          data: {
            reference,
            agentId: input.agentId,
            amount,
            currency,
            plan: input.plan ?? null,
            amountUsdt: currency === "USDT" ? sent : null,
            usdtRate: currency === "USDT" ? D(input.usdtRate!) : null,
            previousBalance: agent.balance,
            utr: input.utr,
            proofUrl: input.proofUrl ?? null,
            status: "PENDING",
          },
        }),
      depositReference,
    );

    if (!input.autoApprove) return deposit;

    const change = await applyBalanceDelta(tx, input.agentId, amount);
    return tx.deposit.update({
      where: { id: deposit.id },
      data: {
        status: "COMPLETED",
        previousBalance: change.previousBalance,
        afterBalance: change.newBalance,
        reviewedAt: new Date(),
        reviewNote: "Auto-approved",
      },
    });
  });
}

/** Admin approves a pending deposit, crediting the agent's balance. */
export async function approveDeposit(input: {
  depositId: string;
  adminId: string;
  note?: string;
}): Promise<Deposit> {
  const deposit = await prisma.$transaction(async (tx) => {
    const existing = await tx.deposit.findUnique({
      where: { id: input.depositId },
    });
    if (!existing) throw ApiError.notFound("Deposit");
    if (existing.status !== "PENDING") {
      throw ApiError.conflict(
        `This deposit has already been ${existing.status === "COMPLETED" ? "approved" : "rejected"}`,
      );
    }

    const joining = existing.plan === "AGENT" || existing.plan === "MASTER";

    // An ordinary top-up is simply credited. A joining plan is the agent's
    // first payout — they put money in, so they earn payout commission on
    // it — and part of it is held back as security rather than float.
    const change = joining
      ? await settleJoiningPlan(tx, existing, input.adminId)
      : await applyBalanceDelta(tx, existing.agentId, existing.amount);

    const updated = await tx.deposit.update({
      where: { id: existing.id },
      data: {
        status: "COMPLETED",
        previousBalance: change.previousBalance,
        afterBalance: change.newBalance,
        reviewedById: input.adminId,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
      },
    });

    if (!joining) {
      await notifyAgent(tx, {
        agentId: existing.agentId,
        title: "Deposit approved",
        body: `Your deposit ${existing.reference} of ${inr(existing.amount)} has been completed.`,
        createdById: input.adminId,
      });
    }

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "deposit.approve",
    entity: "Deposit",
    entityId: deposit.id,
    summary: `Approved deposit ${deposit.reference} of ${inr(deposit.amount)}`,
    meta: {
      amount: toNumber(deposit.amount),
      agentId: deposit.agentId,
      plan: deposit.plan,
    },
  });

  return deposit;
}

/**
 * Puts an agent on their plan and settles it as their opening payout.
 *
 * The agent paid the plan price in, so by the same rule as any payout they
 * earn their payout commission on it. Part of the price is then held back
 * as a security deposit, and what is left is their float:
 *
 *     balance += price + commission - security
 *
 * A master also gets the referral code they hand out.
 */
async function settleJoiningPlan(
  tx: Tx,
  deposit: Deposit,
  adminId: string,
): Promise<{ previousBalance: Money; newBalance: Money }> {
  const agent = await tx.agent.findUniqueOrThrow({
    where: { id: deposit.agentId },
    select: { referralCode: true, payoutCommissionRate: true },
  });
  const settings = await tx.settings.findUniqueOrThrow({
    where: { id: "default" },
  });

  const isMaster = deposit.plan === "MASTER";
  const rate = D(agent.payoutCommissionRate);
  const commission = commissionOf(deposit.amount, rate);

  // The security is set in USDT, so it is worth what the deposit itself was
  // valued at — using the rate stored on the deposit, not today's, or the
  // split would drift if the rate moved before an admin got to it.
  const securityUsdt = D(
    isMaster ? settings.masterPlanSecurityUsdt : settings.agentPlanSecurityUsdt,
  );
  const usdtRate = D(deposit.usdtRate ?? settings.usdtInrRate);
  const securityInr = money(securityUsdt.mul(usdtRate));

  const change = await applyBalanceDelta(
    tx,
    deposit.agentId,
    D(deposit.amount).add(commission).sub(securityInr),
  );

  await tx.agent.update({
    where: { id: deposit.agentId },
    data: {
      plan: deposit.plan === "MASTER" ? "MASTER" : "AGENT",
      securityDepositUsdt: { increment: securityUsdt },
      ...(isMaster && !agent.referralCode
        ? { referralCode: referralCode() }
        : {}),
    },
  });

  // Recorded as a settled payout so it shows in My Payments and counts
  // towards earnings, which is where the agent looks for this commission.
  const payout = await withUniqueReference(
    (reference) =>
      tx.payout.create({
        data: {
          reference,
          agentId: deposit.agentId,
          amount: deposit.amount,
          commissionRate: rate,
          commission,
          // Not paid out to anyone: the agent paid us.
          upiId: "-",
          note: `Joining plan (${isMaster ? "Master" : "Agent"})`,
          status: "COMPLETED",
          createdById: adminId,
          acceptedAt: new Date(),
          paidAt: new Date(),
          settledAt: new Date(),
        },
      }),
    payoutReference,
  );

  await notifyAgent(tx, {
    agentId: deposit.agentId,
    title: `${isMaster ? "Master" : "Agent"} plan activated`,
    body:
      `Your ${isMaster ? "Master" : "Agent"} plan is active. ` +
      `${inr(commission)} commission credited on ${payout.reference}, and ` +
      `${securityUsdt.toFixed(0)} USDT is held as your security deposit. ` +
      `Your balance is now ${inr(change.newBalance)}.`,
    createdById: adminId,
  });

  return change;
}

export async function rejectDeposit(input: {
  depositId: string;
  adminId: string;
  note?: string;
}): Promise<Deposit> {
  const deposit = await prisma.$transaction(async (tx) => {
    const existing = await tx.deposit.findUnique({
      where: { id: input.depositId },
    });
    if (!existing) throw ApiError.notFound("Deposit");
    if (existing.status !== "PENDING") {
      throw ApiError.conflict("Only a pending deposit can be rejected");
    }

    const updated = await tx.deposit.update({
      where: { id: existing.id },
      data: {
        status: "FAILED",
        reviewedById: input.adminId,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
      },
    });

    await notifyAgent(tx, {
      agentId: existing.agentId,
      title: "Deposit rejected",
      body: input.note
        ? `Deposit ${existing.reference} of ${inr(existing.amount)} was rejected: ${input.note}`
        : `Deposit ${existing.reference} of ${inr(existing.amount)} was rejected. Please check the UTR and try again.`,
      createdById: input.adminId,
    });

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "deposit.reject",
    entity: "Deposit",
    entityId: deposit.id,
    summary: `Rejected deposit ${deposit.reference} of ${inr(deposit.amount)}`,
    meta: { reason: input.note ?? null, agentId: deposit.agentId },
  });

  return deposit;
}

// ---------------------------------------------------------------------------
// Payins
// ---------------------------------------------------------------------------

/**
 * Records a payin against an agent: their float drops by the amount and
 * their commission is credited.
 */
/**
 * Values an amount in rupees, whatever it was handed over in.
 *
 * Balances are always in rupees, so a USDT figure is converted at the rate
 * in force when the record is made, and both the original amount and that
 * rate are stored — a later rate change must not rewrite history.
 */
async function inCurrency(
  tx: Tx,
  amount: Numeric,
  currency: "INR" | "USDT" | undefined,
): Promise<{
  amount: Money;
  currency: "INR" | "USDT";
  amountUsdt: Money | null;
  usdtRate: Money | null;
}> {
  const sent = money(amount);
  if (currency !== "USDT") {
    return { amount: sent, currency: "INR", amountUsdt: null, usdtRate: null };
  }

  const settings = await tx.settings.findUnique({ where: { id: "default" } });
  const rate = D(settings?.usdtInrRate ?? 0);
  if (rate.lte(0)) {
    throw new ApiError(
      "server_error",
      "No USDT rate is configured. Ask an admin to set one.",
    );
  }

  return {
    amount: money(sent.mul(rate)),
    currency: "USDT",
    amountUsdt: sent,
    usdtRate: rate,
  };
}

export async function recordPayin(input: {
  agentId: string;
  amount: Numeric;
  currency?: "INR" | "USDT";
  txnRef: string;
  bankAccountId?: string | null;
  commissionRate?: Numeric;
  adminId?: string | null;
}): Promise<Payin> {
  const payin = await prisma.$transaction(async (tx) => {
    const sent = await inCurrency(tx, input.amount, input.currency);
    const amount = sent.amount;

    const agent = await tx.agent.findUnique({
      where: { id: input.agentId },
      select: { id: true, payinCommissionRate: true },
    });
    if (!agent) throw ApiError.notFound("Agent");

    if (input.bankAccountId) {
      const bank = await tx.bankAccount.findFirst({
        where: { id: input.bankAccountId, agentId: input.agentId },
        select: { id: true },
      });
      if (!bank) throw ApiError.notFound("Bank account");
    }

    const rate = D(input.commissionRate ?? agent.payinCommissionRate);
    const commission = commissionOf(amount, rate);

    // Net effect on the float: commission earned, amount spent.
    const change = await applyBalanceDelta(
      tx,
      input.agentId,
      commission.sub(amount),
    );

    const created = await withUniqueReference(
      (reference) =>
        tx.payin.create({
          data: {
            reference,
            agentId: input.agentId,
            bankAccountId: input.bankAccountId ?? null,
            amount,
            currency: sent.currency,
            amountUsdt: sent.amountUsdt,
            usdtRate: sent.usdtRate,
            commissionRate: rate,
            commission,
            previousBalance: change.previousBalance,
            afterBalance: change.newBalance,
            txnRef: input.txnRef,
            status: "COMPLETED",
            createdById: input.adminId ?? null,
          },
        }),
      payinReference,
    );

    await notifyAgent(tx, {
      agentId: input.agentId,
      title: "Payin received",
      body: `${inr(amount)} processed from your wallet. Commission ${inr(commission)} earned.`,
      createdById: input.adminId ?? null,
    });

    return created;
  });

  if (input.adminId) {
    await writeAudit({
      adminId: input.adminId,
      action: "payin.create",
      entity: "Payin",
      entityId: payin.id,
      summary: `Recorded payin ${payin.reference} of ${inr(payin.amount)}`,
      meta: {
        agentId: payin.agentId,
        amount: toNumber(payin.amount),
        commission: toNumber(payin.commission),
      },
    });
  }

  return payin;
}

// ---------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------

/** Admin creates a payout, either open to all agents or assigned to one. */
export async function createPayout(input: {
  amount: Numeric;
  currency?: "INR" | "USDT";
  upiId: string;
  agentId?: string | null;
  commissionRate?: Numeric;
  note?: string | null;
  adminId: string;
}): Promise<Payout> {
  const payout = await prisma.$transaction(async (tx) => {
    const sent = await inCurrency(tx, input.amount, input.currency);
    const amount = sent.amount;
    let rate = D(input.commissionRate ?? 0);

    if (input.agentId) {
      const agent = await tx.agent.findUnique({
        where: { id: input.agentId },
        select: { payoutCommissionRate: true },
      });
      if (!agent) throw ApiError.notFound("Agent");
      if (input.commissionRate === undefined)
        rate = D(agent.payoutCommissionRate);
    } else if (input.commissionRate === undefined) {
      const settings = await tx.settings.findUnique({
        where: { id: "default" },
      });
      rate = D(settings?.defaultPayoutCommissionRate ?? 2);
    }

    return withUniqueReference(
      (reference) =>
        tx.payout.create({
          data: {
            reference,
            agentId: input.agentId ?? null,
            amount,
            currency: sent.currency,
            amountUsdt: sent.amountUsdt,
            usdtRate: sent.usdtRate,
            commissionRate: rate,
            commission: commissionOf(amount, rate),
            upiId: input.upiId,
            note: input.note ?? null,
            status: "OPEN",
            createdById: input.adminId,
          },
        }),
      payoutReference,
    );
  });

  await writeAudit({
    adminId: input.adminId,
    action: "payout.create",
    entity: "Payout",
    entityId: payout.id,
    summary: `Created payout ${payout.reference} of ${inr(payout.amount)}`,
    meta: {
      agentId: payout.agentId,
      amount: toNumber(payout.amount),
      upiId: payout.upiId,
    },
  });

  return payout;
}

/**
 * An agent claims an open payout. The status filter in the UPDATE makes this
 * safe when two agents tap at the same moment — exactly one wins.
 */
export async function acceptPayout(input: {
  reference: string;
  agentId: string;
}): Promise<Payout> {
  const payout = await prisma.payout.findUnique({
    where: { reference: input.reference },
  });
  if (!payout) throw ApiError.notFound("Payout");
  if (payout.agentId && payout.agentId !== input.agentId) {
    throw ApiError.conflict("This payout has already been taken");
  }
  if (payout.status !== "OPEN") {
    throw ApiError.conflict("This payout is no longer open");
  }

  const claimed = await prisma.payout.updateMany({
    where: { id: payout.id, status: "OPEN" },
    data: {
      agentId: input.agentId,
      status: "ACCEPTED",
      acceptedAt: new Date(),
    },
  });

  if (claimed.count === 0) {
    throw ApiError.conflict("This payout has already been taken");
  }

  return prisma.payout.findUniqueOrThrow({ where: { id: payout.id } });
}

/** The agent reports that they have paid the player. Awaits admin checking. */
export async function markPayoutPaid(input: {
  reference: string;
  agentId: string;
  note?: string;
}): Promise<Payout> {
  const payout = await prisma.payout.findUnique({
    where: { reference: input.reference },
  });
  if (!payout) throw ApiError.notFound("Payout");
  if (payout.agentId !== input.agentId) {
    throw ApiError.forbidden("This payout belongs to another agent");
  }
  if (payout.status !== "ACCEPTED") {
    throw ApiError.conflict(
      payout.status === "OPEN"
        ? "Accept the payout before marking it paid"
        : "This payout has already been reported",
    );
  }

  return prisma.payout.update({
    where: { id: payout.id },
    data: {
      status: "PAYMENT_RECEIVED",
      paidAt: new Date(),
      note: input.note ?? payout.note,
    },
  });
}

/** Admin confirms the player was paid and credits the agent. */
export async function settlePayout(input: {
  payoutId: string;
  adminId: string;
}): Promise<Payout> {
  const payout = await prisma.$transaction(async (tx) => {
    const existing = await tx.payout.findUnique({
      where: { id: input.payoutId },
    });
    if (!existing) throw ApiError.notFound("Payout");
    if (!existing.agentId) {
      throw ApiError.conflict(
        "Assign the payout to an agent before settling it",
      );
    }
    if (existing.status === "COMPLETED") {
      throw ApiError.conflict("This payout has already been settled");
    }
    if (
      existing.status !== "PAYMENT_RECEIVED" &&
      existing.status !== "ACCEPTED"
    ) {
      throw ApiError.conflict("Only an accepted or paid payout can be settled");
    }

    await applyBalanceDelta(
      tx,
      existing.agentId,
      D(existing.amount).add(existing.commission),
    );

    const updated = await tx.payout.update({
      where: { id: existing.id },
      data: {
        status: "COMPLETED",
        settledAt: new Date(),
        paidAt: existing.paidAt ?? new Date(),
      },
    });

    await notifyAgent(tx, {
      agentId: existing.agentId,
      title: "Payout completed",
      body: `Payout ${existing.reference} of ${inr(existing.amount)} was received successfully. Commission ${inr(existing.commission)} credited.`,
      createdById: input.adminId,
    });

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "payout.settle",
    entity: "Payout",
    entityId: payout.id,
    summary: `Settled payout ${payout.reference} of ${inr(payout.amount)}`,
    meta: {
      agentId: payout.agentId,
      credited: toNumber(D(payout.amount).add(payout.commission)),
    },
  });

  return payout;
}

/** Admin marks a payout failed. An open payout is released back to the pool. */
export async function failPayout(input: {
  payoutId: string;
  adminId: string;
  note?: string;
}): Promise<Payout> {
  const payout = await prisma.$transaction(async (tx) => {
    const existing = await tx.payout.findUnique({
      where: { id: input.payoutId },
    });
    if (!existing) throw ApiError.notFound("Payout");
    if (existing.status === "COMPLETED") {
      throw ApiError.conflict(
        "This payout is already settled; adjust the balance instead",
      );
    }

    const updated = await tx.payout.update({
      where: { id: existing.id },
      data: { status: "FAILED", note: input.note ?? existing.note },
    });

    if (existing.agentId) {
      await notifyAgent(tx, {
        agentId: existing.agentId,
        title: "Payout failed",
        body: input.note
          ? `Payout ${existing.reference} was marked failed: ${input.note}`
          : `Payout ${existing.reference} of ${inr(existing.amount)} was marked failed.`,
        createdById: input.adminId,
      });
    }

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "payout.fail",
    entity: "Payout",
    entityId: payout.id,
    summary: `Marked payout ${payout.reference} failed`,
    meta: { reason: input.note ?? null },
  });

  return payout;
}

// ---------------------------------------------------------------------------
// Manual balance adjustment
// ---------------------------------------------------------------------------

export async function adjustBalance(input: {
  agentId: string;
  amount: Numeric;
  reason: string;
  adminId: string;
}) {
  const delta = money(input.amount);

  const result = await prisma.$transaction(async (tx) => {
    const change = await applyBalanceDelta(tx, input.agentId, delta);

    await notifyAgent(tx, {
      agentId: input.agentId,
      title: delta.isPositive() ? "Balance credited" : "Balance debited",
      body: `${inr(delta.abs())} was ${delta.isPositive() ? "added to" : "deducted from"} your balance. ${input.reason}`,
      createdById: input.adminId,
    });

    return change;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "agent.adjustBalance",
    entity: "Agent",
    entityId: input.agentId,
    summary: `${delta.isPositive() ? "Credited" : "Debited"} ${inr(delta.abs())} — ${input.reason}`,
    meta: {
      delta: toNumber(delta),
      previousBalance: toNumber(result.previousBalance),
      newBalance: toNumber(result.newBalance),
      reason: input.reason,
    },
  });

  return {
    previousBalance: toNumber(result.previousBalance),
    newBalance: toNumber(result.newBalance),
  };
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export async function sendNotification(input: {
  title: string;
  body: string;
  agentId?: string;
  broadcast?: boolean;
  adminId: string;
}) {
  if (input.agentId) {
    const agent = await prisma.agent.findUnique({
      where: { id: input.agentId },
      select: { id: true },
    });
    if (!agent) throw ApiError.notFound("Agent");

    const notification = await prisma.notification.create({
      data: {
        agentId: input.agentId,
        title: input.title,
        body: input.body,
        createdById: input.adminId,
      },
    });

    await writeAudit({
      adminId: input.adminId,
      action: "notification.send",
      entity: "Notification",
      entityId: notification.id,
      summary: `Notified one agent: ${input.title}`,
      meta: { agentId: input.agentId },
    });

    return { recipients: 1 };
  }

  const recipients = await prisma.agent.findMany({
    where: { status: "ACTIVE" },
    select: { id: true },
  });
  if (recipients.length === 0) {
    throw ApiError.conflict("There are no active agents to notify");
  }

  const broadcastId = crypto.randomUUID();
  await prisma.notification.createMany({
    data: recipients.map((agent) => ({
      agentId: agent.id,
      title: input.title,
      body: input.body,
      broadcastId,
      createdById: input.adminId,
    })),
  });

  await writeAudit({
    adminId: input.adminId,
    action: "notification.broadcast",
    entity: "Notification",
    entityId: broadcastId,
    summary: `Broadcast to ${recipients.length} agents: ${input.title}`,
    meta: { recipients: recipients.length },
  });

  return { recipients: recipients.length, broadcastId };
}

// ---------------------------------------------------------------------------
// Corrections (super admin)
// ---------------------------------------------------------------------------

/**
 * Corrects a payin's figures and moves the agent's balance by the
 * difference.
 *
 * A payin's effect on the float is `commission - amount`. Re-computing that
 * and applying only the delta means the balance ends up where it would have
 * been had the record been right the first time, without unwinding
 * everything that happened since.
 *
 * `previousBalance` and `afterBalance` on *this* record are rewritten to
 * match; the snapshots on later records are left alone, because they are a
 * record of what the balance actually was at the time.
 */
export async function updatePayin(input: {
  payinId: string;
  amount?: Numeric;
  commissionRate?: Numeric;
  txnRef?: string;
  reason: string;
  adminId: string;
}): Promise<Payin> {
  const payin = await prisma.$transaction(async (tx) => {
    const existing = await tx.payin.findUnique({
      where: { id: input.payinId },
    });
    if (!existing) throw ApiError.notFound("Payin");

    const amount = money(input.amount ?? existing.amount);
    const rate = D(input.commissionRate ?? existing.commissionRate);
    const commission = commissionOf(amount, rate);

    const oldEffect = D(existing.commission).sub(existing.amount);
    const newEffect = commission.sub(amount);
    const difference = newEffect.sub(oldEffect);

    let previousBalance = existing.previousBalance;
    let afterBalance = existing.afterBalance;

    if (!difference.isZero()) {
      const change = await applyBalanceDelta(tx, existing.agentId, difference);
      // This record now describes the balance it leaves behind.
      previousBalance = money(D(change.newBalance).sub(newEffect));
      afterBalance = change.newBalance;
    }

    const updated = await tx.payin.update({
      where: { id: existing.id },
      data: {
        amount,
        commissionRate: rate,
        commission,
        previousBalance,
        afterBalance,
        txnRef: input.txnRef ?? existing.txnRef,
      },
    });

    if (!difference.isZero()) {
      await notifyAgent(tx, {
        agentId: existing.agentId,
        title: "Payin corrected",
        body: `Payin ${existing.reference} was corrected to ${inr(amount)} (commission ${inr(commission)}). ${input.reason}`,
        createdById: input.adminId,
      });
    }

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "payin.update",
    entity: "Payin",
    entityId: payin.id,
    summary: `Corrected payin ${payin.reference} to ${inr(payin.amount)}`,
    meta: {
      agentId: payin.agentId,
      amount: toNumber(payin.amount),
      commission: toNumber(payin.commission),
      commissionRate: toNumber(payin.commissionRate),
      reason: input.reason,
    },
  });

  return payin;
}

/**
 * Corrects a payout's figures.
 *
 * A settled payout has already credited `amount + commission`, so the
 * difference is applied to the balance. One that is still open, accepted or
 * failed has moved no money, so only the record changes.
 */
export async function updatePayoutAmounts(input: {
  payoutId: string;
  amount?: Numeric;
  commissionRate?: Numeric;
  upiId?: string;
  reason: string;
  adminId: string;
}): Promise<Payout> {
  const payout = await prisma.$transaction(async (tx) => {
    const existing = await tx.payout.findUnique({
      where: { id: input.payoutId },
    });
    if (!existing) throw ApiError.notFound("Payout");

    const amount = money(input.amount ?? existing.amount);
    const rate = D(input.commissionRate ?? existing.commissionRate);
    const commission = commissionOf(amount, rate);

    const wasCredited = existing.status === "COMPLETED";
    if (wasCredited && existing.agentId) {
      const oldCredit = D(existing.amount).add(existing.commission);
      const newCredit = amount.add(commission);
      const difference = newCredit.sub(oldCredit);
      if (!difference.isZero()) {
        await applyBalanceDelta(tx, existing.agentId, difference);
      }
    }

    const updated = await tx.payout.update({
      where: { id: existing.id },
      data: {
        amount,
        commissionRate: rate,
        commission,
        upiId: input.upiId ?? existing.upiId,
      },
    });

    if (existing.agentId) {
      await notifyAgent(tx, {
        agentId: existing.agentId,
        title: "Payout corrected",
        body: `Payout ${existing.reference} was corrected to ${inr(amount)} (commission ${inr(commission)}). ${input.reason}`,
        createdById: input.adminId,
      });
    }

    return updated;
  });

  await writeAudit({
    adminId: input.adminId,
    action: "payout.updateAmounts",
    entity: "Payout",
    entityId: payout.id,
    summary: `Corrected payout ${payout.reference} to ${inr(payout.amount)}`,
    meta: {
      agentId: payout.agentId,
      amount: toNumber(payout.amount),
      commission: toNumber(payout.commission),
      status: payout.status,
      reason: input.reason,
    },
  });

  return payout;
}

// ---------------------------------------------------------------------------
// Access requests (people who paid through the Telegram bot)
// ---------------------------------------------------------------------------

/**
 * Records a decision on a request: the payment was checked and is good
 * (APPROVED), or it was not (REJECTED). Approving does not create the agent —
 * that needs a password and a plan, and stays a deliberate step under Agents.
 *
 * Only a PENDING request can be decided. The status change is one atomic
 * update that matches only a pending row, so two admins clicking at once
 * cannot both decide it. Who decided and when lives in the audit log.
 */
export async function reviewAccessRequest(input: {
  id: string;
  adminId: string;
  decision: "APPROVED" | "REJECTED";
  note?: string;
}) {
  const claimed = await prisma.accessRequest.updateMany({
    where: { id: input.id, status: "PENDING" },
    data: { status: input.decision, reviewNote: input.note ?? null },
  });

  const request = await prisma.accessRequest.findUnique({
    where: { id: input.id },
  });
  if (!request) throw ApiError.notFound("Access request");
  if (claimed.count === 0) {
    throw ApiError.conflict(
      `This request was already ${request.status.toLowerCase()}`,
    );
  }

  const verb = input.decision === "APPROVED" ? "Approved" : "Rejected";
  await writeAudit({
    adminId: input.adminId,
    action: `accessRequest.${input.decision === "APPROVED" ? "approve" : "reject"}`,
    entity: "AccessRequest",
    entityId: request.id,
    summary: `${verb} access request from ${request.name}`,
    meta: {
      utr: request.utr,
      telegramId: request.telegramId,
      note: input.note ?? null,
    },
  });

  return request;
}

/**
 * After a decision is saved, tells the person on Telegram. The decision stands
 * whatever happens here. When the notice cannot be delivered, that is written
 * into the request's note, which the panel shows under the name — the row has
 * already turned to "Decided", so a message on the button would be gone.
 *
 * Returns whether they were told.
 */
export async function notifyAccessRequester(
  request: { id: string; telegramId: string; name: string; reviewNote: string | null },
  decision: "APPROVED" | "REJECTED",
  adminId: string,
): Promise<boolean> {
  const result = await notifyRequester({
    telegramId: request.telegramId,
    name: request.name,
    decision,
  });
  if (result.delivered) return true;

  const warning = `Telegram notice not delivered (${result.reason}) — contact them yourself`;
  await prisma.accessRequest.update({
    where: { id: request.id },
    data: {
      reviewNote: [request.reviewNote, warning].filter(Boolean).join(" · "),
    },
  });
  await writeAudit({
    adminId,
    action: "accessRequest.notifyFailed",
    entity: "AccessRequest",
    entityId: request.id,
    summary: `Could not notify ${request.name} on Telegram`,
    meta: { reason: result.reason, decision },
  });
  return false;
}
