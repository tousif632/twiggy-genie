import { z } from 'zod';
import * as c from './core.js';

const s = z.string();
const n = z.number().optional();
// Accept raw strings so core.normalizeAllergens maps aliases (e.g. "nuts", "prawns")
// and rejects unknown allergens with a clear BAD_ALLERGEN message.
const al = z.array(z.string()).optional();
const diet = z.enum(c.DIETS).optional();

const item = z.object({ dish_id: s, name: s, price: z.number() }).passthrough();
const cart = {
  items: z.array(item),
  restaurant_id: s.nullable().optional(),
  restaurant_name: s.nullable().optional(),
  total: z.number(),
  eta_min: z.number(),
  address: s,
  max_total: z.number().nullable().optional(),
};
const order = {
  order_id: s,
  status: s,
  total: z.number(),
  eta_min: z.number(),
  time_left_sec: z.number().optional(),
  address: s.optional(),
  restaurant_name: s.optional(),
  placed_at: s.optional(),
  cancelled_at: s.nullable().optional(),
  items: z.array(item).optional(),
};

export const TOOLS = {
  search_restaurants: [
    'Search safe, open dishes in the user city. Use query ONLY for actual dish, restaurant, or cuisine names (e.g. "biryani", "dosa", "Chinese"). Do NOT put adjectives or meal times like "spicy", "light", "lunch", "dinner", "dessert" in query — use min_spice/max_spice, diet, max_price, max_eta, or omit query instead. max_price is per dish. Never relax diet/allergens.',
    {
      query: s.optional(),
      cuisine: s.optional(),
      max_price: n,
      min_rating: n,
      max_eta: n,
      min_spice: n,
      max_spice: n,
      veg_only: z.boolean().optional(),
      exclude_allergens: al,
      diet,
    },
    {
      results: z.array(item),
      restaurants: z.array(z.object({ restaurant_id: s, name: s, cuisine: s, rating: z.number(), dishes: z.array(item) })).optional(),
      total_matches: z.number().optional(),
      empty_reason: s.optional(),
    },
    c.search,
  ],
  get_menu: [
    'Get a restaurant menu filtered for this user safety rules, including hidden_count of unsafe dishes.',
    { restaurant_id: s },
    {
      restaurant_id: s,
      name: s,
      cuisine: s,
      rating: z.number(),
      open: z.boolean(),
      open_hours: s.optional(),
      hidden_count: z.number().optional(),
      dishes: z.array(item),
    },
    c.menu,
  ],
  add_to_cart: [
    'Set a dish quantity in the cart (0 removes it). Pass exclude_allergens, diet or max_total to enforce stricter session limits.',
    { dish_id: s, qty: z.number().int(), exclude_allergens: al, diet, max_total: n },
    cart,
    c.add,
  ],
  view_cart: ['Show the current cart, total, ETA and address.', {}, cart, c.view],
  preview_order: [
    'Preview the order and get a single-use confirmation_id. Show items, total, ETA and address and ask the user for yes. Set acknowledge_high_value true ONLY after the user explicitly accepts a total above 2000.',
    { acknowledge_high_value: z.boolean().optional() },
    {
      ...cart,
      confirmation_id: s.optional(),
      expires_at: s.optional(),
      needs_high_value_ack: z.boolean().optional(),
    },
    c.preview,
  ],
  place_order: [
    'Place the order ONLY after the user explicitly says yes to the preview.',
    { confirmation_id: s },
    order,
    c.place,
  ],
  track_order: ['Track status and remaining time of an order.', { order_id: s }, order, c.track],
  cancel_order: ['Cancel an order if it is still PLACED or ACCEPTED.', { order_id: s }, order, c.cancel],
};

export function run(u, name, args) {
  if (!TOOLS[name]) c.fail('UNKNOWN_TOOL', `Tool "${name}" does not exist`);
  return TOOLS[name][3](u, args);
}
