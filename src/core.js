import fs from 'node:fs';
import crypto from 'node:crypto';

const load = f => JSON.parse(fs.readFileSync(new URL(`../data/${f}.json`, import.meta.url)));

export const R = new Map(load('restaurants').map(r => [r.id, r]));
export const D = new Map(load('dishes').map(d => [d.id, d]));

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const DIET_RANK = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
export const SPEED_KMPH = 20;
export const HIGH_VALUE_LIMIT = 2000;
export const CONFIRM_TTL_MS = 300_000;

export const ALLERGEN_ALIASES = {
  dairy: ['dairy'], milk: ['dairy'], cheese: ['dairy'], paneer: ['dairy'],
  butter: ['dairy'], ghee: ['dairy'], cream: ['dairy'], curd: ['dairy'],
  yogurt: ['dairy'], yoghurt: ['dairy'], lactose: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'], flour: ['gluten'],
  barley: ['gluten'], rye: ['gluten'],
  soy: ['soy'], soya: ['soy'], tofu: ['soy'], soybean: ['soy'],
  soybeans: ['soy'], 'soy sauce': ['soy'],
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'],
  tree_nut: ['tree_nut'], tree_nuts: ['tree_nut'], 'tree nut': ['tree_nut'],
  'tree nuts': ['tree_nut'], almond: ['tree_nut'], almonds: ['tree_nut'],
  cashew: ['tree_nut'], cashews: ['tree_nut'], walnut: ['tree_nut'],
  walnuts: ['tree_nut'], pistachio: ['tree_nut'], pistachios: ['tree_nut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'],
  egg: ['egg'], eggs: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], 'shell fish': ['shellfish'], prawn: ['shellfish'],
  prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'],
  lobster: ['shellfish'],
};

const users = new Map();
const tokens = new Map();
const orders = new Map();
const accounts = new Map();

const id = (bytes = 24) => crypto.randomBytes(bytes).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEqHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
};
const hashPassword = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');

export function fail(code, detail) {
  const err = new Error(detail ? `${code}: ${detail}` : code);
  err.code = code;
  throw err;
}

export const DIET_ALIASES = {
  veg: 'veg', vegetarian: 'veg', veggie: 'veg', 'pure veg': 'veg',
  jain: 'jain', 'jain veg': 'jain', 'jain vegetarian': 'jain',
  eggetarian: 'eggetarian', eggitarian: 'eggetarian', egg: 'eggetarian',
  nonveg: 'nonveg', 'non-veg': 'nonveg', 'non veg': 'nonveg',
  'non vegetarian': 'nonveg', 'non-vegetarian': 'nonveg',
};

export function normalizeDiet(diet) {
  if (typeof diet !== 'string') fail('BAD_DIET', `Allowed: ${DIETS.join(', ')}`);
  const key = diet.trim().toLowerCase().replace(/\s+/g, ' ');
  const mapped = DIET_ALIASES[key];
  if (!mapped) fail('BAD_DIET', `Unknown diet "${diet}". Allowed: ${DIETS.join(', ')}`);
  return mapped;
}

export function normalizeAllergens(input = []) {
  if (typeof input === 'string') {
    input = input.split(',').map(s => s.trim()).filter(Boolean);
  }
  if (!Array.isArray(input)) fail('BAD_ALLERGEN', `Expected an array. Allowed: ${ALLERGENS.join(', ')}`);
  const out = new Set();
  for (const raw of input) {
    if (typeof raw !== 'string') fail('BAD_ALLERGEN', `Invalid allergen value. Allowed: ${ALLERGENS.join(', ')}`);
    const key = raw.trim().toLowerCase().replace(/-/g, '_');
    const mapped = ALLERGEN_ALIASES[key] || ALLERGEN_ALIASES[key.replace(/_/g, ' ')];
    if (!mapped) fail('BAD_ALLERGEN', `Unknown allergen "${raw}". Allowed: ${ALLERGENS.join(', ')}`);
    for (const a of mapped) out.add(a);
  }
  return [...out];
}

function cityRestaurants(city) {
  const here = [...R.values()].filter(r => r.city === city);
  if (!here.length) fail('BAD_CITY', `Unknown city "${city}". Allowed: ${[...new Set([...R.values()].map(r => r.city))].join(', ')}`);
  return here;
}

