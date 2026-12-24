import crypto from 'node:crypto';
import * as c from './core.js';

const groups = new Map();

const codeId = () => `grp_${crypto.randomBytes(5).toString('hex')}`;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEqHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
};

export function combinedConstraints(g) {
  let strictest = 'nonveg';
  const allergens = new Set();
  for (const m of g.members) {
    if (c.DIET_RANK[m.diet] > c.DIET_RANK[strictest]) strictest = m.diet;
    for (const a of m.allergens || []) allergens.add(a);
  }
  return { diet: strictest, allergens: [...allergens].sort() };
}

function groupViolations(g, dish) {
  const cc = combinedConstraints(g);
  const out = [];
  if (!c.dietAllows(cc.diet, dish)) out.push('DIET');
  for (const a of dish.allergens || []) {
    if (cc.allergens.includes(a)) out.push(`ALLERGEN:${a}`);
  }
  return out;
}

function findConflicts(g) {
  const conflicts = [];
  for (const item of g.items) {
    const d = c.D.get(item.dish_id);
    if (!d) continue;
    const v = groupViolations(g, d);
    if (v.length) conflicts.push({ dish_id: item.dish_id, name: d.name, added_by: item.added_by, reasons: v });
  }
  return conflicts;
}

function groupCartHash(g) {
  const sorted = [...g.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id) || a.added_by.localeCompare(b.added_by))
    .map(i => [i.dish_id, i.qty, i.added_by]);
  const cc = combinedConstraints(g);
  return sha(JSON.stringify([sorted, g.address, cc.diet, cc.allergens]));
}

export function createGroup(hostUser, { name, restaurant_id } = {}) {
  let rest = null;
  if (restaurant_id) {
    rest = c.R.get(restaurant_id);
    if (!rest || rest.city !== hostUser.city) c.fail('NOT_FOUND_IN_YOUR_CITY', `Restaurant "${restaurant_id}" not found in ${hostUser.city}`);
  }
  const code = codeId();
  const hostName = hostUser.email ? hostUser.email.split('@')[0] : 'Host';
  const g = {
    code,
    name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : `${hostName}'s group order`,
    host_uid: hostUser.id,
    city: hostUser.city,
    address: hostUser.address,
    lat: hostUser.lat,
    lng: hostUser.lng,
    restaurant_id: rest ? rest.id : null,
    status: 'OPEN', // OPEN | PLACED
    order_id: null,
    members: [
      {
        id: 'host',
        name: `${hostName} (Host)`,
        diet: hostUser.diet,
        allergens: [...hostUser.allergens],
        is_host: true,
      },
    ],
    items: [], // { dish_id, name, price, qty, added_by }
    conf: null,
    asked: null,
    created_at: new Date().toISOString(),
  };
  groups.set(code, g);
  return serializeGroup(g);
}

export function getGroup(code) {
  const g = groups.get(code);
  if (!g) c.fail('NO_SUCH_GROUP', `Group order "${code}" not found`);
  return g;
}

export function listHostGroups(hostUser) {
  return [...groups.values()]
    .filter(g => g.host_uid === hostUser.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(g => serializeGroup(g));
}

export function serializeGroup(g, now = new Date()) {
  const cc = combinedConstraints(g);
  const rest = g.restaurant_id ? c.R.get(g.restaurant_id) : null;
  const total = g.items.reduce((s, i) => s + i.price * i.qty, 0);
  const eta_min = g.items.length && rest
    ? Math.max(...g.items.map(i => c.eta(g, rest, c.D.get(i.dish_id)?.prep_minutes || 15)))
    : 0;
  const conflicts = findConflicts(g);

  // List safe restaurants or the locked restaurant's safe dishes (never exposing description).
  const safeDishes = [];
  let hidden_count = 0;
  if (rest) {
    for (const d of c.D.values()) {
      if (d.restaurant_id !== rest.id) continue;
      if (groupViolations(g, d).length === 0) {
        safeDishes.push({
          dish_id: d.id,
          name: d.name,
          price: d.price,
          veg_type: d.veg_type,
          jain_friendly: Boolean(d.jain_friendly),
          spice: d.spice_level,
          allergens: d.allergens,
          rating: d.rating,
          eta_min: c.eta(g, rest, d.prep_minutes),
        });
      } else {
        hidden_count++;
      }
    }
  }

  const availableRestaurants = [...c.R.values()]
    .filter(r => r.city === g.city && c.isOpen(r, now))
    .map(r => ({ restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating }))
    .sort((a, b) => b.rating - a.rating);

  return {
    code: g.code,
    name: g.name,
    city: g.city,
    address: g.address,
    status: g.status,
    order_id: g.order_id,
    restaurant_id: g.restaurant_id,
    restaurant_name: rest ? rest.name : null,
    restaurant_open: rest ? c.isOpen(rest, now) : true,
    members: g.members.map(({ id, name, diet, allergens, is_host }) => ({ id, name, diet, allergens, is_host })),
    combined_constraints: cc,
    items: g.items,
    conflicts,
    total,
    eta_min,
    hidden_count,
    safe_dishes: safeDishes,
    available_restaurants: rest ? [] : availableRestaurants,
    created_at: g.created_at,
  };
}

export function joinGroup(code, { name, diet = 'nonveg', allergens = [] } = {}) {
  const g = getGroup(code);
  if (g.status !== 'OPEN') c.fail('GROUP_CLOSED', 'This group order has already been placed');
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 40) : '';
  if (!cleanName) c.fail('BAD_NAME', 'Please enter your name');
  const normDiet = c.normalizeDiet(diet);
  const normAllergens = c.normalizeAllergens(allergens);
  const existing = g.members.find(m => !m.is_host && m.name.toLowerCase() === cleanName.toLowerCase());
  const member = existing || {
    id: crypto.randomBytes(8).toString('hex'),
    name: cleanName,
    diet: normDiet,
    allergens: normAllergens,
    is_host: false,
  };
  if (existing) {
    existing.diet = normDiet;
    existing.allergens = normAllergens;
  } else {
    g.members.push(member);
  }
  g.conf = null;
  g.asked = null;
  return { member, group: serializeGroup(g) };
}

