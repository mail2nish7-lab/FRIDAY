# Friday
Deploy this folder as its own Vercel project (or a subfolder of an existing one).

To turn on the AI answers and camera/screen vision, add these in Vercel > Settings > Environment Variables, then redeploy:
- AI_BASE_URL  https://api.groq.com/openai/v1
- AI_API_KEY   (your key from console.groq.com)
- AI_MODEL     qwen/qwen3.8-27b   (reads text and images)

Optional: AI_VISION_MODEL, a separate image-capable model used only for camera and screen questions.
Any OpenAI-compatible provider also works. Without the settings Friday still does timers, email drafts, searches, opening sites, and quick math.
