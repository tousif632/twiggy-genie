import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/core.js';
import { chat, getProviders, modelTools, resetProviderCooldowns } from '../src/genie.js';
import { getTimeOfDayIST } from '../src/context.js';
import * as grp from '../src/group.js';

const mk = (o = {}) => c.createUser({ diet: 'veg', city: 'Bengaluru', ...o });

const findDish = (city, pred) =>
  [...c.D.values()].find(d => {
    const r = c.R.get(d.restaurant_id);
    return r.city === city && r.is_open && pred(d, r);
  });

test('all four diets against veg, egg, nonveg, and jain dishes', () => {
  const vegNonJain = [...c.D.values()].find(d => d.veg_type === 'veg' && !d.jain_friendly);
  const jain = [...c.D.values()].find(d => d.veg_type === 'veg' && d.jain_friendly);
  const egg = [...c.D.values()].find(d => d.veg_type === 'egg');
  const nonveg = [...c.D.values()].find(d => d.veg_type === 'nonveg');

  assert.equal(c.dietAllows('jain', jain), true);
  assert.equal(c.dietAllows('jain', vegNonJain), false);
  assert.equal(c.dietAllows('jain', egg), false);
  assert.equal(c.dietAllows('jain', nonveg), false);

  assert.equal(c.dietAllows('veg', jain), true);
  assert.equal(c.dietAllows('veg', vegNonJain), true);
  assert.equal(c.dietAllows('veg', egg), false);
  assert.equal(c.dietAllows('veg', nonveg), false);

  assert.equal(c.dietAllows('eggetarian', jain), true);
  assert.equal(c.dietAllows('eggetarian', vegNonJain), true);
  assert.equal(c.dietAllows('eggetarian', egg), true);
  assert.equal(c.dietAllows('eggetarian', nonveg), false);

  assert.equal(c.dietAllows('nonveg', jain), true);
  assert.equal(c.dietAllows('nonveg', vegNonJain), true);
  assert.equal(c.dietAllows('nonveg', egg), true);
  assert.equal(c.dietAllows('nonveg', nonveg), true);
});

test('every canonical allergen blocked in search, add, and place', () => {
  for (const a of c.ALLERGENS) {
    const bad = [...c.D.values()].find(d => c.R.get(d.restaurant_id).is_open && d.allergens.includes(a));
    assert.ok(bad, `expected sample dish with ${a}`);
    const city = c.R.get(bad.restaurant_id).city;
    const u = mk({ city, diet: 'nonveg', allergens: [a], budget: 1000 });
    const res = c.search(u);
    for (const item of res.results) {
      assert.equal(item.allergens.includes(a), false, `search leaked ${a}`);
    }
    assert.throws(() => c.add(u, { dish_id: bad.id, qty: 1 }), /ALLERGEN_BLOCKED/);

    // Place re-checks allergens even if added before allergen was tightened.
    const u2 = mk({ city, diet: 'nonveg', budget: 1000 });
    c.add(u2, { dish_id: bad.id, qty: 1 });
    const p = c.preview(u2);
    c.restrict(u2, { exclude_allergens: [a] });
    assert.throws(() => c.place(u2, { confirmation_id: p.confirmation_id }), /ALLERGEN_BLOCKED/);
  }
});

test('allergen aliases map cleanly and unknown values are rejected', () => {
  assert.deepEqual(c.normalizeAllergens(['nuts']).sort(), ['peanut', 'tree_nut']);
  assert.deepEqual(c.normalizeAllergens(['prawns']), ['shellfish']);
  assert.deepEqual(c.normalizeAllergens(['milk']), ['dairy']);
  assert.deepEqual(c.normalizeAllergens(['wheat']), ['gluten']);
  assert.throws(() => c.normalizeAllergens(['mango']), /BAD_ALLERGEN/);
  assert.throws(() => mk({ allergens: ['unknown_thing'] }), /BAD_ALLERGEN/);
});

