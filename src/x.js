// X (Twitter) clients + realtime mention intake.
//
// Realtime: filtered stream (rule "@handle -from:handle") pushes mentions the instant they're posted.
// Safety net: mentions timeline poll every POLL_INTERVAL_SECONDS catches anything the stream missed
// (reconnects, outages). If the stream isn't available on your X API plan, polling alone still works.
// Each tweet is claimed atomically in Postgres, so stream + poll never handle the same tweet twice.
import { TwitterApi, ETwitterStreamEvent } from "twitter-api-v2";
import { config } from "./config.js";
import * as db from "./db.js";

const FIELDS = {
  expansions: ["author_id", "attachments.media_keys", "referenced_tweets.id", "referenced_tweets.id.attachments.media_keys"],
  "tweet.fields": ["created_at", "attachments", "conversation_id", "referenced_tweets"],
  "user.fields": ["username", "created_at", "public_metrics"],
  "media.fields": ["url", "type"],
};

export let me;

// ---- auth: OAuth 1.0a (static tokens) or OAuth 2.0 (refresh token, auto-rotated and stored in Postgres) ----
const useOAuth1 = () => Boolean(config.x.accessToken && config.x.accessSecret);
let oauth1Client;
let oauth2 = { client: null, expiresAt: 0, refreshing: null };

async function refreshOAuth2() {
  // X rotates refresh tokens on every use: the newest one lives in the DB, the env var only seeds the first run.
  const stored = await db.kvGet("x_oauth2_refresh_token");
  const refreshToken = stored || config.xOAuth2.refreshToken;
  if (!refreshToken) throw new Error("no X OAuth 2.0 refresh token (set X_OAUTH2_REFRESH_TOKEN)");
  const app = new TwitterApi({ clientId: config.xOAuth2.clientId, clientSecret: config.xOAuth2.clientSecret });
  const res = await app.refreshOAuth2Token(refreshToken);
  if (res.refreshToken) await db.kvSet("x_oauth2_refresh_token", res.refreshToken);
  oauth2.client = res.client;
  oauth2.expiresAt = Date.now() + (res.expiresIn ?? 7200) * 1000;
  console.log(`X OAuth 2.0 token refreshed (valid ${Math.round((res.expiresIn ?? 7200) / 60)} min)`);
}

/** Use a fresh OAuth 2.0 login (from the reconnect page): store its refresh token and switch to it right away. */
export async function setOAuth2Session({ client, refreshToken, expiresIn }) {
  if (!refreshToken) throw new Error("X login returned no refresh token (offline.access scope missing?)");
  await db.kvSet("x_oauth2_refresh_token", refreshToken);
  oauth2.client = client;
  oauth2.expiresAt = Date.now() + (expiresIn ?? 7200) * 1000;
}

/** The bot's user-context client. Refreshes the OAuth 2.0 access token ~5 min before it expires. */
export async function userClient() {
  if (useOAuth1()) return (oauth1Client ??= new TwitterApi(config.x));
  if (!oauth2.client || Date.now() > oauth2.expiresAt - 5 * 60_000) {
    oauth2.refreshing ??= refreshOAuth2().finally(() => (oauth2.refreshing = null));
    await oauth2.refreshing;
  }
  return oauth2.client;
}

export async function initX() {
  console.log(`X auth: ${useOAuth1() ? "OAuth 1.0a" : "OAuth 2.0 (refresh token)"}`);
  me = (await (await userClient()).v2.me()).data;
  return me;
}

/** Reply, optionally with an image attached. Falls back to text-only if media upload fails. */
export async function reply(tweetId, text, imagePng) {
  if (config.dryRun) {
    console.log(`[dry-run] reply to ${tweetId}: ${text.replace(/\n/g, " | ")}${imagePng ? " [+image]" : ""}`);
    return;
  }
  const client = await userClient();
  let mediaIds;
  if (imagePng) {
    try {
      mediaIds = [await client.v2.uploadMedia(imagePng, { media_type: "image/png" })];
    } catch (e) {
      console.warn("media upload failed, replying without image:", e?.data ?? e.message);
    }
  }
  await client.v2.tweet({ text, reply: { in_reply_to_tweet_id: tweetId }, ...(mediaIds ? { media: { media_ids: mediaIds } } : {}) });
}

/** A normal (non-reply) tweet from the bot account. */
export async function post(text) {
  if (config.dryRun) {
    console.log(`[dry-run] would post: ${text.replace(/\n/g, " | ")}`);
    return;
  }
  const res = await (await userClient()).v2.tweet({ text });
  console.log(`posted ${res.data?.id}: ${text.replace(/\n/g, " | ")}`);
}

