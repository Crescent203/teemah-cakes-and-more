// Teemah Cakes and More: backend (Cloudflare Worker + D1). Serves /api/*; the website itself is served from public/.
import {CATS, checkCustomer, clean, isEmail, normPhone, today} from "./validate.js";
import {hashPw, rand, same, sha256, verifyPw} from "./auth.js";
import {deliver} from "./notify.js";

const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), {status: s, headers: {"Content-Type": "application/json", "Cache-Control": "no-store", ...h}});
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I, L, O, 0, 1: easy to read out over the phone
const mkRef = p => p + "-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b % ALPHA.length]).join("");
const ip = req => req.headers.get("CF-Connecting-IP") || "local";
const sameOrigin = req => req.headers.get("Origin") === new URL(req.url).origin;
const readJson = async req => { const t = await req.text(); if (t.length > 16000) return null; try { const o = JSON.parse(t); return o && typeof o === "object" ? o : null; } catch { return null; } };
const naira = n => "₦" + Number(n).toLocaleString("en-NG");
const totalOf = r => { const b = r.kind === "order" ? r.subtotal : r.price; return b == null || r.delivery_fee == null ? null : b + r.delivery_fee; };
const nowIso = () => new Date().toISOString();
const SEL = "(SELECT id FROM requests WHERE ref=?)";
const CLOSED = "('Delivered','Declined','Cancelled')";
const NEXT = {"Payment confirmed": ["Preparing", "Preparing your order"], "Preparing": ["Out for delivery", "Out for delivery"], "Out for delivery": ["Delivered", "Delivered"]};

/* ---------- small helpers ---------- */
async function limit(env, key, max, secs) { // simple per-key counter: blocks floods and password guessing
  const t = Math.floor(Date.now() / 1000), old = t - secs;
  const r = await env.DB.prepare("INSERT INTO rate_limits(k,n,window_start) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN window_start <= ? THEN 1 ELSE n + 1 END, window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END RETURNING n").bind(key, t, old, old, t).first();
  return r.n <= max;
}
// Change a request's status ONLY if it is currently in one of the allowed "from" states. All-or-nothing, so a double tap cannot apply twice.
async function move(env, ref, from, to, set, binds, text, actor, notify) {
  const now = nowIso();
  const st = [env.DB.prepare(`UPDATE requests SET status=?, updated_at=?${set} WHERE ref=? AND status IN (${from.map(() => "?").join(",")})`).bind(to, now, ...binds, ref, ...from),
    env.DB.prepare(`INSERT INTO events(request_id,at,actor,text) SELECT ${SEL}, ?, ?, ? WHERE changes() = 1`).bind(ref, now, actor, text)];
  if (notify) st.push(env.DB.prepare(`INSERT INTO outbox(request_id,event,created_at) SELECT ${SEL}, ?, ? WHERE changes() = 1`).bind(ref, notify, now));
  return (await env.DB.batch(st))[0].meta.changes === 1;
}
const byRef = (env, ref) => env.DB.prepare("SELECT * FROM requests WHERE ref=?").bind(ref).first();
async function view(env, r) { // what a CUSTOMER may see. No owner notes, payment references or other customers' data.
  const all = async (sql) => (await env.DB.prepare(sql).bind(r.id).all()).results;
  const items = await all("SELECT name,unit_price,qty FROM request_items WHERE request_id=?"), events = await all("SELECT at,text FROM events WHERE request_id=? ORDER BY id");
  return {ref: r.ref, kind: r.kind, status: r.status, pay_status: r.pay_status, items, what: r.what, size: r.size, flavour: r.flavour, colour: r.colour, inscription: r.inscription,
    terms: r.sent_at ? {base: r.kind === "order" ? r.subtotal : r.price, fee: r.delivery_fee, total: totalOf(r), date: r.delivery_date, note: r.owner_note} : null, events};
}

