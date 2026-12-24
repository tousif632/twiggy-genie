import { fileURLToPath } from 'node:url';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as c from './core.js';
import * as grp from './group.js';
import { TOOLS, run } from './tools.js';
import { chat, resetChat, getProviders } from './genie.js';
import { getUserContext } from './context.js';
import { isDbConfigured } from './db/index.js';
import {
  hydrateFromDb,
  persistUser,
  persistToken,
  persistCart,
  persistConfirmation,
  persistPlacedOrder,
  persistOrderCancellation,
  persistChatMessage,
} from './db/repo.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

export const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(publicDir));

const COOKIE_NAME = 'twiggy_token';
const EVAL_LIMIT = Number(process.env.EVAL_RATE_LIMIT || 120);
const EVAL_WINDOW_MS = 60_000;
const evalHits = new Map();

function rateLimitEval(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || 'local';
  const now = Date.now();
  const entry = evalHits.get(ip);
  if (!entry || now > entry.reset) {
    evalHits.set(ip, { count: 1, reset: now + EVAL_WINDOW_MS });
    return next();
  }
  entry.count++;
  if (entry.count > EVAL_LIMIT) {
    res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
    return res.status(429).json({ error: 'RATE_LIMITED: Too many eval token requests', code: 'RATE_LIMITED' });
  }
  return next();
}

function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function extractToken(req, { allowCookie = true } = {}) {
  const hdr = req.headers.authorization;
  if (typeof hdr === 'string') {
    const m = hdr.match(/^Bearer\s+(\S+)$/i);
    if (m) return m[1];
  }
  return allowCookie ? readCookie(req, COOKIE_NAME) : null;
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800${secure}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}

// Fire-and-forget safe DB sync so transient network blips are logged clearly.
const bgSync = (label, fn) => {
  if (!isDbConfigured()) return;
  Promise.resolve()
    .then(fn)
    .catch(err => console.error(`[db] ${label} failed:`, err.message));
};

async function syncToolSideEffects(u, name, args, result) {
  if (!isDbConfigured() || !result || result.error) return;
  if (name === 'add_to_cart') await persistCart(u);
  else if (name === 'preview_order' && result.confirmation_id) await persistConfirmation(u);
  else if (name === 'place_order' && result.order_id) {
    const raw = c.getRawOrder(result.order_id);
    await persistPlacedOrder(u, null, raw);
  } else if (name === 'cancel_order' && result.order_id) {
    const raw = c.getRawOrder(result.order_id);
    await persistOrderCancellation(result.order_id, raw?.cancelled_at || Date.now());
  }
}

const safe = fn => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    const status = e.code === 'LLM_NOT_CONFIGURED' ? 503 : e.code === 'NO_SUCH_ORDER' || e.code === 'NOT_FOUND_IN_YOUR_CITY' ? 404 : 400;
    res.status(status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
  }
};

function requireAuth(req, res, next) {
  const u = c.userByToken(extractToken(req));
  if (!u) return res.status(401).json({ error: 'UNAUTHORIZED', code: 'UNAUTHORIZED' });
  req.user = u;
  return next();
}

function requireBearer(req, res, next) {
  const u = c.userByToken(extractToken(req, { allowCookie: false }));
  if (!u) {
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'UNAUTHORIZED', code: 'UNAUTHORIZED' });
  }
  req.user = u;
  return next();
}

function validateChatMessage(body) {
  const msg = body?.message;
  if (typeof msg !== 'string' || !msg.trim()) {
    c.fail('BAD_MESSAGE', 'message must be a non-empty string');
  }
  if (msg.length > 2000) {
    c.fail('BAD_MESSAGE', 'message is too long (max 2000 chars)');
  }
  return msg.trim();
}

app.get('/api/health', (req, res) => {
  let providerCount = 0;
  try {
    providerCount = getProviders().length;
  } catch {
    providerCount = 0;
  }
  res.json({
    ok: true,
    storage: isDbConfigured() ? 'postgres' : 'memory',
    enforce_hours: process.env.ENFORCE_HOURS === '1',
    llm_configured: providerCount > 0,
    llm_providers: providerCount,
  });
});

app.post(
  '/api/eval/token',
  rateLimitEval,
  safe(async r => {
    const u = c.createUser(r.body);
    const token = c.issueToken(u);
    await persistUser(u);
    await persistToken(c.hashToken(token), u.id);
    return { token };
  })
);

app.post(
  '/api/signup',
  safe(async (req, res) => {
    const token = c.signup(req.body);
    const u = c.userByToken(token);
    await persistUser(u);
    await persistToken(c.hashToken(token), u.id);
    setSessionCookie(res, token);
    return { token, profile: c.getProfile(u) };
  })
);

app.post(
  '/api/login',
  safe(async (req, res) => {
    const token = c.login(req.body);
    const u = c.userByToken(token);
    await persistToken(c.hashToken(token), u.id);
    setSessionCookie(res, token);
    return { token, profile: c.getProfile(u) };
  })
);

