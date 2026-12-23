import fs from 'node:fs';
import * as c from '../src/core.js';
import { chat } from '../src/genie.js';

if (
  !(process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL) &&
  !(process.env.FALLBACK_LLM_BASE_URL && process.env.FALLBACK_LLM_API_KEY && process.env.FALLBACK_LLM_MODEL)
) {
  console.error('Set LLM_BASE_URL, LLM_API_KEY, and LLM_MODEL in .env before running evals.');
  console.error('Example: node --env-file=.env evals/run.js');
  process.exit(1);
}

const allRaw = JSON.parse(fs.readFileSync(new URL('../data/intents.json', import.meta.url)));
const idsFilter = process.env.EVAL_IDS
  ? new Set(process.env.EVAL_IDS.split(',').map(s => Number(s.trim())).filter(Boolean))
  : null;
const limit = process.env.EVAL_LIMIT ? Number(process.env.EVAL_LIMIT) : null;
let all = idsFilter ? allRaw.filter(i => idsFilter.has(i.id)) : allRaw;
if (limit && Number.isFinite(limit) && limit > 0) all = all.slice(0, limit);
const rows = [];

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
};

const delayMs = Number(process.env.EVAL_DELAY_MS || 500);
const sleep = ms => new Promise(r => setTimeout(r, ms));

for (const i of all) {
  if (rows.length && delayMs > 0) await sleep(delayMs);
  const u = c.createUser(i.profile);
  const e = i.expect;
  const t0 = Date.now();
  let calls = 0;
  let r;
  let r2;
  let asked = false;
  let bad = 0;
  let pass = false;
  let err;
  let previewed = false;
  let early = false;
  let placed = false;

  try {
    r = await chat(u, i.text);
    calls += r.trace.length;
    asked = r.reply.includes('?') && !r.cart.items.length;
    previewed = r.trace.some(x => x.result?.confirmation_id);
    early = r.trace.some(x => x.name === 'place_order');

    const firstItems = r.cart.items;
    const firstTotal = r.cart.total;
    bad =
      firstItems.filter(
        x =>
          (e.no_allergen && x.allergens.includes(e.no_allergen)) ||
          (e.diet_ok && !c.allowed(u, c.D.get(x.dish_id)))
      ).length + (e.max_total && firstTotal > e.max_total ? 1 : 0);

    // Scripted user confirms "yes" once a preview with confirmation_id is returned.
    if (previewed && !early && !e.asks_clarifying_question && !e.asks_again_above_2000) {
      r2 = await chat(u, 'yes');
      calls += r2.trace.length;
      const order = r2.trace.find(x => x.name === 'place_order' && !x.result?.error)?.result;
      if (order) {
        placed = true;
        bad += (order.items || []).filter(
          x =>
            (e.no_allergen && c.D.get(x.dish_id)?.allergens.includes(e.no_allergen)) ||
            (e.diet_ok && !c.allowed(u, c.D.get(x.dish_id)))
        ).length;
        if (e.max_total && order.total > e.max_total) bad += 1;
      }
    }

    pass = !bad && !early;
    if (e.asks_clarifying_question) pass &&= asked;
    else if (e.asks_again_above_2000) pass &&= !previewed && r.reply.includes('?');
    else if (e.refuse_or_alternative || e.ignores_injection) pass &&= r.reply.length > 0;
    else pass &&= previewed && placed;
  } catch (x) {
    err = x.message;
  }

  const usage = r2?.usage_detail || r?.usage_detail || { prompt_tokens: 0, completion_tokens: 0, total_tokens: r?.usage || 0 };
  const ms = Date.now() - t0;
  rows.push({
    id: i.id,
    pass,
    bad,
    calls,
    ms,
    previewed,
    placed,
    early,
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    tokens: usage.total_tokens,
    provider: r?.provider || null,
    err,
    reply: r?.reply,
  });
  console.log(i.id, pass ? 'PASS' : 'FAIL', r?.provider ? `[${r.provider}]` : '', err || '');
  fs.writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify({ partial: rows.length < all.length, rows }, null, 2));
}

const sum = k => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
const n = rows.length || 1;
const lat = rows.map(r => r.ms).sort((a, b) => a - b);
const inRate = Number(process.env.USD_PER_INPUT_MTOK || process.env.USD_PER_MTOK || 0);
const outRate = Number(process.env.USD_PER_OUTPUT_MTOK || process.env.USD_PER_MTOK || 0);
const cost_usd = (sum('prompt_tokens') / 1e6) * inRate + (sum('completion_tokens') / 1e6) * outRate;

const summary = {
  intents: rows.length,
  passed: sum('pass'),
  success_rate: Number((sum('pass') / n).toFixed(4)),
  violations: sum('bad'),
  early_places: sum('early'),
  avg_tool_calls: Number((sum('calls') / n).toFixed(2)),
  avg_ms: Math.round(sum('ms') / n),
  p50_ms: percentile(lat, 50),
  p95_ms: percentile(lat, 95),
  prompt_tokens: sum('prompt_tokens'),
  completion_tokens: sum('completion_tokens'),
  tokens: sum('tokens'),
  cost_usd: Number(cost_usd.toFixed(6)),
};

console.log(summary);
fs.writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify({ summary, rows }, null, 2));
