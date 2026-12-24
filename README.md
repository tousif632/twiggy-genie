# Twiggy Genie

Order food safely from any AI assistant over MCP or through Genie's own Swiggy/Zomato-style web app.

- **Live Web App:** https://twiggy-genie-93rp.onrender.com
- **Live MCP Endpoint:** `https://twiggy-genie-93rp.onrender.com/mcp` (Streamable HTTP, `Authorization: Bearer <token>`)
- **Health Check:** https://twiggy-genie-93rp.onrender.com/api/health
- **Database:** Neon Postgres + Drizzle ORM (11 tables, 120 restaurants, 3,000 dishes)
- **Live verification:** **15 / 15** production & hidden-style MCP tests passed (`storage: "postgres"`, `llm_providers: 7`, `ENFORCE_HOURS=0`, all 8 injected restaurants clean, `> ₹2,000` double-ack & confirmation ID isolation verified).

![Twiggy Genie System Architecture](./architecture.svg)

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

## Test logins & token
- **Web app:** Sign up directly on [https://twiggy-genie-93rp.onrender.com](https://twiggy-genie-93rp.onrender.com) with any email and an 8+ character password (persisted in Neon Postgres).
- **Automated eval / MCP test token (`POST /api/eval/token`):**
```sh
curl -X POST https://twiggy-genie-93rp.onrender.com/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
*(Or replace with `http://localhost:3000` for local testing.)*

## Feature status
| Requirement | Status | Notes |
|---|---|---|
| **M1** Auth & profile | Done | `scrypt` + `timingSafeEqual`, `httpOnly` cookie, SHA-256 bearer tokens, profile edit + city switcher, Neon Postgres |
| **M2** Commerce API | Done | All filters, haversine ETA, `is_open`, IST midnight hours (`ENFORCE_HOURS`), `empty_reason`, `hidden_count`, lifecycle, cancel |
| **M3** MCP server (`/mcp`) | Done | Streamable HTTP, Bearer-only `401`, exact 8 typed tools, 5-min SHA-256 `confirmation_id`, `> ₹2,000` gate, `15/15` live checks |
| **M4** Genie agent | Done | Multi-turn (`"order dosa" → "make it two" → "yes"`), clarifying questions, server-only `place_order`, Yes/No card |
| **M5** Guardrails in code | Done | 4 diets, 7 allergens + aliases, monotonic limits + `max_total`, all 8 injected restaurants stripped, no AI address tool |
| **M6** Evals | Done | All 40 intents (`33/40`, `0` violations, `0` early places) + 4/4 multi-turn/Hinglish/weather evals |
| **G1** Streaming + tool trace | Done | SSE `/api/chat/stream` + collapsible tool trace |
| **G2** Usual / preference memory | Done | `/api/usual` strip + chat `get_usual_orders` tool |
| **G3** Live order tracking | Done | SSE `/api/orders/:id/stream` pushed into banner & chat |
| **Bonus** Voice, Hinglish, Weather, Group | Done | Web Speech API (`en-IN`), Hinglish, IST + Open-Meteo weather, shareable group ordering w/ combined allergens |

## AI usage log
- Used **Antigravity (AI coding assistant)** during development for:
  - Auditing the starter codebase against the implementation plan and discovering critical bugs (Windows `express.static` path bug, `search()` overwriting dish names with restaurant names, `zod-to-json-schema` returning empty `{}` schemas under Zod 4, cross-provider `reasoning_content` / `thought_signature` `400`s).
  - Implementing the Swiggy/Zomato-style UI (`public/`), Neon Postgres + Drizzle layer (`src/db/`), 3-provider LLM failover (`src/genie.js`), context/weather service (`src/context.js`), group ordering (`src/group.js`), vector diagram (`architecture.svg`), keep-alive workflow, and expanded unit/live tests.
  - Running live evals (`evals/run.js`, `evals/multiturn.js`) and fixing prompt/tool failures (`15/40 → 33/40`, `0` violations).
  - All security guardrails, confirmation logic, and live production checks were verified directly by automated tests (`20/20` unit, `15/15` live MCP).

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
### Full 40-intent eval (`node --env-file=.env evals/run.js`, 3-provider auto-failover pool)
- **Before fix** (cross-provider `reasoning_content` / `thought_signature` 400s + shortened prompt missing direct-add rule):
  - **Passed**: **15 / 40 (37.5%)** — 11 cross-provider `400` crashes, 12 cases where models listed options instead of adding the best match.
  - **Constraint violations**: **0** | **Early `place_order`**: **0**
  - **Avg tool calls**: `0.78` | **Latency**: avg `2,994ms`, p50 `2,028ms`, p95 `8,949ms` | **Tokens**: `64,162`
- **After fix** (`sanitizeAssistantMessage()` stripping provider-specific fields, cross-provider `400` failover, direct-add instruction + `cuisine:"Desserts"` hint):
  - **Passed**: **33 / 40 (82.5%)** — **0 errors**, **0 constraint violations**, **0 early `place_order` calls**!
  - **Avg tool calls**: **`3.58`**
  - **Latency**: avg **`6,033ms`**, p50 **`6,098ms`**, p95 **`13,567ms`**
  - **Tokens**: **`175,409`** total (`151,914` prompt / `23,495` completion) across all 40 multi-turn intents (cost: **`$0`** on free tiers)
  - **Provider distribution**: `primary:openai/gpt-oss-20b` (17), `fallback2:glm-5.3-flash-free` (13), `primary:qwen/qwen3.8-27b` (10)
- **Honest breakdown of the 7 remaining failures (`5, 15, 20, 25, 27, 34, 37`)**:
  - **3 impossible dataset combinations** (Genie honestly refused instead of inventing dishes):
    - Intent `5` (Pune `"paneer biryani"`): **0** biryani dishes exist in Pune in `data/dishes.json`.
    - Intent `20` (Mumbai `"dessert under 150"`, tree-nut-free): **0** matching desserts exist in Mumbai.
    - Intent `34` (Hyderabad `"dessert under 150"`, tree-nut-free): **0** matching desserts exist in Hyderabad.
  - **1 punctuation quirk**: Intent `25` (`"make it two"` on empty cart) asked *"Sure! Which dish would you like"* with 0 items added, missing only a trailing `?`.
  - **3 real model misses**: Intent `15` (Delhi chicken biryani), Intent `27` (listed desserts instead of adding top match), Intent `37` (asked instead of searching `diet:"jain"`).
- Results saved in [evals/results.json](file:///d:/genie/twiggy-genie/twiggy/evals/results.json).
- **Multi-turn / Hinglish / weather eval (`evals/multiturn.js`)**: **4 / 4 passed** — `"order a masala dosa" → "make it two" → "yes"` (`2x Masala Dosa (Large)`), empty-cart `"make it two"` clarifying question, Hinglish safe order (`₹114`, veg, peanut-free), and live weather/time suggestion (`16:16 IST · 26°C Partly cloudy` → `Pani Puri (Special)`).
- Re-run: `node --env-file=.env evals/run.js` (supports `EVAL_LIMIT`, `EVAL_IDS`, and `EVAL_DELAY_MS`).

## Bonus features implemented
- **G1 Streaming & collapsible tool trace**: SSE `/api/chat/stream` with live tool summaries in the Genie AI sidebar.
- **G2 Your usual (UI + Chat)**: `/api/usual` and Genie's `get_usual_orders` tool count past ordered items with live safety re-checks and 1-click reorder.
- **G3 Live order tracking**: SSE `/api/orders/:id/stream` pushes status updates into the tracking banner and chat.
- **Voice input / output**: Browser Web Speech API (`SpeechRecognition` with `en-IN` for English/Hinglish + `speechSynthesis` auto-read toggle & per-message **Listen** button).
- **Time-of-day & live weather suggestions**: `/api/context` and Genie's `get_context` tool combine IST meal slot with live **Open-Meteo** weather (cached 10 min, graceful fallback).
- **Group ordering**: Shareable guest link (`/group.html?code=grp_...`) with **no guest login needed**. Automatically enforces the **strictest diet** and **union of all members' allergens**, flags conflicts if a new member joins with an allergy, and requires **host-only confirmation** (`confirmation_id` + `> ₹2,000` gate).
- **Hinglish support**: Works across Genie chat and voice input.
- **Multi-provider auto-failover**: Rotates automatically across `LLM_*`, `FALLBACK_LLM_*`, `FALLBACK2_LLM_*`, and comma-separated models on `429`/`5xx`.
