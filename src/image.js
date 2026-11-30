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
  "Square 1:1 memecoin token artwork that fills the ENTIRE canvas edge to edge (full-bleed). " +
  "Single bold subject, colorful background reaching all four edges, thick outlines, high contrast, playful cartoon style. " +
  "NOT a circle, NOT a badge, NOT a sticker, NOT a profile-picture frame: no circular border, no ring, no frame, no vignette. No text, no letters, no watermark.";

// ---- OpenAI image model selection ----
// Model names change over time, so unless OPENAI_IMAGE_MODEL is set we ask the API which image
// models this key can use and try them newest-first, remembering the first one that works.
let modelCandidates = null;
let workingModel = null;

const versionOf = (id) => {
  const m = id.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
};

async function imageModels() {
  if (config.openaiImageModel) return [config.openaiImageModel];
  if (modelCandidates) return modelCandidates;
  const res = await fetch("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${config.openaiApiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI models ${res.status}: ${json?.error?.message ?? "unknown error"}`);
  const ids = (json.data ?? []).map((m) => m.id);
  const gpt = ids
    .filter((id) => /^gpt-image/.test(id) && !/-\d{4}-\d{2}-\d{2}$/.test(id)) // skip dated snapshots
    .sort((a, b) => versionOf(b.replace("gpt-image", "")) - versionOf(a.replace("gpt-image", "")) || a.length - b.length);
  // Prefer full models over "-mini" at the same version, then fall back to DALL·E.
  gpt.sort((a, b) => (a.includes("mini") ? 1 : 0) - (b.includes("mini") ? 1 : 0));
  const dalle = ids.filter((id) => /^dall-e-\d/.test(id)).sort((a, b) => versionOf(b) - versionOf(a));
  modelCandidates = [...gpt, ...dalle];
  console.log(`OpenAI image models available: ${modelCandidates.join(", ") || "none"}`);
  if (!modelCandidates.length) throw new Error("this OpenAI key has no image models");
  return modelCandidates;
}

/** Look up the image model at startup so the first launch doesn't wait for it. */
export async function preloadImageModels() {
  if (!config.openaiApiKey) return;
  try {
    await imageModels();
  } catch (e) {
    console.warn("image model preload failed (will retry on first launch):", e.message);
  }
}

function requestBody(model, prompt) {
  const body = { model, prompt: `${prompt}\n\n${STYLE}`, size: "1024x1024", n: 1 };
  if (model.startsWith("dall-e")) {
    body.response_format = "b64_json";
    if (model === "dall-e-3") body.quality = "standard";
  } else {
    body.quality = "medium";
  }
  return body;
}

async function generateWith(model, prompt) {
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.openaiApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(requestBody(model, prompt)),
    signal: AbortSignal.timeout(120_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`OpenAI image (${model}) ${res.status}: ${json?.error?.message ?? "unknown error"}`);
    // Wrong/unavailable model or a parameter that model doesn't accept -> try the next model.
    err.tryNext = res.status === 400 || res.status === 403 || res.status === 404;
    throw err;
  }
  const item = json.data?.[0];
  if (item?.b64_json) return normalise(Buffer.from(item.b64_json, "base64"));
  if (item?.url) return imageFromUrl(item.url);
  throw new Error("OpenAI returned no image");
}

export async function generateImage(prompt) {
  if (!config.openaiApiKey) throw new Error("OPENAI_API_KEY not set");
  const models = workingModel ? [workingModel] : await imageModels();
  let lastErr;
  for (const model of models) {
    try {
      const img = await generateWith(model, prompt);
      if (workingModel !== model) console.log(`using OpenAI image model: ${model}`);
      workingModel = model;
      return img;
    } catch (e) {
      lastErr = e;
      console.warn(e.message);
      // A content-policy rejection will fail on every model, so stop there.
      if (!e.tryNext || /safety|policy|moderation/i.test(e.message)) break;
    }
  }
  workingModel = null; // re-check models next time
  throw lastErr;
}

const esc = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function fallbackCard(ticker, name) {
  // ~0.72em per bold capital; keep the text inside a ~360px wide band of the circle.
  const size = Math.min(120, Math.floor(360 / ((ticker.length + 1) * 0.72)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
  <rect width="512" height="512" fill="#ffffff"/>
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
