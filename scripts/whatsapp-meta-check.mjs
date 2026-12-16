// Read-only check of the direct Meta WhatsApp connection: token, number,
// templates and webhook subscription. Sends no messages, prints no secrets.
//
//   node scripts/whatsapp-meta-check.mjs
//   node scripts/whatsapp-meta-check.mjs --subscribe   (connects the app's
//       webhook to the WhatsApp account; do this only once the webhook is
//       saved in the Meta app)
//
// Reads META_WHATSAPP_TOKEN, META_WHATSAPP_PHONE_NUMBER_ID and
// META_WHATSAPP_WABA_ID from the environment or .env.local. The WABA id is
// only used here; the CRM itself doesn't need it.
import fs from "node:fs";

const fileEnv = {};
const envPath = new URL("../.env.local", import.meta.url);
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) fileEnv[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
}
const env = (key) => (process.env[key] || fileEnv[key] || "").trim();

const token = env("META_WHATSAPP_TOKEN");
const phoneNumberId = env("META_WHATSAPP_PHONE_NUMBER_ID");
const wabaId = env("META_WHATSAPP_WABA_ID");
const version = env("META_GRAPH_VERSION") || "v25.0";
const missing = Object.entries({ META_WHATSAPP_TOKEN: token, META_WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, META_WHATSAPP_WABA_ID: wabaId })
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) {
  console.error(`Missing in .env.local: ${missing.join(", ")}`);
  process.exit(1);
}

// Templates the CRM sends, always with language code "en" (lib/whatsapp360.ts).
const TEMPLATES = ["quote_sent_customer", "booking_confirmed_customer", "payment_received_customer", "job_offered_supplier"];

let problems = 0;
const ok = (msg) => console.log(`OK    ${msg}`);
const bad = (msg) => {
  problems += 1;
  console.log(`FAIL  ${msg}`);
};

async function graph(path, method = "GET") {
  const res = await fetch(`https://graph.facebook.com/${version}/${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
  return json;
}

async function check(label, fn) {
  try {
    await fn();
  } catch (err) {
    bad(`${label}: ${err.message}`);
  }
}

await check("Phone number", async () => {
  const { data = [] } = await graph(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,platform_type&limit=100`);
  const number = data.find((n) => n.id === phoneNumberId);
  if (!number) return bad(`Phone number ${phoneNumberId} is not in WhatsApp account ${wabaId}.`);
  ok(`Number ${number.display_phone_number} (${number.verified_name}), quality ${number.quality_rating}, platform ${number.platform_type}`);
  if (number.platform_type !== "CLOUD_API") bad(`The number isn't on Meta's Cloud API (${number.platform_type}), so direct sending won't work yet.`);
});

await check("Templates", async () => {
  for (const name of TEMPLATES) {
    const { data = [] } = await graph(`${wabaId}/message_templates?name=${name}&fields=name,status,language,category&limit=100`);
    const match = data.find((t) => t.name === name && t.language === "en");
    if (!match) bad(`Template ${name} (en) not found.`);
    else if (match.status !== "APPROVED") bad(`Template ${name} is ${match.status}.`);
    else ok(`Template ${name}: approved, ${match.category}`);
  }
});

if (process.argv.includes("--subscribe")) {
  await check("Subscribe webhook", async () => {
    await graph(`${wabaId}/subscribed_apps`, "POST");
    ok("App subscribed to the WhatsApp account.");
  });
}

await check("Subscribed apps", async () => {
  const { data = [] } = await graph(`${wabaId}/subscribed_apps`);
  const names = data.map((a) => a.whatsapp_business_api_data?.name ?? "unknown");
  console.log(`INFO  Apps receiving this account's messages: ${names.join(", ") || "none"}`);
});

console.log(problems ? `\n${problems} problem(s) found.` : "\nAll checks passed.");
process.exitCode = problems ? 1 : 0;
