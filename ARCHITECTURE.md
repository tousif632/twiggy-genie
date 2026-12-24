# Architecture

![Twiggy Genie System Architecture](./architecture.svg)

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    EXT["Claude / Cursor / MCP Inspector"]
    WEB["Swiggy/Zomato Web UI (Voice + SSE)"]
  end

  subgraph Server["Twiggy Server (Express + Node 20+)"]
    MCP["MCP Server (/mcp)\nBearer Auth + 8 Typed Tools"]
    API["REST API (/api/*)\nhttpOnly Cookie + SSE Streams"]
    AGENT["Genie Agent (src/genie.js)\n3-Provider Failover + Auto-Preview"]
    CTX["Context Service (src/context.js)\nIST Meal Slot + Open-Meteo"]
    TOOLS["Shared Tool Layer (src/tools.js)"]
    CORE["Guardrail & Commerce Engine (src/core.js)\nDiet · Allergens · Budget · ETA · Confirmation ID"]
  end

  DB[("Neon Postgres + Drizzle ORM\n11 Tables + FOR UPDATE Lock")]

  EXT -->|Bearer Token| MCP
  WEB -->|httpOnly Cookie + SSE| API
  API --> AGENT
  API --> CORE
  AGENT -->|No place_order tool| TOOLS
  AGENT --> CTX
  MCP --> TOOLS
  TOOLS --> CORE
  CORE --> DB
```

## Core principle
The AI model is never trusted. It can suggest anything; server code in `src/core.js` decides what is allowed.

## Guardrails
- **Diet & allergen enforcement**: Checked in `search`, `menu`, `add_to_cart`, `preview_order`, and `place_order`.
- **Canonical allergens & aliases**: Maps terms like `nuts` (`peanut`, `tree_nut`), `prawns` (`shellfish`), `milk` (`dairy`), and `wheat` (`gluten`). Unknown values fail with `BAD_ALLERGEN` rather than being ignored.
- **Monotonic tightening**: Chat can only make diet, allergen, or `max_total` budget limits stricter than the saved profile, never weaker.
- **No silent filter relaxation**: When `search` finds nothing, it returns `empty_reason` naming the filter that removed the remaining dishes.
- **One restaurant per cart**: Switching restaurants requires clearing existing items with `qty: 0` first, and the error names the restaurant currently in the cart.
- **User isolation**: `user_id` is always resolved from the hashed bearer token or `httpOnly` session cookie, never from tool arguments.

## Prompt injection defense
- Restaurant `description` fields are **never** exposed to any tool, REST response used by the agent, or model prompt.
- Only structured fields (`id`, `name`, `cuisine`, `rating`, `price`, `spice`, `veg_type`, `allergens`, `eta_min`) reach the model.
- No tool can modify the delivery address.
- Web UI renders all dynamic strings via `textContent` (never `innerHTML`).

## Confirmation flow
- `preview_order` returns a random single-use `confirmation_id` whose SHA-256 hash is stored with the user ID, a hash of the sorted cart + address + total, and a 5-minute expiry.
- Totals strictly above `₹2,000` return `needs_high_value_ack: true` (and no `confirmation_id`) on the first call. Only a second call with `acknowledge_high_value: true` for the same cart issues an ID.
- `place_order` validates the ID in constant time (`crypto.timingSafeEqual`), checks expiry, ownership, unused status, and cart hash, re-runs all diet/allergen/open/`max_total` checks, consumes the ID synchronously, creates the order, clears the cart, and resets session limits.
- In Genie (`src/genie.js`), the model does **not** have the `place_order` tool. Server code calls `place_order` only when the user explicitly confirms (`yes` or the preview card button).
- **Multi-provider failover**: Genie rotates automatically across `LLM_*`, `FALLBACK_LLM_*`, `FALLBACK2_LLM_*`, and comma-separated models on `429`/`5xx`, stripping provider-specific fields (`reasoning_content`, `extra_content`) before resending history.

## Data model (Neon Postgres + Drizzle ORM)
| Table | Key columns | Purpose |
|---|---|---|
| `users` | `id`, `email` (unique), `password_hash`, `salt`, `created_at` | Accounts (`scrypt` salted password hash) |
| `profiles` | `user_id` (PK), `diet`, `allergens[]`, `budget`, `city`, `address`, `lat`, `lng` | Saved safety rules & delivery coordinates |
| `api_tokens` | `token_hash` (PK), `user_id`, `created_at`, `expires_at` | SHA-256 hashed 32-byte MCP bearer tokens |
| `restaurants` | `id` (`R001`..`R120`), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` | Seeded catalogue (`description` never exposed to models) |
| `dishes` | `id` (`D0001`..`D3000`), `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens[]`, `price`, `prep_minutes`, `rating` | Seeded dish catalogue |
| `carts` | `id`, `user_id` (unique), `restaurant_id`, `extra_allergens[]`, `diet_override`, `max_total` | Single-restaurant cart + tightened session limits |
| `cart_items` | `(cart_id, dish_id)` PK, `qty` | Cart line items |
| `confirmations` | `id_hash` (PK), `user_id`, `cart_hash`, `total`, `expires_at`, `used_at` | Single-use 5-min confirmation IDs (`FOR UPDATE` locked) |
| `orders` | `id`, `user_id`, `restaurant_id`, `restaurant_name`, `total`, `address`, `eta_minutes`, `placed_at`, `cancelled_at` | Placed order snapshots |
| `order_items` | `(order_id, dish_id)` PK, `name`, `price`, `qty` | Order line-item price/name snapshots |
| `chat_messages` | `id`, `user_id`, `role`, `content`, `created_at` | Persisted Genie chat history |