function avgCoords(here) {
  return {
    lat: here.reduce((s, r) => s + r.lat, 0) / here.length,
    lng: here.reduce((s, r) => s + r.lng, 0) / here.length,
  };
}

function validateBudget(budget) {
  const b = Number(budget);
  if (!Number.isFinite(b) || b <= 0) fail('BAD_BUDGET', 'Budget must be a positive number');
  return Math.round(b);
}

function validateCoord(val, min, max, label) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) fail('BAD_COORDS', `Invalid ${label}`);
  return n;
}

export function createUser({ diet, allergens = [], city, budget = 500, lat, lng, address } = {}) {
  const normDiet = normalizeDiet(diet);
  const normAllergens = normalizeAllergens(allergens);
  const here = cityRestaurants(city);
  const avg = avgCoords(here);
  const u = {
    id: id(),
    diet: normDiet,
    allergens: normAllergens,
    city,
    budget: validateBudget(budget),
    lat: lat === undefined || lat === null ? avg.lat : validateCoord(lat, -90, 90, 'lat'),
    lng: lng === undefined || lng === null ? avg.lng : validateCoord(lng, -180, 180, 'lng'),
    address: typeof address === 'string' && address.trim() ? address.trim().slice(0, 200) : `${city} centre`,
    cart: {},
    limits: { allergens: [], diet: null, max_total: null },
    conf: null,
    asked: null,
  };
  users.set(u.id, u);
  return u;
}

export function getProfile(u) {
  return {
    id: u.id,
    email: u.email || null,
    diet: u.diet,
    allergens: [...u.allergens],
    city: u.city,
    budget: u.budget,
    address: u.address,
    lat: u.lat,
    lng: u.lng,
  };
}

export function updateProfile(u, patch = {}) {
  const nextCity = patch.city ?? u.city;
  const here = cityRestaurants(nextCity);
  const cityChanged = nextCity !== u.city;
  if (patch.diet !== undefined) {
    u.diet = normalizeDiet(patch.diet);
  }
  if (patch.allergens !== undefined) {
    u.allergens = normalizeAllergens(patch.allergens);
  }
  if (patch.budget !== undefined) {
    u.budget = validateBudget(patch.budget);
  }
  if (cityChanged) {
    u.city = nextCity;
    if (patch.lat === undefined && patch.lng === undefined) {
      const avg = avgCoords(here);
      u.lat = avg.lat;
      u.lng = avg.lng;
    }
    if (patch.address === undefined) u.address = `${nextCity} centre`;
    u.cart = {};
  }
  if (patch.lat !== undefined) u.lat = validateCoord(patch.lat, -90, 90, 'lat');
  if (patch.lng !== undefined) u.lng = validateCoord(patch.lng, -180, 180, 'lng');
  if (patch.address !== undefined) {
    if (typeof patch.address !== 'string' || !patch.address.trim()) fail('BAD_ADDRESS', 'Address cannot be empty');
    u.address = patch.address.trim().slice(0, 200);
  }
  u.conf = null;
  u.asked = null;
  return getProfile(u);
}

export const issueToken = u => {
  const t = id(32);
  tokens.set(sha(t), u.id);
  return t;
};

export const userByToken = t => (typeof t === 'string' && t ? users.get(tokens.get(sha(t))) : undefined);

function normEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail('BAD_EMAIL', 'Please enter a valid email address');
  return e;
}

export function signup({ email, password, ...p } = {}) {
  const e = normEmail(email);
  if (typeof password !== 'string' || password.length < 8) fail('BAD_PASSWORD', 'Need an 8+ character password');
  if (accounts.has(e)) fail('EMAIL_EXISTS', 'Email already used');
  const u = createUser(p);
  u.email = e;
  const salt = id();
  accounts.set(e, { salt, h: hashPassword(password, salt), uid: u.id });
  return issueToken(u);
}

export function login({ email, password } = {}) {
  const e = normEmail(email);
  const a = accounts.get(e);
  if (!a || !safeEqHex(hashPassword(String(password ?? ''), a.salt), a.h)) fail('BAD_CREDENTIALS', 'Wrong email or password');
  return issueToken(users.get(a.uid));
}

