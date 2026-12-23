import { eq, sql, asc } from 'drizzle-orm';
import { getDb, isDbConfigured, schema } from './index.js';
import * as c from '../core.js';

// Load existing users, profiles, tokens, carts, confirmations, and orders from Postgres
// into the shared guardrail engine (src/core.js) on startup so everything survives restarts.
export async function hydrateFromDb() {
  if (!isDbConfigured()) return false;
  const db = getDb();

  const [uRows, pRows, tRows, cartRows, ciRows, confRows, oRows, oiRows] = await Promise.all([
    db.select().from(schema.users),
    db.select().from(schema.profiles),
    db.select().from(schema.apiTokens),
    db.select().from(schema.carts),
    db.select().from(schema.cartItems),
    db.select().from(schema.confirmations),
    db.select().from(schema.orders),
    db.select().from(schema.orderItems),
  ]);

  const profMap = new Map(pRows.map(p => [p.userId, p]));
  const itemsByCart = new Map();
  for (const ci of ciRows) {
    if (!itemsByCart.has(ci.cartId)) itemsByCart.set(ci.cartId, {});
    itemsByCart.get(ci.cartId)[ci.dishId] = ci.qty;
  }
  const cartByUser = new Map(cartRows.map(cr => [cr.userId, cr]));
  const confByUser = new Map();
  for (const cf of confRows) {
    if (!cf.usedAt && cf.expiresAt.getTime() > Date.now()) {
      confByUser.set(cf.userId, {
        h: cf.idHash,
        uid: cf.userId,
        cart: cf.cartHash,
        total: cf.total,
        exp: cf.expiresAt.getTime(),
        used: false,
      });
    }
  }

  const hydratedUsers = [];
  for (const u of uRows) {
    const p = profMap.get(u.id);
    if (!p) continue;
    const cr = cartByUser.get(u.id);
    hydratedUsers.push({
      id: u.id,
      email: u.email,
      diet: p.diet,
      allergens: p.allergens || [],
      city: p.city,
      budget: p.budget,
      lat: p.lat,
      lng: p.lng,
      address: p.address,
      cart: cr ? itemsByCart.get(cr.id) || {} : {},
      limits: {
        allergens: cr?.extraAllergens || [],
        diet: cr?.dietOverride || null,
        max_total: cr?.maxTotal ?? null,
      },
      conf: confByUser.get(u.id) || null,
      asked: null,
      account: { salt: u.salt, h: u.passwordHash, uid: u.id },
    });
  }

  const oiByOrder = new Map();
  for (const oi of oiRows) {
    if (!oiByOrder.has(oi.orderId)) oiByOrder.set(oi.orderId, []);
    oiByOrder.get(oi.orderId).push({
      dish_id: oi.dishId,
      name: oi.name,
      price: oi.price,
      qty: oi.qty,
    });
  }
  const hydratedOrders = oRows.map(o => ({
    order_id: o.id,
    uid: o.userId,
    restaurant_id: o.restaurantId,
    restaurant_name: o.restaurantName,
    items: oiByOrder.get(o.id) || [],
    total: o.total,
    address: o.address,
    eta_min: o.etaMinutes,
    placed: o.placedAt.getTime(),
    cancelled_at: o.cancelledAt ? o.cancelledAt.getTime() : null,
  }));

  c.hydrateState({
    users: hydratedUsers,
    tokens: tRows.map(t => ({ hash: t.tokenHash, uid: t.userId })),
    orders: hydratedOrders,
  });

  console.log(
    `[db] Hydrated ${hydratedUsers.length} users, ${tRows.length} tokens, ${hydratedOrders.length} orders from Postgres.`
  );
  return true;
}

export async function persistUser(u) {
  if (!isDbConfigured() || !u) return;
  const db = getDb();
  const acc = c.getAccountByEmail(u.email);
  await db
    .insert(schema.users)
    .values({
      id: u.id,
      email: u.email || `${u.id}@eval.local`,
      passwordHash: acc?.h || 'eval-only',
      salt: acc?.salt || 'eval-only',
    })
    .onConflictDoNothing();

  await db
    .insert(schema.profiles)
    .values({
      userId: u.id,
      diet: u.diet,
      allergens: u.allergens,
      budget: u.budget,
      city: u.city,
      address: u.address,
      lat: u.lat,
      lng: u.lng,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: schema.profiles.userId,
      set: {
        diet: u.diet,
        allergens: u.allergens,
        budget: u.budget,
        city: u.city,
        address: u.address,
        lat: u.lat,
        lng: u.lng,
        updatedAt: new Date(),
      },
    });
}

