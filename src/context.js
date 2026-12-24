import * as c from './core.js';

const WMO_LABELS = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Foggy',
  48: 'Foggy',
  51: 'Light drizzle',
  53: 'Drizzle',
  55: 'Heavy drizzle',
  61: 'Light rain',
  63: 'Rainy',
  65: 'Heavy rain',
  80: 'Rain showers',
  81: 'Rain showers',
  82: 'Heavy showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm',
  99: 'Heavy thunderstorm',
};

const weatherCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;

export function getTimeOfDayIST(now = new Date()) {
  const ist = new Date(now.getTime() + 19_800_000);
  const hour = Number(ist.toISOString().slice(11, 13));
  const time_ist = ist.toISOString().slice(11, 16);
  let meal_slot = 'dinner';
  if (hour >= 5 && hour < 11) meal_slot = 'breakfast';
  else if (hour >= 11 && hour < 16) meal_slot = 'lunch';
  else if (hour >= 16 && hour < 19) meal_slot = 'evening snack';
  else if (hour >= 19 && hour < 23) meal_slot = 'dinner';
  else meal_slot = 'late night';
  return { time_ist, hour, meal_slot };
}

function foodMoodHint(meal_slot, tempC, condition) {
  const cond = String(condition || '').toLowerCase();
  if (/rain|drizzle|shower|thunder/.test(cond)) {
    return 'Rainy weather: suggest warm, comforting, spicy dishes like chaat, pakora/vada, dosa, biryani, or hot Chinese.';
  }
  if (tempC !== null && tempC >= 31) {
    return 'Hot weather: suggest lighter dishes, salads, curd/lemon rice, or cool desserts.';
  }
  if (tempC !== null && tempC <= 18) {
    return 'Cool weather: suggest warm, hearty meals like North Indian curries, biryani, dosa, or noodles.';
  }
  if (meal_slot === 'breakfast') return 'Morning: suggest light South Indian tiffin like idli, dosa, upma, or vada.';
  if (meal_slot === 'evening snack') return 'Evening: suggest street food, chaat, light snacks, or desserts.';
  if (meal_slot === 'late night') return 'Late night: suggest quick, filling dishes from currently open kitchens.';
  return `Great time for a balanced ${meal_slot}.`;
}

export async function getUserContext(u, now = new Date()) {
  const tod = getTimeOfDayIST(now);
  const city = u?.city || 'Bengaluru';
  const cached = weatherCache.get(city);
  let weather = null;

  if (cached && cached.exp > Date.now()) {
    weather = cached.data;
  } else if (Number.isFinite(u?.lat) && Number.isFinite(u?.lng)) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 3000);
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${u.lat.toFixed(3)}&longitude=${u.lng.toFixed(3)}&current=temperature_2m,weather_code&timezone=Asia%2FKolkata`;
      const res = await fetch(url, { signal: ac.signal });
      clearTimeout(timer);
      if (res.ok) {
        const j = await res.json();
        const tempC = Number.isFinite(j.current?.temperature_2m) ? Math.round(j.current.temperature_2m) : null;
        const code = j.current?.weather_code;
        const condition = WMO_LABELS[code] || 'Mild weather';
        weather = { temp_c: tempC, condition, code: code ?? null };
        weatherCache.set(city, { data: weather, exp: Date.now() + CACHE_TTL_MS });
      }
    } catch {
      weather = null;
    }
  }

  return {
    city,
    ...tod,
    weather,
    suggestion_hint: foodMoodHint(tod.meal_slot, weather?.temp_c ?? null, weather?.condition || ''),
  };
}

export function clearWeatherCache() {
  weatherCache.clear();
}
