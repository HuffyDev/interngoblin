// All configuration comes from environment variables (Replit "Secrets").

const num = (v, d) => (v === undefined || v === "" ? d : Number(v));
const bool = (v, d) => (v === undefined || v === "" ? d : /^(1|true|yes)$/i.test(v));

export const config = {
  // Web
  port: num(process.env.PORT, 3000),
  siteUrl: process.env.SITE_URL || "",

  // Branding / main token
  botHandle: (process.env.BOT_HANDLE || "interngoblin").replace(/^@/, ""),
  mainTokenCa: process.env.MAIN_TOKEN_CA || "",

  // X (Twitter) — OAuth 1.0a user context for the bot account (Read + Write app)
  x: {
    appKey: process.env.X_API_KEY,
    appSecret: process.env.X_API_SECRET,
    accessToken: process.env.X_ACCESS_TOKEN,
    accessSecret: process.env.X_ACCESS_SECRET,
  },

  // Claude (parses tweets into name / ticker / description)
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  claudeModel: process.env.CLAUDE_MODEL || "claude-opus-5-5",

  // PumpPortal Lightning API (launches on pump.fun from the wallet tied to this key)
  pumpPortalApiKey: process.env.PUMPPORTAL_API_KEY,
  devBuySol: num(process.env.DEV_BUY_SOL, 0),
  priorityFeeSol: num(process.env.PRIORITY_FEE_SOL, 0.0005),

  // Bot behaviour
  pollIntervalSec: num(process.env.POLL_INTERVAL_SECONDS, 30),
  dryRun: bool(process.env.DRY_RUN, true), // default ON so nothing launches until you flip it
  perUserCooldownHours: num(process.env.PER_USER_COOLDOWN_HOURS, 24),
  maxLaunchesPerDay: num(process.env.MAX_LAUNCHES_PER_DAY, 50),
  minAccountAgeDays: num(process.env.MIN_ACCOUNT_AGE_DAYS, 7),
  minFollowers: num(process.env.MIN_FOLLOWERS, 10),
};

export function missingBotConfig() {
  const need = {
    X_API_KEY: config.x.appKey,
    X_API_SECRET: config.x.appSecret,
    X_ACCESS_TOKEN: config.x.accessToken,
    X_ACCESS_SECRET: config.x.accessSecret,
    ANTHROPIC_API_KEY: config.anthropicApiKey,
  };
  if (!config.dryRun) need.PUMPPORTAL_API_KEY = config.pumpPortalApiKey;
  return Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
}