/* ---------- public: products, new request, tracking, accept/decline ---------- */
async function create(req, env, ctx) {
  if (!(await limit(env, "c:" + ip(req), 10, 3600))) return J({error: "too many requests"}, 429);
  const b = await readJson(req), kind = b && (b.kind === "order" || b.kind === "quote") ? b.kind : null, idem = String(b?.idem ?? "");
  if (!kind || !/^[A-Za-z0-9_-]{16,64}$/.test(idem)) return J({error: "invalid"}, 400);
  const c = checkCustomer(b); if (c.err) return J({error: "validation", fields: c.err}, 422);
  const v = c.v; let items = [], subtotal = null, q = {}, fp;
  if (kind === "order") { // prices come from OUR product table, never from the customer's phone
    const want = {}; for (const i of Array.isArray(b.items) ? b.items.slice(0, 20) : []) if (typeof i?.id === "string" && Number.isInteger(i.qty)) want[i.id] = (want[i.id] || 0) + i.qty;
    const ids = Object.keys(want);
    if (!ids.length || ids.some(id => want[id] < 1 || want[id] > 50)) return J({error: "validation", fields: {items: "Add at least one item."}}, 422);
    const rows = (await env.DB.prepare(`SELECT id,name,price FROM products WHERE active=1 AND price IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
    if (rows.length !== ids.length) return J({error: "validation", fields: {items: "An item is not available to order directly."}}, 422);
    items = rows.map(r => ({...r, qty: want[r.id]})); subtotal = items.reduce((a, i) => a + i.price * i.qty, 0);
    fp = `o|${v.phone}|${items.map(i => i.id + ":" + i.qty).sort().join(",")}`;
  } else {
    q = {what: clean(b.what, 120), size: clean(b.size, 30), flavour: clean(b.flavour, 60), colour: clean(b.colour, 60), inscription: clean(b.inscription, 100), image: clean(b.image, 120)};
    if (q.what.length < 3) return J({error: "validation", fields: {what: "Tell us what you would like."}}, 422);
    fp = ("q|" + [v.phone, q.what, q.size, q.flavour, q.colour, q.inscription, v.date].join("|")).toLowerCase();
  }
  const prev = await env.DB.prepare("SELECT ref FROM requests WHERE idem_key=?").bind(idem).first();
  if (prev) return J({ref: prev.ref, replay: true}); // same tap sent twice: return the original, create nothing
  const open = await env.DB.prepare(`SELECT ref FROM requests WHERE fingerprint=? AND status NOT IN ${CLOSED}`).bind(fp).first();
  if (open) return J({error: "duplicate", ref: open.ref}, 409);
  const ref = mkRef(kind === "order" ? "ORD" : "QUO"), now = nowIso();
  const st = [env.DB.prepare("INSERT INTO requests(ref,kind,customer_name,phone,email,address,state,preferred_date,what,size,flavour,colour,inscription,image_name,subtotal,idem_key,fingerprint,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(ref, kind, v.name, v.phone, v.email, v.address, v.state, v.date, q.what ?? null, q.size ?? null, q.flavour ?? null, q.colour ?? null, q.inscription ?? null, q.image ?? null, subtotal, idem, fp, now, now),
    ...items.map(i => env.DB.prepare(`INSERT INTO request_items(request_id,product_id,name,unit_price,qty) VALUES(${SEL},?,?,?,?)`).bind(ref, i.id, i.name, i.price, i.qty)),
    env.DB.prepare(`INSERT INTO events(request_id,at,actor,text) VALUES(${SEL},?,?,?)`).bind(ref, now, "customer", "Request submitted"),
    env.DB.prepare(`INSERT INTO outbox(request_id,event,created_at) VALUES(${SEL},?,?)`).bind(ref, kind === "order" ? "new_order" : "new_quote", now)];
  try { await env.DB.batch(st); } catch (e) { // two phones at the same instant: the database itself refuses the second one
    const x = await env.DB.prepare("SELECT ref FROM requests WHERE idem_key=? OR (fingerprint=? AND status NOT IN ('Delivered','Declined','Cancelled'))").bind(idem, fp).first();
    if (x) return J({error: "duplicate", ref: x.ref}, 409); throw e;
  }
  ctx.waitUntil(flush(env)); return J({ref, status: "Submitted"}, 201);
}
async function track(req, env) {
  const b = await readJson(req) || {}, ref = clean(b.ref, 20).toUpperCase(), ph = normPhone(b.phone ?? "");
  if (!(await limit(env, "t:" + ip(req), 30, 600)) || !(await limit(env, "tr:" + ref, 10, 600))) return J({error: "too many requests"}, 429);
  const r = ref && ph ? await env.DB.prepare("SELECT * FROM requests WHERE ref=? AND phone=?").bind(ref, ph).first() : null;
  return r ? J(await view(env, r)) : J({error: "not found"}, 404);
}
async function decide(req, env, ctx) {
  const b = await readJson(req) || {}, ref = clean(b.ref, 20).toUpperCase(), ph = normPhone(b.phone ?? ""), accept = b.decision === "accept";
  if (!accept && b.decision !== "decline") return J({error: "invalid"}, 400);
  if (!(await limit(env, "d:" + ip(req), 20, 600))) return J({error: "too many requests"}, 429);
  const r = ref && ph ? await env.DB.prepare("SELECT * FROM requests WHERE ref=? AND phone=?").bind(ref, ph).first() : null;
  if (!r) return J({error: "not found"}, 404);
  const reason = clean(b.reason, 140);
  const ok = await move(env, ref, ["Awaiting customer approval"], accept ? "Accepted" : "Declined", ", decision_at=?, decline_reason=?", [nowIso(), accept ? null : reason || null],
    accept ? "Customer accepted the quotation" : "Customer declined the quotation" + (reason ? ": " + reason : ""), "customer", accept ? "quote_accepted" : "quote_declined");
  if (!ok) return J({error: "not awaiting approval"}, 409);
  ctx.waitUntil(flush(env)); return J(await view(env, await byRef(env, ref)));
}

/* ---------- owner: login, dashboard data, actions ---------- */
async function auth(req, env) {
  const t = ((req.headers.get("Cookie") || "").match(/(?:^|;\s*)__Host-tc=([^;]+)/) || [])[1];
  return t ? env.DB.prepare("SELECT o.id, o.email FROM sessions s JOIN owners o ON o.id=s.owner_id WHERE s.token_hash=? AND s.expires_at > ?").bind(await sha256(t), nowIso()).first() : null;
}
async function setup(req, env) { // one-time: creates the owner login, only with SETUP_TOKEN, only if no owner exists
  const b = await readJson(req) || {};
  if (!(await limit(env, "s:" + ip(req), 10, 900))) return J({error: "too many attempts"}, 429);
  if (!env.SETUP_TOKEN || typeof b.token !== "string" || !same(b.token, env.SETUP_TOKEN)) return J({error: "forbidden"}, 403);
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password ?? "");
  if (!isEmail(email) || pw.length < 12) return J({error: "validation", message: "Use a valid email and a password of at least 12 characters."}, 422);
  const h = await hashPw(pw);
  const r = await env.DB.prepare("INSERT INTO owners(email,pw_hash,pw_salt,iterations,created_at) SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM owners)").bind(email, h.pw_hash, h.pw_salt, h.iterations, nowIso()).run();
  return r.meta.changes === 1 ? J({ok: true}, 201) : J({error: "already set up"}, 403);
}
async function login(req, env) {
  const b = await readJson(req) || {}, email = clean(b.email, 120).toLowerCase();
  if (!(await limit(env, "l:" + ip(req), 10, 900)) || !(await limit(env, "le:" + email, 5, 900))) return J({error: "too many attempts, try again later"}, 429);
  const o = await env.DB.prepare("SELECT * FROM owners WHERE email=?").bind(email).first();
  if (!o || typeof b.password !== "string" || !(await verifyPw(b.password, o))) return J({error: "wrong email or password"}, 401);
  const t = rand(32);
  await env.DB.prepare("INSERT INTO sessions(token_hash,owner_id,created_at,expires_at) VALUES(?,?,?,?)").bind(await sha256(t), o.id, nowIso(), new Date(Date.now() + 12 * 3600e3).toISOString()).run();
  return J({ok: true}, 200, {"Set-Cookie": `__Host-tc=${t}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200`});
}
async function listRequests(env) {
  const rs = (await env.DB.prepare("SELECT * FROM requests ORDER BY id DESC LIMIT 200").all()).results, sub = "SELECT id FROM requests ORDER BY id DESC LIMIT 200";
  const g = async (t, cols) => (await env.DB.prepare(`SELECT ${cols} FROM ${t} WHERE request_id IN (${sub}) ORDER BY id`).all()).results;
  const [I, E, O, P] = (await Promise.all([g("request_items", "request_id,product_id,name,unit_price,qty"), g("events", "request_id,at,actor,text"), g("outbox", "request_id,event,status,email_status,whatsapp_status,attempts"), g("payments", "request_id,amount,reference,confirmed_by,confirmed_at")]))
    .map(a => a.reduce((m, x) => ((m[x.request_id] ||= []).push(x), m), {}));
  return J({requests: rs.map(({idem_key, fingerprint, ...r}) => ({...r, total: totalOf(r), items: I[r.id] || [], events: E[r.id] || [], alerts: O[r.id] || [], payment: (P[r.id] || [])[0] || null}))});
}
async function action(req, env, ctx, ref, me) {
  const b = await readJson(req) || {}, r = await byRef(env, ref);
  if (!r) return J({error: "not found"}, 404);
  const bad = (message, s = 422) => J({error: "validation", message}, s); let ok = false;
  try {
    switch (b.action) {
      case "start": ok = await move(env, ref, ["Submitted"], "Under review", "", [], "Under review", "owner"); break;
      case "send": { // owner enters price, fee and date, then explicitly sends. Nothing is accepted automatically.
        const price = r.kind === "order" ? r.subtotal : b.price, fee = b.fee, date = clean(b.date, 10);
        if (!Number.isInteger(price) || price <= 0 || price > 1e8) return bad("Enter the product price.");
        if (!Number.isInteger(fee) || fee < 0 || fee > 1e7) return bad("Enter the delivery fee (0 if none).");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today()) return bad("Choose a delivery date from today onwards.");
        ok = await move(env, ref, ["Under review"], "Awaiting customer approval", ", price=?, delivery_fee=?, delivery_date=?, owner_note=?, sent_at=?", [price, fee, date, clean(b.note, 300) || null, nowIso()],
          `Quotation sent: ${naira(price)} + ${naira(fee)} delivery = ${naira(price + fee)}`, "owner"); break; }
      case "withdraw": ok = await move(env, ref, ["Awaiting customer approval"], "Under review", ", sent_at=NULL", [], "Quotation withdrawn for changes", "owner"); break;
      case "reopen": ok = await move(env, ref, ["Declined"], "Under review", ", sent_at=NULL, decision_at=NULL, decline_reason=NULL", [], "Reopened for a revised quotation", "owner"); break;
      case "next": { const n = NEXT[r.status]; ok = !!n && await move(env, ref, [r.status], n[0], "", [], n[1], "owner"); break; }
      case "cancel": ok = await move(env, ref, ["Submitted", "Under review", "Awaiting customer approval", "Accepted"], "Cancelled", "", [], "Cancelled by the shop", "owner"); break;
      case "pay": { // the ONLY way a request becomes "Payment confirmed": the owner, with a reference, after the customer accepted
        const reference = clean(b.reference, 60);
        if (reference.length < 4) return bad("Enter the payment reference.");
        if (b.verified !== true) return bad("Confirm that you have verified the payment.");
        if (r.status !== "Accepted") return bad("Payment can only be confirmed after the customer accepts.", 409);
        const now = nowIso(), res = await env.DB.batch([
          env.DB.prepare("INSERT INTO payments(request_id,amount,reference,confirmed_by,confirmed_at) SELECT id,?,?,?,? FROM requests WHERE ref=? AND status='Accepted'").bind(totalOf(r), reference, me.email, now, ref),
          env.DB.prepare("UPDATE requests SET status='Payment confirmed', pay_status='Payment confirmed', updated_at=? WHERE ref=? AND status='Accepted' AND EXISTS (SELECT 1 FROM payments WHERE request_id=requests.id)").bind(now, ref),
          env.DB.prepare(`INSERT INTO events(request_id,at,actor,text) SELECT ${SEL}, ?, 'owner', 'Payment confirmed by the shop' WHERE changes() = 1`).bind(ref, now)]);
        ok = res[1].meta.changes === 1; break; }
      default: return bad("Unknown action.", 400);
    }
  } catch (e) { return J({error: "conflict"}, 409); }
  return ok ? J({ok: true}) : J({error: "not allowed in the current status"}, 409);
}
const prodFields = b => { // returns {v} or {message}
  const price = b.price === null || b.price === "" || b.price === undefined ? null : b.price;
  const v = {name: clean(b.name, 80), category: clean(b.category, 20), description: clean(b.description, 300), image_key: clean(b.image_key, 30), price, active: b.active === false || b.active === 0 ? 0 : 1};
  if (v.name.length < 2) return {message: "Enter a product name."};
  if (!CATS.includes(v.category)) return {message: "Choose a category."};
  if (price !== null && (!Number.isInteger(price) || price < 0 || price > 1e8)) return {message: "Price must be a whole number of naira, or empty."};
  return {v};
};
async function owner(req, env, ctx, path, m) {
  if (path === "setup" && m === "POST") return setup(req, env);
  if (path === "login" && m === "POST") return login(req, env);
  const me = await auth(req, env); if (!me) return J({error: "unauthorized"}, 401);
  let x;
  if (path === "me") return J({email: me.email});
  if (path === "logout" && m === "POST") { const t = ((req.headers.get("Cookie") || "").match(/__Host-tc=([^;]+)/) || [])[1]; if (t) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(t)).run(); return J({ok: true}, 200, {"Set-Cookie": "__Host-tc=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"}); }
  if (path === "requests" && m === "GET") return listRequests(env);
  if (m === "POST" && (x = path.match(/^requests\/([A-Z0-9-]+)\/action$/))) return action(req, env, ctx, x[1], me);
  if (path === "products" && m === "GET") return J({products: (await env.DB.prepare("SELECT * FROM products ORDER BY rowid").all()).results});
  if (path === "products" && m === "POST") { const p = prodFields(await readJson(req) || {}); if (!p.v) return J({error: "validation", message: p.message}, 422); const id = "p" + rand(6).replace(/[^a-z0-9]/gi, "x");
    await env.DB.prepare("INSERT INTO products(id,name,category,price,description,image_key,active) VALUES(?,?,?,?,?,?,?)").bind(id, p.v.name, p.v.category, p.v.price, p.v.description, p.v.image_key, p.v.active).run(); return J({id}, 201); }
  if (m === "PUT" && (x = path.match(/^products\/([\w-]+)$/))) { const p = prodFields(await readJson(req) || {}); if (!p.v) return J({error: "validation", message: p.message}, 422);
    const r = await env.DB.prepare("UPDATE products SET name=?,category=?,price=?,description=?,image_key=?,active=?,updated_at=datetime('now') WHERE id=?").bind(p.v.name, p.v.category, p.v.price, p.v.description, p.v.image_key, p.v.active, x[1]).run(); return r.meta.changes ? J({ok: true}) : J({error: "not found"}, 404); }
  if (path === "alerts/retry" && m === "POST") { await env.DB.prepare("UPDATE outbox SET status='pending', attempts=0 WHERE status IN ('not_configured','failed')").run(); ctx.waitUntil(flush(env)); return J({ok: true}); }
  return J({error: "not found"}, 404);
}

/* ---------- owner alerts: queued in the same save as the order, sent right after, retried every 5 minutes ---------- */
export async function flush(env) {
  const now = nowIso(), stale = new Date(Date.now() - 600e3).toISOString();
  const rows = (await env.DB.prepare("SELECT o.id oid, o.event, o.email_status es, o.whatsapp_status ws, r.* FROM outbox o JOIN requests r ON r.id=o.request_id WHERE (o.status IN ('pending','failed') OR (o.status='sending' AND o.last_try < ?)) AND o.attempts < 5 ORDER BY o.id LIMIT 10").bind(stale).all()).results;
  for (const row of rows) {
    const claim = await env.DB.prepare("UPDATE outbox SET status='sending', last_try=? WHERE id=? AND (status IN ('pending','failed') OR (status='sending' AND last_try < ?))").bind(now, row.oid, stale).run();
    if (claim.meta.changes !== 1) continue; // another run already took it, so no double send
    const its = (await env.DB.prepare("SELECT qty,name FROM request_items WHERE request_id=?").bind(row.id).all()).results;
    const m = {event: row.event, ref: row.ref, name: row.customer_name, phone: row.phone, state: row.state, address: row.address, date: row.preferred_date, total: totalOf(row), reason: row.decline_reason || "",
      detail: row.kind === "order" ? its.map(i => `${i.qty} x ${i.name}`).join(", ") : [row.what, row.size, row.flavour, row.colour, row.inscription].filter(Boolean).join(" / ")};
    let res; try { res = await deliver(env, m, {email: row.es, whatsapp: row.ws}); } catch { res = {email: "failed", whatsapp: "failed"}; }
    const nc = res.email === "not_configured" && res.whatsapp === "not_configured", bad = res.email === "failed" || res.whatsapp === "failed";
    await env.DB.prepare("UPDATE outbox SET status=?, email_status=?, whatsapp_status=?, attempts=attempts+1 WHERE id=?").bind(nc ? "not_configured" : bad ? "failed" : "sent", res.email, res.whatsapp, row.oid).run();
  }
}

export default {
  async fetch(req, env, ctx) {
    const p = new URL(req.url).pathname, m = req.method;
    if (!p.startsWith("/api/")) return env.ASSETS.fetch(req);
    try {
      if (m !== "GET" && !sameOrigin(req)) return J({error: "origin"}, 403); // blocks other websites from acting for a logged-in owner
      if (p === "/api/health") return J({ok: true});
      if (p === "/api/products" && m === "GET") return J({products: (await env.DB.prepare("SELECT id,name,category,price,description,image_key FROM products WHERE active=1 ORDER BY rowid").all()).results});
      if (p === "/api/requests" && m === "POST") return await create(req, env, ctx);
      if (p === "/api/track" && m === "POST") return await track(req, env);
      if (p === "/api/decision" && m === "POST") return await decide(req, env, ctx);
      if (p.startsWith("/api/owner/")) return await owner(req, env, ctx, p.slice(11), m);
      return J({error: "not found"}, 404);
    } catch (e) { console.error(e); return J({error: "server error"}, 500); }
  },
  async scheduled(_, env, ctx) {
    ctx.waitUntil((async () => { await flush(env);
      await env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Math.floor(Date.now() / 1000) - 86400).run();
      await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso()).run(); })());
  }
};