export function dietAllows(diet, d) {
  if (diet === 'jain') return d.veg_type === 'veg' && Boolean(d.jain_friendly);
  if (diet === 'veg') return d.veg_type === 'veg';
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  return true;
}

export function effectiveDiet(u) {
  const base = u.diet;
  const session = u.limits?.diet;
  if (session && DIET_RANK[session] > DIET_RANK[base]) return session;
  return base;
}

export function effectiveAllergens(u) {
  return [...new Set([...(u.allergens || []), ...(u.limits?.allergens || [])])];
}

export function violations(u, d) {
  const out = [];
  if (!dietAllows(effectiveDiet(u), d)) out.push('DIET');
  const blocked = effectiveAllergens(u);
  for (const a of d.allergens) {
    if (blocked.includes(a)) out.push(`ALLERGEN:${a}`);
  }
  return out;
}

export const allowed = (u, d) => violations(u, d).length === 0;

// Session limits from chat can only tighten the saved profile, never relax it.
export function restrict(u, { exclude_allergens, diet, max_total } = {}) {
  if (exclude_allergens !== undefined) {
    for (const a of normalizeAllergens(exclude_allergens)) {
      if (!u.limits.allergens.includes(a)) u.limits.allergens.push(a);
    }
  }
  if (diet !== undefined) {
    const normDiet = normalizeDiet(diet);
    const current = u.limits.diet || u.diet;
    if (DIET_RANK[normDiet] > DIET_RANK[current]) u.limits.diet = normDiet;
  }
  if (max_total !== undefined) {
    const m = validateBudget(max_total);
    u.limits.max_total = u.limits.max_total === null ? m : Math.min(u.limits.max_total, m);
  }
}

export function isOpen(r, now = new Date()) {
  if (!r?.is_open) return false;
  if (process.env.ENFORCE_HOURS !== '1') return true;
  const ist = new Date(now.getTime() + 19_800_000).toISOString().slice(11, 16);
  const [open, close] = r.open_hours.split('-');
  return open < close ? ist >= open && ist < close : ist >= open || ist < close;
}

export const etaMinutes = (prep, km) => Math.ceil(prep + (km / SPEED_KMPH) * 60);

