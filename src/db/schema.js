import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  serial,
  primaryKey,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  salt: text('salt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const profiles = pgTable('profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  diet: text('diet').notNull().default('veg'),
  allergens: text('allergens').array().notNull().default([]),
  budget: integer('budget').notNull().default(500),
  city: text('city').notNull(),
  address: text('address').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const apiTokens = pgTable('api_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
});

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(), // keeps original IDs like R001
  name: text('name').notNull(),
  city: text('city').notNull(),
  cuisine: text('cuisine').notNull(),
  description: text('description').notNull().default(''),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  rating: doublePrecision('rating').notNull(),
  openHours: text('open_hours').notNull(),
  isOpen: boolean('is_open').notNull().default(true),
  priceBand: integer('price_band').notNull().default(2),
});

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(), // keeps original IDs like D0001
  restaurantId: text('restaurant_id')
    .notNull()
    .references(() => restaurants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  vegType: text('veg_type').notNull(),
  jainFriendly: boolean('jain_friendly').notNull().default(false),
  spiceLevel: integer('spice_level').notNull().default(0),
  allergens: text('allergens').array().notNull().default([]),
  price: integer('price').notNull(),
  prepMinutes: integer('prep_minutes').notNull(),
  rating: doublePrecision('rating').notNull(),
});

export const carts = pgTable('carts', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id, { onDelete: 'set null' }),
  extraAllergens: text('extra_allergens').array().notNull().default([]),
  dietOverride: text('diet_override'),
  maxTotal: integer('max_total'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
  },
  t => [primaryKey({ columns: [t.cartId, t.dishId] })]
);

export const confirmations = pgTable('confirmations', {
  idHash: text('id_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  cartHash: text('cart_hash').notNull(),
  total: integer('total').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id')
    .notNull()
    .references(() => restaurants.id),
  restaurantName: text('restaurant_name').notNull(),
  total: integer('total').notNull(),
  address: text('address').notNull(),
  etaMinutes: integer('eta_minutes').notNull(),
  placedAt: timestamp('placed_at', { withTimezone: true }).notNull(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
});

export const orderItems = pgTable(
  'order_items',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    name: text('name').notNull(),
    price: integer('price').notNull(),
    qty: integer('qty').notNull(),
  },
  t => [primaryKey({ columns: [t.orderId, t.dishId] })]
);

export const chatMessages = pgTable('chat_messages', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
