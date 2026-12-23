import fs from 'node:fs';
import { getDb, closeDb, isDbConfigured, schema } from './index.js';

async function seed() {
  if (!isDbConfigured()) {
    console.error('DATABASE_URL is not set. Add your Neon Postgres DATABASE_URL to .env first.');
    process.exit(1);
  }
  const db = getDb();
  const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
  const dishes = JSON.parse(fs.readFileSync(new URL('../../data/dishes.json', import.meta.url)));

  console.log(`Seeding ${restaurants.length} restaurants...`);
  for (const r of restaurants) {
    await db
      .insert(schema.restaurants)
      .values({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description || '',
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: Boolean(r.is_open),
        priceBand: r.price_band ?? 2,
      })
      .onConflictDoUpdate({
        target: schema.restaurants.id,
        set: {
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description || '',
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: Boolean(r.is_open),
          priceBand: r.price_band ?? 2,
        },
      });
  }

  console.log(`Seeding ${dishes.length} dishes (in batches of 200)...`);
  for (let i = 0; i < dishes.length; i += 200) {
    const batch = dishes.slice(i, i + 200).map(d => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: Boolean(d.jain_friendly),
      spiceLevel: d.spice_level ?? 0,
      allergens: d.allergens || [],
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    }));
    await db.insert(schema.dishes).values(batch).onConflictDoNothing();
  }

  console.log('Seed complete! Safe to run again (idempotent).');
  await closeDb();
}

seed().catch(async err => {
  console.error('Seed failed:', err.message);
  await closeDb();
  process.exit(1);
});
