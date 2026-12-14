"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Clock3, PoundSterling, Printer, ReceiptText, Wallet, X } from "lucide-react";
import clsx from "clsx";
import { PageHead } from "@/components/ui/PageHead";
import { PageGuide } from "@/components/ui/PageGuide";
import { Panel } from "@/components/ui/Panel";
import { Kpi } from "@/components/ui/Kpi";
import { DatePicker } from "@/components/ui/DatePicker";
import { addDays, shortDay, type SalesPeriod, type SalesWindow } from "@/lib/salesPeriod";
import type { BookingInfo, DepositRow, SaleAllocation, SaleRow, SalesAgent } from "@/lib/salesReport";
import { MONTH_NAMES } from "@/lib/formatDate";
import type { JobStatus } from "@/lib/supabase/database.types";

const PERIODS: { key: SalesPeriod; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
  { key: "custom", label: "Custom" },
];

const CARDS_AT_A_TIME = 20;

type AllocationFilter = "all" | "allocated" | "not_allocated";

const ALLOCATION_FILTERS: { key: AllocationFilter; label: string }[] = [
  { key: "all", label: "All sales" },
  { key: "allocated", label: "Allocated to driver" },
  { key: "not_allocated", label: "Not allocated" },
];

const ALLOCATION_LABEL: Record<SaleAllocation, string> = {
  allocated: "Allocated",
  partial: "Partly allocated",
  none: "Not allocated",
};

const ALLOCATION_STYLE: Record<SaleAllocation, string> = {
  allocated: "bg-emerald-50 text-emerald-700",
  partial: "bg-orange-50 text-orange-700",
  none: "bg-amber-50 text-amber-700",
};

const JOB_STATUS_NOTE: Record<JobStatus, string> = {
  unassigned: "Awaiting a driver",
  offered: "Offered, no answer yet",
  accepted_by_supplier: "Accepted by driver",
  rejected_by_supplier: "Rejected, needs a new driver",
  pending_reapproval: "Awaiting driver re-approval",
  confirmed: "Confirmed",
  completed: "Completed",
  cancelled: "Cancelled",
};

const numberFormat = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function gbp(amount: number) {
  return `£${numberFormat.format(amount)}`;
}

