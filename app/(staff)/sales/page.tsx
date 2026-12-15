import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { formatDateTime, londonDateIso } from "@/lib/formatDate";
import { customWindow, isDay, isPeriod, salesWindow } from "@/lib/salesPeriod";
import { getSalesReport } from "@/lib/salesReport";
import { SalesPage } from "@/components/pages/SalesPage";

export default async function Page({ searchParams }: { searchParams: Promise<{ period?: string; date?: string; from?: string; to?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile();
  const isMasterAdmin = profile.is_master_admin;
  // Same gate as the sidebar item (proxy.ts enforces it too).
  const [canClaim, canQuote, canSeeProfit] = await Promise.all([
    hasPermission(profile, PERMISSIONS.ENQUIRIES_CLAIM_OPEN_LEADS),
    hasPermission(profile, PERMISSIONS.QUOTES_CREATE),
    hasPermission(profile, PERMISSIONS.FINANCE_VIEW_PROFIT),
  ]);
  if (!isMasterAdmin && !canClaim && !canQuote) notFound();
  // Driver cost and margin follow the Commissions page's rule.
  const showMargin = isMasterAdmin || canSeeProfit;

  const now = new Date();
  const today = londonDateIso(now);
  const period = isPeriod(params.period) ? params.period : "month";
  const anchor = isDay(params.date) ? params.date : today;
  const window =
    period === "custom"
      ? customWindow(isDay(params.from) ? params.from : `${today.slice(0, 7)}-01`, isDay(params.to) ? params.to : today)
      : salesWindow(period, anchor);

  // A sales user's RLS hides driver allocations and other people's rows, which
  // would show their allocated bookings as not allocated. So the report is read
  // with the service role and cut down to their own bookings on the server,
  // before anything reaches the browser.
  const supabase = isMasterAdmin ? await createClient() : createAdminClient();
  const [{ rows, allocatedEarlierSales, deposits, agents, cancelledCount, marksAvailable }, { data: suppliers }] = await Promise.all([
    getSalesReport(supabase, profile.tenant_id, window, {
      onlyAgentId: isMasterAdmin ? null : profile.id,
      withCosts: showMargin,
    }),
    // Suggestions for the company name when marking a booking as allocated (Master Admin only).
    isMasterAdmin
      ? supabase.from("suppliers").select("name").eq("tenant_id", profile.tenant_id).order("name").limit(1000)
      : Promise.resolve({ data: [] as { name: string }[] }),
  ]);

  return (
    <SalesPage
      window={window}
      anchor={anchor}
      today={today}
      rows={rows}
      allocatedEarlierSales={allocatedEarlierSales}
      deposits={deposits}
      salesAgents={agents}
      cancelledCount={cancelledCount}
      marksAvailable={marksAvailable}
      companyNames={[...new Set((suppliers ?? []).map((s) => s.name))]}
      viewer={{ isMasterAdmin, showMargin }}
      generatedAt={formatDateTime(now.toISOString())}
    />
  );
}
