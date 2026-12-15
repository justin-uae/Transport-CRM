"use client";

import { createContext, useContext, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Pencil, PoundSterling, Printer, ReceiptText, TrendingUp, Wallet, X } from "lucide-react";
import clsx from "clsx";
import { PageHead } from "@/components/ui/PageHead";
import { PageGuide } from "@/components/ui/PageGuide";
import { useToast } from "@/components/ui/Toast";
import { Panel } from "@/components/ui/Panel";
import { Kpi } from "@/components/ui/Kpi";
import { DatePicker } from "@/components/ui/DatePicker";
import { MarkAllocatedModal } from "@/components/pages/MarkAllocatedModal";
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

/** What this viewer may see and do. Sales users get only their own bookings, and margins only with finance.view_profit. */
export interface SalesViewer {
  isMasterAdmin: boolean;
  showMargin: boolean;
}
const ViewerContext = createContext<SalesViewer>({ isMasterAdmin: false, showMargin: false });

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
  return `${amount <= -0.005 ? "-" : ""}£${numberFormat.format(Math.abs(amount))}`;
}

/** Margin over the sales that have a cost; the percentage is of those same sales without VAT. */
function marginOf(rows: SaleRow[]) {
  const known = rows.filter((r) => r.marginGbp != null);
  const amount = known.reduce((sum, r) => sum + r.marginGbp!, 0);
  const net = known.reduce((sum, r) => sum + (r.netGbp ?? 0), 0);
  return { amount, count: known.length, missing: rows.length - known.length, percent: percentOf(amount, net) };
}

