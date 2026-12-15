import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getGbpRates } from "@/lib/fxRates";
import { londonDateIso, londonDayStart } from "@/lib/formatDate";
import { getAssignableSalesUsers } from "@/lib/leadAssignees";
import { netOfVat } from "@/lib/vat";
import type { SalesWindow } from "@/lib/salesPeriod";
import type { Database, JobStatus, SalesAllocationMark } from "@/lib/supabase/database.types";

/** "partial" = a multi-leg booking where only some legs have a driver. */
export type SaleAllocation = "allocated" | "partial" | "none";

/** What a sale and a deposit-only booking have in common. */
export interface BookingInfo {
  quoteNumber: string;
  customer: string;
  brand: string | null;
  agentId: string;
  agentName: string;
  /** Who made the quote, when that's someone other than the agent it now belongs to (e.g. the AI assistant). */
  quotedById: string | null;
  quotedByName: string | null;
  pickup: string | null;
  destination: string | null;
  extraLegs: number;
  travelDate: string | null;
  passengers: number | null;
  vehicle: string | null;
}

/** Part-paid booking that isn't a sale yet — shown on its own, never in the sales totals. */
export interface DepositRow extends BookingInfo {
  quoteId: string;
  /** UK calendar day the first payment was made. */
  day: string;
  currency: string;
  amount: number;
  /** All GBP; null when there's no exchange rate. */
  gbp: number | null;
  paidGbp: number | null;
  balanceGbp: number | null;
}

export interface SalesAgent {
  id: string;
  name: string;
}

/** Master Admin's own record that the booking was allocated outside the CRM (0120_sales_allocation_marks.sql). */
export interface SaleMark {
  allocatedOn: string;
  companyName: string;
  amount: number;
  currency: string;
  contact: string | null;
  vehicle: string | null;
  reference: string | null;
  notes: string | null;
}

export interface SaleRow extends BookingInfo {
  jobId: string;
  /** UK calendar day the booking was first paid in full. */
  day: string;
  invoiceNumber: string | null;
  jobStatus: JobStatus;
  allocation: SaleAllocation;
  /** UK calendar day the last leg was accepted by a driver; null until every leg is allocated. */
  allocatedDay: string | null;
  /** Set whenever a mark exists, so it can be edited. */
  mark: SaleMark | null;
  /** The allocation shown comes from the mark, because no driver in the CRM covers every leg. */
  markedAllocated: boolean;
  drivers: string[];
  /** GBP; null when nobody is allocated yet, no cost was agreed, or it couldn't be converted. */
  driverCostGbp: number | null;
  currency: string;
  /** What the customer pays, VAT included, in the quote's own currency. */
  amount: number;
  /** Same in GBP, or null when there's no exchange rate — left out of totals rather than counted at face value. */
  gbp: number | null;
  netGbp: number | null;
  /**
   * Sale without VAT minus the driver cost, in GBP. Null when no cost is
   * recorded — counting those as zero cost would show them as pure profit.
   */
  marginGbp: number | null;
  /** The cost in marginGbp: "agreed" with the driver, or the quote's own "estimate" until every leg has one. */
  marginBasis: "agreed" | "estimate" | null;
  marginCostGbp: number | null;
  /** The price went up after payment (booking edited), so the customer owes a balance again. */
  balanceDue: boolean;
}

export interface SalesReport {
  /** Sales paid in this window. */
  rows: SaleRow[];
  /** Orders allocated to a driver in this window but paid before it. They count as allocated here, not as sales. */
  allocatedEarlierSales: SaleRow[];
  deposits: DepositRow[];
  /** Everyone who sells, the AI assistant included, whether or not they sold in this window. */
  agents: SalesAgent[];
  /** Bookings paid in this window but cancelled since — not counted as sales. */
  cancelledCount: number;
  /** False until migration 0120 is applied, so the page can say why marking isn't possible yet. */
  marksAvailable: boolean;
}

interface AllocationRow {
  status: JobStatus;
  agreed_cost: number | null;
  currency: string | null;
  responded_at: string | null;
  suppliers: { name: string } | null;
  job_allocation_legs: { enquiry_leg_id: string }[];
  job_allocation_adjustments: { amount: number }[];
}

interface QuoteRow {
  quote_number: string;
  invoice_number: string | null;
  status: string;
  currency: string;
  created_by: string | null;
  brands: { name: string } | null;
  customers: { company_name: string | null; contact_name: string } | null;
  enquiries: {
    assigned_user_id: string | null;
    enquiry_legs: {
      id: string;
      sequence: number;
      pickup_address: string;
      destination_address: string;
      pickup_date: string | null;
      passenger_count: number | null;
      vehicle_types: { name: string } | null;
    }[];
  } | null;
  quote_versions: {
    selling_price: number;
    vat_rate: number;
    supplier_estimated_cost: number | null;
    vehicle_description: string | null;
  } | null;
}

