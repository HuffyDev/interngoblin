# interngoblin

Tag **@interngoblin** on X, ask for a coin, get a CA back.

```
@interngoblin launch me a coin of a dog on a trampoline
→ launched Trampoline Dog ($BOING) 🟢  CA: 7xKq…pump
```

## How it works

1. `src/bot.js` polls the bot's mentions on X every `POLL_INTERVAL_SECONDS`.
2. `src/parse.js` sends each tweet to Claude, which decides if it's a launch request and returns name / ticker / description (and refuses hate, sexual, minors, "official <real brand/person>" coins).
3. Guardrails: per-user cooldown, daily cap, minimum account age and followers.
4. `src/image.js` uses the photo attached to the tweet, or renders a clean ticker card.
5. `src/launch.js` uploads metadata to pump.fun IPFS and creates the token through the PumpPortal Lightning API.
6. The bot replies with the CA and a pump.fun link. Launches are saved to `data/state.json` and shown on the site.

`index.js` serves the site (`public/`) and starts the bot in the same process.

## Run on Replit

1. Import this repo into Replit.
2. Add the secrets from `.env.example` (Tools → Secrets).
3. Keep `DRY_RUN=true` for the first run, tag the bot from another account, watch the console.
4. Set `DRY_RUN=false` and deploy as a **Reserved VM** (the bot needs to stay running; autoscale would put it to sleep).

Local: `npm install && npm start` → http://localhost:3000
