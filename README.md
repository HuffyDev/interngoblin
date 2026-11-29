# interngoblin

Tag **@interngoblin** on X, ask for a coin, get a CA back. Every coin's creator fees buy back the main token.

```
@interngoblin launch me a coin of a dog on a trampoline
→ launched Trampoline Dog ($BOING) 🟢  CA: 7xKq…pump   [+ generated image]
```

## Pipeline

**Intake (`src/x.js`)**: realtime X filtered stream (`@interngoblin -from:interngoblin`) so mentions arrive instantly, plus a safety-net poll of the mentions timeline. Each tweet is claimed atomically in Postgres, so it's handled exactly once.

**Per mention (`src/bot.js`)**
1. Claude parses the tweet → is it a launch request? name, ticker, description, image prompt, moderation.
2. Abuse checks: account age, followers, per-user cooldown, daily cap.
3. Image (`src/image.js`): photo on the tweet (or the tweet it replies to) → else OpenAI-generated from Claude's prompt → else a clean ticker card.
4. Launch (`src/launch.js`):
   - generates a **brand-new creator wallet + mint keypair** for this coin, stores the creator key **AES-256-GCM encrypted** in Postgres *before* any SOL moves
   - uploads image + metadata to pump.fun IPFS (the image is bound to the metadata URI before the coin exists)
   - treasury funds the creator wallet
   - PumpPortal local API builds the create tx → signed here by mint + creator keys → simulated → sent
5. Replies with the CA, pump.fun link and the token image.

**Fees → buybacks (`src/fees.js`)**, every `FEE_SWEEP_INTERVAL_MINUTES`:
1. For each creator wallet: estimate claimable creator fees (bonding curve + PumpSwap vaults), simulate the `collectCreatorFee` tx, send only if it nets ≥ `MIN_CLAIM_SOL`.
2. Forward exactly the claimed fees to the dedicated **buyback wallet** (auto-generated, key encrypted in Postgres).
3. Sweep the creator wallet's leftover launch funding back to the treasury (keeping a tiny reserve for future claims). Failed launches are fully refunded.
4. The buyback wallet spends its balance buying `MAIN_TOKEN_CA` (capped per run). Optional burn.

**Money separation:** the treasury (your deposit) only ever pays launch costs: no dev buys, no buybacks, it never receives fees. The buyback wallet only ever receives fees and only ever buys the main token.

Every on-chain tx is simulated first; if simulation fails, nothing is sent.

## Setup on Replit

1. Import this repo. Create a **PostgreSQL** database (Tools → Database), which sets `DATABASE_URL`.
2. In the Shell: `npm run gen-keys -- --treasury`, put both values in Secrets, **and save them offline**.
3. Add the rest of the secrets from `.env.example`. Fund the treasury address with SOL.
4. Run with `DRY_RUN=true`, tag the bot from another account, watch the logs (image gets generated, nothing goes on-chain).
5. Set `DRY_RUN=false`. Do one real launch and check it on pump.fun + Solscan.
6. Deploy as a **Reserved VM** (always on).

## Scripts

| command | what |
|---|---|
| `npm start` | site + bot + fee loop |
| `npm run gen-keys [-- --treasury]` | new encryption key (and treasury wallet) |
| `npm run fee-cycle` | run one claim → sweep → buyback cycle now |
| `npm run export-wallets [-- --keys]` | list every creator wallet (and decrypted keys) for recovery |
