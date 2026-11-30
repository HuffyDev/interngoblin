// "Reconnect X" flow: lets the owner re-authorize the bot's X account (OAuth 2.0 + PKCE) from the website,
// e.g. to add the media.write scope so replies can include the coin image. The new refresh token is saved
// straight into Postgres; nobody has to copy tokens around.
//
//   GET  /x/connect   -> small page asking for the logs key (output of `npm run logs-key`)
//   POST /x/connect   -> checks the key, redirects to X's consent screen
//   GET  /x/callback  -> X sends the user back here; we swap the code for tokens and store them
//
// The X app must list <publicUrl>/x/callback as a Callback URI (developer portal > app > User authentication settings).
import express from "express";
import { TwitterApi } from "twitter-api-v2";
import { config } from "./config.js";
import { logsKeyMatches } from "./logbuffer.js";
import { setOAuth2Session } from "./x.js";

export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"];
const pending = new Map(); // state -> { codeVerifier, at }
const TTL = 10 * 60_000;

const callbackUrl = () => `${config.publicUrl}/x/callback`;
const appClient = () => new TwitterApi({ clientId: config.xOAuth2.clientId, clientSecret: config.xOAuth2.clientSecret });

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
body{font-family:system-ui,sans-serif;background:#fff;color:#000;max-width:520px;margin:64px auto;padding:0 16px;line-height:1.5}
h1{font-size:28px;letter-spacing:-.02em}input,button{font:inherit;padding:12px 14px;border:2px solid #000;border-radius:999px;width:100%;box-sizing:border-box;margin-top:10px}
button{background:#000;color:#fff;font-weight:700;cursor:pointer}code{background:#f3f3f0;padding:2px 6px;border-radius:6px;word-break:break-all}.muted{color:#5e5e5e}
</style></head><body>${body}</body></html>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function xConnectRouter() {
  const r = express.Router();

  r.get("/x/connect", (_req, res) => {
    res.type("html").send(page("Reconnect X", `<h1>Reconnect @${esc(config.botHandle)}</h1>
      <p class="muted">Sign in to X as <b>@${esc(config.botHandle)}</b> on the next screen and approve. This lets the bot attach images to its replies.</p>
      <form method="post" action="/x/connect"><input name="key" type="password" placeholder="logs key (npm run logs-key)" autocomplete="off" required>
      <button type="submit">continue to X</button></form>
      <p class="muted">Callback URI your X app needs: <code>${esc(callbackUrl())}</code></p>`));
  });

  r.post("/x/connect", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
    if (!logsKeyMatches(req.body?.key)) return res.status(403).type("html").send(page("Reconnect X", "<h1>Wrong key</h1><p><a href=\"/x/connect\">Try again</a></p>"));
    if (!config.xOAuth2.clientId || !config.xOAuth2.clientSecret) return res.status(500).send("X_CLIENT_ID / X_CLIENT_SECRET not set");
    const now = Date.now();
    for (const [k, v] of pending) if (now - v.at > TTL) pending.delete(k);
    const { url, state, codeVerifier } = appClient().generateOAuth2AuthLink(callbackUrl(), { scope: X_SCOPES });
    pending.set(state, { codeVerifier, at: now });
    res.redirect(url);
  });

  r.get("/x/callback", async (req, res) => {
    const { state, code, error } = req.query;
    const entry = typeof state === "string" ? pending.get(state) : null;
    if (entry) pending.delete(state);
    if (error) return res.status(400).type("html").send(page("Reconnect X", `<h1>X said no</h1><p>${esc(error)}</p><p><a href="/x/connect">Try again</a></p>`));
    if (!entry || Date.now() - entry.at > TTL || typeof code !== "string") {
      return res.status(400).type("html").send(page("Reconnect X", '<h1>Link expired</h1><p><a href="/x/connect">Start again</a></p>'));
    }
    try {
      const login = await appClient().loginWithOAuth2({ code, codeVerifier: entry.codeVerifier, redirectUri: callbackUrl() });
      const who = (await login.client.v2.me()).data;
      if (who.username.toLowerCase() !== config.botHandle.toLowerCase()) {
        return res.status(400).type("html").send(page("Reconnect X",
          `<h1>Wrong account</h1><p>You signed in as @${esc(who.username)}. Log out of X, sign in as @${esc(config.botHandle)}, then <a href="/x/connect">start again</a>.</p>`));
      }
      await setOAuth2Session(login);
      console.log(`X reconnected as @${who.username} with scopes: ${login.scope?.join(" ") ?? X_SCOPES.join(" ")}`);
      res.type("html").send(page("Reconnect X", `<h1>Connected ✅</h1><p>@${esc(who.username)} is reconnected. Replies can include images now.</p>`));
    } catch (e) {
      console.error("X reconnect failed:", e?.data ?? e.message);
      res.status(500).type("html").send(page("Reconnect X", '<h1>Something failed</h1><p>Check the logs, then <a href="/x/connect">try again</a>.</p>'));
    }
  });

  return r;
}
