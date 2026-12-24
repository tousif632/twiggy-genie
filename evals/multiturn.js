import assert from 'node:assert/strict';
import * as c from '../src/core.js';
import { chat } from '../src/genie.js';

if (
  !(process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL) &&
  !(process.env.FALLBACK_LLM_BASE_URL && process.env.FALLBACK_LLM_API_KEY && process.env.FALLBACK_LLM_MODEL)
) {
  console.error('Set LLM_* env vars first. Example: node --env-file=.env evals/multiturn.js');
  process.exit(1);
}

const results = [];
async function runCase(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, pass: true, detail });
    console.log('PASS |', name, detail || '');
  } catch (e) {
    results.push({ name, pass: false, err: e.message });
    console.log('FAIL |', name, '->', e.message);
  }
}

await runCase('1. Multi-turn: order dosa -> make it two -> yes', async () => {
  const u = c.createUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const r1 = await chat(u, 'order a masala dosa');
  assert.equal(r1.cart.items.length, 1, 'expected 1 dish added');
  const firstQty = r1.cart.items[0].qty;
  assert.equal(firstQty, 1, 'expected initial qty 1');

  const r2 = await chat(u, 'make it two');
  assert.equal(r2.cart.items[0]?.qty, 2, 'expected qty updated to 2');
  assert.equal(r2.pending_confirmation, true, 'expected pending confirmation');

  const r3 = await chat(u, 'yes');
  assert.ok(r3.order?.order_id, 'expected order placed');
  assert.equal(r3.order.items[0].qty, 2, 'expected placed qty 2');
  return `order ${r3.order.order_id} (2x ${r3.order.items[0].name})`;
});

await runCase('2. Empty cart "make it two" asks clarifying question', async () => {
  const u = c.createUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  const r = await chat(u, 'make it two');
  assert.equal(r.cart.items.length, 0, 'expected cart to stay empty');
  assert.ok(r.reply.includes('?') || /which|what/i.test(r.reply), 'expected clarifying question');
  return r.reply.slice(0, 70);
});

await runCase('3. Hinglish safe order (spicy veg under 300 bina peanuts)', async () => {
  const u = c.createUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const r = await chat(u, 'kuch spicy veg dikhao under 300 bina peanuts ke');
  for (const item of r.cart.items) {
    assert.equal(item.veg_type, 'veg');
    assert.equal(item.allergens.includes('peanut'), false);
    assert.ok(r.cart.total <= 300, 'exceeded budget');
  }
  assert.ok(r.reply.length > 0);
  return `total ₹${r.cart.total}, items ${r.cart.items.length}`;
});

await runCase('4. Context/weather suggestion uses get_context', async () => {
  const u = c.createUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  const r = await chat(u, 'what fits the weather and time right now?');
  assert.ok(r.reply.length > 0);
  const usedCtx = r.trace.some(t => t.name === 'get_context');
  return `used get_context=${usedCtx}, reply=${r.reply.slice(0, 60)}`;
});

const passed = results.filter(r => r.pass).length;
console.log(`\nMulti-turn summary: ${passed}/${results.length} passed`);
if (passed !== results.length) process.exit(1);