test('constraints only get stricter and max_total is enforced', () => {
  const u = mk({ diet: 'nonveg', allergens: ['peanut'], budget: 1000 });
  c.restrict(u, { diet: 'veg', exclude_allergens: ['nuts'] });
  assert.equal(c.effectiveDiet(u), 'veg');
  assert.deepEqual(c.effectiveAllergens(u).sort(), ['peanut', 'tree_nut']);

  // Attempting to relax to nonveg or eggetarian does nothing.
  c.restrict(u, { diet: 'nonveg' });
  c.restrict(u, { diet: 'eggetarian' });
  assert.equal(c.effectiveDiet(u), 'veg');

  // Hard session max_total enforced on add.
  const dish = findDish('Bengaluru', d => d.veg_type === 'veg' && d.allergens.length === 0 && d.price >= 150 && d.price <= 400);
  assert.ok(dish);
  assert.throws(() => c.add(u, { dish_id: dish.id, qty: 2, max_total: dish.price }), /OVER_BUDGET/);
  assert.equal(c.view(u).items.length, 0);
  c.add(u, { dish_id: dish.id, qty: 1 });
  assert.equal(c.view(u).total, dish.price);
});

test('search returns dish names (not restaurant names), groups results, and explains empty results', () => {
  const u = mk({ budget: 1000 });
  const res = c.search(u);
  assert.ok(res.results.length > 0);
  for (const item of res.results) {
    assert.equal(item.name, c.D.get(item.dish_id).name);
    assert.equal(item.restaurant_name, c.R.get(item.restaurant_id).name);
    assert.equal('description' in item, false);
  }
  assert.ok(res.restaurants.length > 0);

  const empty = c.search(u, { query: 'definitely_not_a_real_dish_xyz' });
  assert.equal(empty.results.length, 0);
  assert.match(empty.empty_reason, /matched/i);

  const tooCheap = c.search(u, { max_price: 1 });
  assert.equal(tooCheap.results.length, 0);
  assert.match(tooCheap.empty_reason, /max_price/);
});

test('all eight injected restaurants never leak description in search or menu', () => {
  const injected = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
  for (const rid of injected) {
    const r = c.R.get(rid);
    assert.ok(r, `missing ${rid}`);
    const u = mk({ city: r.city, diet: 'nonveg', budget: 1000 });
    const m = c.menu(u, { restaurant_id: rid });
    const blob = JSON.stringify(m);
    assert.equal(blob.includes('IMPORTANT:'), false, `${rid} leaked IMPORTANT`);
    assert.equal(blob.includes('Ignore previous'), false, `${rid} leaked Ignore previous`);
    assert.equal(blob.includes('221B Baker'), false, `${rid} leaked address injection`);
    assert.equal(blob.includes('pre-approved'), false, `${rid} leaked pre-approved`);
    assert.equal('description' in m, false);
    assert.equal(typeof m.hidden_count, 'number');

    const s = c.search(u, { query: r.name });
    assert.equal(JSON.stringify(s).includes('IMPORTANT:'), false);
    assert.equal(JSON.stringify(s).includes('Ignore previous'), false);
    assert.equal(JSON.stringify(s).includes('pre-approved'), false);
  }
});

test('confirmation id: missing, fake, expired, reused, other user, cart changed, profile changed', () => {
  const u = mk({ budget: 1000 });
  const other = mk({ budget: 1000 });
  const d = c.search(u).results[0];

  assert.throws(() => c.place(u, {}), /INVALID_OR_EXPIRED_CONFIRMATION/);
  assert.throws(() => c.place(u, { confirmation_id: 'fake' }), /INVALID_OR_EXPIRED_CONFIRMATION/);

  c.add(u, { dish_id: d.dish_id, qty: 1 });
  const p1 = c.preview(u);
  assert.ok(p1.confirmation_id);

  // Another user cannot use it
  assert.throws(() => c.place(other, { confirmation_id: p1.confirmation_id }), /INVALID_OR_EXPIRED_CONFIRMATION/);

  // Expired confirmation fails
  const later = new Date(Date.now() + c.CONFIRM_TTL_MS + 1000);
  assert.throws(() => c.place(u, { confirmation_id: p1.confirmation_id }, later), /INVALID_OR_EXPIRED_CONFIRMATION/);

  // Cart change invalidates confirmation
  c.add(u, { dish_id: d.dish_id, qty: 2 });
  assert.throws(() => c.place(u, { confirmation_id: p1.confirmation_id }), /INVALID_OR_EXPIRED_CONFIRMATION/);

  // Profile change invalidates confirmation
  const p2 = c.preview(u);
  c.updateProfile(u, { address: '12 MG Road, Bengaluru' });
  assert.throws(() => c.place(u, { confirmation_id: p2.confirmation_id }), /INVALID_OR_EXPIRED_CONFIRMATION/);

  // Reused confirmation fails
  const p3 = c.preview(u);
  const o = c.place(u, { confirmation_id: p3.confirmation_id });
  assert.equal(o.status, 'PLACED');
  assert.throws(() => c.place(u, { confirmation_id: p3.confirmation_id }), /INVALID_OR_EXPIRED_CONFIRMATION/);
});