function sumGbp(rows: { gbp: number | null }[]) {
  return rows.reduce((sum, r) => sum + (r.gbp ?? 0), 0);
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const isAllocated = (r: SaleRow) => r.allocation === "allocated";

export function SalesPage({
  window: range,
  anchor,
  today,
  rows,
  deposits,
  salesAgents,
  cancelledCount,
  generatedAt,
}: {
  window: SalesWindow;
  anchor: string;
  today: string;
  rows: SaleRow[];
  deposits: DepositRow[];
  salesAgents: SalesAgent[];
  cancelledCount: number;
  generatedAt: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Phones and tablets only; the table (and so the printout) always has every sale.
  const [cardLimit, setCardLimit] = useState(CARDS_AT_A_TIME);

  const agentFilter = searchParams.get("agent") ?? "";
  const allocationFilter: AllocationFilter =
    ALLOCATION_FILTERS.find((f) => f.key === searchParams.get("allocation"))?.key ?? "all";

  function hrefWith(changes: Record<string, string>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    return `${pathname}?${params.toString()}`;
  }

  // Agent and allocation only narrow rows already on the page, so they update
  // the URL without asking the server for the same data again.
  function setFilter(changes: Record<string, string>) {
    window.history.replaceState(null, "", hrefWith(changes));
  }

  const agents = useMemo(() => {
    // Everyone who sells, plus anyone else (a suspended user, an admin) who has something in this period.
    const byId = new Map(salesAgents.map((a) => [a.id, a.name]));
    for (const r of [...rows, ...deposits]) byId.set(r.agentId, r.agentName);
    return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, deposits, salesAgents]);
  const agentName = agents.find((a) => a.id === agentFilter)?.name ?? (agentFilter ? "Selected agent" : "All agents");

  const visible = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!agentFilter || r.agentId === agentFilter) &&
          (allocationFilter === "all" || isAllocated(r) === (allocationFilter === "allocated")),
      ),
    [rows, agentFilter, allocationFilter],
  );

  // A deposit-only booking can't be dispatched yet, so it never matches "Allocated to driver".
  const visibleDeposits = deposits.filter((d) => (!agentFilter || d.agentId === agentFilter) && allocationFilter !== "allocated");
  const depositValue = sumGbp(visibleDeposits);
  const depositPaid = visibleDeposits.reduce((sum, d) => sum + (d.paidGbp ?? 0), 0);
  const depositBalance = visibleDeposits.reduce((sum, d) => sum + (d.balanceGbp ?? 0), 0);

  // Sales the chosen agent quoted that were then assigned to someone else —
  // without this the AI assistant looks like it sold nothing.
  const handedOver = agentFilter ? rows.filter((r) => r.quotedById === agentFilter) : [];

  const total = sumGbp(visible);
  const netTotal = visible.reduce((sum, r) => sum + (r.netGbp ?? 0), 0);
  const allocated = visible.filter(isAllocated);
  const notAllocated = visible.filter((r) => !isAllocated(r));
  const unconverted = [...visible, ...visibleDeposits].filter((r) => r.gbp == null);
  const convertedCount = visible.filter((r) => r.gbp != null).length;

  const byAgent = useMemo(() => {
    const groups = new Map<string, SaleRow[]>();
    for (const r of visible) groups.set(r.agentId, [...(groups.get(r.agentId) ?? []), r]);
    return [...groups.values()]
      .map((sales) => ({
        id: sales[0]!.agentId,
        name: sales[0]!.agentName,
        count: sales.length,
        allocated: sales.filter(isAllocated).length,
        gbp: sumGbp(sales),
      }))
      .sort((a, b) => b.gbp - a.gbp);
  }, [visible]);

  const bars = useMemo(() => chartBars(range.days, visible), [range.days, visible]);

  function print() {
    // Browsers use the page title as the suggested PDF file name.
    const previous = document.title;
    const restore = () => {
      document.title = previous;
    };
    window.addEventListener("afterprint", restore, { once: true });
    document.title = `Sales report - ${range.label}${agentFilter ? ` - ${agentName}` : ""}`;
    window.print();
  }

  const allocationLabel = ALLOCATION_FILTERS.find((f) => f.key === allocationFilter)!.label;
  const isFuture = range.next > today;
  const isCustom = range.period === "custom";
  const periodWord = isCustom ? "period" : range.period;

  /** Switching view stays on the dates being looked at. */
  function periodHref(period: SalesPeriod) {
    const lastDay = range.to > today && range.from <= today ? today : range.to;
    if (period === "custom") return hrefWith({ period, from: range.from, to: lastDay, date: "" });
    return hrefWith({ period, date: isCustom ? lastDay : anchor, from: "", to: "" });
  }

  /** Previous / next: one day, week or month, or the same number of days for a custom range. */
  function stepHref(start: string) {
    return isCustom ? hrefWith({ from: start, to: addDays(start, range.days.length - 1) }) : hrefWith({ date: start });
  }

  return (
    <div className="print:text-[10px]">
      {/* Only while this page is open, so other pages keep their own print layout. */}
      <style>{"@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } }"}</style>

      <div className="print:hidden">
        <PageHead
          eyebrow="Sales"
          title="Sales"
          text="Every paid booking for the dates you choose, with who sold it and whether a driver is allocated."
          action={
            <div className="flex flex-wrap gap-2">
              <PageGuide
                title="Sales"
                subtitle="Master Admin only. All totals are in GBP."
                sections={[
                  {
                    heading: "What counts as a sale",
                    bullets: true,
                    body: [
                      "A booking counts on the day it was first paid in full (UK time).",
                      "Bookings with only a deposit paid are shown on their own line and table, on the day of the first payment. They are not in the sales totals. Once the balance is paid, the booking becomes a sale on that day.",
                      "Quotes that are accepted but not paid are not shown.",
                      "Cancelled bookings are left out. The page tells you how many there were.",
                    ],
                  },
                  {
                    heading: "Choosing dates",
                    bullets: true,
                    body: [
                      "Day, Week and Month show the period around the date you pick. The arrows move to the previous or next one.",
                      "Custom shows any From and To dates you choose, both days included.",
                    ],
                  },
                  {
                    heading: "Amounts",
                    bullets: true,
                    body: [
                      "Sale amounts are what the customer pays, including VAT. The total without VAT is shown under it.",
                      "Other currencies are converted to GBP at today's exchange rate, so past totals can move slightly. The original amount is shown under each sale.",
                      "Driver cost is the agreed cost plus any later adjustments, in GBP.",
                    ],
                  },
                  {
                    heading: "Agents",
                    bullets: true,
                    body: [
                      "A sale belongs to the booking's current owner. If a booking is assigned to someone else, the sale moves with it.",
                      "If someone else made the quote, such as the AI assistant, their name is shown under the agent. Choose them in the agent list to see how many of their quotes became sales for other agents.",
                    ],
                  },
                  {
                    heading: "Allocated or not",
                    bullets: true,
                    body: [
                      "Allocated: a driver or supplier has accepted every leg of the booking.",
                      "Partly allocated: only some legs have a driver. It is counted under Not allocated, because work is still left.",
                      "Not allocated: nobody has accepted yet, including jobs that are offered and waiting for an answer.",
                    ],
                  },
                  {
                    heading: "Printing",
                    body: ["Print / Save as PDF prints exactly what is selected. To download it, choose Save as PDF in the print window."],
                  },
                ]}
              />
              <button
                type="button"
                onClick={print}
                className="flex items-center gap-2 rounded-xl bg-primary-500 px-5 py-3 text-sm font-bold text-white"
              >
                <Printer size={17} />
                Print / Save as PDF
              </button>
            </div>
          }
        />

        <Panel className="mb-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="flex rounded-xl border p-1">
              {PERIODS.map((p) => (
                <Link
                  key={p.key}
                  href={periodHref(p.key)}
                  aria-current={range.period === p.key ? "true" : undefined}
                  className={clsx(
                    "flex-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-center text-sm font-bold sm:flex-none sm:px-4",
                    range.period === p.key ? "bg-primary-500 text-white" : "text-slate-600 hover:bg-slate-50",
                  )}
                >
                  {p.label}
                </Link>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <Link href={stepHref(range.prev)} aria-label={`Previous ${periodWord}`} className="shrink-0 rounded-xl border p-2.5 hover:bg-slate-50">
                <ChevronLeft size={18} />
              </Link>
              {isCustom ? (
                // Picking a From after the To (or the reverse) moves both, so the range is never upside down.
                <div className="flex min-w-0 flex-1 gap-1.5 sm:flex-none">
                  <RangeDate
                    label="From"
                    value={range.from}
                    onChange={(from) => router.push(hrefWith({ from, to: from > range.to ? from : range.to }))}
                  />
                  <RangeDate
                    label="To"
                    value={range.to}
                    onChange={(to) => router.push(hrefWith({ to, from: to < range.from ? to : range.from }))}
                  />
                </div>
              ) : (
                <DatePicker
                  value={anchor}
                  onChange={(date) => router.push(hrefWith({ date }))}
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold sm:flex-none"
                />
              )}
              <Link
                href={stepHref(range.next)}
                aria-label={`Next ${periodWord}`}
                aria-disabled={isFuture}
                tabIndex={isFuture ? -1 : undefined}
                className={clsx("shrink-0 rounded-xl border p-2.5 hover:bg-slate-50", isFuture && "pointer-events-none opacity-40")}
              >
                <ChevronRight size={18} />
              </Link>
            </div>
            {!isCustom && (today < range.from || today > range.to) && (
              <Link href={hrefWith({ date: "" })} className="text-sm font-bold text-primary-600">
                Go to {range.period === "day" ? "today" : `this ${range.period}`}
              </Link>
            )}
            <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap xl:ml-auto">
              <select
                aria-label="Agent"
                value={agentFilter}
                onChange={(e) => setFilter({ agent: e.target.value })}
                className="w-full min-w-0 rounded-xl border bg-white px-3 py-2 sm:w-auto"
              >
                <option value="">All agents</option>
                {agentFilter && !agents.some((a) => a.id === agentFilter) && <option value={agentFilter}>Selected agent</option>}
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Driver allocation"
                value={allocationFilter}
                onChange={(e) => setFilter({ allocation: e.target.value === "all" ? "" : e.target.value })}
                className="w-full min-w-0 rounded-xl border bg-white px-3 py-2 sm:w-auto"
              >
                {ALLOCATION_FILTERS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
              {(agentFilter || allocationFilter !== "all") && (
                <button
                  type="button"
                  onClick={() => setFilter({ agent: "", allocation: "" })}
                  className="col-span-2 flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-50"
                >
                  <X size={16} />
                  Clear filters
                </button>
              )}
            </div>
          </div>
        </Panel>
        <h2 className="mb-4 text-xl font-black">{range.label}</h2>
      </div>

      <div className="mb-4 hidden border-b pb-3 print:block">
        <h1 className="text-xl font-black">Sales report: {range.label}</h1>
        <p className="mt-1">
          {agentName} · {allocationLabel} · All totals in GBP · Printed from data at {generatedAt}
        </p>
      </div>

      {unconverted.length > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-700">
          <AlertTriangle size={16} className="shrink-0" />
          {plural(unconverted.length, "booking")} could not be converted to GBP (no exchange rate for{" "}
          {[...new Set(unconverted.map((r) => r.currency))].join(", ")}), so the GBP totals do not include{" "}
          {unconverted.length === 1 ? "it" : "them"}.
        </div>
      )}

      {/* Phones: the same four figures in one compact card. */}
      <Panel className="grid grid-cols-2 gap-x-3 gap-y-4 sm:hidden print:hidden">
        <MiniStat title="Total sales" value={gbp(total)} note={`${gbp(netTotal)} without VAT`} />
        <MiniStat title="Number of sales" value={String(visible.length)} note={convertedCount > 0 ? `${gbp(total / convertedCount)} average` : ""} />
        <MiniStat title="Allocated to driver" value={String(allocated.length)} note={gbp(sumGbp(allocated))} />
        <MiniStat title="Not allocated" value={String(notAllocated.length)} note={gbp(sumGbp(notAllocated))} warn={notAllocated.length > 0} />
      </Panel>

      <div className="hidden gap-4 sm:grid sm:grid-cols-2 xl:grid-cols-4 print:grid print:grid-cols-4 print:gap-2">
        <Kpi title="Total sales" value={gbp(total)} delta={`${gbp(netTotal)} without VAT`} icon={PoundSterling} />
        <Kpi
          title="Number of sales"
          value={String(visible.length)}
          delta={convertedCount > 0 ? `${gbp(total / convertedCount)} average` : undefined}
          icon={ReceiptText}
        />
        <Kpi title="Allocated to driver" value={String(allocated.length)} delta={gbp(sumGbp(allocated))} icon={CheckCircle2} />
        <Kpi title="Not allocated" value={String(notAllocated.length)} delta={gbp(sumGbp(notAllocated))} icon={Clock3} warn={notAllocated.length > 0} />
      </div>

      {visibleDeposits.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm shadow-sm print:mt-2 print:py-2 print:text-[10px] print:shadow-none">
          <b className="flex items-center gap-2">
            <Wallet size={16} className="text-primary-600" />
            Deposit paid (not in the totals above): {plural(visibleDeposits.length, "booking")}
          </b>
          <span>
            Booking value <b>{gbp(depositValue)}</b>
          </span>
          <span>
            Paid so far <b>{gbp(depositPaid)}</b>
          </span>
          <span>
            Still to pay <b>{gbp(depositBalance)}</b>
          </span>
        </div>
      )}

      {handedOver.length > 0 && (
        <p className="mt-4 rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm shadow-sm print:mt-2 print:py-2 print:text-[10px] print:shadow-none">
          {agentName} also quoted <b>{plural(handedOver.length, "sale")}</b> worth <b>{gbp(sumGbp(handedOver))}</b> in this {periodWord} that{" "}
          {handedOver.length === 1 ? "now belongs" : "now belong"} to {[...new Set(handedOver.map((r) => r.agentName))].join(", ")}:{" "}
          {handedOver.map((r) => r.quoteNumber).join(", ")}.
        </p>
      )}

      {bars.length > 1 && visible.length > 0 && (
        <Panel className="mt-5 break-inside-avoid print:mt-3">
          <h2 className="font-black">Sales per {bars[0]!.unit} (GBP)</h2>
          <SalesBars bars={bars} />
        </Panel>
      )}

      <Panel className="mt-5 print:mt-3 print:border-0 print:p-0 print:shadow-none">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-black">Sales by agent</h2>
          {agentFilter && (
            <button type="button" onClick={() => setFilter({ agent: "" })} className="text-sm font-bold text-primary-600 print:hidden">
              Show all agents
            </button>
          )}
        </div>
        <ul className="mt-2 divide-y sm:hidden print:hidden">
          {byAgent.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => setFilter({ agent: a.id })} className="w-full py-3 text-left">
                <span className="flex justify-between gap-3 text-sm font-bold">
                  <span className="min-w-0 break-words">{a.name}</span>
                  <span className="tabular-nums">{gbp(a.gbp)}</span>
                </span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  {plural(a.count, "sale")} · {a.allocated} allocated · {a.count - a.allocated} not allocated
                  {total > 0 && ` · ${((a.gbp / total) * 100).toFixed(1)}%`}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 hidden overflow-x-auto sm:block print:block print:overflow-visible">
          <table className="w-full min-w-[560px] text-sm print:min-w-0 print:text-[10px] print:leading-tight">
            <thead>
              <tr className="border-b text-left text-xs text-slate-500 print:text-[9px]">
                <th className="py-2 pr-3">Agent</th>
                <th className="px-3 py-2 text-right">Sales</th>
                <th className="px-3 py-2 text-right">Allocated</th>
                <th className="px-3 py-2 text-right">Not allocated</th>
                <th className="px-3 py-2 text-right">Share</th>
                <th className="py-2 pl-3 text-right">Total (GBP)</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {byAgent.map((a) => (
                <tr key={a.id} className="break-inside-avoid border-b last:border-0">
                  <td className="py-2.5 pr-3 print:py-1">
                    <button
                      type="button"
                      onClick={() => setFilter({ agent: a.id })}
                      title={`Show only ${a.name}`}
                      className="text-left font-bold hover:text-primary-600 hover:underline"
                    >
                      {a.name}
                    </button>
                  </td>
                  <td className="px-3 text-right">{a.count}</td>
                  <td className="px-3 text-right">{a.allocated}</td>
                  <td className="px-3 text-right">{a.count - a.allocated}</td>
                  <td className="px-3 text-right">{total > 0 ? `${((a.gbp / total) * 100).toFixed(1)}%` : "—"}</td>
                  <td className="pl-3 text-right font-bold">{gbp(a.gbp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {byAgent.length === 0 && <p className="py-6 text-center text-sm text-slate-500">No sales to show.</p>}
      </Panel>

      <Panel className="mt-5 print:mt-4 print:border-0 print:p-0 print:shadow-none">
        <h2 className="font-black">All sales</h2>
        {cancelledCount > 0 && (
          <p className="mt-1 text-sm text-slate-500 print:text-[10px]">
            {plural(cancelledCount, "cancelled booking")} from this {periodWord} not counted (all agents).
          </p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:hidden print:hidden">
          {visible.slice(0, cardLimit).map((r) => (
            <BookingCard
              key={r.jobId}
              booking={r}
              href={`/dispatch/${r.jobId}`}
              day={shortDay(r.day)}
              invoiceNumber={r.invoiceNumber}
              gbpAmount={r.gbp}
              currency={r.currency}
              amount={r.amount}
            >
              <span className={clsx("inline-block rounded-full px-2.5 py-1 text-xs font-bold", ALLOCATION_STYLE[r.allocation])}>
                {ALLOCATION_LABEL[r.allocation]}
              </span>
              {r.drivers.length > 0 && <div className="mt-1 font-semibold">{r.drivers.join(", ")}</div>}
              <Sub>
                {r.allocation === "partial" ? "Some legs still need a driver" : JOB_STATUS_NOTE[r.jobStatus]}
                {r.driverCostGbp != null && ` · Driver cost ${gbp(r.driverCostGbp)}`}
                {r.balanceDue && " · Balance due after edit"}
              </Sub>
            </BookingCard>
          ))}
        </div>
        {visible.length > cardLimit && (
          <button
            type="button"
            onClick={() => setCardLimit(cardLimit + CARDS_AT_A_TIME)}
            className="mt-3 w-full rounded-xl border px-4 py-3 text-sm font-bold text-primary-700 xl:hidden print:hidden"
          >
            Show more ({visible.length - cardLimit} left)
          </button>
        )}
        {visible.length > 0 && (
          <p className="mt-3 flex justify-between gap-3 border-t-2 pt-3 text-sm font-black xl:hidden print:hidden">
            <span>Total ({plural(visible.length, "sale")})</span>
            <span className="tabular-nums">{gbp(total)}</span>
          </p>
        )}
        <div className="mt-3 hidden overflow-x-auto xl:block print:block print:overflow-visible">
          <table className="w-full min-w-[1080px] text-sm print:min-w-0 print:text-[9px] print:leading-tight">
            <thead>
              <tr className="border-b text-left text-xs text-slate-500 print:text-[9px]">
                <th className="py-2 pr-3">Sold on</th>
                <th className="px-3 py-2">Booking</th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Journey</th>
                <th className="px-3 py-2">Agent</th>
                <th className="px-3 py-2">Driver</th>
                <th className="px-3 py-2 text-right">Driver cost (GBP)</th>
                <th className="py-2 pl-3 text-right">Sale (GBP)</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.jobId} className="break-inside-avoid border-b align-top last:border-0">
                  <td className="whitespace-nowrap py-3 pr-3 print:py-1.5">{shortDay(r.day)}</td>
                  <td className="whitespace-nowrap px-3 py-3 print:py-1.5">
                    <Link href={`/dispatch/${r.jobId}`} className="font-bold text-primary-700 hover:underline print:text-slate-800">
                      {r.quoteNumber}
                    </Link>
                    {r.invoiceNumber && <Sub>{r.invoiceNumber}</Sub>}
                  </td>
                  <td className="px-3 py-3 print:py-1.5">
                    {r.customer}
                    {r.brand && <Sub>{r.brand}</Sub>}
                  </td>
                  <td className="max-w-[22rem] px-3 py-3 print:py-1.5">
                    <Journey booking={r} />
                  </td>
                  <td className="px-3 py-3 print:py-1.5">
                    {r.agentName}
                    {r.quotedByName && <Sub>Quoted by {r.quotedByName}</Sub>}
                  </td>
                  <td className="px-3 py-3 print:py-1.5">
                    <span
                      className={clsx(
                        "inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold print:p-0 print:text-[9px] print:leading-tight",
                        ALLOCATION_STYLE[r.allocation],
                      )}
                    >
                      {ALLOCATION_LABEL[r.allocation]}
                    </span>
                    {r.drivers.length > 0 && <div className="mt-1 font-semibold">{r.drivers.join(", ")}</div>}
                    <Sub>{r.allocation === "partial" ? "Some legs still need a driver" : JOB_STATUS_NOTE[r.jobStatus]}</Sub>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums print:py-1.5">
                    {r.driverCostGbp != null ? gbp(r.driverCostGbp) : "—"}
                  </td>
                  <td className="whitespace-nowrap py-3 pl-3 text-right tabular-nums print:py-1.5">
                    <b>{r.gbp != null ? gbp(r.gbp) : "No rate"}</b>
                    {r.currency !== "GBP" && (
                      <Sub>
                        {r.currency} {numberFormat.format(r.amount)}
                      </Sub>
                    )}
                    {r.balanceDue && <Sub>Balance due after edit</Sub>}
                  </td>
                </tr>
              ))}
              {/* A last body row, not <tfoot>: browsers repeat a tfoot on every printed page. */}
              {visible.length > 0 && (
                <tr className="break-inside-avoid border-t-2 font-black">
                  <td colSpan={7} className="py-3 pr-3">
                    Total ({plural(visible.length, "sale")})
                  </td>
                  <td className="whitespace-nowrap py-3 pl-3 text-right tabular-nums">{gbp(total)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {visible.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No sales match this selection.</p>}
        <p className="mt-3 text-xs text-slate-500 print:text-[9px]">
          Sale amounts include VAT. Other currencies are converted to GBP at today&apos;s exchange rate.
        </p>
      </Panel>

      {visibleDeposits.length > 0 && (
        <Panel className="mt-5 print:mt-4 print:border-0 print:p-0 print:shadow-none">
          <h2 className="font-black">Deposit paid, balance still due</h2>
          <p className="mt-1 text-sm text-slate-500 print:text-[10px]">Not counted as sales until the balance is paid.</p>
          <div className="mt-3 grid gap-3 md:grid-cols-2 xl:hidden print:hidden">
            {visibleDeposits.map((d) => (
              <BookingCard
                key={d.quoteId}
                booking={d}
                href={`/quotes/${d.quoteId}`}
                day={`First paid ${shortDay(d.day)}`}
                gbpAmount={d.gbp}
                currency={d.currency}
                amount={d.amount}
              >
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                  <span>
                    Paid so far <b>{d.paidGbp != null ? gbp(d.paidGbp) : "No rate"}</b>
                  </span>
                  <span>
                    Still to pay <b>{d.balanceGbp != null ? gbp(d.balanceGbp) : "No rate"}</b>
                  </span>
                </div>
              </BookingCard>
            ))}
          </div>
          <div className="mt-3 hidden overflow-x-auto xl:block print:block print:overflow-visible">
            <table className="w-full min-w-[1080px] text-sm print:min-w-0 print:text-[9px] print:leading-tight">
              <thead>
                <tr className="border-b text-left text-xs text-slate-500 print:text-[9px]">
                  <th className="py-2 pr-3">First paid on</th>
                  <th className="px-3 py-2">Quote</th>
                  <th className="px-3 py-2">Customer</th>
                  <th className="px-3 py-2">Journey</th>
                  <th className="px-3 py-2">Agent</th>
                  <th className="px-3 py-2 text-right">Booking value (GBP)</th>
                  <th className="px-3 py-2 text-right">Paid so far (GBP)</th>
                  <th className="py-2 pl-3 text-right">Still to pay (GBP)</th>
                </tr>
              </thead>
              <tbody>
                {visibleDeposits.map((d) => (
                  <tr key={d.quoteId} className="break-inside-avoid border-b align-top last:border-0">
                    <td className="whitespace-nowrap py-3 pr-3 print:py-1.5">{shortDay(d.day)}</td>
                    <td className="whitespace-nowrap px-3 py-3 print:py-1.5">
                      <Link href={`/quotes/${d.quoteId}`} className="font-bold text-primary-700 hover:underline print:text-slate-800">
                        {d.quoteNumber}
                      </Link>
                    </td>
                    <td className="px-3 py-3 print:py-1.5">
                      {d.customer}
                      {d.brand && <Sub>{d.brand}</Sub>}
                    </td>
                    <td className="max-w-[22rem] px-3 py-3 print:py-1.5">
                      <Journey booking={d} />
                    </td>
                    <td className="px-3 py-3 print:py-1.5">
                      {d.agentName}
                      {d.quotedByName && <Sub>Quoted by {d.quotedByName}</Sub>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums print:py-1.5">
                      {d.gbp != null ? gbp(d.gbp) : "No rate"}
                      {d.currency !== "GBP" && (
                        <Sub>
                          {d.currency} {numberFormat.format(d.amount)}
                        </Sub>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums print:py-1.5">{d.paidGbp != null ? gbp(d.paidGbp) : "No rate"}</td>
                    <td className="whitespace-nowrap py-3 pl-3 text-right font-bold tabular-nums print:py-1.5">
                      {d.balanceGbp != null ? gbp(d.balanceGbp) : "No rate"}
                    </td>
                  </tr>
                ))}
                <tr className="break-inside-avoid border-t-2 font-black tabular-nums">
                  <td colSpan={5} className="py-3 pr-3">
                    Total ({plural(visibleDeposits.length, "booking")})
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">{gbp(depositValue)}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">{gbp(depositPaid)}</td>
                  <td className="whitespace-nowrap py-3 pl-3 text-right">{gbp(depositBalance)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return <div className="mt-0.5 text-xs text-slate-500 print:text-[8px] print:leading-tight">{children}</div>;
}

function Journey({ booking }: { booking: BookingInfo }) {
  return (
    <>
      {booking.pickup ? `${booking.pickup} → ${booking.destination}` : "—"}
      <Sub>
        {[
          booking.extraLegs > 0 && `+ ${plural(booking.extraLegs, "more leg")}`,
          booking.travelDate ? `Travel ${shortDay(booking.travelDate)}` : "No travel date",
          booking.passengers != null && plural(booking.passengers, "passenger"),
          booking.vehicle,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Sub>
    </>
  );
}

function MiniStat({ title, value, note, warn = false }: { title: string; value: string; note: string; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-semibold text-slate-500">{title}</div>
      <div className="mt-0.5 break-words text-lg font-black tabular-nums">{value}</div>
      <div className={clsx("text-xs font-bold", warn ? "text-amber-600" : "text-emerald-600")}>{note}</div>
    </div>
  );
}

function RangeDate({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <div role="group" aria-label={`${label} date`} className="relative min-w-0 flex-1 sm:flex-none">
      <span className="pointer-events-none absolute -top-2 left-2.5 bg-white px-1 text-[10px] font-bold text-slate-500">{label}</span>
      <DatePicker
        value={value}
        onChange={onChange}
        className="flex w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-2.5 text-xs font-semibold sm:px-3 sm:text-sm"
      />
    </div>
  );
}

/** One booking on a phone or tablet, in place of a table row that would need sideways scrolling. */
function BookingCard({
  booking,
  href,
  day,
  invoiceNumber,
  gbpAmount,
  currency,
  amount,
  children,
}: {
  booking: BookingInfo;
  href: string;
  day: string;
  invoiceNumber?: string | null;
  gbpAmount: number | null;
  currency: string;
  amount: number;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 break-words rounded-2xl border p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={href} className="font-bold text-primary-700 hover:underline">
            {booking.quoteNumber}
          </Link>
          <Sub>{[day, invoiceNumber].filter(Boolean).join(" · ")}</Sub>
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <b>{gbpAmount != null ? gbp(gbpAmount) : "No rate"}</b>
          {currency !== "GBP" && (
            <Sub>
              {currency} {numberFormat.format(amount)}
            </Sub>
          )}
        </div>
      </div>
      <div className="mt-2 font-semibold">{booking.customer}</div>
      {booking.brand && <Sub>{booking.brand}</Sub>}
      <div className="mt-2 text-slate-600">
        <Journey booking={booking} />
      </div>
      <div className="mt-2">
        <span className="text-slate-500">Agent:</span> {booking.agentName}
        {booking.quotedByName && <Sub>Quoted by {booking.quotedByName}</Sub>}
      </div>
      <div className="mt-3 border-t pt-3">{children}</div>
    </div>
  );
}

interface ChartBar {
  key: string;
  unit: "day" | "week" | "month";
  /** Full description, for the tooltip. */
  label: string;
  /** Short text under the bar. */
  tick: string;
  count: number;
  gbp: number;
}

/** One bar per day up to a month, per week up to about six months, then per calendar month. */
function chartBars(days: string[], rows: SaleRow[]): ChartBar[] {
  const unit = days.length <= 31 ? "day" : days.length <= 184 ? "week" : "month";
  const groups = new Map<string, string[]>();
  days.forEach((day, i) => {
    const key = unit === "day" ? day : unit === "week" ? days[i - (i % 7)]! : day.slice(0, 7);
    const group = groups.get(key);
    if (group) group.push(day);
    else groups.set(key, [day]);
  });
  const keyByDay = new Map([...groups].flatMap(([key, group]) => group.map((day) => [day, key] as const)));
  const salesByKey = new Map<string, SaleRow[]>();
  for (const r of rows) {
    const key = keyByDay.get(r.day);
    if (key) salesByKey.set(key, [...(salesByKey.get(key) ?? []), r]);
  }

  return [...groups].map(([key, group]) => {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const sales = salesByKey.get(key) ?? [];
    const dayAndMonth = shortDay(first).replace(/ \d{4}$/, "");
    const month = MONTH_NAMES[Number(first.slice(5, 7)) - 1]!;
    // Day numbers alone are only clear inside a single month.
    const oneMonth = days[0]!.slice(0, 7) === days[days.length - 1]!.slice(0, 7);
    return {
      key,
      unit,
      label: first === last ? shortDay(first) : `${shortDay(first)} – ${shortDay(last)}`,
      tick: unit === "month" ? `${month.slice(0, 3)} ${first.slice(2, 4)}` : unit === "day" && oneMonth && days.length > 7 ? String(Number(first.slice(8))) : dayAndMonth,
      count: sales.length,
      gbp: sumGbp(sales),
    };
  });
}

/** Plain HTML bars rather than Recharts: they resize to the printed page, which a measured SVG chart doesn't. */
function SalesBars({ bars }: { bars: ChartBar[] }) {
  const max = Math.max(...bars.map((b) => b.gbp), 0);
  const peak = bars.find((b) => b.gbp === max);
  // Skip labels that wouldn't fit: about 7 across a phone; more on wider screens.
  const numbersOnly = bars.every((b) => b.tick.length <= 2);
  const phoneStep = Math.ceil(bars.length / 7);
  const wideStep = numbersOnly ? 1 : Math.ceil(bars.length / 14);

  return (
    <div className="mt-4">
      <p className="text-xs text-slate-500 print:text-[9px]">
        {peak && max > 0 ? `Best ${peak.unit}: ${peak.label}, ${gbp(max)}` : "No GBP amounts to chart."}
      </p>
      <div className="mt-2 flex h-40 items-end gap-0.5 border-b border-slate-200 print:h-20">
        {bars.map((b, i) => (
          <div
            key={b.key}
            tabIndex={0}
            role="img"
            aria-label={`${b.label}: ${gbp(b.gbp)}, ${plural(b.count, "sale")}`}
            className="group relative flex h-full min-w-0 flex-1 items-end justify-center rounded-t outline-none hover:bg-slate-50 focus-visible:bg-slate-100"
          >
            <div
              className="w-full max-w-6 rounded-t bg-primary-500"
              style={{ height: max > 0 ? `${(b.gbp / max) * 100}%` : 0, minHeight: b.gbp > 0 ? 2 : 0, printColorAdjust: "exact" }}
            />
            <div
              className={clsx(
                "pointer-events-none absolute top-0 z-10 hidden whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs text-white group-hover:block group-focus:block print:!hidden",
                i < bars.length / 2 ? "left-full" : "right-full",
              )}
            >
              <b>{gbp(b.gbp)}</b>
              <div>{b.label}</div>
              <div>{plural(b.count, "sale")}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-0.5 text-[10px] text-slate-500 print:text-[8px]">
        {bars.map((b, i) => (
          <span
            key={b.key}
            className={clsx(
              "flex min-w-0 flex-1 justify-center whitespace-nowrap",
              i % phoneStep !== 0 && "max-sm:invisible",
              i % wideStep !== 0 && "sm:invisible",
            )}
          >
            {b.tick}
          </span>
        ))}
      </div>
    </div>
  );
}
