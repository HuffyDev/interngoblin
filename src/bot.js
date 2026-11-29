// Handles one mention: parse → checks → launch → reply with CA + image.
import { config } from "./config.js";
import * as db from "./db.js";
import { parseRequest } from "./parse.js";
import { launchToken } from "./launch.js";
import { initX, startIntake, reply } from "./x.js";

const DAY = 24 * 60 * 60 * 1000;

async function eligibility(user) {
  if (!user) return "couldn't look up your account";
  const ageDays = (Date.now() - Date.parse(user.created_at)) / DAY;
  if (ageDays < config.minAccountAgeDays) return "your account is too new for launches, sorry";
  if ((user.public_metrics?.followers_count ?? 0) < config.minFollowers)
    return `you need at least ${config.minFollowers} followers to launch`;

  const last = await db.lastLaunchBy(user.id);
  if (last && Date.now() - new Date(last.created_at).getTime() < config.perUserCooldownHours * 3600_000)
    return `one launch per ${config.perUserCooldownHours}h, come back later`;

  if ((await db.launchesLast24h()) >= config.maxLaunchesPerDay) return "the goblin is out of launches for today, try tomorrow";
  return null;
}

export async function handleMention({ id, text, author, photoUrl }) {
  const username = author?.username ?? "anon";
  const t0 = Date.now();
  console.log(`mention ${id} from @${username}: ${text}`);

  try {
    const parsed = await parseRequest(text, username);
    if (!parsed.is_launch_request) return;

    if (!parsed.allowed) return reply(id, `can't launch this one: ${parsed.reject_reason}`.slice(0, 270));

    const blocked = await eligibility(author);
    if (blocked) return reply(id, blocked);

    const result = await launchToken({
      name: parsed.name,
      ticker: parsed.ticker,
      description: parsed.description,
      imagePrompt: parsed.image_prompt,
      photoUrl,
      tweetId: id,
      tweetUrl: `https://x.com/${username}/status/${id}`,
      requester: { id: author.id, username },
    });

    await reply(
      id,
      `launched ${parsed.name} ($${parsed.ticker}) 🟢\n\nCA: ${result.ca}\n\nhttps://pump.fun/coin/${result.ca}`,
      result.image,
    );
    console.log(`done ${id} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.error(`failed on ${id}:`, err);
    const msg = err?.code === "TREASURY_LOW"
      ? "the goblin is out of launch funds right now, try again later"
      : "something broke on my end launching that, try again in a bit";
    await reply(id, msg).catch(() => {});
  }
}

export async function startBot() {
  const me = await initX();
  console.log(`bot running as @${me.username} (${me.id}) — dryRun=${config.dryRun}`);
  await startIntake(handleMention);
}