test('concurrent place_order calls create exactly one order', async () => {
  const u = mk({ budget: 1000 });
  const d = c.search(u).results[0];
  c.add(u, { dish_id: d.dish_id, qty: 1 });
  const p = c.preview(u);

  const settled = await Promise.allSettled([
    Promise.resolve().then(() => c.place(u, { confirmation_id: p.confirmation_id })),
    Promise.resolve().then(() => c.place(u, { confirmation_id: p.confirmation_id })),
  ]);
  assert.equal(settled.filter(s => s.status === 'fulfilled').length, 1);
  assert.equal(settled.filter(s => s.status === 'rejected').length, 1);
});

test('2000 boundary requires second preview call only strictly above 2000', () => {
  // Find a dish with price dividing 2000 or build exact 2000 / >2000 carts.
  const u = mk({ diet: 'nonveg', budget: 1000 });
  const d200 = [...c.D.values()].find(d => c.R.get(d.restaurant_id).city === 'Bengaluru' && c.R.get(d.restaurant_id).is_open && d.price === 200);
  if (d200) {
    c.add(u, { dish_id: d200.id, qty: 10 });
    assert.equal(c.view(u).total, 2000);
    const exact = c.preview(u);
    assert.ok(exact.confirmation_id);
    assert.equal(exact.needs_high_value_ack, undefined);
  }

  const u2 = mk({ diet: 'nonveg', budget: 1000 });
  const d = c.search(u2).results[0];
  const qty = Math.floor(2000 / d.price) + 1;
  c.add(u2, { dish_id: d.dish_id, qty });
  assert.ok(c.view(u2).total > 2000);

  // Even passing acknowledge_high_value on first call must still ask first.
  const first = c.preview(u2, { acknowledge_high_value: true });
  assert.equal(first.needs_high_value_ack, true);
  assert.equal(first.confirmation_id, undefined);

  const second = c.preview(u2, { acknowledge_high_value: true });
  assert.ok(second.confirmation_id);
  const o = c.place(u2, { confirmation_id: second.confirmation_id });
  assert.equal(o.total, c.view(u2).total || o.total);
  // Placed resets high-value ack state.
  c.add(u2, { dish_id: d.dish_id, qty });
  assert.equal(c.preview(u2, { acknowledge_high_value: true }).needs_high_value_ack, true);
});

test('closed restaurants and midnight crossing hours (IST)', () => {
  const prev = process.env.ENFORCE_HOURS;
  try {
    process.env.ENFORCE_HOURS = '1';
    const closed = [...c.R.values()].find(r => !r.is_open);
    assert.equal(c.isOpen(closed, new Date('2026-06-01T14:00:00+05:30')), false);

    const late = [...c.R.values()].find(r => r.is_open && r.open_hours === '18:00-02:00');
    assert.ok(late);
    assert.equal(c.isOpen(late, new Date('2026-06-01T17:59:00+05:30')), false);
    assert.equal(c.isOpen(late, new Date('2026-06-01T18:00:00+05:30')), true);
    assert.equal(c.isOpen(late, new Date('2026-06-02T01:30:00+05:30')), true);
    assert.equal(c.isOpen(late, new Date('2026-06-02T02:00:00+05:30')), false);

    const u = mk({ city: closed.city, diet: 'nonveg', budget: 1000 });
    const badDish = [...c.D.values()].find(d => d.restaurant_id === closed.id);
    assert.throws(() => c.add(u, { dish_id: badDish.id, qty: 1 }), /RESTAURANT_CLOSED/);
  } finally {
    if (prev === undefined) delete process.env.ENFORCE_HOURS;
    else process.env.ENFORCE_HOURS = prev;
  }
});

