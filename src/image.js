// Token image, in priority order:
//   1. photo attached to the tweet
//   2. AI-generated from Claude's image prompt (OpenAI Images API)
//   3. clean white ticker card (never fails)
// Always returns a 512x512 PNG buffer.
import sharp from "sharp";
import { config } from "./config.js";

const normalise = (buf) => sharp(buf).resize(512, 512, { fit: "cover" }).png().toBuffer();

export async function imageFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image download failed: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("image too large");
  return normalise(buf);
}

const STYLE =
  "Memecoin token logo. Single bold centered subject, simple clean background, thick outlines, " +
  "high contrast, playful cartoon style, reads clearly when small as a circular icon. No text, no letters, no watermark.";

export async function generateImage(prompt) {
  if (!config.openaiApiKey) throw new Error("OPENAI_API_KEY not set");
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.openaiApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.openaiImageModel,
      prompt: `${prompt}\n\n${STYLE}`,
      size: "1024x1024",
      quality: "medium",
      n: 1,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI image ${res.status}: ${json?.error?.message ?? "unknown error"}`);
  const item = json.data?.[0];
  if (item?.b64_json) return normalise(Buffer.from(item.b64_json, "base64"));
  if (item?.url) return imageFromUrl(item.url);
  throw new Error("OpenAI returned no image");
}

const esc = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function fallbackCard(ticker, name) {
  // ~0.72em per bold capital; keep the text inside a ~360px wide band of the circle.
  const size = Math.min(120, Math.floor(360 / ((ticker.length + 1) * 0.72)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
  <rect width="512" height="512" fill="#ffffff"/>
  <circle cx="256" cy="256" r="236" fill="none" stroke="#111" stroke-width="10"/>
  <text x="256" y="270" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="800" font-size="${size}" fill="#111">${esc(`$${ticker}`)}</text>
  <text x="256" y="330" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#666">${esc(name)}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Picks the best available image; logs and falls through on any failure. */
export async function tokenImage({ photoUrl, imagePrompt, ticker, name }) {
  if (photoUrl) {
    try {
      return { image: await imageFromUrl(photoUrl), source: "tweet" };
    } catch (e) {
      console.warn("tweet photo failed:", e.message);
    }
  }
  if (imagePrompt && config.openaiApiKey) {
    try {
      return { image: await generateImage(imagePrompt), source: "ai" };
    } catch (e) {
      console.warn("AI image failed:", e.message);
    }
  }
  return { image: await fallbackCard(ticker, name), source: "card" };
}