export function distanceKm(u, r) {
  const rad = x => (x * Math.PI) / 180;
  const h =
    Math.sin(rad(r.lat - u.lat) / 2) ** 2 +
    Math.cos(rad(u.lat)) * Math.cos(rad(r.lat)) * Math.sin(rad(r.lng - u.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function eta(u, r, prep) {
  return etaMinutes(prep, distanceKm(u, r));
}

const pubDish = (u, d) => ({
  dish_id: d.id,
  name: d.name,
  price: d.price,
  spice: d.spice_level,
  veg_type: d.veg_type,
  jain_friendly: Boolean(d.jain_friendly),
  allergens: d.allergens,
  rating: d.rating,
  eta_min: eta(u, R.get(d.restaurant_id), d.prep_minutes),
});

// Restaurant description is NEVER exposed to tools or models (prompt injection defense).
const pubRest = r => ({
  restaurant_id: r.id,
  name: r.name,
  cuisine: r.cuisine,
  rating: r.rating,
});

export function search(u, f = {}, now = new Date()) {
  restrict(u, { exclude_allergens: f.exclude_allergens, diet: f.diet });
  const q = String(f.query || '').trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const cuisine = f.cuisine ? String(f.cuisine).trim().toLowerCase() : null;
  const maxPrice = f.max_price ?? u.budget;
  const minRating = f.min_rating ?? 0;
  const minSpice = f.min_spice ?? 0;
  const maxSpice = f.max_spice ?? 5;
  const maxEta = f.max_eta ?? 999;

  if (minSpice > maxSpice) fail('BAD_FILTER', 'min_spice cannot exceed max_spice');

  const counts = {
    city_open: 0,
    diet_allergen: 0,
    query: 0,
    cuisine: 0,
    veg_only: 0,
    price: 0,
    rating: 0,
    spice: 0,
    eta: 0,
  };

  const matched = [];
  for (const d of D.values()) {
    const r = R.get(d.restaurant_id);
    if (r.city !== u.city || !isOpen(r, now)) continue;
    counts.city_open++;
    if (!allowed(u, d)) continue;
    counts.diet_allergen++;
    if (qTokens.length) {
      const hay = `${d.name} ${r.name} ${r.cuisine}`.toLowerCase();
      if (!qTokens.every(tok => hay.includes(tok))) continue;
    }
    counts.query++;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine) continue;
    counts.cuisine++;
    if (f.veg_only && d.veg_type !== 'veg') continue;
    counts.veg_only++;
    if (d.price > maxPrice) continue;
    counts.price++;
    if (r.rating < minRating) continue;
    counts.rating++;
    if (d.spice_level < minSpice || d.spice_level > maxSpice) continue;
    counts.spice++;
    const x = pubDish(u, d);
    if (x.eta_min > maxEta) continue;
    counts.eta++;
    matched.push({
      ...x,
      restaurant_id: r.id,
      restaurant_name: r.name,
      cuisine: r.cuisine,
      restaurant_rating: r.rating,
    });
  }

  matched.sort((a, b) => b.rating - a.rating || a.price - b.price);
  const top = matched.slice(0, 10);

  const grouped = new Map();
  for (const item of top) {
    if (!grouped.has(item.restaurant_id)) {
      grouped.set(item.restaurant_id, {
        restaurant_id: item.restaurant_id,
        name: item.restaurant_name,
        cuisine: item.cuisine,
        rating: item.restaurant_rating,
        dishes: [],
      });
    }
    const { restaurant_rating, restaurant_name, cuisine: _c, ...dish } = item;
    grouped.get(item.restaurant_id).dishes.push(dish);
  }

  let empty_reason = null;
  if (!top.length) {
    if (counts.city_open === 0) empty_reason = `No open restaurants in ${u.city} right now.`;
    else if (counts.diet_allergen === 0) empty_reason = `All open dishes in ${u.city} were filtered out by your ${effectiveDiet(u)} diet / allergen limits.`;
    else if (qTokens.length && counts.query === 0) empty_reason = `No safe open dish or restaurant matched "${f.query}".`;
    else if (cuisine && counts.cuisine === 0) empty_reason = `No safe open matches for cuisine "${f.cuisine}".`;
    else if (f.veg_only && counts.veg_only === 0) empty_reason = 'veg_only filter removed all remaining dishes.';
    else if (counts.price === 0) empty_reason = `max_price ₹${maxPrice} removed all remaining dishes.`;
    else if (counts.rating === 0) empty_reason = `min_rating ${minRating} removed all remaining dishes.`;
    else if (counts.spice === 0) empty_reason = `Spice range ${minSpice}-${maxSpice} removed all remaining dishes.`;
    else if (counts.eta === 0) empty_reason = `max_eta ${maxEta} min removed all remaining dishes.`;
  }

  return {
    results: top,
    restaurants: [...grouped.values()],
    total_matches: matched.length,
    ...(empty_reason ? { empty_reason } : {}),
  };
}

export function menu(u, { restaurant_id } = {}, now = new Date()) {
  const r = R.get(restaurant_id);
  if (!r || r.city !== u.city) fail('NOT_FOUND_IN_YOUR_CITY', `Restaurant "${restaurant_id}" was not found in ${u.city}`);
  const all = [...D.values()].filter(d => d.restaurant_id === r.id);
  const safe = all.filter(d => allowed(u, d)).map(d => pubDish(u, d));
  return {
    ...pubRest(r),
    open: isOpen(r, now),
    open_hours: r.open_hours,
    hidden_count: all.length - safe.length,
    dishes: safe,
  };
}

export function view(u) {
  const entries = Object.entries(u.cart);
  const items = entries.map(([k, qty]) => {
    const d = D.get(k);
    return { ...pubDish(u, d), restaurant_id: d.restaurant_id, qty };
  });
  const restId = items.length ? items[0].restaurant_id : null;
  const rest = restId ? R.get(restId) : null;
  return {
    items,
    restaurant_id: restId,
    restaurant_name: rest ? rest.name : null,
    total: items.reduce((s, i) => s + i.price * i.qty, 0),
    eta_min: items.length ? Math.max(...items.map(i => i.eta_min)) : 0,
    address: u.address,
    max_total: u.limits?.max_total ?? null,
  };
}

export function add(u, { dish_id, qty, exclude_allergens, diet, max_total } = {}, now = new Date()) {
  restrict(u, { exclude_allergens, diet, max_total });
  u.conf = null;
  if (qty === 0) {
    delete u.cart[dish_id];
    if (!Object.keys(u.cart).length) u.asked = null;
    return view(u);
  }
  const d = D.get(dish_id);
  if (!d) fail('NO_SUCH_DISH', `Dish "${dish_id}" does not exist`);
  const r = R.get(d.restaurant_id);
  if (r.city !== u.city) fail('OUT_OF_CITY', `${r.name} is in ${r.city}, not ${u.city}`);
  if (!isOpen(r, now)) fail('RESTAURANT_CLOSED', `${r.name} is currently closed`);
  const v = violations(u, d);
  if (v.length) fail('ALLERGEN_BLOCKED', `${d.name} blocked (${v.join(', ')})`);
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) fail('BAD_QTY', 'Quantity must be an integer between 0 and 50');
  if (Object.keys(u.cart).some(k => D.get(k).restaurant_id !== r.id)) {
    const curRestId = D.get(Object.keys(u.cart)[0])?.restaurant_id;
    const curRest = curRestId ? R.get(curRestId) : null;
    const curLabel = curRest ? `${curRest.name} (${curRest.id})` : 'another restaurant';
    fail(
      'ONE_RESTAURANT_PER_CART',
      `Cart already has items from ${curLabel}. Ask the user before switching to ${r.name}, or remove existing items with qty 0 first`
    );
  }

  const nextCart = { ...u.cart, [dish_id]: qty };
  const nextTotal = Object.entries(nextCart).reduce((s, [k, q]) => s + D.get(k).price * q, 0);
  if (u.limits.max_total !== null && nextTotal > u.limits.max_total) {
    fail('OVER_BUDGET', `Cart total ₹${nextTotal} would exceed your limit of ₹${u.limits.max_total}`);
  }
  u.cart = nextCart;
  return view(u);
}

const cartHash = u => sha(JSON.stringify([
  Object.entries(u.cart).sort(([a], [b]) => a.localeCompare(b)),
  u.address,
  view(u).total,
]));

function check(u, now = new Date()) {
  const c = view(u);
  if (!c.items.length) fail('CART_EMPTY', 'Your cart is empty');
  for (const k of Object.keys(u.cart)) {
    const d = D.get(k);
    const v = violations(u, d);
    if (v.length) fail('ALLERGEN_BLOCKED', `${d.name} blocked (${v.join(', ')})`);
    const r = R.get(d.restaurant_id);
    if (!isOpen(r, now)) fail('RESTAURANT_CLOSED', `${r.name} is currently closed`);
  }
  if (u.limits.max_total !== null && c.total > u.limits.max_total) {
    fail('OVER_BUDGET', `Cart total ₹${c.total} exceeds your limit of ₹${u.limits.max_total}`);
  }
  return c;
}

export function preview(u, { acknowledge_high_value } = {}, now = new Date()) {
  const c = check(u, now);
  const hash = cartHash(u);
  if (c.total > HIGH_VALUE_LIMIT && !(acknowledge_high_value && u.asked === hash)) {
    u.asked = hash;
    u.conf = null;
    return { ...c, needs_high_value_ack: true };
  }
  const cid = id();
  const exp = now.getTime() + CONFIRM_TTL_MS;
  u.conf = { h: sha(cid), uid: u.id, cart: hash, total: c.total, exp, used: false };
  return { ...c, confirmation_id: cid, expires_at: new Date(exp).toISOString() };
}

export function place(u, { confirmation_id } = {}, now = new Date()) {
  const c = u.conf;
  const nowMs = now.getTime();
  if (
    !c ||
    c.used ||
    c.uid !== u.id ||
    typeof confirmation_id !== 'string' ||
    !safeEqHex(sha(confirmation_id), c.h) ||
    nowMs > c.exp ||
    c.cart !== cartHash(u)
  ) {
    fail('INVALID_OR_EXPIRED_CONFIRMATION', 'Run preview_order and confirm again');
  }
  const snapshot = check(u, now);
  c.used = true;
  u.conf = null;
  u.asked = null;
  const o = {
    order_id: id(6),
    uid: u.id,
    restaurant_id: snapshot.restaurant_id,
    restaurant_name: snapshot.restaurant_name,
    items: snapshot.items.map(({ dish_id, name, price, qty }) => ({ dish_id, name, price, qty })),
    total: snapshot.total,
    address: snapshot.address,
    eta_min: snapshot.eta_min,
    placed: nowMs,
    cancelled_at: null,
  };
  orders.set(o.order_id, o);
  u.cart = {};
  u.limits = { allergens: [], diet: null, max_total: null };
  return track(u, { order_id: o.order_id }, now);
}

const ownOrder = (u, orderId) => {
  const o = orders.get(orderId);
  if (!o || o.uid !== u.id) fail('NO_SUCH_ORDER', `Order "${orderId}" not found`);
  return o;
};

export function orderStatus(o, nowMs = Date.now()) {
  if (o.cancelled_at) return 'CANCELLED';
  const s = (nowMs - o.placed) / 1000;
  if (s < 30) return 'PLACED';
  if (s < 60) return 'ACCEPTED';
  if (s < 120) return 'PREPARING';
  if (s < 180) return 'OUT_FOR_DELIVERY';
  return 'DELIVERED';
}

export function track(u, { order_id } = {}, now = new Date()) {
  const o = ownOrder(u, order_id);
  const nowMs = now.getTime();
  const status = orderStatus(o, nowMs);
  const elapsedSec = Math.max(0, (nowMs - o.placed) / 1000);
  const time_left_sec = status === 'CANCELLED' || status === 'DELIVERED' ? 0 : Math.max(0, Math.ceil(180 - elapsedSec));
  return {
    order_id: o.order_id,
    status,
    total: o.total,
    eta_min: o.eta_min,
    time_left_sec,
    address: o.address,
    restaurant_name: o.restaurant_name,
    items: o.items,
    placed_at: new Date(o.placed).toISOString(),
    cancelled_at: o.cancelled_at ? new Date(o.cancelled_at).toISOString() : null,
  };
}

export function listOrders(u, now = new Date()) {
  return [...orders.values()]
    .filter(o => o.uid === u.id)
    .sort((a, b) => b.placed - a.placed)
    .map(o => track(u, { order_id: o.order_id }, now));
}

export function cancel(u, { order_id } = {}, now = new Date()) {
  const o = ownOrder(u, order_id);
  const status = orderStatus(o, now.getTime());
  if (!['PLACED', 'ACCEPTED'].includes(status)) {
    fail('TOO_LATE_TO_CANCEL', `Cannot cancel order in status ${status}`);
  }
  o.cancelled_at = now.getTime();
  return track(u, { order_id }, now);
}

// G2: Suggest the user's most ordered past items, re-checking live safety rules.
export const hashToken = t => sha(t);

export const getAccountByEmail = email => (email ? accounts.get(normEmail(email)) : undefined);

export const getRawOrder = orderId => orders.get(orderId);

export function createOrderRecord({ uid, restaurant_id, restaurant_name, items, total, address, eta_min }, now = new Date()) {
  const o = {
    order_id: id(6),
    uid,
    restaurant_id,
    restaurant_name,
    items: items.map(({ dish_id, name, price, qty }) => ({ dish_id, name, price, qty })),
    total,
    address,
    eta_min,
    placed: now.getTime(),
    cancelled_at: null,
  };
  orders.set(o.order_id, o);
  return track(users.get(uid), { order_id: o.order_id }, now);
}

export function hydrateState({ users: uList = [], tokens: tList = [], orders: oList = [] } = {}) {
  for (const u of uList) {
    const { account, ...user } = u;
    users.set(user.id, user);
    if (account && user.email) accounts.set(user.email, account);
  }
  for (const t of tList) tokens.set(t.hash, t.uid);
  for (const o of oList) orders.set(o.order_id, o);
}

export function listCuisines(city) {
  const set = new Set();
  for (const r of R.values()) {
    if (!city || r.city === city) set.add(r.cuisine);
  }
  return [...set].sort();
}

export function listRestaurants(u, f = {}, now = new Date()) {
  const q = String(f.query || '').trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const cuisine = f.cuisine ? String(f.cuisine).trim().toLowerCase() : null;
  const maxPrice = f.max_price !== undefined && f.max_price !== '' ? Number(f.max_price) : null;
  const minSpice = f.min_spice !== undefined && f.min_spice !== '' ? Number(f.min_spice) : null;
  const maxEta = f.max_eta !== undefined && f.max_eta !== '' ? Number(f.max_eta) : null;
  const vegOnly = f.veg_only === true || f.veg_only === 'true' || f.veg_only === '1';
  const jainOnly = f.jain_only === true || f.jain_only === 'true' || f.jain_only === '1';
  const openOnly = f.open_only === true || f.open_only === 'true' || f.open_only === '1';

  const dishesByRest = new Map();
  for (const d of D.values()) {
    if (!dishesByRest.has(d.restaurant_id)) dishesByRest.set(d.restaurant_id, []);
    dishesByRest.get(d.restaurant_id).push(d);
  }

  const out = [];
  for (const r of R.values()) {
    if (r.city !== u.city) continue;
    const open = isOpen(r, now);
    if (openOnly && !open) continue;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine) continue;

    const allDishes = dishesByRest.get(r.id) || [];
    const safeDishes = allDishes.filter(d => allowed(u, d));
    const filteredDishes = safeDishes.filter(d => {
      if (vegOnly && d.veg_type !== 'veg') return false;
      if (jainOnly && !(d.veg_type === 'veg' && d.jain_friendly)) return false;
      if (maxPrice !== null && Number.isFinite(maxPrice) && d.price > maxPrice) return false;
      if (minSpice !== null && Number.isFinite(minSpice) && d.spice_level < minSpice) return false;
      if (maxEta !== null && Number.isFinite(maxEta) && eta(u, r, d.prep_minutes) > maxEta) return false;
      return true;
    });

    if (qTokens.length) {
      const restMatch = qTokens.every(tok => `${r.name} ${r.cuisine}`.toLowerCase().includes(tok));
      const dishMatches = filteredDishes.filter(d =>
        qTokens.every(tok => `${d.name} ${r.name} ${r.cuisine}`.toLowerCase().includes(tok))
      );
      if (!restMatch && !dishMatches.length) continue;
    } else if ((vegOnly || jainOnly || maxPrice !== null || minSpice !== null || maxEta !== null) && !filteredDishes.length) {
      continue;
    }

    const etas = filteredDishes.length ? filteredDishes.map(d => eta(u, r, d.prep_minutes)) : [eta(u, r, 15)];
    const prices = safeDishes.map(d => d.price);
    out.push({
      restaurant_id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      city: r.city,
      rating: r.rating,
      open,
      open_hours: r.open_hours,
      price_band: r.price_band,
      eta_min: Math.min(...etas),
      min_price: prices.length ? Math.min(...prices) : null,
      safe_dish_count: safeDishes.length,
      matching_dish_count: filteredDishes.length,
      hidden_count: allDishes.length - safeDishes.length,
      top_dishes: filteredDishes
        .sort((a, b) => b.rating - a.rating)
        .slice(0, 3)
        .map(d => d.name),
    });
  }

  out.sort((a, b) => Number(b.open) - Number(a.open) || b.rating - a.rating || a.eta_min - b.eta_min);
  return {
    city: u.city,
    cuisines: listCuisines(u.city),
    restaurants: out,
  };
}

export function usualOrders(u, now = new Date()) {
  const counts = new Map();
  for (const o of orders.values()) {
    if (o.uid !== u.id || o.cancelled_at) continue;
    for (const item of o.items) {
      counts.set(item.dish_id, (counts.get(item.dish_id) || 0) + item.qty);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([dish_id, times_ordered]) => {
      const d = D.get(dish_id);
      if (!d) return null;
      const r = R.get(d.restaurant_id);
      const blocked = violations(u, d);
      const open = r.city === u.city && isOpen(r, now);
      return {
        ...pubDish(u, d),
        restaurant_id: r.id,
        restaurant_name: r.name,
        times_ordered,
        safe_and_open: blocked.length === 0 && open,
        blocked_reasons: [...blocked, ...(open ? [] : ['RESTAURANT_CLOSED'])],
      };
    })
    .filter(Boolean);
}
