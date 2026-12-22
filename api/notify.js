// Sends a push notification to your phone through ntfy.sh (free, no account needed).
//   POST /api/notify { title, message, urgent }   |   GET /api/notify -> { enabled }
// Setup: install the free "ntfy" app on your phone and subscribe to a long, secret topic name.
// In Vercel add NTFY_TOPIC with that same topic name. Anyone who knows the topic can read your alerts, so make it long and random.
module.exports = async (req, res) => {
  const topic = String(process.env.NTFY_TOPIC || "").trim();
  const from = req.headers.origin || req.headers.referer || "";
  if (from && !from.includes(req.headers.host)) return res.status(403).json({ error: "forbidden" });
  const ok = /^[A-Za-z0-9_-]{12,64}$/.test(topic);
  if (req.method === "GET") return res.status(200).json({ enabled: ok });
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!ok) return res.status(503).json({ error: "not configured" });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const message = String(body.message || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const title = String(body.title || "Friday").replace(/[^\x20-\x7e]/g, "").slice(0, 80) || "Friday";
  if (!message) return res.status(400).json({ error: "no message" });
  try {
    const r = await fetch("https://ntfy.sh/" + topic, {
      method: "POST",
      headers: { Title: title, Priority: body.urgent ? "5" : "3", Tags: body.urgent ? "rotating_light" : "bell" },
      body: message
    });
    return res.status(r.ok ? 200 : 502).json({ ok: r.ok });
  } catch (e) {
    return res.status(502).json({ error: "upstream" });
  }
};
