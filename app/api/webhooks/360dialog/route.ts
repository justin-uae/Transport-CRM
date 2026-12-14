import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { processWhatsAppWebhook, type WhatsAppBrand, type WhatsAppWebhookBody } from "@/lib/whatsappInbound";

// Inbound WhatsApp via 360dialog, the provider being replaced by the direct
// Meta connection (app/api/webhooks/meta-whatsapp). Kept so the switch can be
// rolled back; delete once 360dialog is disconnected. Authenticated by the
// same brand-slug + webhook_secret pair the website lead intake route uses
// (app/api/leads/website/route.ts), passed as query params because WhatsApp's
// payload can't carry our own auth fields:
// POST https://<app>/api/webhooks/360dialog?brand=<slug>&secret=<secret>
// The message handling itself is in lib/whatsappInbound.ts.

type AdminClient = ReturnType<typeof createAdminClient>;

async function resolveBrand(admin: AdminClient, brandSlug: string, secret: string): Promise<WhatsAppBrand | null> {
  if (!brandSlug || !secret) return null;
  const { data: brand } = await admin.from("brands").select("id, tenant_id, name, webhook_secret").eq("slug", brandSlug).single();
  if (!brand || brand.webhook_secret !== secret) return null;
  return brand;
}

export async function POST(request: NextRequest) {
  const brandSlug = request.nextUrl.searchParams.get("brand") ?? "";
  const secret = request.nextUrl.searchParams.get("secret") ?? "";

  const admin = createAdminClient();
  const brand = await resolveBrand(admin, brandSlug, secret);
  if (!brand) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const body = (await request.json().catch(() => null)) as WhatsAppWebhookBody | null;
  // Ack with 200 even on an unparseable/empty body — 360dialog (like Meta)
  // retries a webhook that doesn't return 2xx, and there's nothing to retry
  // here since the payload itself was the problem, not a transient failure.
  if (!body?.entry) return NextResponse.json({ ok: true });

  await processWhatsAppWebhook(admin, brand, body);

  return NextResponse.json({ ok: true });
}
