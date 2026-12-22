// Friday + your Google account (Gmail, Calendar, Docs, Drive search, Tasks, Contacts). One function for sign-in and all actions.
//   GET  /api/gmail?op=login            -> sends you to Google to approve access
//   POST /api/gmail {op: status|inbox|read|resolve|draft|send|discard|logout, ...}
// Environment variables (Vercel > Settings > Environment Variables):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   from your Google Cloud OAuth client (Web application)
//   COOKIE_SECRET                            any long random text (32+ characters); encrypts your sign-in cookie
//   ALLOWED_EMAIL (optional)                 only this Google account may connect
//   PUBLIC_URL (optional)                    e.g. https://nishanth-friday.vercel.app
// Friday can read mail and create drafts. It only sends a draft after you say "send it".
const crypto = require("crypto");
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPES = [
  "openid", "email",
  "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/contacts.readonly"
].join(" ");
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

const key = () => crypto.createHash("sha256").update(process.env.COOKIE_SECRET || "").digest();
function enc(o) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(o), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}
function dec(s) {
  try {
    const b = Buffer.from(String(s || ""), "base64url"), d = crypto.createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  } catch (e) { return null; }
}
function cookies(req) {
  const o = {};
  String(req.headers.cookie || "").split(/;\s*/).forEach(p => { const i = p.indexOf("="); if (i > 0) o[p.slice(0, i)] = p.slice(i + 1); });
  return o;
}
const ck = (name, val, age) => `${name}=${val}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const redirectUri = req => (process.env.PUBLIC_URL || `${String(req.headers["x-forwarded-proto"] || "https").split(",")[0]}://${req.headers.host}`).replace(/\/$/, "") + "/api/gcallback";
const configured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && (process.env.COOKIE_SECRET || "").length >= 16);

