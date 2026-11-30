import { recentLogs, logsKeyMatches } from "./src/logbuffer.js"; // must be first: captures all console output
import express from "express";
import { config, missingConfig } from "./src/config.js";
import * as db from "./src/db.js";
import { startBot } from "./src/bot.js";
import { closeStream } from "./src/x.js";
import { startFeeLoop, buybackWallet } from "./src/fees.js";
import { startAutoPosts } from "./src/posts.js";
import { xConnectRouter } from "./src/xconnect.js";
import { checkPinata } from "./src/pinata.js";
import { preloadImageModels } from "./src/image.js";

const webOnly = process.argv.includes("--web-only");
const app = express();
app.use(express.static("public", { extensions: ["html"] }));

const lamportsToSol = (l) => Number(l) / 1e9;

app.get("/api/info", async (_req, res) => {
  try {
    const s = await db.stats();
    res.json({
      handle: config.botHandle,
      mainTokenCa: config.mainTokenCa,
      totalLaunches: s.launches,
      feesClaimedSol: lamportsToSol(s.fees_lamports),
      buybackSol: lamportsToSol(s.buyback_lamports),
      buybackCount: s.buyback_count,
      burn: config.burnBuybacks,
      buybackWallet: (await db.kvGet("buyback_wallet_enc")) && config.walletEncryptionKey
        ? (await buybackWallet()).publicKey.toBase58()
        : null,
    });
  } catch (e) {
    res.status(500).json({ error: "db unavailable" });
  }
});

app.get("/api/launches", async (_req, res) => {
  try {
    const rows = await db.recentLaunches(30);
    res.json(
      rows.map((r) => ({
        ca: r.ca,
        name: r.name,
        ticker: r.ticker,
        imageUrl: r.image_url,
        tweetUrl: r.tweet_url,
        requester: r.requester_username,
        createdAt: r.created_at,
        feesSol: lamportsToSol(r.fees_claimed_lamports),
      })),
    );
  } catch {
    res.status(500).json([]);
  }
});

app.get("/api/buybacks", async (_req, res) => {
  try {
    const rows = await db.recentBuybacks(10);
    res.json(rows.map((r) => ({ sol: lamportsToSol(r.lamports), buySig: r.buy_sig, burnSig: r.burn_sig, createdAt: r.created_at })));
  } catch {
    res.status(500).json([]);
  }
});

app.use(xConnectRouter());

app.get("/healthz", (_req, res) => res.send("ok"));

// Self-hosted coin image + metadata (the on-chain metadata URI points here when PINATA_JWT isn't set).
const CA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
app.get("/img/:file", async (req, res) => {
  const ca = req.params.file.replace(/\.png$/, "");
  if (!CA_RE.test(ca)) return res.status(404).end();
  try {
    const a = await db.getAsset(ca);
    if (!a) return res.status(404).end();
    res.set({ "Cache-Control": "public, max-age=31536000, immutable", "Access-Control-Allow-Origin": "*" }).type("png").send(a.image);
  } catch {
    res.status(500).end();
  }
});
app.get("/meta/:file", async (req, res) => {
  const ca = req.params.file.replace(/\.json$/, "");
  if (!CA_RE.test(ca)) return res.status(404).end();
  try {
    const a = await db.getAsset(ca);
    if (!a) return res.status(404).end();
    res.set({ "Cache-Control": "public, max-age=31536000, immutable", "Access-Control-Allow-Origin": "*" }).json(a.metadata);
  } catch {
    res.status(500).end();
  }
});

// Recent console output (redacted). Needs header `x-logs-key` = output of `npm run logs-key`.
app.get("/api/logs", (req, res) => {
  if (!logsKeyMatches(req.get("x-logs-key"))) return res.status(404).send("not found");
  res.set("Cache-Control", "no-store").type("text/plain").send(recentLogs());
});

async function main() {
  if (!config.databaseUrl) throw new Error("DATABASE_URL not set — add a Postgres database in Replit");
  await db.migrate();
  app.listen(config.port, "0.0.0.0", () => console.log(`web on :${config.port}`));
  if (webOnly) return;

  // In the Replit editor (not the published app), only run the website by default. Two bots at once fight over
  // X's single-use refresh token (one of them gets logged out) and over the one realtime stream slot.
  const inReplitEditor = Boolean(process.env.REPL_ID) && !process.env.REPLIT_DEPLOYMENT;
  if (inReplitEditor && !/^(1|true|yes)$/i.test(process.env.BOT_IN_WORKSPACE || "")) {
    console.warn("editor run: website only, bot NOT started (the published app is the bot). Set BOT_IN_WORKSPACE=true to run it here, after stopping the published app.");
    return;
  }

  await Promise.all([checkPinata(), preloadImageModels()]);

  const missing = missingConfig();
  if (missing.length) {
    console.warn(`bot NOT started — missing secrets: ${missing.join(", ")}`);
    return;
  }
  await startBot();
  if (!config.dryRun) startFeeLoop();
  startAutoPosts();
}

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.once(sig, () => {
    console.log(`${sig}: shutting down`);
    closeStream();
    setTimeout(() => process.exit(0), 500);
  });
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
