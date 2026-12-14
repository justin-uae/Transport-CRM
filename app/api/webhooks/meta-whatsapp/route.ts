import { createHmac, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { processWhatsAppWebhook, type WhatsAppWebhookBody } from "@/lib/whatsappInbound";

// Inbound WhatsApp straight from Meta's Cloud API. Registered in the Meta app
// (Use cases -> WhatsApp -> Configuration) as
// https://<app>/api/webhooks/meta-whatsapp, subscribed to the "messages"
// field. Settings, all required (a missing one refuses everything):
//   META_WHATSAPP_VERIFY_TOKEN     any random string, also typed into Meta
//   META_WHATSAPP_APP_SECRET       the Meta app's secret, signs each delivery
//   META_WHATSAPP_PHONE_NUMBER_ID  the one number this CRM answers for
//   META_WHATSAPP_BRAND_SLUG       the brand new chats and leads belong to
// The message handling itself is in lib/whatsappInbound.ts.

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Meta calls this once when the webhook is saved, to prove we own the URL: echo its challenge back if the verify token matches. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const expected = process.env.META_WHATSAPP_VERIFY_TOKEN?.trim();
  const challenge = params.get("hub.challenge");
  if (!expected || !challenge || params.get("hub.mode") !== "subscribe" || !safeEqual(params.get("hub.verify_token") ?? "", expected)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(request: NextRequest) {
  const appSecret = process.env.META_WHATSAPP_APP_SECRET?.trim();
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID?.trim();
  const brandSlug = process.env.META_WHATSAPP_BRAND_SLUG?.trim();
  if (!appSecret || !phoneNumberId || !brandSlug) {
    console.error("meta-whatsapp webhook: META_WHATSAPP_APP_SECRET, META_WHATSAPP_PHONE_NUMBER_ID and META_WHATSAPP_BRAND_SLUG must all be set.");
    return NextResponse.json({ error: "Not configured." }, { status: 503 });
  }

  // The signature covers the exact bytes sent, so read the raw body first.
  const raw = Buffer.from(await request.arrayBuffer());
  const expected = `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`;
  if (!safeEqual(request.headers.get("x-hub-signature-256") ?? "", expected)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  let body: WhatsAppWebhookBody | null = null;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    // Nothing a retry would fix — fall through and acknowledge it.
  }
  if (!body?.entry) return NextResponse.json({ ok: true });

  // Shows in the server logs that Meta itself is delivering (360dialog can be
  // live alongside it, and both store messages identically). Counts only.
  const ours = body.entry.flatMap((e) => e.changes ?? []).filter((c) => c.value?.metadata?.phone_number_id === phoneNumberId);
  const received = ours.reduce((n, c) => n + (c.value.messages?.length ?? 0), 0);
  if (received > 0) console.log(`meta-whatsapp webhook: received ${received} message(s) from Meta`);

  const admin = createAdminClient();
  const { data: brand, error } = await admin.from("brands").select("id, tenant_id, name").eq("slug", brandSlug).maybeSingle();
  if (error || !brand) {
    console.error(`meta-whatsapp webhook: could not load brand "${brandSlug}": ${error?.message ?? "not found"}`);
    return NextResponse.json({ error: "Brand unavailable." }, { status: 503 }); // Meta retries
  }

  // Answer Meta straight away: an AI turn (or an instant quote) can take
  // longer than it waits, and it re-sends anything not acknowledged in time.
  const payload = body;
  after(async () => {
    try {
      await processWhatsAppWebhook(admin, brand, payload, { onlyPhoneNumberId: phoneNumberId });
    } catch (err) {
      console.error("meta-whatsapp webhook: processing failed:", err);
    }
  });

  return NextResponse.json({ ok: true });
}