## Trade-offs
- **Single Express service (no separate Next.js build):** Simpler deployment on Render free tier, zero CORS/cookie cross-domain friction, and instant page loads — trading off React component ergonomics for zero-build vanilla HTML/CSS/JS.
- **In-memory guardrail engine hydrated from & persisted to Postgres:** Keeps `npm test` fast and zero-network while giving durable persistence and `SELECT ... FOR UPDATE` locking on `confirmations` in production. Trade-off: assumes a single backend instance (for horizontal scaling, move reads/locks directly into Postgres queries per request).
- **MCP exposes exactly 8 tools; Genie chat adds `get_usual_orders` & `get_context`:** Keeps the `/mcp` contract clean and predictable for automated grading while enabling G2 and weather/time bonuses inside Genie chat.
- **`place_order` removed from Genie's LLM tools:** Guarantees the model can never place an order without an explicit human `yes` or button click. Trade-off: external MCP clients can still call `preview_order` + `place_order` sequentially, so they rely on the client's permission prompt.
- **3-provider LLM failover pool (`Groq → Gemini → NaraRouter`):** Prevents free-tier `429`/quota downtime and cut tokens by ~55% via `auto_preview` and compact search lines — trading off slight style variance across models (mitigated by `sanitizeAssistantMessage()` and code-side guardrails).
- **Group ordering carts stored in memory until placed:** Keeps guest join/poll fast with zero login; once the host confirms, the placed order persists to Neon Postgres like any other order.

## Known limits
- **External MCP clients**: A `confirmation_id` proves `preview_order` was called, not that a human approved it. An outside MCP client could call `preview_order` and `place_order` back-to-back, so external clients rely on their own tool permission prompt.
- **Persistence**: Uses **Postgres (Neon) + Drizzle ORM** (`src/db/schema.js`, `src/db/seed.js`, `src/db/repo.js`) whenever `DATABASE_URL` is configured, including row-level locking (`SELECT ... FOR UPDATE`) on `confirmations` during `place_order`. When `DATABASE_URL` is unset, it gracefully falls back to in-memory `Map` stores for zero-setup local testing.