function percentOf(part: number, whole: number) {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";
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
  allocatedEarlierSales,
  deposits,
  salesAgents,
  cancelledCount,
  marksAvailable,
  companyNames,
  viewer,
  generatedAt,
}: {
  window: SalesWindow;
  anchor: string;
  today: string;
  rows: SaleRow[];
  allocatedEarlierSales: SaleRow[];
  deposits: DepositRow[];
  salesAgents: SalesAgent[];
  cancelledCount: number;
  marksAvailable: boolean;
  companyNames: string[];
  viewer: SalesViewer;
  generatedAt: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const notify = useToast();
  const [marking, setMarking] = useState<SaleRow | null>(null);
  /** Anything not allocated by a driver in the CRM can be marked (or its mark edited) by hand. */
  function openMark(sale: SaleRow) {
    if (!marksAvailable) {
      notify("Marking needs database update 0120_sales_allocation_marks.sql to be applied first.");
      return;
    }
    setMarking(sale);
  }

  // Only Master Admin sees other agents, so only Master Admin can filter by one.
  const agentFilter = viewer.isMasterAdmin ? (searchParams.get("agent") ?? "") : "";
  const { showMargin } = viewer;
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
    for (const r of [...rows, ...allocatedEarlierSales, ...deposits]) byId.set(r.agentId, r.agentName);
    return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, allocatedEarlierSales, deposits, salesAgents]);
  const agentName = agents.find((a) => a.id === agentFilter)?.name ?? (agentFilter ? "Selected agent" : "All agents");

  // Sales belong to the day they were paid. Allocations belong to the day the
  // driver accepted, so an order paid in October and allocated in November is
  // an October sale and a November allocation.
  const { visible, allocated, notAllocated, paidEarlier, allocatedLater } = useMemo(() => {
    const ofAgent = (list: SaleRow[]) => (agentFilter ? list.filter((r) => r.agentId === agentFilter) : list);
    const sold = ofAgent(rows);
    const earlier = ofAgent(allocatedEarlierSales);
    const allocatedHere = [...sold.filter((r) => r.allocatedDay != null && r.allocatedDay <= range.to), ...earlier].sort((a, b) =>
      b.allocatedDay!.localeCompare(a.allocatedDay!),
    );
    const waiting = sold.filter((r) => !isAllocated(r));
    return {
      visible: allocationFilter === "allocated" ? allocatedHere : allocationFilter === "not_allocated" ? waiting : sold,
      allocated: allocationFilter === "not_allocated" ? [] : allocatedHere,
      notAllocated: allocationFilter === "allocated" ? [] : waiting,
      paidEarlier: allocationFilter === "not_allocated" ? [] : earlier,
      allocatedLater: allocationFilter === "all" ? sold.filter((r) => r.allocatedDay != null && r.allocatedDay > range.to) : [],
    };
  }, [rows, allocatedEarlierSales, agentFilter, allocationFilter, range.to]);
  const allocatedView = allocationFilter === "allocated";
  const saleWord = allocatedView ? "order" : "sale";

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
  const margin = marginOf(visible);
  const agreedMargin = marginOf(visible.filter((r) => r.marginBasis === "agreed"));
  const estimatedMargin = marginOf(visible.filter((r) => r.marginBasis === "estimate"));
  const marginNote = margin.count === 0 ? "No driver costs recorded" : `${margin.percent} of ${plural(margin.count, saleWord)} with a cost`;
  const unconverted = [...new Set<{ gbp: number | null; currency: string }>([...visible, ...allocated, ...visibleDeposits])].filter((r) => r.gbp == null);
  const convertedCount = visible.filter((r) => r.gbp != null).length;

  const byAgent = useMemo(() => {
    // Includes agents whose only activity here is an order paid earlier and allocated now.
    const names = new Map([...visible, ...allocated].map((r) => [r.agentId, r.agentName]));
    return [...names]
      .map(([id, name]) => {
        const sales = visible.filter((r) => r.agentId === id);
        return {
          id,
          name,
          count: sales.length,
          allocated: allocated.filter((r) => r.agentId === id).length,
          notAllocated: notAllocated.filter((r) => r.agentId === id).length,
          gbp: sumGbp(sales),
          margin: marginOf(sales),
        };
      })
      .sort((a, b) => b.gbp - a.gbp);
  }, [visible, allocated, notAllocated]);

  const bars = useMemo(() => chartBars(range.days, visible, allocatedView), [range.days, visible, allocatedView]);

  const allStats = [
    {
      title: allocatedView ? "Value of allocated orders" : "Total sales",
      value: gbp(total),
      note: `${gbp(netTotal)} without VAT`,
      icon: PoundSterling,
      warn: false,
    },
    { title: "Net margin", value: margin.count > 0 ? gbp(margin.amount) : "—", note: marginNote, icon: TrendingUp, warn: margin.amount < 0 },
    {
      title: allocatedView ? "Number of orders" : "Number of sales",
      value: String(visible.length),
      note: convertedCount > 0 ? `${gbp(total / convertedCount)} average` : "",
      icon: ReceiptText,
      warn: false,
    },
    {
      title: "Allocated to driver",
      value: String(allocated.length),
      note: `${gbp(sumGbp(allocated))}${paidEarlier.length > 0 ? ` · ${paidEarlier.length} paid earlier` : ""}`,
      icon: CheckCircle2,
      warn: false,
    },
    { title: "Not allocated", value: String(notAllocated.length), note: gbp(sumGbp(notAllocated)), icon: Clock3, warn: notAllocated.length > 0 },
  ];
  const stats = showMargin ? allStats : allStats.filter((s) => s.title !== "Net margin");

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
    <ViewerContext.Provider value={viewer}>
    <div className="print:text-[10px]">
      {/* Only while this page is open, so other pages keep their own print layout. */}
      <style>{"@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } }"}</style>

      <div className="print:hidden">
        <PageHead
          eyebrow="Sales"
          title="Sales"
          text={
            viewer.isMasterAdmin
              ? "Every paid booking for the dates you choose, with who sold it and whether a driver is allocated."
              : "Your paid bookings for the dates you choose, and whether a driver is allocated."
          }
          action={
            <div className="flex flex-wrap gap-2">
              <PageGuide
                title="Sales"
                subtitle={viewer.isMasterAdmin ? "Everyone's sales. All totals are in GBP." : "Only bookings that belong to you. All totals are in GBP."}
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
                    heading: "Net margin",
                    bullets: true,
                    body: [
                      "Net margin is the sale without VAT, minus the driver cost. The percentage is the margin divided by the sale without VAT.",
                      "It uses the cost agreed with the driver. Until every leg has one, it uses the estimated supplier cost from the quote, marked Est. cost.",
                      "Sales with no cost recorded are left out of the margin, and the page shows how many. They are included once a driver with an agreed cost accepts every leg.",
                      "Agent commission, card fees and office costs are not taken off.",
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
                      "Allocated: a driver or supplier has accepted every leg of the booking. It counts on the day the driver accepted, not the day the customer paid.",
                      "Example: an order paid in October and allocated in November is an October sale, and is counted as allocated in November. November lists it under Allocated in this month, paid earlier.",
                      "Because the two dates can differ, Allocated and Not allocated do not always add up to the number of sales.",
                      "Partly allocated: only some legs have a driver. It is counted under Not allocated, because work is still left.",
                      "Not allocated: sales from these dates that nobody has accepted yet, including jobs that are offered and waiting for an answer.",
                      "Booked with a company outside the CRM? Click Not allocated to mark it as allocated, with the date, the company and the amount paid. It only marks the Sales report: no driver is offered the job. The mark is noted on the quote's Timeline and the lead's history. Click Allocated (marked) to edit or remove it.",
                    ],
                  },
                  {
                    heading: "Printing",
                    body: ["Print / Save as PDF prints exactly what is selected. To download it, choose Save as PDF in the print window."],
                  },
                ]
                  .filter((s) => (showMargin || s.heading !== "Net margin") && (viewer.isMasterAdmin || s.heading !== "Agents"))
                  .map((s) => ({
                    ...s,
                    body: s.body.filter(
                      (line) => (showMargin || !line.startsWith("Driver cost")) && (viewer.isMasterAdmin || !line.startsWith("Booked with a company outside")),
                    ),
                  }))}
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
              {viewer.isMasterAdmin && (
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
              )}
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
          {viewer.isMasterAdmin ? agentName : (agents[0]?.name ?? "Your sales")} · {allocationLabel} · All totals in GBP · Printed from data at {generatedAt}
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

      {/* All five on one line. Below 1400px they share one compact card, because separate ones would be too narrow for the amounts. */}
      <Panel className={clsx("grid grid-cols-2 gap-x-3 gap-y-4 min-[1400px]:hidden print:hidden", stats.length === 5 ? "md:grid-cols-5" : "md:grid-cols-4")}>
        {stats.map((s, i) => (
          <div key={s.title} className={clsx("min-w-0", i === 0 && stats.length === 5 && "max-md:col-span-2")}>
            <MiniStat title={s.title} value={s.value} note={s.note} warn={s.warn} />
          </div>
        ))}
      </Panel>
      <div className={clsx("hidden gap-4 min-[1400px]:grid print:grid print:gap-2", stats.length === 5 ? "grid-cols-5" : "grid-cols-4")}>
        {stats.map((s) => (
          <Kpi key={s.title} title={s.title} value={s.value} delta={s.note} icon={s.icon} warn={s.warn} />
        ))}
      </div>

      {showMargin && visible.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm shadow-sm print:mt-2 print:py-2 print:text-[10px] print:shadow-none">
          <b className="flex items-center gap-2">
            <TrendingUp size={16} className="text-primary-600" />
            Net margin
          </b>
          <span>
            Agreed driver cost <b>{gbp(agreedMargin.amount)}</b> ({plural(agreedMargin.count, saleWord)})
          </span>
          <span>
            Estimated cost <b>{gbp(estimatedMargin.amount)}</b> ({plural(estimatedMargin.count, saleWord)})
          </span>
          {margin.missing > 0 && (
            <span className="font-semibold text-amber-700">No cost recorded, not included: {plural(margin.missing, "sale")}</span>
          )}
        </div>
      )}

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
          <h2 className="font-black">{allocatedView ? "Allocated orders" : "Sales"} per {bars[0]!.unit} (GBP)</h2>
          <SalesBars bars={bars} />
        </Panel>
      )}

      {viewer.isMasterAdmin && (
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
                  {plural(a.count, "sale")} · {a.allocated} allocated · {a.notAllocated} not allocated
                  {total > 0 && ` · ${((a.gbp / total) * 100).toFixed(1)}%`}
                </span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  Net margin {a.margin.count > 0 ? `${gbp(a.margin.amount)} (${a.margin.percent})` : "—"}
                  {a.margin.missing > 0 && ` · ${a.margin.missing} without a cost`}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 hidden overflow-x-auto sm:block print:block print:overflow-visible">
          <table className="w-full min-w-[680px] text-sm print:min-w-0 print:text-[10px] print:leading-tight">
            <thead>
              <tr className="border-b text-left text-xs text-slate-500 print:text-[9px]">
                <th className="py-2 pr-3">Agent</th>
                <th className="px-3 py-2 text-right">Sales</th>
                <th className="px-3 py-2 text-right">Allocated</th>
                <th className="px-3 py-2 text-right">Not allocated</th>
                <th className="px-3 py-2 text-right">Share</th>
                <th className="px-3 py-2 text-right">Total (GBP)</th>
                <th className="py-2 pl-3 text-right">Net margin (GBP)</th>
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
                  <td className="px-3 text-right">{a.notAllocated}</td>
                  <td className="px-3 text-right">{total > 0 ? `${((a.gbp / total) * 100).toFixed(1)}%` : "—"}</td>
                  <td className="px-3 text-right font-bold">{gbp(a.gbp)}</td>
                  <td className="py-2.5 pl-3 text-right print:py-1">
                    <b>{a.margin.count > 0 ? gbp(a.margin.amount) : "—"}</b>
                    <Sub>
                      {[a.margin.count > 0 && a.margin.percent, a.margin.missing > 0 && `${a.margin.missing} without a cost`].filter(Boolean).join(" · ")}
                    </Sub>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {byAgent.length === 0 && <p className="py-6 text-center text-sm text-slate-500">No sales to show.</p>}
      </Panel>
      )}

      <Panel className="mt-5 print:mt-4 print:border-0 print:p-0 print:shadow-none">
        <h2 className="font-black">{allocatedView ? `Orders allocated in this ${periodWord}` : allocationFilter === "not_allocated" ? "Sales not allocated" : "All sales"}</h2>
        {allocatedLater.length > 0 && (
          <p className="mt-1 text-sm text-slate-500 print:text-[10px]">
            {plural(allocatedLater.length, "sale")} here {allocatedLater.length === 1 ? "was" : "were"} allocated after this {periodWord} and{" "}
            {allocatedLater.length === 1 ? "counts" : "count"} as allocated on that later date: {allocatedLater.map((r) => r.quoteNumber).join(", ")}.
          </p>
        )}
        {cancelledCount > 0 && !allocatedView && (
          <p className="mt-1 text-sm text-slate-500 print:text-[10px]">
            {plural(cancelledCount, "cancelled booking")} from this {periodWord} not counted (all agents).
          </p>
        )}
        <SaleList key={`${agentFilter} ${allocationFilter}`} rows={visible} word={saleWord} onMark={openMark} />
        {visible.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No sales match this selection.</p>}
        <p className="mt-3 text-xs text-slate-500 print:text-[9px]">
          Sale amounts include VAT.{showMargin && " Net margin is the sale without VAT minus the driver cost; sales with no cost are left out."} Other currencies are converted to GBP at today&apos;s exchange rate.
        </p>
      </Panel>

      {allocationFilter === "all" && paidEarlier.length > 0 && (
        <Panel className="mt-5 print:mt-4 print:border-0 print:p-0 print:shadow-none">
          <h2 className="font-black">Allocated in this {periodWord}, paid earlier</h2>
          <p className="mt-1 text-sm text-slate-500 print:text-[10px]">
            Counted in Allocated to driver. Not in the sales totals here, because they were sales on the day they were paid.
          </p>
          <SaleList key={agentFilter} rows={paidEarlier} word="order" onMark={openMark} />
        </Panel>
      )}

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
      {marking && (
        <MarkAllocatedModal sale={marking} today={today} companyNames={companyNames} onClose={() => setMarking(null)} />
      )}
    </div>
    </ViewerContext.Provider>
  );
}

