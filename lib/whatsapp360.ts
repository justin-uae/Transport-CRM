import "server-only";

// Outbound WhatsApp: the AI intake's replies (lib/whatsappInbound.ts), staff
// replies (app/(staff)/whatsapp/actions.ts) and the quote/booking/payment/job
// templates. Two providers, picked by WHATSAPP_PROVIDER:
//   "360dialog" (default) — WHATSAPP_API_KEY, optional WHATSAPP_API_BASE_URL
//   "meta"                — META_WHATSAPP_TOKEN, META_WHATSAPP_PHONE_NUMBER_ID
// 360dialog is a thin layer over Meta's Cloud API, so the message payloads are
// identical; only the URL and auth header differ. Both use the same WhatsApp
// account, so approved templates work through either one.
//
// Never throws — a failed send shouldn't take down the webhook that's
// mid-conversation with a real customer. It does report success/failure via
// its return value though, so a caller that DOES need to know (staff
// sending a manual reply, who'd otherwise see their message marked "sent"
// when WhatsApp actually rejected it — most commonly because it's been over
// 24h since the contact's last message, which WhatsApp only allows
// re-opening with an approved template, not freeform text) can act on it.
// The webhook flow is free to ignore the return value, same as before.

const D360_DEFAULT_BASE_URL = "https://waba-v2.360dialog.io";
const META_DEFAULT_GRAPH_VERSION = "v25.0";

export interface SendResult {
  ok: boolean;
  error?: string;
}

interface SendTarget {
  provider: string;
  url: string;
  headers: Record<string, string>;
}

/** Where to send, or why we can't. An unrecognised WHATSAPP_PROVIDER is an error rather than a silent fallback, so a typo at switch-over is noticed. */
function resolveTarget(): SendTarget | { error: string } {
  const provider = (process.env.WHATSAPP_PROVIDER ?? "").trim().toLowerCase() || "360dialog";

  if (provider === "meta") {
    const token = process.env.META_WHATSAPP_TOKEN?.trim();
    const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID?.trim();
    if (!token || !phoneNumberId) {
      return { error: "META_WHATSAPP_TOKEN and META_WHATSAPP_PHONE_NUMBER_ID must both be set — message not sent." };
    }
    const version = process.env.META_GRAPH_VERSION?.trim() || META_DEFAULT_GRAPH_VERSION;
    return {
      provider: "Meta",
      url: `https://graph.facebook.com/${version}/${phoneNumberId}/messages`,
      headers: { Authorization: `Bearer ${token}` },
    };
  }

  if (provider === "360dialog") {
    const apiKey = process.env.WHATSAPP_API_KEY;
    if (!apiKey) return { error: "WHATSAPP_API_KEY is not set — message not sent." };
    return {
      provider: "360dialog",
      url: `${process.env.WHATSAPP_API_BASE_URL || D360_DEFAULT_BASE_URL}/messages`,
      headers: { "D360-API-KEY": apiKey },
    };
  }

  return { error: `WHATSAPP_PROVIDER is "${provider}" — it must be "meta" or "360dialog". Message not sent.` };
}

async function sendMessage(payload: Record<string, unknown>): Promise<SendResult> {
  const target = resolveTarget();
  if ("error" in target) {
    console.error(`whatsapp: ${target.error}`);
    return { ok: false, error: target.error };
  }

  try {
    const res = await fetch(target.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...target.headers },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const error = `${target.provider} returned ${res.status}: ${body}`;
      console.error(`whatsapp: ${error}`);
      return { ok: false, error };
    }
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : `Network error contacting ${target.provider}.`;
    console.error("whatsapp: send failed:", err);
    return { ok: false, error };
  }
}

export async function sendWhatsAppText(to: string, body: string): Promise<SendResult> {
  return sendMessage({ messaging_product: "whatsapp", to, type: "text", text: { body } });
}

/** WhatsApp expects digits only (country code + number, no "+", spaces or dashes) — customers can have their phone/whatsapp stored in whatever format they typed it in. */
export function normalizeWhatsAppNumber(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * The shared header image used across every WhatsApp template with an IMAGE
 * header (quote_sent_customer, booking_confirmed_customer,
 * payment_received_customer, job_offered_supplier — WhatsApp Manager ->
 * Message templates). A template with a static IMAGE header still requires that image
 * supplied on every send (error 132012 "expected IMAGE, received UNKNOWN"
 * otherwise) — it's not baked into the approved template the way static
 * header *text* would be.
 */
export const WHATSAPP_TEMPLATE_HEADER_IMAGE_URL =
  "https://crqkhsurvwdyoxcpuaww.supabase.co/storage/v1/object/public/template-assets/WhatsApp%20Image%202026-09-25%20at%206.46.40%20PM.jpeg";

/**
 * Sends an approved WhatsApp template message — the only way to message a
 * customer outside an active 24h conversation window (see the file header
 * comment). `bodyParams` must match the template's {{1}}..{{n}} body
 * variables in order; `buttonUrlParam` is the dynamic suffix for a template
 * with a Dynamic URL button (that button's own {{1}}, a separate sequence
 * from the body's), omitted for templates with no such button.
 * `headerImageUrl` is required for any template whose header is an image
 * (omit only for templates with a plain text or no header).
 */
export async function sendWhatsAppTemplate(
  to: string,
  templateName: string,
  bodyParams: string[],
  buttonUrlParam?: string,
  headerImageUrl?: string,
): Promise<SendResult> {
  const components: Record<string, unknown>[] = [];
  if (headerImageUrl) {
    components.push({ type: "header", parameters: [{ type: "image", image: { link: headerImageUrl } }] });
  }
  if (bodyParams.length > 0) {
    components.push({ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) });
  }
  if (buttonUrlParam) {
    components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: buttonUrlParam }] });
  }
  return sendMessage({
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: { name: templateName, language: { code: "en" }, components },
  });
}

/**
 * Sends a "📍 Send Location" button instead of a plain text question — the
 * contact taps it to open WhatsApp's own location picker (current location
 * or search a place) rather than typing an address freehand. This is a
 * standard Meta Cloud API interactive message type (`location_request_
 * message`), not a 360dialog-specific extension, so it needs no extra
 * approval beyond what sending any message already requires.
 */
export async function sendWhatsAppLocationRequest(to: string, bodyText: string): Promise<SendResult> {
  return sendMessage({
    messaging_product: "whatsapp",
    to,
    type: "interactive",
    interactive: {
      type: "location_request_message",
      body: { text: bodyText },
      action: { name: "send_location" },
    },
  });
}