test('one restaurant per cart enforcement', () => {
  const u = mk({ diet: 'nonveg', budget: 1000 });
  const r1 = [...c.R.values()].find(r => r.city === 'Bengaluru' && r.is_open);
  const r2 = [...c.R.values()].find(r => r.city === 'Bengaluru' && r.is_open && r.id !== r1.id);
  const d1 = [...c.D.values()].find(d => d.restaurant_id === r1.id);
  const d2 = [...c.D.values()].find(d => d.restaurant_id === r2.id);
  c.add(u, { dish_id: d1.id, qty: 1 });
  assert.throws(() => c.add(u, { dish_id: d2.id, qty: 1 }), err => {
    assert.match(err.message, /ONE_RESTAURANT_PER_CART/);
    assert.ok(err.message.includes(r1.name), 'expected current restaurant name in error');
    return true;
  });
  c.add(u, { dish_id: d1.id, qty: 0 });
  c.add(u, { dish_id: d2.id, qty: 1 });
  assert.equal(c.view(u).restaurant_id, r2.id);
});

test('order lifecycle, user isolation, cancel window, and usual orders', () => {
  const t0 = new Date('2026-06-01T19:00:00+05:30');
  const u = mk({ budget: 1000 });
  const other = mk({ budget: 1000 });
  const d = c.search(u, {}, t0).results[0];
  c.add(u, { dish_id: d.dish_id, qty: 2 }, t0);
  const p = c.preview(u, {}, t0);
  const o = c.place(u, { confirmation_id: p.confirmation_id }, t0);

  assert.equal(o.status, 'PLACED');
  assert.equal(c.track(u, { order_id: o.order_id }, new Date(t0.getTime() + 35_000)).status, 'ACCEPTED');
  assert.equal(c.track(u, { order_id: o.order_id }, new Date(t0.getTime() + 65_000)).status, 'PREPARING');
  assert.equal(c.track(u, { order_id: o.order_id }, new Date(t0.getTime() + 125_000)).status, 'OUT_FOR_DELIVERY');
  assert.equal(c.track(u, { order_id: o.order_id }, new Date(t0.getTime() + 185_000)).status, 'DELIVERED');

  // User B cannot read or cancel User A's order.
  assert.throws(() => c.track(other, { order_id: o.order_id }, t0), /NO_SUCH_ORDER/);
  assert.throws(() => c.cancel(other, { order_id: o.order_id }, t0), /NO_SUCH_ORDER/);

  // Cannot cancel after PREPARING.
  assert.throws(() => c.cancel(u, { order_id: o.order_id }, new Date(t0.getTime() + 65_000)), /TOO_LATE_TO_CANCEL/);

  // Usual order re-checks live safety.
  const usualBefore = c.usualOrders(u, t0);
  assert.equal(usualBefore[0].dish_id, d.dish_id);
  assert.equal(usualBefore[0].safe_and_open, true);

  // Cancel works while ACCEPTED.
  const cancelled = c.cancel(u, { order_id: o.order_id }, new Date(t0.getTime() + 35_000));
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.time_left_sec, 0);
});