/** Cards below 1400px, a table above that and in print, where every row is always included. */
function SaleList({ rows, word, onMark }: { rows: SaleRow[]; word: string; onMark: (sale: SaleRow) => void }) {
  const [cardLimit, setCardLimit] = useState(CARDS_AT_A_TIME);
  const total = sumGbp(rows);
  const margin = marginOf(rows);
  const { showMargin } = useContext(ViewerContext);

  return (
    <>
      <div className="mt-3 grid gap-3 md:grid-cols-2 min-[1400px]:hidden print:hidden">
        {rows.slice(0, cardLimit).map((r) => (
          <BookingCard
            key={r.jobId}
            booking={r}
            href={`/dispatch/${r.jobId}`}
            day={`Sold ${shortDay(r.day)}`}
            invoiceNumber={r.invoiceNumber}
            gbpAmount={r.gbp}
            currency={r.currency}
            amount={r.amount}
          >
            <AllocationBadge sale={r} onMark={onMark} />
            {r.allocatedDay && <span className="ml-2 text-xs font-semibold text-slate-600">on {shortDay(r.allocatedDay)}</span>}
            {r.drivers.length > 0 && <div className="mt-1 font-semibold">{r.drivers.join(", ")}</div>}
            <Sub>
              {allocationNote(r)}
              {showMargin && r.driverCostGbp != null && ` · Driver cost ${gbp(r.driverCostGbp)}`}
              {r.balanceDue && " · Balance due after edit"}
            </Sub>
            {showMargin && (
              <div className="mt-2 flex justify-between gap-3 border-t pt-2">
                <span className="text-slate-500">Net margin</span>
                <div className="text-right tabular-nums">
                  <Margin sale={r} />
                </div>
              </div>
            )}
          </BookingCard>
        ))}
      </div>
      {rows.length > cardLimit && (
        <button
          type="button"
          onClick={() => setCardLimit(cardLimit + CARDS_AT_A_TIME)}
          className="mt-3 w-full rounded-xl border px-4 py-3 text-sm font-bold text-primary-700 min-[1400px]:hidden print:hidden"
        >
          Show more ({rows.length - cardLimit} left)
        </button>
      )}
      {rows.length > 0 && (
        <p className="mt-3 flex justify-between gap-3 border-t-2 pt-3 text-sm font-black min-[1400px]:hidden print:hidden">
          <span>Total ({plural(rows.length, word)})</span>
          <span className="text-right tabular-nums">
            {gbp(total)}
            {showMargin && margin.count > 0 && <span className="block text-xs font-semibold text-slate-500">Net margin {gbp(margin.amount)}</span>}
          </span>
        </p>
      )}
      <div className="mt-3 hidden overflow-x-auto min-[1400px]:block print:block print:overflow-visible">
        <table className="w-full min-w-[960px] text-sm print:min-w-0 print:text-[9px] print:leading-tight">
          <thead>
            <tr className="border-b text-left text-xs text-slate-500 print:text-[9px]">
              <th className="py-2 pr-3">Sold on</th>
              <th className="px-2 py-2">Allocated on</th>
              <th className="px-2 py-2">Booking</th>
              <th className="px-2 py-2">Customer</th>
              <th className="px-2 py-2">Journey</th>
              <th className="px-2 py-2">Agent</th>
              <th className="px-2 py-2">Driver</th>
              {showMargin && <th className="px-2 py-2 text-right">Driver cost (GBP)</th>}
              <th className={clsx("py-2 text-right", showMargin ? "px-2" : "pl-3")}>Sale (GBP)</th>
              {showMargin && <th className="py-2 pl-3 text-right">Net margin (GBP)</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.jobId} className="break-inside-avoid border-b align-top last:border-0">
                <td className="whitespace-nowrap py-3 pr-3 print:py-1.5">{shortDay(r.day)}</td>
                <td className="whitespace-nowrap px-2 py-3 print:py-1.5">{r.allocatedDay ? shortDay(r.allocatedDay) : "—"}</td>
                <td className="whitespace-nowrap px-2 py-3 print:py-1.5">
                  <Link href={`/dispatch/${r.jobId}`} className="font-bold text-primary-700 hover:underline print:text-slate-800">
                    {r.quoteNumber}
                  </Link>
                  {r.invoiceNumber && <Sub>{r.invoiceNumber}</Sub>}
                </td>
                <td className="min-w-[7rem] px-2 py-3 [overflow-wrap:anywhere] print:py-1.5">
                  {r.customer}
                  {r.brand && <Sub>{r.brand}</Sub>}
                </td>
                <td className="min-w-[11rem] max-w-[22rem] [overflow-wrap:anywhere] px-2 py-3 print:py-1.5">
                  <Journey booking={r} />
                </td>
                <td className="px-2 py-3 print:py-1.5">
                  {r.agentName}
                  {r.quotedByName && <Sub>Quoted by {r.quotedByName}</Sub>}
                </td>
                <td className="px-2 py-3 print:py-1.5">
                  <AllocationBadge sale={r} onMark={onMark} />
                  {r.drivers.length > 0 && <div className="mt-1 font-semibold">{r.drivers.join(", ")}</div>}
                  <Sub>{allocationNote(r)}</Sub>
                </td>
                {showMargin && (
                  <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums print:py-1.5">
                    {r.driverCostGbp != null ? gbp(r.driverCostGbp) : "—"}
                  </td>
                )}
                <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums print:py-1.5">
                  <b>{r.gbp != null ? gbp(r.gbp) : "No rate"}</b>
                  {r.currency !== "GBP" && (
                    <Sub>
                      {r.currency} {numberFormat.format(r.amount)}
                    </Sub>
                  )}
                  {r.balanceDue && <Sub>Balance due after edit</Sub>}
                </td>
                {showMargin && (
                  <td className="whitespace-nowrap py-3 pl-3 text-right tabular-nums print:py-1.5">
                    <Margin sale={r} />
                  </td>
                )}
              </tr>
            ))}
            {/* A last body row, not <tfoot>: browsers repeat a tfoot on every printed page. */}
            {rows.length > 0 && (
              <tr className="break-inside-avoid border-t-2 font-black">
                <td colSpan={showMargin ? 8 : 7} className="py-3 pr-3">
                  Total ({plural(rows.length, word)})
                </td>
                <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums">{gbp(total)}</td>
                {showMargin && <td className="whitespace-nowrap py-3 pl-3 text-right tabular-nums">{margin.count > 0 ? gbp(margin.amount) : "—"}</td>}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function allocationNote(r: SaleRow) {
  if (r.markedAllocated) return "Marked by Master Admin";
  return r.allocation === "partial" ? "Some legs still need a driver" : JOB_STATUS_NOTE[r.jobStatus];
}

/** A button unless a driver in the CRM has the whole booking: opens Mark as allocated, or edits the mark. */
function AllocationBadge({ sale, onMark }: { sale: SaleRow; onMark: (sale: SaleRow) => void }) {
  const className = clsx(
    "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold print:p-0 print:text-[9px] print:leading-tight",
    ALLOCATION_STYLE[sale.allocation],
  );
  const { isMasterAdmin } = useContext(ViewerContext);
  const label = sale.markedAllocated ? "Allocated (marked)" : ALLOCATION_LABEL[sale.allocation];
  // Marking is Master Admin only (the action and the table's RLS check it too).
  if (!isMasterAdmin || (sale.allocation === "allocated" && !sale.markedAllocated)) return <span className={className}>{label}</span>;
  return (
    <button
      type="button"
      onClick={() => onMark(sale)}
      title={sale.markedAllocated ? "Edit or remove the allocated mark" : "Mark as allocated"}
      className={clsx(className, "ring-1 ring-inset ring-black/10 hover:brightness-95 print:ring-0")}
    >
      {label}
      <Pencil size={11} className="print:hidden" />
    </button>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return <div className="mt-0.5 text-xs text-slate-500 print:text-[8px] print:leading-tight">{children}</div>;
}

function Margin({ sale }: { sale: SaleRow }) {
  if (sale.marginGbp == null) {
    return (
      <>
        —<Sub>{sale.netGbp == null ? "No rate" : "No cost recorded"}</Sub>
      </>
    );
  }
  return (
    <>
      <b className={clsx(sale.marginGbp < 0 && "text-red-600")}>{gbp(sale.marginGbp)}</b>
      <Sub>{percentOf(sale.marginGbp, sale.netGbp ?? 0)}</Sub>
      {sale.marginBasis === "estimate" && <Sub>Est. cost {gbp(sale.marginCostGbp!)}</Sub>}
    </>
  );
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
function chartBars(days: string[], rows: SaleRow[], byAllocatedDay: boolean): ChartBar[] {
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
    const key = keyByDay.get(byAllocatedDay ? (r.allocatedDay ?? r.day) : r.day);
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
