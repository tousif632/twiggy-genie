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

## Known limits
- **External MCP clients**: A `confirmation_id` proves `preview_order` was called, not that a human approved it. An outside MCP client could call `preview_order` and `place_order` back-to-back, so external clients rely on their own tool permission prompt.
- **Persistence**: Uses **Postgres (Neon) + Drizzle ORM** (`src/db/schema.js`, `src/db/seed.js`, `src/db/repo.js`) whenever `DATABASE_URL` is configured, including row-level locking (`SELECT ... FOR UPDATE`) on `confirmations` during `place_order`. When `DATABASE_URL` is unset, it gracefully falls back to in-memory `Map` stores for zero-setup local testing.