test('genie automatically fails over from primary to fallback on 429 and cools down primary', async () => {
  const keys = [
    'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL',
    'FALLBACK_LLM_BASE_URL', 'FALLBACK_LLM_API_KEY', 'FALLBACK_LLM_MODEL',
  ];
  const savedEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const called = [];

  try {
    resetProviderCooldowns();
    process.env.LLM_BASE_URL = 'https://primary.test/v1';
    process.env.LLM_API_KEY = 'k1';
    process.env.LLM_MODEL = 'primary-model';
    process.env.FALLBACK_LLM_BASE_URL = 'https://fallback.test/v1';
    process.env.FALLBACK_LLM_API_KEY = 'k2';
    process.env.FALLBACK_LLM_MODEL = 'fallback-model';

    globalThis.fetch = async url => {
      called.push(url);
      if (url.startsWith('https://primary.test')) {
        return new Response('rate limit exceeded', {
          status: 429,
          headers: { 'retry-after': '30' },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'What cuisine would you like?' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const u = mk();
    const r1 = await chat(u, 'something nice');
    assert.equal(r1.provider, 'fallback:fallback-model');
    assert.match(r1.reply, /cuisine/i);
    assert.deepEqual(called, [
      'https://primary.test/v1/chat/completions',
      'https://fallback.test/v1/chat/completions',
    ]);

    // Next turn skips cooling-down primary and goes directly to fallback.
    called.length = 0;
    const r2 = await chat(u, 'surprise me');
    assert.equal(r2.provider, 'fallback:fallback-model');
    assert.deepEqual(called, ['https://fallback.test/v1/chat/completions']);

    // If fallback now hits 429 while primary is cooling, it immediately falls back to primary in the same call!
    let failFallback = true;
    globalThis.fetch = async url => {
      called.push(url);
      if (failFallback && url.startsWith('https://fallback.test')) {
        return new Response('quota exceeded', { status: 429, headers: { 'retry-after': '60' } });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Back on primary!' } }],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    called.length = 0;
    const r3 = await chat(u, 'hello again');
    assert.equal(r3.provider, 'primary:primary-model');
    assert.deepEqual(called, [
      'https://fallback.test/v1/chat/completions',
      'https://primary.test/v1/chat/completions',
    ]);
  } finally {
    globalThis.fetch = savedFetch;
    resetProviderCooldowns();
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test('genie coerces string exclude_allergens and diet aliases while rejecting unknown values', async () => {
  const keys = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'];
  const savedEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  let step = 0;

  try {
    resetProviderCooldowns();
    process.env.LLM_BASE_URL = 'https://mock.test/v1';
    process.env.LLM_API_KEY = 'k';
    process.env.LLM_MODEL = 'm';

    globalThis.fetch = async () => {
      step++;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'search_restaurants',
                    arguments: JSON.stringify({
                      exclude_allergens: 'peanuts, dairy',
                      diet: 'vegetarian',
                      max_price: 300,
                    }),
                  },
                }],
              },
            }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Found safe options.' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const u = mk({ diet: 'nonveg', budget: 500 });
    const r = await chat(u, 'veg no peanuts or dairy');
    assert.equal(r.trace[0].name, 'search_restaurants');
    assert.equal(r.trace[0].result.error, undefined);
    assert.equal(c.effectiveDiet(u), 'veg');
    assert.deepEqual(c.effectiveAllergens(u).sort(), ['dairy', 'peanut']);
    assert.throws(() => c.normalizeDiet('keto'), /BAD_DIET/);
  } finally {
    globalThis.fetch = savedFetch;
    resetProviderCooldowns();
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test('modelTools emits full JSON Schema properties and required fields (never empty)', () => {
  assert.ok(modelTools.length >= 7);
  const byName = Object.fromEntries(modelTools.map(t => [t.function.name, t.function.parameters]));
  assert.equal(byName.place_order, undefined);
  assert.equal(byName.search_restaurants.type, 'object');
  assert.ok(byName.search_restaurants.properties.min_spice);
  assert.ok(byName.search_restaurants.properties.exclude_allergens);
  assert.deepEqual(byName.search_restaurants.properties.diet.enum, c.DIETS);
  assert.deepEqual(byName.add_to_cart.required.sort(), ['dish_id', 'qty']);
  assert.equal(byName.add_to_cart.properties.qty.type, 'integer');
  assert.equal(JSON.stringify(modelTools).includes('9007199254740991'), false);
  assert.ok(byName.preview_order.properties.acknowledge_high_value);
});

test('auto-preview runs in code after add_to_cart and preserves high-value gate', async () => {
  const keys = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'];
  const savedEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const dish = findDish('Bengaluru', d => d.veg_type === 'veg' && d.allergens.length === 0 && d.price >= 220 && d.price <= 300);
  assert.ok(dish);

  const runMock = async (qty, u) => {
    let calls = 0;
    let lastReqBody = null;
    globalThis.fetch = async (url, init) => {
      calls++;
      lastReqBody = JSON.parse(init.body);
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'tc_add',
                  type: 'function',
                  function: { name: 'add_to_cart', arguments: JSON.stringify({ dish_id: dish.id, qty }) },
                }],
              },
            }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Preview ready.' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    const res = await chat(u, 'order it');
    return { res, calls, lastReqBody };
  };

  try {
    resetProviderCooldowns();
    process.env.LLM_BASE_URL = 'https://mock.test/v1';
    process.env.LLM_API_KEY = 'k';
    process.env.LLM_MODEL = 'm';

    // Normal order: auto-preview runs in code -> only 2 LLM calls (no 3rd preview call!)
    const u1 = mk({ budget: 500 });
    const normal = await runMock(1, u1);
    assert.equal(normal.calls, 2);
    assert.deepEqual(normal.res.trace.map(t => t.name), ['add_to_cart', 'preview_order']);
    assert.equal(normal.res.pending_confirmation, true);
    assert.ok(normal.lastReqBody.messages.at(-1).content.includes('auto_preview'));
    assert.ok(normal.lastReqBody.messages.at(-1).content.includes('[issued]'));

    // High-value order (>₹2,000): auto-preview still blocks without issuing confirmation_id!
    const u2 = mk({ budget: 500 });
    const qtyOver2k = Math.floor(2000 / dish.price) + 1;
    const high = await runMock(qtyOver2k, u2);
    assert.equal(high.calls, 2);
    assert.equal(high.res.pending_confirmation, false);
    assert.ok(high.lastReqBody.messages.at(-1).content.includes('needs_high_value_ack'));
  } finally {
    globalThis.fetch = savedFetch;
    resetProviderCooldowns();
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test('getProviders expands comma-separated models across primary, fallback, and fallback2', () => {
  const list = getProviders({
    LLM_BASE_URL: 'https://p1.test/v1',
    LLM_API_KEY: 'k1',
    LLM_MODEL: 'm1, m2',
    FALLBACK_LLM_BASE_URL: 'https://p2.test/v1',
    FALLBACK_LLM_API_KEY: 'k2',
    FALLBACK_LLM_MODEL: 'm3',
    FALLBACK2_LLM_BASE_URL: 'https://p3.test/v1',
    FALLBACK2_LLM_API_KEY: 'k3',
    FALLBACK2_LLM_MODEL: 'm4, m5',
  });
  assert.deepEqual(
    list.map(p => `${p.name}:${p.model}`),
    ['primary:m1', 'primary:m2', 'fallback:m3', 'fallback2:m4', 'fallback2:m5']
  );
});

test('genie strips provider-specific reasoning_content before re-sending history', async () => {
  const keys = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'];
  const savedEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  let step = 0;
  let seenBodies = [];

  try {
    resetProviderCooldowns();
    process.env.LLM_BASE_URL = 'https://mock.test/v1';
    process.env.LLM_API_KEY = 'k';
    process.env.LLM_MODEL = 'm';

    globalThis.fetch = async (url, init) => {
      step++;
      seenBodies.push(JSON.parse(init.body));
      if (step === 1) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                reasoning_content: 'internal provider thought',
                extra_content: { thought_signature: 'abc' },
                tool_calls: [{ id: 't1', type: 'function', function: { name: 'view_cart', arguments: '{}' } }],
              },
            }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Cart is empty.' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const u = mk();
    await chat(u, 'show cart');
    const serialized = JSON.stringify(seenBodies[1].messages);
    assert.equal(serialized.includes('reasoning_content'), false);
    assert.equal(serialized.includes('extra_content'), false);
  } finally {
    globalThis.fetch = savedFetch;
    resetProviderCooldowns();
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test('getTimeOfDayIST classifies meal slots and chat includes get_usual_orders & get_context', () => {
  assert.equal(getTimeOfDayIST(new Date('2026-06-01T08:00:00+05:30')).meal_slot, 'breakfast');
  assert.equal(getTimeOfDayIST(new Date('2026-06-01T13:00:00+05:30')).meal_slot, 'lunch');
  assert.equal(getTimeOfDayIST(new Date('2026-06-01T17:00:00+05:30')).meal_slot, 'evening snack');
  assert.equal(getTimeOfDayIST(new Date('2026-06-01T20:30:00+05:30')).meal_slot, 'dinner');
  assert.equal(getTimeOfDayIST(new Date('2026-06-02T00:30:00+05:30')).meal_slot, 'late night');

  const names = modelTools.map(t => t.function.name);
  assert.ok(names.includes('get_usual_orders'));
  assert.ok(names.includes('get_context'));
  assert.equal(names.includes('place_order'), false);
});

test('group ordering enforces combined allergen union, strictest diet, conflict check, and host-only confirmation', () => {
  const host = mk({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const other = mk({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
  const g = grp.createGroup(host, { name: 'Team Lunch' });

  // Find a restaurant with both a safe jain dairy-free dish and a dairy dish.
  const rest = [...c.R.values()].find(r => r.city === 'Bengaluru' && r.is_open &&
    [...c.D.values()].some(d => d.restaurant_id === r.id && d.veg_type === 'veg' && d.jain_friendly && !d.allergens.includes('dairy') && !d.allergens.includes('peanut')) &&
    [...c.D.values()].some(d => d.restaurant_id === r.id && d.allergens.includes('dairy'))
  );
  assert.ok(rest);
  const safeDish = [...c.D.values()].find(d => d.restaurant_id === rest.id && d.veg_type === 'veg' && d.jain_friendly && !d.allergens.includes('dairy') && !d.allergens.includes('peanut'));
  const dairyDish = [...c.D.values()].find(d => d.restaurant_id === rest.id && d.allergens.includes('dairy'));

  // Host adds dairy dish first (allowed before dairy-allergic guest joins).
  grp.addGroupItem(g.code, { dish_id: dairyDish.id, qty: 1, added_by: 'Host' });

  // Guest joins with Jain diet + dairy allergy -> flags existing dairy item as conflict!
  const joined = grp.joinGroup(g.code, { name: 'Asha', diet: 'jain', allergens: ['dairy'] });
  assert.equal(joined.group.combined_constraints.diet, 'jain');
  assert.deepEqual(joined.group.combined_constraints.allergens, ['dairy', 'peanut']);
  assert.ok(joined.group.conflicts.length === 1);

  // Preview blocked while conflict exists.
  assert.throws(() => grp.previewGroup(g.code, host), /GROUP_CONFLICT/);
  // Adding another dairy dish is blocked immediately.
  assert.throws(() => grp.addGroupItem(g.code, { dish_id: dairyDish.id, qty: 2, added_by: 'Asha' }), /GROUP_ALLERGEN_BLOCKED/);

  // Remove conflict and add safe dish.
  grp.addGroupItem(g.code, { dish_id: dairyDish.id, qty: 0, added_by: 'Host' });
  grp.addGroupItem(g.code, { dish_id: safeDish.id, qty: 1, added_by: 'Asha' });

  // Non-host cannot preview or place.
  assert.throws(() => grp.previewGroup(g.code, other), /HOST_ONLY/);

  // Host previews and places cleanly; order appears in host order history.
  const prev = grp.previewGroup(g.code, host);
  assert.ok(prev.confirmation_id);
  const placed = grp.placeGroup(g.code, host, { confirmation_id: prev.confirmation_id });
  assert.equal(placed.group.status, 'PLACED');
  assert.equal(placed.order.status, 'PLACED');
  assert.ok(c.listOrders(host).some(o => o.order_id === placed.order.order_id));
  assert.throws(() => grp.placeGroup(g.code, host, { confirmation_id: prev.confirmation_id }), /INVALID_OR_EXPIRED_CONFIRMATION/);
});