// ---- intake ----

function normalise(tweet, includes = {}) {
  const users = includes.users ?? [];
  const media = includes.media ?? [];
  const author = users.find((u) => u.id === tweet.author_id);
  const photoFor = (t) => {
    const keys = t?.attachments?.media_keys ?? [];
    return media.find((m) => keys.includes(m.media_key) && m.type === "photo" && m.url)?.url ?? null;
  };
  // Photo on the mention itself, else on the tweet it replies to / quotes ("@interngoblin launch this" under an image).
  let photoUrl = photoFor(tweet);
  if (!photoUrl) {
    for (const ref of tweet.referenced_tweets ?? []) {
      const parent = (includes.tweets ?? []).find((t) => t.id === ref.id);
      photoUrl = photoFor(parent);
      if (photoUrl) break;
    }
  }
  return { id: tweet.id, text: tweet.text, author, photoUrl };
}

function makeQueue(handler) {
  let chain = Promise.resolve();
  return async (item) => {
    if (item.author?.id === me.id) return;
    if (!(await db.claimTweet(item.id))) return; // already handled (by stream or poll)
    chain = chain.then(() => handler(item)).catch((e) => console.error("handler error:", e));
  };
}

let activeStream = null;
/** Close the realtime stream (on shutdown), so X frees the connection for the next instance. */
export function closeStream() {
  try {
    activeStream?.close();
  } catch {}
  activeStream = null;
}

async function startStream(enqueue) {
  const app = new TwitterApi(config.xBearerToken);
  const rule = `@${me.username} -from:${me.username} -is:retweet`;

  const existing = await app.v2.streamRules();
  const ours = (existing.data ?? []).filter((r) => r.tag === "interngoblin");
  if (!ours.some((r) => r.value === rule)) {
    if (ours.length) await app.v2.updateStreamRules({ delete: { ids: ours.map((r) => r.id) } });
    await app.v2.updateStreamRules({ add: [{ value: rule, tag: "interngoblin" }] });
  }

  const stream = await app.v2.searchStream({ ...FIELDS, autoConnect: true });
  activeStream = stream;
  stream.autoReconnect = true;
  stream.autoReconnectRetries = Infinity;
  stream.on(ETwitterStreamEvent.Data, (ev) => {
    if (ev.data) enqueue(normalise(ev.data, ev.includes)).catch((e) => console.error("enqueue:", e));
  });
  stream.on(ETwitterStreamEvent.ConnectionError, (e) => console.warn("stream connection error:", e?.message ?? e));
  stream.on(ETwitterStreamEvent.Reconnected, () => console.log("stream reconnected"));
  console.log(`realtime stream on: "${rule}"`);
}

async function pollOnce(enqueue) {
  const sinceId = await db.kvGet("since_id");
  if (!sinceId) {
    // First run: don't replay old mentions.
    const first = await (await userClient()).v2.userMentionTimeline(me.id, { max_results: 5 });
    await db.kvSet("since_id", first.meta?.newest_id ?? "0");
    return;
  }
  const tl = await (await userClient()).v2.userMentionTimeline(me.id, {
    ...FIELDS,
    max_results: 50,
    ...(sinceId !== "0" ? { since_id: sinceId } : {}),
  });
  const tweets = [...(tl.tweets ?? [])].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const t of tweets) await enqueue(normalise(t, tl.includes ?? {}));
  if (tl.meta?.newest_id) await db.kvSet("since_id", tl.meta.newest_id);
}

export async function startIntake(handler) {
  const enqueue = makeQueue(handler);
  let streaming = false;

  // Keep trying to open the realtime stream (X can be "provisioning" a new plan for a while).
  // Until it connects, polling alone handles mentions.
  const tryStream = async () => {
    try {
      await startStream(enqueue);
      streaming = true;
    } catch (e) {
      console.warn("realtime stream unavailable, polling only for now (retrying in 5 min):", e?.data?.detail ?? e?.data ?? e.message);
      setTimeout(tryStream, 5 * 60_000);
    }
  };
  if (config.useStream && config.xBearerToken) await tryStream();

  const loop = async () => {
    // With the stream live, polling is only a safety net, so it runs less often (saves API reads).
    let wait = (streaming ? Math.max(60, config.pollIntervalSec) : config.pollIntervalSec) * 1000;
    try {
      await pollOnce(enqueue);
    } catch (e) {
      console.error("poll error:", e?.data ?? e.message);
      if (e?.rateLimit?.reset) wait = Math.max(wait, e.rateLimit.reset * 1000 - Date.now() + 1000);
    }
    setTimeout(loop, wait);
  };
  loop();
}
