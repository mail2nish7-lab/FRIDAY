// Google sends you back here after you approve access. Swaps the one-time code for a refresh token
// and stores it in an encrypted, HTTP-only cookie in your browser (nothing is kept on a server).
const crypto = require("crypto");
const key = () => crypto.createHash("sha256").update(process.env.COOKIE_SECRET || "").digest();
function enc(o) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(o), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}
const ck = (name, val, age) => `${name}=${val}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const redirectUri = req => (process.env.PUBLIC_URL || `${String(req.headers["x-forwarded-proto"] || "https").split(",")[0]}://${req.headers.host}`).replace(/\/$/, "") + "/api/gcallback";

module.exports = async (req, res) => {
  const go = (where, cookies) => { if (cookies) res.setHeader("Set-Cookie", cookies); res.statusCode = 302; res.setHeader("Location", where); res.end(); };
  const q = req.query || {};
  const have = {};
  String(req.headers.cookie || "").split(/;\s*/).forEach(p => { const i = p.indexOf("="); if (i > 0) have[p.slice(0, i)] = p.slice(i + 1); });
  if (q.error || !q.code) return go("/?gmail=denied", ck("fr_s", "", 0));
  if (!q.state || q.state !== have.fr_s) return go("/?gmail=denied", ck("fr_s", "", 0));
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || (process.env.COOKIE_SECRET || "").length < 16) return go("/?gmail=denied", ck("fr_s", "", 0));
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: String(q.code), client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(req), grant_type: "authorization_code" })
    });
    if (!r.ok) return go("/?gmail=denied", ck("fr_s", "", 0));
    const t = await r.json();
    if (!t.refresh_token) return go("/?gmail=denied", ck("fr_s", "", 0));
    const u = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: "Bearer " + t.access_token } });
    const email = u.ok ? String((await u.json()).email || "") : "";
    const allowed = (process.env.ALLOWED_EMAIL || "").trim().toLowerCase();
    if (allowed && email.toLowerCase() !== allowed) return go("/?gmail=blocked", ck("fr_s", "", 0));
    return go("/?gmail=connected", [ck("fr_g", enc({ rt: t.refresh_token, email }), 15552000), ck("fr_s", "", 0)]);
  } catch (e) {
    return go("/?gmail=denied", ck("fr_s", "", 0));
  }
};