export async function persistToken(tokenHash, userId) {
  if (!isDbConfigured()) return;
  const db = getDb();
  await db.insert(schema.apiTokens).values({ tokenHash, userId }).onConflictDoNothing();
}

export async function persistCart(u) {
  if (!isDbConfigured() || !u) return;
  const db = getDb();
  const cartId = `cart_${u.id}`;
  const dishIds = Object.keys(u.cart || {});
  const restId = dishIds.length ? c.D.get(dishIds[0])?.restaurant_id || null : null;

  await db.transaction(async tx => {
    await tx
      .insert(schema.carts)
      .values({
        id: cartId,
        userId: u.id,
        restaurantId: restId,
        extraAllergens: u.limits?.allergens || [],
        dietOverride: u.limits?.diet || null,
        maxTotal: u.limits?.max_total ?? null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: schema.carts.userId,
        set: {
          restaurantId: restId,
          extraAllergens: u.limits?.allergens || [],
          dietOverride: u.limits?.diet || null,
          maxTotal: u.limits?.max_total ?? null,
          updatedAt: new Date(),
        },
      });

    await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cartId));
    if (dishIds.length) {
      await tx.insert(schema.cartItems).values(
        dishIds.map(did => ({
          cartId,
          dishId: did,
          qty: u.cart[did],
        }))
      );
    }
  });
}

export async function persistConfirmation(u) {
  if (!isDbConfigured() || !u?.conf) return;
  const db = getDb();
  await db
    .insert(schema.confirmations)
    .values({
      idHash: u.conf.h,
      userId: u.id,
      cartHash: u.conf.cart,
      total: u.conf.total,
      expiresAt: new Date(u.conf.exp),
      usedAt: u.conf.used ? new Date() : null,
    })
    .onConflictDoUpdate({
      target: schema.confirmations.idHash,
      set: { usedAt: u.conf.used ? new Date() : null },
    });
}

// Atomic DB transaction with row-level lock (SELECT ... FOR UPDATE) on confirmations.
export async function persistPlacedOrder(u, confHash, order) {
  if (!isDbConfigured() || !order) return;
  const db = getDb();
  await db.transaction(async tx => {
    if (confHash) {
      const locked = await tx.execute(
        sql`SELECT id_hash, used_at FROM confirmations WHERE id_hash = ${confHash} FOR UPDATE`
      );
      if (locked.rows?.length && locked.rows[0].used_at) {
        c.fail('INVALID_OR_EXPIRED_CONFIRMATION', 'Confirmation already used');
      }
      await tx
        .update(schema.confirmations)
        .set({ usedAt: new Date() })
        .where(eq(schema.confirmations.idHash, confHash));
    }

    await tx.insert(schema.orders).values({
      id: order.order_id,
      userId: u.id,
      restaurantId: order.restaurant_id,
      restaurantName: order.restaurant_name,
      total: order.total,
      address: order.address,
      etaMinutes: order.eta_min,
      placedAt: new Date(order.placed),
      cancelledAt: order.cancelled_at ? new Date(order.cancelled_at) : null,
    });

    if (order.items?.length) {
      await tx.insert(schema.orderItems).values(
        order.items.map(i => ({
          orderId: order.order_id,
          dishId: i.dish_id,
          name: i.name,
          price: i.price,
          qty: i.qty,
        }))
      );
    }

    const cartId = `cart_${u.id}`;
    await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cartId));
    await tx
      .update(schema.carts)
      .set({
        restaurantId: null,
        extraAllergens: [],
        dietOverride: null,
        maxTotal: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.carts.userId, u.id));
  });
}

export async function persistOrderCancellation(orderId, cancelledAtMs) {
  if (!isDbConfigured()) return;
  const db = getDb();
  await db
    .update(schema.orders)
    .set({ cancelledAt: new Date(cancelledAtMs) })
    .where(eq(schema.orders.id, orderId));
}

export async function persistChatMessage(userId, role, content) {
  if (!isDbConfigured() || !content) return;
  const db = getDb();
  await db.insert(schema.chatMessages).values({ userId, role, content: String(content).slice(0, 4000) });
}

export async function loadChatMessages(userId, limit = 30) {
  if (!isDbConfigured()) return [];
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.userId, userId))
    .orderBy(asc(schema.chatMessages.id));
  return rows.slice(-limit);
}