app.post('/api/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/profile', requireAuth, safe(req => c.getProfile(req.user)));
app.patch(
  '/api/profile',
  requireAuth,
  safe(async req => {
    const p = c.updateProfile(req.user, req.body);
    await persistUser(req.user);
    await persistCart(req.user);
    return p;
  })
);

app.post(
  '/api/tokens',
  requireAuth,
  safe(async req => {
    const token = c.issueToken(req.user);
    await persistToken(c.hashToken(token), req.user.id);
    return { token };
  })
);

// Swiggy / Zomato style browse & manual ordering endpoints (all reuse src/core.js guardrails).
app.get('/api/restaurants', requireAuth, safe(req => c.listRestaurants(req.user, req.query)));
app.get('/api/restaurants/:id/menu', requireAuth, safe(req => c.menu(req.user, { restaurant_id: req.params.id })));

app.get('/api/cart', requireAuth, safe(req => c.view(req.user)));
app.post(
  '/api/cart/items',
  requireAuth,
  safe(async req => {
    const out = c.add(req.user, req.body || {});
    await persistCart(req.user);
    return out;
  })
);
app.post(
  '/api/cart/preview',
  requireAuth,
  safe(async req => {
    const out = c.preview(req.user, req.body || {});
    if (out.confirmation_id) await persistConfirmation(req.user);
    return out;
  })
);
app.post(
  '/api/cart/place',
  requireAuth,
  safe(async req => {
    const confHash = req.user.conf?.h || null;
    const out = c.place(req.user, req.body || {});
    const raw = c.getRawOrder(out.order_id);
    await persistPlacedOrder(req.user, confHash, raw);
    return out;
  })
);

app.get('/api/orders', requireAuth, safe(req => ({ orders: c.listOrders(req.user) })));
app.get('/api/orders/:id', requireAuth, safe(req => c.track(req.user, { order_id: req.params.id })));
app.post(
  '/api/orders/:id/cancel',
  requireAuth,
  safe(async req => {
    const out = c.cancel(req.user, { order_id: req.params.id });
    const raw = c.getRawOrder(out.order_id);
    await persistOrderCancellation(out.order_id, raw?.cancelled_at || Date.now());
    return out;
  })
);

