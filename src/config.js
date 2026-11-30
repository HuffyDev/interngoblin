// All configuration comes from environment variables (Replit "Secrets").

const num = (v, d) => (v === undefined || v === "" ? d : Number(v));
const bool = (v, d) => (v === undefined || v === "" ? d : /^(1|true|yes)$/i.test(v));

export const config = {
  // ---- Web ----
  port: num(process.env.PORT, 3000),
  siteUrl: process.env.SITE_URL || "",
  // Where coin images + metadata are served from when they're self-hosted (no PINATA_JWT).
  publicUrl: (process.env.SITE_URL || "https://interngoblin.replit.app").replace(/\/+$/, ""),
  // Pinata (IPFS) for coin images + metadata. JWT preferred; a legacy API key + secret also works.
  pinata: (() => {
    const vals = [process.env.PINATA_JWT, process.env.PINATA_API].map((v) => (v || "").trim());
    const jwt = vals.find((v) => v.split(".").length === 3) || "";
    const key = (process.env.PINATA_API_KEY || vals.find((v) => v && v.split(".").length !== 3) || "").trim();
    const secret = (process.env.PINATA_API_SECRET || process.env.PINATA_SECRET || process.env.PINATA_SECRET_API_KEY || "").trim();
    return { jwt, key, secret };
  })(),

  // ---- Branding / main token ----
  botHandle: (process.env.BOT_HANDLE || "interngoblin").replace(/^@/, ""),
  mainTokenCa: process.env.MAIN_TOKEN_CA || "49SAfbM8F39j5M8fSuGSbLUp2xeNhyJWY6PHGBJnCGob", // main token (a MAIN_TOKEN_CA secret overrides this)

  // ---- Database (Replit Postgres sets DATABASE_URL automatically) ----
  databaseUrl: process.env.DATABASE_URL,

  // ---- X (Twitter) ----
  x: {
    appKey: process.env.X_API_KEY,
    appSecret: process.env.X_API_SECRET,
    accessToken: process.env.X_ACCESS_TOKEN,
    accessSecret: process.env.X_ACCESS_SECRET,
  },
  // Alternative to the access token pair: OAuth 2.0 user token (refresh token is rotated + stored in the DB)
  xOAuth2: {
    clientId: process.env.X_CLIENT_ID,
    clientSecret: process.env.X_CLIENT_SECRET,
    refreshToken: process.env.X_OAUTH2_REFRESH_TOKEN,
  },
  xBearerToken: process.env.X_BEARER_TOKEN, // app-only token, needed for the realtime filtered stream
  useStream: bool(process.env.USE_STREAM, true),
  pollIntervalSec: num(process.env.POLL_INTERVAL_SECONDS, 15), // fallback / safety-net poll

  // ---- AI ----
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  claudeModel: process.env.CLAUDE_MODEL || "claude-opus-5-5",
  openaiApiKey: process.env.OPENAI_API_KEY,
  openaiImageModel: process.env.OPENAI_IMAGE_MODEL || "", // empty = auto-pick the best image model the key can use

  // ---- Solana ----
  rpcUrl: process.env.SOLANA_RPC_URL || process.env.HELIUS_RPC_URL || "https://api.mainnet-beta.solana.com",
  treasuryPrivateKey: process.env.TREASURY_PRIVATE_KEY, // base58 secret key (Phantom export format)
  walletEncryptionKey: process.env.WALLET_ENCRYPTION_KEY, // 64 hex chars, encrypts per-coin creator keys
  priorityFeeSol: num(process.env.PRIORITY_FEE_SOL, 0.0005),

  // ---- Launching ----
  dryRun: bool(process.env.DRY_RUN, true), // default ON: parse, generate image, log — no chain txs, no replies
  // No dev buy, ever: the treasury only pays launch costs, never buys tokens.
  launchFundSol: num(process.env.LAUNCH_FUND_SOL, 0.03), // sent to each new creator wallet to pay launch costs. leftovers are swept back
  creatorReserveSol: num(process.env.CREATOR_RESERVE_SOL, 0.002), // left in each creator wallet to pay for fee-claim txs

  // ---- Fees → buybacks ----
  feeSweepIntervalMin: num(process.env.FEE_SWEEP_INTERVAL_MINUTES, 60),
  minClaimSol: num(process.env.MIN_CLAIM_SOL, 0.005),
  minBuybackSol: num(process.env.MIN_BUYBACK_SOL, 0.05),
  maxBuybackSolPerRun: num(process.env.MAX_BUYBACK_SOL_PER_RUN, 2), // spreads big buybacks out to limit price impact
  burnBuybacks: bool(process.env.BURN_BUYBACKS, false),

  // ---- Automated update tweets (start once MAIN_TOKEN_CA is set) ----
  autoPost: bool(process.env.AUTO_POST, true),
  postEveryHours: Math.max(1, num(process.env.POST_EVERY_HOURS, 4)),

  // ---- Abuse limits ----
  perUserCooldownHours: num(process.env.PER_USER_COOLDOWN_HOURS, 24),
  maxLaunchesPerDay: num(process.env.MAX_LAUNCHES_PER_DAY, 50),
  minAccountAgeDays: num(process.env.MIN_ACCOUNT_AGE_DAYS, 7),
  minFollowers: num(process.env.MIN_FOLLOWERS, 10),
};

export function missingConfig() {
  const need = {
    DATABASE_URL: config.databaseUrl,
    ANTHROPIC_API_KEY: config.anthropicApiKey,
  };
  const oauth1 = config.x.appKey && config.x.appSecret && config.x.accessToken && config.x.accessSecret;
  const oauth2 = config.xOAuth2.clientId && config.xOAuth2.clientSecret && config.xOAuth2.refreshToken;
  if (!oauth1 && !oauth2) {
    need["X_ACCESS_TOKEN + X_ACCESS_SECRET (or X_CLIENT_ID + X_CLIENT_SECRET + X_OAUTH2_REFRESH_TOKEN)"] = null;
  }
  if (!config.dryRun) {
    need.SOLANA_RPC_URL = process.env.SOLANA_RPC_URL || process.env.HELIUS_RPC_URL;
    need.TREASURY_PRIVATE_KEY = config.treasuryPrivateKey;
    need.WALLET_ENCRYPTION_KEY = config.walletEncryptionKey;
  }
  return Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
}
