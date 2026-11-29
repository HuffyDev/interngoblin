// Polls @mentions on X, launches tokens for valid requests, replies with the CA.
import { TwitterApi } from "twitter-api-v2";
import { config } from "./config.js";
import { store } from "./store.js";
import { parseRequest } from "./parse.js";
import { imageFromUrl, generatedImage } from "./image.js";
import { launchToken } from "./launch.js";

const DAY = 24 * 60 * 60 * 1000;

let x;
let me;

async function reply(tweetId, text) {
  if (config.dryRun) {
    console.log(`[dry-run] reply to ${tweetId}: ${text.replace(/\n/g, " | ")}`);
    return;
  }
  await x.v2.reply(text, tweetId);
}

function eligibility(user) {
  if (!user) return "couldn't look up your account";
  const ageDays = (Date.now() - Date.parse(user.created_at)) / DAY;
  if (ageDays < config.minAccountAgeDays) return "your account is too new for launches, sorry";
  if ((user.public_metrics?.followers_count ?? 0) < config.minFollowers)
    return `you need at least ${config.minFollowers} followers to launch`;

  const last = store.lastLaunchBy(user.id);
  if (last && Date.now() - Date.parse(last.createdAt) < config.perUserCooldownHours * 60 * 60 * 1000)
    return `one launch per ${config.perUserCooldownHours}h, come back later`;

  if (store.launchesSince(Date.now() - DAY).length >= config.maxLaunchesPerDay)
    return "the goblin is out of launches for today, try tomorrow";
  return null;
}

async function handleMention(tweet, includes) {
  const user = includes.users.find((u) => u.id === tweet.author_id);
  const username = user?.username ?? "anon";
  const tweetUrl = `https://x.com/${username}/status/${tweet.id}`;
  console.log(`mention ${tweet.id} from @${username}: ${tweet.text}`);

  const parsed = await parseRequest(tweet.text, username);
  if (!parsed.is_launch_request) return; // just chatter, ignore

  if (!parsed.allowed) {
    await reply(tweet.id, `can't launch this one: ${parsed.reject_reason}`.slice(0, 270));
    return;
  }

  const blocked = eligibility(user);
  if (blocked) {
    await reply(tweet.id, blocked);
    return;
  }

  // Image: first attached photo, else generated card.
  const mediaKeys = tweet.attachments?.media_keys ?? [];
  const photo = includes.media.find((m) => mediaKeys.includes(m.media_key) && m.type === "photo" && m.url);
  let image;
  try {
    image = photo ? await imageFromUrl(photo.url) : await generatedImage(parsed.ticker, parsed.name);
  } catch (err) {
    console.warn("image fallback:", err.message);
    image = await generatedImage(parsed.ticker, parsed.name);
  }

  const result = await launchToken({
    name: parsed.name,
    ticker: parsed.ticker,
    description: parsed.description,
    image,
    tweetUrl,
  });

  if (!result.dryRun) {
    store.addLaunch({
      ca: result.ca,
      name: parsed.name,
      ticker: parsed.ticker,
      description: parsed.description,
      imageUrl: result.imageUrl,
      signature: result.signature,
      tweetId: tweet.id,
      tweetUrl,
      requester: { id: user.id, username },
      createdAt: new Date().toISOString(),
    });
  }

  await reply(
    tweet.id,
    `launched ${parsed.name} ($${parsed.ticker}) 🟢\n\nCA: ${result.ca}\n\nhttps://pump.fun/coin/${result.ca}`,
  );
  console.log(`launched $${parsed.ticker} ${result.ca} for @${username}`);
}

async function poll() {
  const params = {
    max_results: 50,
    expansions: ["author_id", "attachments.media_keys"],
    "tweet.fields": ["created_at", "attachments", "conversation_id"],
    "user.fields": ["username", "created_at", "public_metrics"],
    "media.fields": ["url", "type"],
  };

  // First run: don't replay old mentions, just remember where we are.
  if (!store.sinceId) {
    const first = await x.v2.userMentionTimeline(me.id, { ...params, max_results: 5 });
    const newest = first.meta?.newest_id;
    store.setSinceId(newest ?? "0");
    console.log(`initialised since_id=${newest ?? "0"} (older mentions skipped)`);
    return;
  }

  const timeline = await x.v2.userMentionTimeline(me.id, {
    ...params,
    ...(store.sinceId !== "0" ? { since_id: store.sinceId } : {}),
  });
  const tweets = [...(timeline.tweets ?? [])].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const includes = { users: timeline.includes?.users ?? [], media: timeline.includes?.media ?? [] };

  for (const tweet of tweets) {
    if (tweet.author_id === me.id || store.isProcessed(tweet.id)) continue;
    store.markProcessed(tweet.id); // mark first so a crash never double-launches
    try {
      await handleMention(tweet, includes);
    } catch (err) {
      console.error(`failed on ${tweet.id}:`, err);
      await reply(tweet.id, "something broke on my end launching that, try again in a bit").catch(() => {});
    }
    store.setSinceId(tweet.id);
  }
}

export async function startBot() {
  x = new TwitterApi(config.x);
  me = (await x.v2.me()).data;
  console.log(`bot running as @${me.username} (${me.id}) — dryRun=${config.dryRun}`);

  const loop = async () => {
    try {
      await poll();
    } catch (err) {
      const wait = err?.rateLimit?.reset ? err.rateLimit.reset * 1000 - Date.now() : 0;
      console.error("poll error:", err?.data ?? err?.message ?? err);
      if (wait > 0) return setTimeout(loop, wait + 1000);
    }
    setTimeout(loop, config.pollIntervalSec * 1000);
  };
  loop();
}