// G3: Server-Sent Events live order tracking stream.
app.get('/api/orders/:id/stream', requireAuth, (req, res) => {
  let initial;
  try {
    initial = c.track(req.user, { order_id: req.params.id });
  } catch (e) {
    return res.status(404).json({ error: e.message, code: e.code });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let lastStatus = null;
  const push = () => {
    try {
      const t = c.track(req.user, { order_id: req.params.id });
      if (t.status !== lastStatus || t.status === 'DELIVERED' || t.status === 'CANCELLED') {
        lastStatus = t.status;
        res.write(`event: status\ndata: ${JSON.stringify(t)}\n\n`);
      } else {
        res.write(`event: tick\ndata: ${JSON.stringify({ order_id: t.order_id, status: t.status, time_left_sec: t.time_left_sec })}\n\n`);
      }
      if (t.status === 'DELIVERED' || t.status === 'CANCELLED') {
        clearInterval(timer);
        res.end();
      }
    } catch {
      clearInterval(timer);
      res.end();
    }
  };

  push();
  const timer = setInterval(push, 2000);
  req.on('close', () => clearInterval(timer));
});

app.get('/api/usual', requireAuth, safe(req => ({ items: c.usualOrders(req.user) })));
app.get('/api/context', requireAuth, safe(req => getUserContext(req.user)));

// Group Ordering (bonus): shareable link, guests join with diet/allergens, combined union enforced, host confirms.
app.post('/api/groups', requireAuth, safe(req => {
  const group = grp.createGroup(req.user, req.body || {});
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return { group, share_url: `${proto}://${host}/group.html?code=${group.code}` };
}));
app.get('/api/groups', requireAuth, safe(req => ({ groups: grp.listHostGroups(req.user) })));
app.get('/api/groups/:code', safe(req => grp.serializeGroup(grp.getGroup(req.params.code))));
app.get('/api/groups/:code/restaurant/:rid', safe(req => {
  const g = grp.getGroup(req.params.code);
  const r = c.R.get(req.params.rid);
  if (!r || r.city !== g.city) c.fail('NOT_FOUND_IN_YOUR_CITY', `Restaurant "${req.params.rid}" not found in ${g.city}`);
  const cc = grp.combinedConstraints(g);
  const tempUser = { diet: cc.diet, allergens: cc.allergens, city: g.city, lat: g.lat, lng: g.lng, limits: { allergens: [] } };
  const all = [...c.D.values()].filter(d => d.restaurant_id === r.id);
  const dishes = all
    .filter(d => c.allowed(tempUser, d))
    .map(d => ({
      dish_id: d.id,
      name: d.name,
      price: d.price,
      veg_type: d.veg_type,
      jain_friendly: Boolean(d.jain_friendly),
      spice: d.spice_level,
      allergens: d.allergens,
      rating: d.rating,
      eta_min: c.eta(tempUser, r, d.prep_minutes),
    }));
  return { restaurant_id: r.id, name: r.name, cuisine: r.cuisine, open: c.isOpen(r), hidden_count: all.length - dishes.length, dishes };
}));
app.post('/api/groups/:code/join', safe(req => grp.joinGroup(req.params.code, req.body || {})));
app.post('/api/groups/:code/items', safe(req => grp.addGroupItem(req.params.code, req.body || {})));
app.post('/api/groups/:code/preview', requireAuth, safe(req => grp.previewGroup(req.params.code, req.user, req.body || {})));
app.post('/api/groups/:code/place', requireAuth, safe(async req => {
  const result = grp.placeGroup(req.params.code, req.user, req.body || {});
  const raw = c.getRawOrder(result.order.order_id);
  if (isDbConfigured() && raw) await persistPlacedOrder(req.user, null, raw);
  return result;
}));

app.post('/api/chat/reset', requireAuth, safe(req => {
  resetChat(req.user);
  return { ok: true };
}));

function redactTraceForClient(trace) {
  return trace.map(t =>
    t.name === 'preview_order' && t.result?.confirmation_id
      ? { ...t, result: { ...t.result, confirmation_id: '[issued]', has_confirmation_id: true } }
      : t
  );
}

app.post(
  '/api/chat',
  requireAuth,
  safe(async req => {
    const message = validateChatMessage(req.body);
    bgSync('chat user msg', () => persistChatMessage(req.user.id, 'user', message));
    const out = await chat(req.user, message);
    for (const t of out.trace) {
      await syncToolSideEffects(req.user, t.name, t.args, t.result);
    }
    bgSync('chat assistant msg', () => persistChatMessage(req.user.id, 'assistant', out.reply));
    return { ...out, trace: redactTraceForClient(out.trace) };
  })
);

// G1: Server-Sent Events streaming endpoint for tool calls and final reply.
app.post('/api/chat/stream', requireAuth, async (req, res) => {
  let message;
  try {
    message = validateChatMessage(req.body);
  } catch (e) {
    return res.status(400).json({ error: e.message, code: e.code });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  bgSync('chat user msg', () => persistChatMessage(req.user.id, 'user', message));

  try {
    const out = await chat(req.user, message, {
      onEvent(evt) {
        if (evt.type === 'tool') send('tool', evt.tool);
        else if (evt.type === 'reply') send('reply', { reply: evt.reply });
        else if (evt.type === 'done') {
          send('done', { ...evt.payload, trace: redactTraceForClient(evt.payload.trace) });
        }
      },
    });
    // Await durable Postgres writes before closing the SSE stream.
    for (const t of out.trace) {
      try {
        await syncToolSideEffects(req.user, t.name, t.args, t.result);
      } catch (dbErr) {
        console.error(`[db] tool ${t.name} failed:`, dbErr.message);
      }
    }
    try {
      await persistChatMessage(req.user.id, 'assistant', out.reply);
    } catch (dbErr) {
      console.error('[db] chat assistant msg failed:', dbErr.message);
    }
  } catch (e) {
    send('error', { error: e.message, code: e.code || 'CHAT_ERROR' });
  } finally {
    res.end();
  }
});

app.post('/mcp', requireBearer, async (req, res) => {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
  for (const [name, [description, inputSchema, outputSchema]] of Object.entries(TOOLS)) {
    server.registerTool(name, { description, inputSchema, outputSchema }, async args => {
      try {
        const confHash = name === 'place_order' ? req.user.conf?.h || null : null;
        const o = run(req.user, name, args);
        if (isDbConfigured()) {
          if (name === 'place_order') await persistPlacedOrder(req.user, confHash, c.getRawOrder(o.order_id));
          else await syncToolSideEffects(req.user, name, args, o);
        }
        return { content: [{ type: 'text', text: JSON.stringify(o) }], structuredContent: o };
      } catch (e) {
        const errPayload = { code: e.code || 'ERROR', message: e.message };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(errPayload) }] };
      }
    });
  }
  const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    t.close();
    server.close();
  });
  await server.connect(t);
  await t.handleRequest(req, res, req.body);
});

app.all('/mcp', (req, res) => res.status(405).json({ error: 'METHOD_NOT_ALLOWED', code: 'METHOD_NOT_ALLOWED' }));

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'INVALID_JSON: Malformed request body', code: 'INVALID_JSON' });
  }
  return next(err);
});

if (process.argv[1]?.endsWith('server.js')) {
  const port = process.env.PORT || 3000;
  hydrateFromDb()
    .catch(err => console.error('[db] Startup hydration failed (running in-memory):', err.message))
    .finally(() => {
      app.listen(port, () =>
        console.log(`Twiggy Genie listening on http://localhost:${port} (storage: ${isDbConfigured() ? 'postgres' : 'memory'})`)
      );
    });
}
