// Postgres storage. Creator wallet keys live here (encrypted), so this must be a durable database.
import pg from "pg";
import { config } from "./config.js";

const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: /localhost|127\.0\.0\.1/.test(config.databaseUrl || "") ? false : { rejectUnauthorized: false },
});

export const q = (text, params) => pool.query(text, params);

export async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS kv (
      key text PRIMARY KEY,
      value text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS processed_tweets (
      tweet_id text PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS launches (
      id serial PRIMARY KEY,
      status text NOT NULL,                 -- pending | funded | launched | failed
      ca text UNIQUE NOT NULL,
      name text NOT NULL,
      ticker text NOT NULL,
      description text,
      image_url text,
      metadata_uri text,
      create_sig text,
      fund_sig text,
      error text,
      tweet_id text,
      tweet_url text,
      requester_id text,
      requester_username text,
      creator_pubkey text NOT NULL,
      creator_secret_enc text NOT NULL,
      fees_claimed_lamports bigint NOT NULL DEFAULT 0,
      last_claim_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS launches_requester_idx ON launches (requester_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS fee_claims (
      id serial PRIMARY KEY,
      launch_id int REFERENCES launches(id),
      lamports bigint NOT NULL,
      claim_sig text,
      sweep_sig text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS token_assets (
      ca text PRIMARY KEY,
      image bytea NOT NULL,
      metadata jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS buybacks (
      id serial PRIMARY KEY,
      lamports bigint NOT NULL,
      buy_sig text,
      tokens_raw text,
      burn_sig text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

// ---- self-hosted coin image + metadata ----
export async function saveAsset(ca, image, metadata) {
  await q(
    "INSERT INTO token_assets(ca,image,metadata) VALUES($1,$2,$3) ON CONFLICT(ca) DO UPDATE SET image=EXCLUDED.image, metadata=EXCLUDED.metadata",
    [ca, image, JSON.stringify(metadata)],
  );
}
export async function getAsset(ca) {
  const { rows } = await q("SELECT image, metadata FROM token_assets WHERE ca=$1", [ca]);
  return rows[0] ?? null;
}

// ---- kv ----
export async function kvGet(key) {
  const { rows } = await q("SELECT value FROM kv WHERE key=$1", [key]);
  return rows[0]?.value ?? null;
}
export async function kvSet(key, value) {
  await q("INSERT INTO kv(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [key, String(value)]);
}

// ---- tweets ----
/** Returns true if this call claimed the tweet (first time seen). Atomic, so stream + poll never double-process. */
export async function claimTweet(tweetId) {
  const { rowCount } = await q("INSERT INTO processed_tweets(tweet_id) VALUES($1) ON CONFLICT DO NOTHING", [tweetId]);
  return rowCount === 1;
}

// ---- launches ----
export async function insertLaunch(l) {
  const { rows } = await q(
    `INSERT INTO launches(status,ca,name,ticker,description,tweet_id,tweet_url,requester_id,requester_username,creator_pubkey,creator_secret_enc)
     VALUES('pending',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [l.ca, l.name, l.ticker, l.description, l.tweetId, l.tweetUrl, l.requesterId, l.requesterUsername, l.creatorPubkey, l.creatorSecretEnc],
  );
  return rows[0].id;
}
export async function updateLaunch(id, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k}=$${i + 2}`).join(",");
  await q(`UPDATE launches SET ${sets} WHERE id=$1`, [id, ...keys.map((k) => fields[k])]);
}
export async function lastLaunchBy(requesterId) {
  const { rows } = await q(
    "SELECT created_at FROM launches WHERE requester_id=$1 AND status='launched' ORDER BY created_at DESC LIMIT 1",
    [requesterId],
  );
  return rows[0] ?? null;
}
export async function launchesLast24h() {
  const { rows } = await q("SELECT count(*)::int n FROM launches WHERE status IN ('launched','funded','pending') AND created_at > now() - interval '24 hours'");
  return rows[0].n;
}
export async function recentLaunches(limit = 30) {
  const { rows } = await q(
    `SELECT ca,name,ticker,image_url,tweet_url,requester_username,created_at,fees_claimed_lamports
     FROM launches WHERE status='launched' ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return rows;
}
/** Every wallet that might hold SOL or claimable fees. */
export async function sweepableLaunches() {
  const { rows } = await q("SELECT * FROM launches WHERE status IN ('launched','funded','failed') ORDER BY id");
  return rows;
}

// ---- fees / buybacks ----
/** Records a fee claim. sweep_sig holds the tx that forwarded the fees to the buyback wallet (null = not forwarded yet). */
export async function recordClaim(launchId, lamports, claimSig, sweepSig = null) {
  const { rows } = await q(
    "INSERT INTO fee_claims(launch_id,lamports,claim_sig,sweep_sig) VALUES($1,$2,$3,$4) RETURNING id",
    [launchId, lamports, claimSig, sweepSig],
  );
  await q("UPDATE launches SET fees_claimed_lamports=fees_claimed_lamports+$2, last_claim_at=now() WHERE id=$1", [launchId, lamports]);
  return rows[0].id;
}
/** Claimed fees still sitting in this launch's creator wallet (forward to the buyback wallet failed or hasn't run). */
export async function unforwardedClaims(launchId) {
  const { rows } = await q("SELECT id, lamports::text FROM fee_claims WHERE launch_id=$1 AND sweep_sig IS NULL ORDER BY id", [launchId]);
  return rows.map((r) => ({ id: r.id, lamports: BigInt(r.lamports) }));
}
export async function markForwarded(claimId, sig) {
  await q("UPDATE fee_claims SET sweep_sig=$2 WHERE id=$1", [claimId, sig]);
}
export async function recordBuyback(b) {
  await q("INSERT INTO buybacks(lamports,buy_sig,tokens_raw,burn_sig) VALUES($1,$2,$3,$4)", [b.lamports, b.buySig, b.tokensRaw, b.burnSig]);
}
export async function stats() {
  const { rows } = await q(`
    SELECT
      (SELECT count(*)::int FROM launches WHERE status='launched') AS launches,
      (SELECT coalesce(sum(lamports),0)::text FROM fee_claims) AS fees_lamports,
      (SELECT coalesce(sum(lamports),0)::text FROM buybacks) AS buyback_lamports,
      (SELECT count(*)::int FROM buybacks) AS buyback_count
  `);
  return rows[0];
}
export async function recentBuybacks(limit = 10) {
  const { rows } = await q("SELECT lamports::text,buy_sig,burn_sig,created_at FROM buybacks ORDER BY id DESC LIMIT $1", [limit]);
  return rows;
}
