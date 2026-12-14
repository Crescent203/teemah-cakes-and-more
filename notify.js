// Email (Resend) and WhatsApp (Meta Cloud API) alerts to the OWNER. Keys come from server settings only.
const EVENTS = {new_order: "New order", new_quote: "New quotation request", quote_accepted: "Quotation ACCEPTED", quote_declined: "Quotation DECLINED"};
const clean = (v, n = 200) => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const naira = n => (n == null ? "not set yet" : "NGN " + Number(n).toLocaleString("en-NG"));

async function sendEmail(env, m) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !env.OWNER_EMAIL) return "not_configured";
  const rows = [["Reference", m.ref], ["Customer", m.name], ["Phone", m.phone], ["Delivery", `${m.address}, ${m.state}`], ["Preferred date", m.date], ["Details", m.detail], ["Total", naira(m.total)]];
  if (m.reason) rows.push(["Reason", m.reason]);
  const html = `<h2>${esc(EVENTS[m.event])}: ${esc(m.ref)}</h2><table>${rows.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${esc(v)}</td></tr>`).join("")}</table>`;
  try {
    const r = await fetch("https://api.resend.com/emails", {method: "POST", headers: {Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json"},
      body: JSON.stringify({from: env.MAIL_FROM, to: [env.OWNER_EMAIL], subject: `${EVENTS[m.event]}: ${m.ref} (${clean(m.name, 60).replace(/[<>]/g, "")})`, html})});
    return r.ok ? "sent" : "failed";
  } catch { return "failed"; }
}
async function sendWhatsApp(env, m) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_ID || !env.OWNER_WHATSAPP || !env.WA_TEMPLATE) return "not_configured";
  const detail = `${m.detail}${m.total != null ? " | " + naira(m.total) : ""}${m.reason ? " | Reason: " + m.reason : ""}`;
  const parameters = [EVENTS[m.event], m.ref, `${m.name}, ${m.phone}`, `${m.address}, ${m.state}`, detail].map(t => ({type: "text", text: clean(t, 300) || "-"}));
  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_ID}/messages`, {method: "POST", headers: {Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json"},
      body: JSON.stringify({messaging_product: "whatsapp", to: env.OWNER_WHATSAPP, type: "template", template: {name: env.WA_TEMPLATE, language: {code: env.WA_LANG || "en"}, components: [{type: "body", parameters}]}})});
    return r.ok ? "sent" : "failed"; // "sent" = the provider accepted it, not proof of delivery
  } catch { return "failed"; }
}
// prev = what already succeeded on an earlier try, so a retry never sends the same email twice
export async function deliver(env, m, prev = {}) {
  return {email: prev.email === "sent" ? "sent" : await sendEmail(env, m), whatsapp: prev.whatsapp === "sent" ? "sent" : await sendWhatsApp(env, m)};
}
