// Friday's realistic voice. Runs the free, open-source Kokoro text-to-speech model inside your browser (nothing is sent anywhere).
// The first time, it downloads the voice model (about 90 MB) and your browser keeps it for next time.
import { KokoroTTS } from "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js";

let tts = null, loading = null;
function load() {
  if (tts) return Promise.resolve(tts);
  if (!loading) {
    loading = KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
      dtype: "q8",
      device: "wasm",
      progress_callback: p => { if (p && p.status === "progress" && p.total) postMessage({ type: "progress", pct: Math.round((p.loaded / p.total) * 100) }); }
    }).then(m => { tts = m; postMessage({ type: "ready" }); return m; });
  }
  return loading;
}
onmessage = async e => {
  const d = e.data || {};
  try {
    if (d.type === "warm") { await load(); return; }
    if (d.type === "say") {
      const m = await load();
      const audio = await m.generate(String(d.text || "").slice(0, 400), { voice: d.voice || "af_heart" });
      const buf = await audio.toBlob().arrayBuffer();
      postMessage({ type: "audio", id: d.id, buf }, [buf]);
    }
  } catch (err) {
    postMessage({ type: "error", id: d.id, msg: String(err) });
  }
};