interface JobRow {
  id: string;
  status: JobStatus;
  created_at: string;
  quotes: QuoteRow | null;
  job_allocations: AllocationRow[];
}

interface DepositQuoteRow extends QuoteRow {
  id: string;
  /** Set when a fully paid booking went back to part-paid after an edit — already a sale. */
  jobs: { id: string } | { id: string }[] | null;
  customer_payments: { amount: number; paid_at: string; verification_status: string }[];
}

const QUOTE_SELECT =
  "quote_number, invoice_number, status, currency, created_by, brands(name), customers(company_name, contact_name), " +
  "enquiries(assigned_user_id, enquiry_legs(id, sequence, pickup_address, destination_address, pickup_date, passenger_count, vehicle_types(name))), " +
  "quote_versions!quotes_current_version_id_fkey(selling_price, vat_rate, supplier_estimated_cost, vehicle_description)";

const JOB_SELECT =
  `id, status, created_at, quotes(${QUOTE_SELECT}), ` +
  "job_allocations(status, agreed_cost, currency, responded_at, suppliers(name), job_allocation_legs(enquiry_leg_id), job_allocation_adjustments(amount))";

// PostgREST caps a response at 1,000 rows; a busy month must not be silently cut off.
const PAGE = 500;

async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await page(offset, offset + PAGE - 1);
    // Fail loudly — an empty sales report would read as "no sales".
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

/** All of this company's marks (a short, hand-made list). Empty, not an error, until migration 0120 is applied. */
async function fetchMarks(supabase: SupabaseClient<Database>, tenantId: string) {
  try {
    const rows = await fetchAll<SalesAllocationMark>((from, to) =>
      supabase.from("sales_allocation_marks").select("*").eq("tenant_id", tenantId).order("id").range(from, to),
    );
    return { rows, available: true };
  } catch (error) {
    if (error instanceof Error && /sales_allocation_marks/.test(error.message)) return { rows: [], available: false };
    throw error;
  }
}

// A supplier is only "on" the job once they've accepted it — an offer still
// waiting for an answer is not an allocation.
const HAS_DRIVER: JobStatus[] = ["accepted_by_supplier", "pending_reapproval", "confirmed", "completed"];

/**
 * Every sale in the window, newest first. A sale is a booking paid in full:
 * the `jobs` row is created at exactly that moment (lib/quotePayments.ts), so
 * its created_at is the sale date. quotes.invoiced_at isn't used because it
 * moves when an edited booking is paid again, which would shift an old sale
 * into a later month.
 *
 * Credited to the booking's current owner (enquiries.assigned_user_id, what
 * "Assign" changes), as on the quote page, falling back to who created it.
 *
 * An order counts as allocated on the day its driver accepted it, which can be
 * in a later window than the one it was paid in. Those come back in
 * `allocatedEarlierSales`.
 *
 * Bookings with only a deposit paid come back separately in `deposits`, on the
 * day of their first payment. Once the balance is in they become a sale on
 * that later day and leave the deposits list, so nothing is counted twice.
 */
