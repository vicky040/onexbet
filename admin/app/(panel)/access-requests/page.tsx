import type { AccessRequest, Prisma } from "@prisma/client";
import { ExternalLink } from "lucide-react";
import {
  approveAccessRequestAction,
  rejectAccessRequestAction,
} from "@/app/actions";
import { AutoRefresh } from "@/components/auto-refresh";
import { DataTable, type Column } from "@/components/data-table";
import { ActionForm, SubmitButton } from "@/components/form";
import {
  Card,
  DateTime,
  FilterBar,
  PageHeader,
  Pagination,
  Reference,
  StatTile,
  StatusBadge,
} from "@/components/ui";
import { getAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";

export const metadata = { title: "Access requests · 1XBET Agent Admin" };

const PER_PAGE = 25;
const STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;

/**
 * References are free text, so these only decide the label and whether a
 * Tronscan link would make sense: a Tron hash is 64 hex characters, a UPI UTR
 * is 12 digits. Anything else is shown as a plain transaction ID.
 */
const isTronHash = (reference: string) => /^[0-9a-f]{64}$/.test(reference);
const isUpiUtr = (reference: string) => /^\d{12}$/.test(reference);
const referenceLabel = (reference: string) =>
  isTronHash(reference) ? "USDT hash" : isUpiUtr(reference) ? "UPI UTR" : "Transaction ID";

export default async function AccessRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const actor = await getAdmin();

  // These rows carry people's contact details and payment references, and
  // they come from outside any master's referrals. The proxy already turns
  // masters away; this says so plainly if one gets here anyway.
  if (!actor || actor.role === "MASTER_ADMIN") {
    return (
      <>
        <PageHeader title="Access requests" />
        <Card title="Not available for master accounts">
          <p className="text-sm text-muted">
            Requests made through the Telegram bot are handled by the platform
            team. Master accounts can use the dashboard and their own agents.
          </p>
        </Card>
      </>
    );
  }

  const params = await searchParams;
  const page = Math.max(1, Number(params.page ?? 1) || 1);
  const status = params.status?.toUpperCase();
  const q = params.q?.trim();

  const where: Prisma.AccessRequestWhereInput = {
    ...(status && (STATUSES as readonly string[]).includes(status)
      ? { status: status as (typeof STATUSES)[number] }
      : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { mobile: { contains: q } },
            { email: { contains: q, mode: "insensitive" } },
            { utr: { contains: q, mode: "insensitive" } },
            { telegramId: { contains: q } },
            { telegramUsername: { contains: q.replace(/^@/, ""), mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const [requests, total, pending, everything] = await Promise.all([
    prisma.accessRequest.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PER_PAGE,
      take: PER_PAGE,
    }),
    prisma.accessRequest.count({ where }),
    prisma.accessRequest.count({ where: { status: "PENDING" } }),
    prisma.accessRequest.count(),
  ]);

  const columns: Column<AccessRequest>[] = [
    {
      header: "Name",
      primary: true,
      cell: (request) => (
        <div className="min-w-0">
          <span className="block truncate font-medium text-navy">
            {request.name}
          </span>
          {request.reviewNote ? (
            <span className="block truncate text-xs text-muted">
              {request.reviewNote}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      header: "Contact",
      cell: (request) => (
        <div className="min-w-0">
          <span className="tabular block text-xs">+91 {request.mobile}</span>
          <span className="block truncate text-xs text-muted">
            {request.email}
          </span>
        </div>
      ),
    },
    {
      header: "Telegram",
      cell: (request) =>
        request.telegramUsername ? (
          <a
            href={`https://t.me/${request.telegramUsername}`}
            target="_blank"
            rel="noopener noreferrer"
            className="block truncate text-xs font-medium text-navy hover:text-sky hover:underline"
          >
            @{request.telegramUsername}
          </a>
        ) : (
          <span className="tabular text-xs text-muted">id {request.telegramId}</span>
        ),
    },
    {
      header: "Payment reference",
      cell: (request) => (
        <div className="min-w-0">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted">
            {referenceLabel(request.utr)}
          </span>
          <Reference>
            {/* Break anywhere: an ID has no spaces to wrap at. */}
            <span className="break-all">{request.utr}</span>
          </Reference>
          {isTronHash(request.utr) ? (
            <a
              href={`https://tronscan.org/#/transaction/${request.utr}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-navy hover:text-sky hover:underline"
            >
              Check on Tronscan
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </div>
      ),
    },
    { header: "Status", cell: (request) => <StatusBadge status={request.status} /> },
    { header: "Submitted", cell: (request) => <DateTime value={request.createdAt} /> },
    {
      header: "",
      actions: true,
      cell: (request) =>
        request.status === "PENDING" ? (
          <>
            <ActionForm
              action={approveAccessRequestAction}
              hideMessage
              confirm={`Mark ${request.name}'s payment as verified?\n\nThis does not create their agent account — add them under Agents next.`}
            >
              <input type="hidden" name="requestId" value={request.id} />
              <SubmitButton variant="success" size="sm">
                Approve
              </SubmitButton>
            </ActionForm>
            <ActionForm
              action={rejectAccessRequestAction}
              hideMessage
              confirm={`Reject the request from ${request.name}?\n\nThis only records the decision. It does not refund or contact them.`}
            >
              <input type="hidden" name="requestId" value={request.id} />
              <SubmitButton variant="secondary" size="sm">
                Reject
              </SubmitButton>
            </ActionForm>
          </>
        ) : (
          <span className="text-xs text-muted">Decided</span>
        ),
    },
  ];

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader
        title="Access requests"
        subtitle="People who asked for an account in the Telegram bot and paid. Check the payment and approve or reject it, then create the agent under Agents."
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile
          tone={pending > 0 ? "warning" : "default"}
          label="Awaiting review"
          value={`${pending}`}
          hint="Payment not yet checked"
        />
        <StatTile label="All requests" value={`${everything}`} hint="Since the bot started taking payment" />
        <StatTile label="Shown here" value={`${total}`} hint="Matching the filter" />
      </div>

      <div className="mt-6">
        <Card bodyClassName="p-5">
          <FilterBar reset="/access-requests">
            <label className="block">
              <span className="label">Search</span>
              <input
                className="field sm:w-72"
                name="q"
                defaultValue={q ?? ""}
                placeholder="Name, mobile, email, hash or @username"
              />
            </label>
            <label className="block">
              <span className="label">Status</span>
              <select
                className="field sm:w-44"
                name="status"
                defaultValue={status ?? ""}
              >
                <option value="">All</option>
                <option value="PENDING">Pending</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
              </select>
            </label>
          </FilterBar>

          <DataTable
            columns={columns}
            rows={requests}
            rowKey={(request) => request.id}
            empty="No access requests match this filter."
            minWidth="56rem"
          />

          <Pagination
            page={page}
            totalPages={Math.max(1, Math.ceil(total / PER_PAGE))}
            total={total}
            query={{ q, status }}
            basePath="/access-requests"
          />
        </Card>
      </div>
    </>
  );
}