async function accessToken(sess) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: sess.rt, grant_type: "refresh_token" })
  });
  if (!r.ok) return null;
  return (await r.json()).access_token || null;
}
async function gx(url, tok, opts) {
  const r = await fetch(url, Object.assign({ headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" } }, opts || {}));
  if (!r.ok) { const e = new Error("google"); e.status = r.status; throw e; }
  return r.status === 204 ? {} : r.json();
}
const g = (path, tok, opts) => gx(GMAIL + path, tok, opts);
const bad400 = () => { const e = new Error("bad"); e.status = 400; return e; };

const hdr = (m, n) => (((m.payload || {}).headers || []).find(h => h.name.toLowerCase() === n.toLowerCase()) || {}).value || "";
const b64 = d => Buffer.from(d, "base64url").toString("utf8");
function walk(p, out) {
  if (!p) return;
  if (p.mimeType === "text/plain" && p.body && p.body.data) out.plain.push(b64(p.body.data));
  else if (p.mimeType === "text/html" && p.body && p.body.data) out.html.push(b64(p.body.data));
  (p.parts || []).forEach(x => walk(x, out));
}
const strip = h => h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
function extractText(payload) {
  const out = { plain: [], html: [] };
  walk(payload, out);
  return (out.plain.join("\n") || strip(out.html.join(" "))).replace(/\s+/g, " ").trim().slice(0, 4000);
}
const clean = s => String(s || "").replace(/[\r\n]+/g, " ").trim();
const encSubj = s => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + Buffer.from(s, "utf8").toString("base64") + "?=";
function buildRaw(d) {
  const lines = ["To: " + clean(d.to), "Subject: " + encSubj(clean(d.subject)), "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"];
  if (d.inReplyTo) { lines.push("In-Reply-To: " + clean(d.inReplyTo)); lines.push("References: " + clean(d.references || d.inReplyTo)); }
  const body = Buffer.from(String(d.body || ""), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  return Buffer.from(lines.join("\r\n") + "\r\n\r\n" + body).toString("base64url");
}
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const addrs = s => (String(s || "").match(/(?:"?([^"<,]*)"?\s*)?<?([\w.+'-]+@[\w-]+(?:\.[\w-]+)+)>?/g) || []);

const ops = {
  async inbox(tok, b) {
    const q = String(b.q || "in:inbox").slice(0, 200), max = Math.min(Number(b.max) || 6, 10);
    const list = await g("/messages?maxResults=" + max + "&q=" + encodeURIComponent(q), tok);
    const items = await Promise.all((list.messages || []).map(m => g("/messages/" + encodeURIComponent(m.id) + "?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date", tok)));
    return { total: list.resultSizeEstimate || items.length, items: items.map(x => ({ id: x.id, threadId: x.threadId, from: hdr(x, "From"), subject: hdr(x, "Subject"), date: hdr(x, "Date"), snippet: (x.snippet || "").slice(0, 200), unread: (x.labelIds || []).includes("UNREAD") })) };
  },
  async read(tok, b) {
    const x = await g("/messages/" + encodeURIComponent(String(b.id || "")) + "?format=full", tok);
    return { id: x.id, threadId: x.threadId, from: hdr(x, "From"), to: hdr(x, "To"), replyTo: hdr(x, "Reply-To"), subject: hdr(x, "Subject"), date: hdr(x, "Date"), messageId: hdr(x, "Message-ID"), references: hdr(x, "References"), text: extractText(x.payload) };
  },
  async resolve(tok, b) {
    const name = clean(b.name).replace(/["\\]/g, "").slice(0, 60).toLowerCase();
    if (!name) return { candidates: [] };
    const list = await g("/messages?maxResults=10&q=" + encodeURIComponent('from:"' + name + '" OR to:"' + name + '"'), tok);
    const msgs = await Promise.all((list.messages || []).map(m => g("/messages/" + encodeURIComponent(m.id) + "?format=metadata&metadataHeaders=From&metadataHeaders=To", tok)));
    const count = {};
    msgs.forEach(m => ["From", "To"].forEach(h => (hdr(m, h).match(/(?:"[^"]*"|[^,<]*)\s*<[^>]+>|[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g) || []).forEach(a => {
      const em = (a.match(/[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/) || [""])[0].toLowerCase();
      if (em && (a.toLowerCase().includes(name) || em.split("@")[0].includes(name.split(" ")[0]))) count[em] = (count[em] || 0) + 1;
    })));
    let candidates = Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, 3).map(email => ({ email }));
    if (!candidates.length) {
      try {
        await gx("https://people.googleapis.com/v1/people:searchContacts?query=&readMask=names", tok).catch(() => {});
        const pr = await gx("https://people.googleapis.com/v1/people:searchContacts?pageSize=5&readMask=names,emailAddresses&query=" + encodeURIComponent(name), tok);
        (pr.results || []).forEach(x => { const e = (((x.person || {}).emailAddresses || [])[0] || {}).value; if (e) candidates.push({ email: e.toLowerCase() }); });
      } catch (e) {}
    }
    return { candidates: candidates.slice(0, 3) };
  },
  async draft(tok, b) {
    const to = clean(b.to), subject = clean(b.subject) || "(no subject)", body = String(b.body || "").slice(0, 5000);
    if (!EMAIL.test(to) || !body) { const e = new Error("bad"); e.status = 400; throw e; }
    const message = { raw: buildRaw({ to, subject, body, inReplyTo: b.inReplyTo, references: b.references }) };
    if (b.threadId) message.threadId = String(b.threadId);
    const d = await g("/drafts", tok, { method: "POST", body: JSON.stringify({ message }) });
    return { draftId: d.id, to, subject, body };
  },
  async cal_list(tok, b) {
    const from = new Date(b.from || Date.now()), to = new Date(b.to || Date.now() + 7 * 864e5);
    if (isNaN(from) || isNaN(to)) throw bad400();
    const r = await gx(CAL + "?singleEvents=true&orderBy=startTime&maxResults=12&timeMin=" + encodeURIComponent(from.toISOString()) + "&timeMax=" + encodeURIComponent(to.toISOString()), tok);
    return { items: (r.items || []).map(e => ({ id: e.id, summary: e.summary || "(no title)", start: (e.start || {}).dateTime || (e.start || {}).date || "", end: (e.end || {}).dateTime || (e.end || {}).date || "", location: e.location || "" })) };
  },
  async cal_create(tok, b) {
    const summary = clean(b.summary).slice(0, 200), tz = String(b.tz || "UTC");
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
    if (!summary || !iso.test(String(b.start)) || !iso.test(String(b.end)) || !/^[A-Za-z_\/+-]{1,40}$/.test(tz)) throw bad400();
    const r = await gx(CAL, tok, { method: "POST", body: JSON.stringify({ summary, start: { dateTime: b.start, timeZone: tz }, end: { dateTime: b.end, timeZone: tz } }) });
    return { id: r.id, link: r.htmlLink };
  },
  async drive_search(tok, b) {
    const q = clean(b.q).replace(/['\\]/g, "").slice(0, 80);
    if (!q) throw bad400();
    const r = await gx("https://www.googleapis.com/drive/v3/files?pageSize=8&orderBy=" + encodeURIComponent("modifiedTime desc") + "&q=" + encodeURIComponent("name contains '" + q + "' and trashed=false") + "&fields=" + encodeURIComponent("files(id,name,mimeType,webViewLink,modifiedTime)"), tok);
    return { files: r.files || [] };
  },
  async doc_create(tok, b) {
    const title = clean(b.title).slice(0, 120) || "Friday document", text = String(b.text || "").slice(0, 30000);
    if (!text) throw bad400();
    const d = await gx("https://docs.googleapis.com/v1/documents", tok, { method: "POST", body: JSON.stringify({ title }) });
    await gx("https://docs.googleapis.com/v1/documents/" + encodeURIComponent(d.documentId) + ":batchUpdate", tok, { method: "POST", body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text } }] }) });
    return { id: d.documentId, url: "https://docs.google.com/document/d/" + d.documentId + "/edit" };
  },
  async task_add(tok, b) {
    const title = clean(b.title).slice(0, 200);
    if (!title) throw bad400();
    const r = await gx("https://tasks.googleapis.com/tasks/v1/lists/@default/tasks", tok, { method: "POST", body: JSON.stringify({ title }) });
    return { id: r.id, title };
  },
  async task_list(tok) {
    const r = await gx("https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=15", tok);
    return { items: (r.items || []).map(t => ({ title: t.title, due: t.due || "" })) };
  },
  async send(tok, b) { const r = await g("/drafts/send", tok, { method: "POST", body: JSON.stringify({ id: String(b.draftId || "") }) }); return { sent: true, id: r.id }; },
  async discard(tok, b) { await g("/drafts/" + encodeURIComponent(String(b.draftId || "")), tok, { method: "DELETE" }); return { ok: true }; }
};

async function handler(req, res) {
  if (req.method === "GET") {
    if ((req.query || {}).op !== "login") return res.status(404).json({ error: "not found" });
    if (!configured()) return res.status(503).send("Gmail isn’t set up yet. Add the Google settings in Vercel.");
    const state = crypto.randomBytes(16).toString("hex");
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(req), response_type: "code", scope: SCOPES, access_type: "offline", prompt: "consent", state }).toString();
    res.setHeader("Set-Cookie", ck("fr_s", state, 600));
    res.statusCode = 302; res.setHeader("Location", u.toString()); return res.end();
  }
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const from = req.headers.origin || req.headers.referer || "";
  if (from && !from.includes(req.headers.host)) return res.status(403).json({ error: "forbidden" });
  if (!configured()) return res.status(503).json({ error: "not configured" });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  if (body.op === "logout") { res.setHeader("Set-Cookie", ck("fr_g", "", 0)); return res.status(200).json({ ok: true }); }
  const sess = dec(cookies(req).fr_g);
  if (body.op === "status") return res.status(200).json(sess ? { connected: true, email: sess.email } : { connected: false });
  if (!sess) return res.status(401).json({ error: "reauth" });
  const run = ops[body.op];
  if (!run) return res.status(400).json({ error: "unknown op" });
  try {
    const tok = await accessToken(sess);
    if (!tok) { res.setHeader("Set-Cookie", ck("fr_g", "", 0)); return res.status(401).json({ error: "reauth" }); }
    return res.status(200).json(await run(tok, body));
  } catch (e) {
    if (e.status === 401) { res.setHeader("Set-Cookie", ck("fr_g", "", 0)); return res.status(401).json({ error: "reauth" }); }
    return res.status(e.status === 429 ? 429 : e.status === 400 ? 400 : e.status === 403 ? 403 : 502).json({ error: "gmail", status: e.status || 0 });
  }
}
module.exports = handler;
module.exports.__t = { enc, dec, buildRaw, extractText };