export async function getSalesReport(
  supabase: SupabaseClient<Database>,
  tenantId: string,
  window: SalesWindow,
  options: {
    /** Only this agent's bookings (a sales user viewing their own); null for everyone. */
    onlyAgentId: string | null;
    /** False strips driver costs, margins and marked amounts before they leave the server. */
    withCosts: boolean;
  } = { onlyAgentId: null, withCosts: true },
): Promise<SalesReport> {
  const windowStart = londonDayStart(window.from).toISOString();
  const windowEnd = londonDayStart(window.endExclusive).toISOString();
  const [jobs, earlierJobs, marks, partPaid, { data: profileRows, error: profilesError }, assignable, rates] = await Promise.all([
    fetchAll<JobRow>((from, to) =>
      supabase
        .from("jobs")
        .select(JOB_SELECT)
        .eq("tenant_id", tenantId)
        .gte("created_at", windowStart)
        .lt("created_at", windowEnd)
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    // The second, aliased embed only picks the jobs, so each one still arrives with all its allocations.
    fetchAll<JobRow>((from, to) =>
      supabase
        .from("jobs")
        .select(`${JOB_SELECT}, answered:job_allocations!inner(id)`)
        .eq("tenant_id", tenantId)
        .lt("created_at", windowStart)
        .gte("answered.responded_at", windowStart)
        .lt("answered.responded_at", windowEnd)
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    fetchMarks(supabase, tenantId),
    fetchAll<DepositQuoteRow>((from, to) =>
      supabase
        .from("quotes")
        .select(`id, ${QUOTE_SELECT}, jobs(id), customer_payments(amount, paid_at, verification_status)`)
        .eq("tenant_id", tenantId)
        .eq("status", "partially_paid")
        .order("id")
        .range(from, to),
    ),
    supabase.from("profiles").select("id, full_name, status, roles(name)").eq("tenant_id", tenantId),
    getAssignableSalesUsers(supabase),
    getGbpRates().catch(() => ({}) as Record<string, number>),
  ]);
  if (profilesError) throw new Error(profilesError.message);

  // Paid before this window, marked as allocated inside it, and not already found through a real allocation.
  const known = new Set([...jobs, ...earlierJobs].map((j) => j.id));
  const markedHere = (marks.rows ?? [])
    .filter((m) => m.allocated_on >= window.from && m.allocated_on <= window.to && !known.has(m.job_id))
    .map((m) => m.job_id);
  const markedEarlierJobs: JobRow[] = [];
  for (let i = 0; i < markedHere.length; i += 100) {
    const { data, error } = await supabase
      .from("jobs")
      .select(JOB_SELECT)
      .eq("tenant_id", tenantId)
      .in("id", markedHere.slice(i, i + 100))
      .lt("created_at", windowStart);
    if (error) throw new Error(error.message);
    markedEarlierJobs.push(...((data ?? []) as unknown as JobRow[]));
  }
  const markByJob = new Map(
    (marks.rows ?? []).map((m): [string, SaleMark] => [
      m.job_id,
      {
        allocatedOn: m.allocated_on,
        companyName: m.company_name,
        amount: Number(m.amount),
        currency: m.currency,
        contact: m.contact,
        vehicle: m.vehicle,
        reference: m.reference,
        notes: m.notes,
      },
    ]),
  );
  const profiles = (profileRows ?? []) as unknown as {
    id: string;
    full_name: string;
    status: string;
    roles: { name: string } | null;
  }[];
  const nameById = new Map(profiles.map((p) => [p.id, p.full_name]));
  // The AI assistant is found by its role name, as in lib/aiAutoQuote.ts.
  const assignableIds = new Set(assignable.map((u) => u.id));
  const agents = profiles
    .filter((p) => assignableIds.has(p.id) || (p.status === "active" && p.roles?.name === "AI"))
    .map((p) => ({ id: p.id, name: p.full_name }));

  const toGbp = (amount: number, currency: string): number | null => {
    const code = currency.toUpperCase();
    if (code === "GBP") return amount;
    const rate = rates[code];
    return rate ? amount / rate : null;
  };

  const sortedLegs = (quote: QuoteRow) => [...(quote.enquiries?.enquiry_legs ?? [])].sort((a, b) => a.sequence - b.sequence);

  const describe = (quote: QuoteRow): BookingInfo => {
    const legs = sortedLegs(quote);
    const firstLeg = legs[0];
    const agentId = quote.enquiries?.assigned_user_id ?? quote.created_by ?? "unassigned";
    const quotedById = quote.created_by && quote.created_by !== agentId ? quote.created_by : null;
    return {
      quoteNumber: quote.quote_number,
      customer: quote.customers?.company_name || quote.customers?.contact_name || "Customer",
      brand: quote.brands?.name ?? null,
      agentId,
      agentName: nameById.get(agentId) ?? (agentId === "unassigned" ? "No agent" : "Former user"),
      quotedById,
      quotedByName: quotedById ? (nameById.get(quotedById) ?? "Former user") : null,
      pickup: firstLeg?.pickup_address ?? null,
      destination: firstLeg?.destination_address ?? null,
      extraLegs: Math.max(0, legs.length - 1),
      travelDate: firstLeg?.pickup_date ?? null,
      passengers: firstLeg?.passenger_count ?? null,
      vehicle: quote.quote_versions?.vehicle_description || firstLeg?.vehicle_types?.name || null,
    };
  };

  const isCancelled = (job: JobRow) => job.status === "cancelled" || job.quotes?.status === "cancelled";

  const toSale = (job: JobRow, quote: QuoteRow): SaleRow => {
    const legs = sortedLegs(quote);
    const withDriver = job.job_allocations.filter((a) => a.suppliers && HAS_DRIVER.includes(a.status));
    const covered = new Set(withDriver.flatMap((a) => a.job_allocation_legs.map((l) => l.enquiry_leg_id)));
    const realAllocation: SaleAllocation =
      withDriver.length === 0 ? "none" : legs.every((l) => covered.has(l.id)) ? "allocated" : "partial";

    const acceptedAt = withDriver.map((a) => a.responded_at).filter((at): at is string => at != null);
    let allocatedDay =
      realAllocation === "allocated" ? londonDateIso(new Date(acceptedAt.length > 0 ? acceptedAt.sort().at(-1)! : job.created_at)) : null;

    // Agreed cost plus later adjustments (booking edits, approved extra invoices).
    let driverCostGbp: number | null = withDriver.length > 0 ? 0 : null;
    for (const a of withDriver) {
      const adjustments = a.job_allocation_adjustments.reduce((sum, adj) => sum + Number(adj.amount), 0);
      const cost = a.agreed_cost == null ? null : toGbp(Number(a.agreed_cost) + adjustments, a.currency ?? "EUR");
      driverCostGbp = cost == null || driverCostGbp == null ? null : driverCostGbp + cost;
    }
    let drivers = [...new Set(withDriver.map((a) => a.suppliers!.name))];

    // A real allocation covering every leg wins; otherwise Master Admin's mark stands for the whole booking.
    const mark = markByJob.get(job.id) ?? null;
    const markedAllocated = mark != null && realAllocation !== "allocated";
    const allocation: SaleAllocation = markedAllocated ? "allocated" : realAllocation;
    if (markedAllocated) {
      allocatedDay = mark.allocatedOn;
      drivers = [mark.companyName];
      driverCostGbp = toGbp(mark.amount, mark.currency);
    }

    const amount = Number(quote.quote_versions?.selling_price ?? 0);
    const netGbp = toGbp(netOfVat(amount, quote.quote_versions?.vat_rate), quote.currency);
    // Agreed cost first, then the quote's estimate, as commissions do (lib/commissions.ts).
    // With only some legs allocated the agreed cost is incomplete, so the estimate is used.
    const agreedCost = allocation === "allocated" ? driverCostGbp : null;
    const estimate = Number(quote.quote_versions?.supplier_estimated_cost ?? 0);
    const marginCostGbp = agreedCost ?? (estimate > 0 ? toGbp(estimate, quote.currency) : null);
    const marginGbp = netGbp != null && marginCostGbp != null ? netGbp - marginCostGbp : null;
    return {
      ...describe(quote),
      jobId: job.id,
      day: londonDateIso(new Date(job.created_at)),
      invoiceNumber: quote.invoice_number,
      jobStatus: job.status,
      allocation,
      allocatedDay,
      mark,
      markedAllocated,
      drivers,
      driverCostGbp,
      currency: quote.currency.toUpperCase(),
      amount,
      gbp: toGbp(amount, quote.currency),
      netGbp,
      marginGbp,
      marginBasis: marginGbp == null ? null : agreedCost != null ? "agreed" : "estimate",
      marginCostGbp,
      balanceDue: quote.status !== "paid",
    };
  };

  const { onlyAgentId, withCosts } = options;
  const mine = (quote: QuoteRow) => onlyAgentId == null || describe(quote).agentId === onlyAgentId;
  const hideCosts = (r: SaleRow): SaleRow =>
    withCosts
      ? r
      : {
          ...r,
          driverCostGbp: null,
          marginGbp: null,
          marginBasis: null,
          marginCostGbp: null,
          mark: null,
        };
  const toSales = (list: JobRow[]) =>
    list.flatMap((job) => (job.quotes && !isCancelled(job) && mine(job.quotes) ? [hideCosts(toSale(job, job.quotes))] : []));
  const rows = toSales(jobs);
  const cancelledCount = jobs.filter((job) => job.quotes && isCancelled(job) && mine(job.quotes)).length;
  // Checked again here: with several drivers, one may have accepted in this window and the last one later.
  const allocatedEarlierSales = toSales([...earlierJobs, ...markedEarlierJobs]).filter(
    (r) => r.allocatedDay != null && r.allocatedDay >= window.from && r.allocatedDay <= window.to,
  );

  const deposits: DepositRow[] = [];
  for (const quote of partPaid) {
    const hasJob = Array.isArray(quote.jobs) ? quote.jobs.length > 0 : quote.jobs != null;
    // Bank transfers Finance hasn't confirmed yet don't count, as everywhere else.
    const payments = quote.customer_payments.filter((p) => p.verification_status === "verified");
    if (hasJob || payments.length === 0 || !mine(quote)) continue;
    const firstPaidAt = payments.map((p) => p.paid_at).sort()[0]!;
    const day = londonDateIso(new Date(firstPaidAt));
    if (day < window.from || day > window.to) continue;

    const amount = Number(quote.quote_versions?.selling_price ?? 0);
    const paid = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    deposits.push({
      ...describe(quote),
      quoteId: quote.id,
      day,
      currency: quote.currency.toUpperCase(),
      amount,
      gbp: toGbp(amount, quote.currency),
      paidGbp: toGbp(paid, quote.currency),
      balanceGbp: toGbp(Math.max(0, amount - paid), quote.currency),
    });
  }
  deposits.sort((a, b) => b.day.localeCompare(a.day));

  return {
    rows,
    allocatedEarlierSales,
    deposits,
    agents: onlyAgentId == null ? agents : agents.filter((a) => a.id === onlyAgentId),
    cancelledCount,
    marksAvailable: marks.available,
  };
}
