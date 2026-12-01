// Vercel serverless function: POST /api/chat  { messages: [{role, content}], image?: dataURL } -> { reply }
// Works with any OpenAI-compatible provider. Set these environment variables in Vercel:
//   AI_BASE_URL  e.g. https://api.groq.com/openai/v1
//   AI_API_KEY   your provider key (never put it in index.html)
//   AI_MODEL     a model name from your provider (use one that can read images for camera/screen questions)
// Optional: AI_VISION_MODEL, a separate image-capable model used only for camera and screen questions.
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const base = process.env.AI_BASE_URL, key = process.env.AI_API_KEY, model = process.env.AI_MODEL;
  if (!base || !key || !model) return res.status(503).json({ error: "not configured" });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const msgs = (Array.isArray(body && body.messages) ? body.messages : [])
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-10).map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (!msgs.length) return res.status(400).json({ error: "no messages" });
  const image = body && typeof body.image === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(body.image) && body.image.length < 3500000 ? body.image : null;
  if (image) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === "user") last.content = [{ type: "text", text: last.content }, { type: "image_url", image_url: { url: image } }];
  }
  const system = "You are Friday, a calm, concise voice assistant. Reply in one to three short sentences of plain text with no markdown or lists, so it reads well aloud. If an image is attached, it is a snapshot from the person’s camera or screen, so answer from what you see. Never mention which AI model or company powers you.";
  const payload = {
    model: image ? (process.env.AI_VISION_MODEL || model) : model,
    messages: [{ role: "system", content: system }, ...msgs],
    max_tokens: 1000,
    temperature: 0.6
  };
  // Some providers (Groq reasoning models) can hide their thinking so only the answer comes back.
  const extras = /groq\.com/.test(base) ? { reasoning_format: "hidden" } : {};
  const url = base.replace(/\/$/, "") + "/chat/completions";
  const call = b => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(b) });
  try {
    let r = await call({ ...payload, ...extras });
    if (!r.ok && r.status === 400 && Object.keys(extras).length) r = await call(payload);
    if (!r.ok) return res.status(502).json({ error: "upstream" });
    const j = await r.json();
    const reply = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return res.status(200).json({ reply: (reply || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim() });
  } catch (e) {
    return res.status(502).json({ error: "upstream" });
  }
};