export function addGroupItem(code, { dish_id, qty, added_by = 'Guest' } = {}, now = new Date()) {
  const g = getGroup(code);
  if (g.status !== 'OPEN') c.fail('GROUP_CLOSED', 'This group order has already been placed');
  const who = typeof added_by === 'string' && added_by.trim() ? added_by.trim().slice(0, 40) : 'Guest';

  if (qty === 0) {
    g.items = g.items.filter(i => !(i.dish_id === dish_id && i.added_by === who));
    if (!g.items.length) g.restaurant_id = null;
    g.conf = null;
    g.asked = null;
    return serializeGroup(g, now);
  }

  const d = c.D.get(dish_id);
  if (!d) c.fail('NO_SUCH_DISH', `Dish "${dish_id}" does not exist`);
  const r = c.R.get(d.restaurant_id);
  if (r.city !== g.city) c.fail('OUT_OF_CITY', `${r.name} is in ${r.city}, not ${g.city}`);
  if (!c.isOpen(r, now)) c.fail('RESTAURANT_CLOSED', `${r.name} is currently closed`);
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) c.fail('BAD_QTY', 'Quantity must be an integer between 0 and 50');

  if (g.restaurant_id && g.restaurant_id !== r.id) {
    const cur = c.R.get(g.restaurant_id);
    c.fail('ONE_RESTAURANT_PER_CART', `Group order is locked to ${cur?.name || g.restaurant_id}. Remove existing items to switch.`);
  }

  const v = groupViolations(g, d);
  if (v.length) {
    c.fail('GROUP_ALLERGEN_BLOCKED', `${d.name} blocked by group safety rules (${v.join(', ')})`);
  }

  g.restaurant_id = r.id;
  const idx = g.items.findIndex(i => i.dish_id === dish_id && i.added_by === who);
  if (idx >= 0) g.items[idx].qty = qty;
  else g.items.push({ dish_id: d.id, name: d.name, price: d.price, qty, added_by: who });
  g.conf = null;
  g.asked = null;
  return serializeGroup(g, now);
}

function checkGroupReady(g, hostUser, now = new Date()) {
  if (g.host_uid !== hostUser.id) c.fail('HOST_ONLY', 'Only the group host can preview or place this order');
  if (g.status !== 'OPEN') c.fail('GROUP_CLOSED', 'This group order has already been placed');
  if (!g.items.length) c.fail('CART_EMPTY', 'Group cart is empty');
  const r = c.R.get(g.restaurant_id);
  if (!r || !c.isOpen(r, now)) c.fail('RESTAURANT_CLOSED', `${r?.name || 'Restaurant'} is currently closed`);
  const conflicts = findConflicts(g);
  if (conflicts.length) {
    const names = conflicts.map(x => `${x.name} (${x.reasons.join(', ')})`).join('; ');
    c.fail('GROUP_CONFLICT', `Remove conflicting items before checkout: ${names}`);
  }
}

export function previewGroup(code, hostUser, { acknowledge_high_value } = {}, now = new Date()) {
  const g = getGroup(code);
  checkGroupReady(g, hostUser, now);
  const view = serializeGroup(g, now);
  const hash = groupCartHash(g);
  if (view.total > c.HIGH_VALUE_LIMIT && !(acknowledge_high_value && g.asked === hash)) {
    g.asked = hash;
    g.conf = null;
    return { ...view, needs_high_value_ack: true };
  }
  const cid = crypto.randomBytes(24).toString('hex');
  const exp = now.getTime() + c.CONFIRM_TTL_MS;
  g.conf = { h: sha(cid), uid: hostUser.id, cart: hash, exp, used: false };
  return { ...view, confirmation_id: cid, expires_at: new Date(exp).toISOString() };
}

export function placeGroup(code, hostUser, { confirmation_id } = {}, now = new Date()) {
  const g = getGroup(code);
  const cf = g.conf;
  const nowMs = now.getTime();
  if (
    !cf ||
    cf.used ||
    cf.uid !== hostUser.id ||
    typeof confirmation_id !== 'string' ||
    !safeEqHex(sha(confirmation_id), cf.h) ||
    nowMs > cf.exp ||
    cf.cart !== groupCartHash(g)
  ) {
    c.fail('INVALID_OR_EXPIRED_CONFIRMATION', 'Run group preview and confirm again');
  }
  checkGroupReady(g, hostUser, now);
  cf.used = true;
  g.conf = null;
  g.asked = null;

  // Merge quantities by dish_id for the order_items snapshot.
  const merged = new Map();
  for (const i of g.items) {
    const prev = merged.get(i.dish_id);
    if (prev) prev.qty += i.qty;
    else merged.set(i.dish_id, { dish_id: i.dish_id, name: i.name, price: i.price, qty: i.qty });
  }
  const view = serializeGroup(g, now);
  const order = c.createOrderRecord(
    {
      uid: hostUser.id,
      restaurant_id: g.restaurant_id,
      restaurant_name: view.restaurant_name,
      items: [...merged.values()],
      total: view.total,
      address: g.address,
      eta_min: view.eta_min,
    },
    now
  );
  g.status = 'PLACED';
  g.order_id = order.order_id;
  return { order, group: serializeGroup(g, now) };
}
