import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime, londonDateIso } from "@/lib/formatDate";
import { customWindow, isDay, isPeriod, salesWindow } from "@/lib/salesPeriod";
import { getSalesReport } from "@/lib/salesReport";
import { SalesPage } from "@/components/pages/SalesPage";

export default async function Page({ searchParams }: { searchParams: Promise<{ period?: string; date?: string; from?: string; to?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile();
  if (!profile.is_master_admin) notFound();

  const now = new Date();
  const today = londonDateIso(now);
  const period = isPeriod(params.period) ? params.period : "month";
  const anchor = isDay(params.date) ? params.date : today;
  const window =
    period === "custom"
      ? customWindow(isDay(params.from) ? params.from : `${today.slice(0, 7)}-01`, isDay(params.to) ? params.to : today)
      : salesWindow(period, anchor);

  const supabase = await createClient();
  const { rows, deposits, agents, cancelledCount } = await getSalesReport(supabase, profile.tenant_id, window);

  return (
    <SalesPage
      window={window}
      anchor={anchor}
      today={today}
      rows={rows}
      deposits={deposits}
      salesAgents={agents}
      cancelledCount={cancelledCount}
      generatedAt={formatDateTime(now.toISOString())}
    />
  );
}
