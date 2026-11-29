// Token image: use the photo attached to the tweet if there is one,
// otherwise render a clean white card with the ticker.
import sharp from "sharp";

const MAX_BYTES = 5 * 1024 * 1024;

export async function imageFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image download failed: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES * 3) throw new Error("image too large");
  // Normalise to a 512x512 PNG.
  return sharp(buf).resize(512, 512, { fit: "cover" }).png().toBuffer();
}

const esc = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function generatedImage(ticker, name) {
  const t = esc(`$${ticker}`);
  const n = esc(name);
  // ~0.72em per bold capital; keep the text inside a ~360px wide band of the circle.
  const size = Math.min(120, Math.floor(360 / ((ticker.length + 1) * 0.72)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
  <rect width="512" height="512" fill="#ffffff"/>
  <circle cx="256" cy="256" r="236" fill="none" stroke="#111" stroke-width="10"/>
  <text x="256" y="270" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="800" font-size="${size}" fill="#111">${t}</text>
  <text x="256" y="330" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#666">${n}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
