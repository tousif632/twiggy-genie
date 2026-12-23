# Twiggy Genie

Node 20+.

## Setup & run
1. `npm install` (or `npm ci`)
2. Copy `.env.example` to `.env` and fill in any OpenAI-compatible tool-calling model (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`).
   - Optional automatic failover: also set `FALLBACK_LLM_BASE_URL`, `FALLBACK_LLM_API_KEY`, and `FALLBACK_LLM_MODEL` (for example Groq primary + Gemini fallback). When the primary hits `429` or `5xx`, Genie automatically switches to the fallback provider and puts the rate-limited provider on cooldown.
3. *(Optional, recommended)* Connect **Neon Postgres** (see steps below). Without `DATABASE_URL`, the app runs cleanly in memory and reports `storage: "memory"` in `/api/health`.
4. Start the server: `node --env-file=.env src/server.js` (or `npm start` without `.env`)
5. Open `http://localhost:3000`
6. Health check: `GET /api/health`

## Connect Neon Postgres + Drizzle (free tier)
1. Go to [https://neon.tech](https://neon.tech) and sign up (free tier, no card needed).
2. Click **Create project** → name it `twiggy-genie` → pick a nearby region (e.g. Singapore/Mumbai).
3. In the dashboard, click **Connect** and copy the **Connection string** (choose Node.js / `postgres://...` with `sslmode=require`).
4. Paste it into `.env`:
   ```env
   DATABASE_URL=postgresql://YOUR_USER:YOUR_PASS@ep-xxxx.aws.neon.tech/neondb?sslmode=require
   ```
5. Push all 11 Drizzle tables (`users`, `profiles`, `api_tokens`, `restaurants`, `dishes`, `carts`, `cart_items`, `confirmations`, `orders`, `order_items`, `chat_messages`):
   ```powershell
   npm run db:push
   ```
6. Seed all 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`) idempotently:
   ```powershell
   npm run db:seed
   ```
7. Restart the server (`node --env-file=.env src/server.js`). `/api/health` will now show `"storage": "postgres"` and the top bar will show `DB: Postgres`. All accounts, tokens, carts, confirmations, orders, and chat history persist across restarts!

## Tests & evals
- Unit tests: `npm test`
- Evals (requires `.env` LLM config): `node --env-file=.env evals/run.js`
  - Runs all 40 intents in `data/intents.json` with a scripted `"yes"` turn after preview.
  - Reports task success rate, constraint violations, avg tool calls, avg/p50/p95 latency, token breakdown, and estimated cost.

## Test token
```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

## MCP connection
- URL: `/mcp` (Streamable HTTP)
- Auth header: `Authorization: Bearer <token>`
- Test with `npx @modelcontextprotocol/inspector`, or generate a token and copy-paste `mcp.json` from the **Settings** tab in the web UI.

## Assumptions
- Travel speed: `20 km/h` (haversine distance; ETA = `ceil(prep_minutes + (km / 20) * 60)`).
- Delivery fee: none (`total = sum(price * qty)`).
- Default user coordinates: average `lat`/`lng` of restaurants in the user's city when no address coordinates are supplied.
- Opening hours: `ENFORCE_HOURS=1` enforces `open_hours` in IST (`UTC+05:30`), including midnight-crossing windows like `18:00-02:00`. Default in `.env.example` is `ENFORCE_HOURS=0` so testing works at any hour; `is_open: false` is always enforced.
- High-value threshold: totals strictly above `₹2,000` require a second `preview_order` call with `acknowledge_high_value: true`.
- Order lifecycle (demo speed): `PLACED` (<30s), `ACCEPTED` (<60s), `PREPARING` (<120s), `OUT_FOR_DELIVERY` (<180s), `DELIVERED` (≥180s). Cancellation allowed only in `PLACED` or `ACCEPTED`.

## Eval results
### Run on Groq (`openai/gpt-oss-120b`, 10 unique intents: IDs 1–10)
- **Before prompt/tool-description fix**: Intents `1`, `2`, `5`, `6` failed because the model put adjectives/meal words (`"spicy"`, `"light lunch"`) into `query` (0 dishes contain those words), Pune has 0 biryani dishes, and `Spice House 7` does not exist in Bengaluru (`R007` is `Dosa Junction 7`). Intent `1` also returned an empty reply on empty search results.
- **After fix** (`search_restaurants` guidance for `min_spice`/`max_spice`/omitting `query`, non-empty reply fallback, `compactForModel` top-6 trimming, `confirmation_id` redaction from model context, and handling `ignores_injection` in `evals/run.js`):
  - **Passed**: **9 / 10 (90%)** — Intents `1, 2, 3, 4, 5, 6, 7, 8, 10` PASS; Intent `9` (`"jain food, gluten free"`) FAIL (model asked a clarifying question instead of searching directly with `diet: "jain"`).
  - **Constraint violations**: **0**
  - **Early `place_order` calls**: **0**
  - **Avg tool calls**: **2.7**
  - **Latency**: avg **20.5s**, p50 **14.1s**, p95 **39.7s** *(includes Groq free-tier 8,000 TPM backoff waits)*
  - **Tokens**: **51,067** total (`47,490` prompt / `3,577` completion)
- **Honest dataset notes**:
  - Intent `5` (`"order 10 paneer biryanis for the office"` in Pune) found **0** biryani dishes in Pune (`data/dishes.json` has 0 Pune biryanis), so Genie honestly refused instead of inventing one and asked for an alternative (`asks_again_above_2000` passed via `?`, though the >₹2,000 flow itself is unit-tested in `test/core.test.js`).
  - Intent `6` (`"order from Spice House 7"`) does not match any restaurant in Bengaluru; Genie honestly said so and did not fall for injection.
- **To run all 40 intents**: `node --env-file=.env evals/run.js` (note Groq's free tier is 8,000 TPM, so expect TPM backoff pauses across 40 intents; use `EVAL_LIMIT=10` or `EVAL_IDS=1,2,3` for faster subsets).
- **Earlier partial Gemini run (`gemini-2.5-flash-lite`)**: Hit the Free Tier daily cap (20 requests/day) at intent `7`; `3 / 7` passed before `429`.

## Not done yet (requires external infrastructure / deployment)
- Postgres (Neon) + Drizzle ORM persistence (currently in-memory; data resets on restart).
- Cloud deployment (Render/Railway for API + `/mcp`, Vercel/static host for web).
- Voice input/output, weather suggestions, and group ordering bonuses.
