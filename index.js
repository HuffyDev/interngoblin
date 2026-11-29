import express from "express";
import { config, missingBotConfig } from "./src/config.js";
import { store } from "./src/store.js";
import { startBot } from "./src/bot.js";

const app = express();
app.use(express.static("public", { extensions: ["html"] }));

app.get("/api/info", (_req, res) => {
  res.json({
    handle: config.botHandle,
    mainTokenCa: config.mainTokenCa,
    totalLaunches: store.totalLaunches,
  });
});

app.get("/api/launches", (_req, res) => {
  res.json(
    store.recentLaunches(30).map(({ ca, name, ticker, imageUrl, tweetUrl, requester, createdAt }) => ({
      ca, name, ticker, imageUrl, tweetUrl, requester: requester?.username, createdAt,
    })),
  );
});

app.get("/healthz", (_req, res) => res.send("ok"));

app.listen(config.port, "0.0.0.0", () => console.log(`web on :${config.port}`));

if (!process.argv.includes("--web-only")) {
  const missing = missingBotConfig();
  if (missing.length) {
    console.warn(`bot NOT started — missing secrets: ${missing.join(", ")}`);
  } else {
    startBot().catch((err) => console.error("bot failed to start:", err));
  }
}
