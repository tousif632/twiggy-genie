const $ = id => document.getElementById(id);

const state = {
  profile: null,
  cart: { items: [], total: 0, eta_min: 0, address: '' },
  orders: [],
  cuisines: [],
  activeCuisine: '',
  filters: {
    veg_only: false,
    jain_only: false,
    spicy: false,
    under300: false,
    fast: false,
    open_only: false,
  },
  currentRestaurantId: null,
  manualConfirmationId: null,
  manualHighValueAckNeeded: false,
  chatPending: false,
  previewSource: null, // 'chat' | 'manual'
  activeStream: null,
  streamOrderId: null,
  toastTimer: null,
  ttsEnabled: localStorage.getItem('twiggy_tts') === '1',
  recognition: null,
  listening: false,
};

const CUISINE_STYLE = {
  'South Indian': { cls: 'c-south', emoji: '🥞' },
  Biryani: { cls: 'c-biryani', emoji: '🍛' },
  Chinese: { cls: 'c-chinese', emoji: '🍜' },
  'North Indian': { cls: 'c-north', emoji: '🍲' },
  'Street Food': { cls: 'c-street', emoji: '🌮' },
  Healthy: { cls: 'c-healthy', emoji: '🥗' },
  Desserts: { cls: 'c-desserts', emoji: '🍨' },
  Seafood: { cls: 'c-seafood', emoji: '🦐' },
};

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({ error: 'Invalid server response' }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function switchView(view) {
  const map = { browse: 'viewBrowse', menu: 'viewMenu', group: 'viewGroup', orders: 'viewOrders', settings: 'viewSettings' };
  for (const [k, id] of Object.entries(map)) {
    $(id).classList.toggle('hidden', k !== view);
  }
  $('navBrowse').classList.toggle('active', view === 'browse' || view === 'menu');
  $('navGroup').classList.toggle('active', view === 'group');
  $('navOrders').classList.toggle('active', view === 'orders');
  $('navSettings').classList.toggle('active', view === 'settings');
  if (view === 'orders') refreshOrders();
  if (view === 'group') refreshGroups();
}

function switchSidebar(tab) {
  const isChat = tab === 'chat';
  $('sideChatTab').classList.toggle('active', isChat);
  $('sideCartTab').classList.toggle('active', !isChat);
  $('sideChatPane').classList.toggle('hidden', !isChat);
  $('sideCartPane').classList.toggle('hidden', isChat);
  if (!isChat) renderCartPane();
}

function renderProfile(p) {
  state.profile = p;
  if ($('citySelect')) $('citySelect').value = p.city;
  const al = p.allergens?.length ? ` · no ${p.allergens.join(', ')}` : '';
  $('shieldBadge').textContent = `🛡 ${p.diet}${al}`;
  $('pDiet').value = p.diet;
  $('pCity').value = p.city;
  $('pAllergens').value = (p.allergens || []).join(', ');
  $('pBudget').value = p.budget;
  $('pAddress').value = p.address;
}

function cartQtyOf(dishId) {
  const found = (state.cart.items || []).find(i => i.dish_id === dishId);
  return found ? found.qty : 0;
}

function updateCartIndicators() {
  const count = (state.cart.items || []).reduce((s, i) => s + i.qty, 0);
  $('sideCartTab').textContent = `Cart (${count})`;
  const bar = $('miniCartBar');
  if (count > 0 && !$('previewCard').classList.contains('hidden')) {
    bar.classList.add('hidden');
  } else if (count > 0) {
    $('miniCartText').textContent = `${count} item${count > 1 ? 's' : ''} · ₹${state.cart.total}`;
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}

function renderPreviewCard(preview, source = 'chat') {
  state.previewSource = preview ? source : null;
  const card = $('previewCard');
  if (!preview) {
    card.classList.add('hidden');
    updateCartIndicators();
    return;
  }
  const body = $('previewBody');
  body.textContent = '';
  if (preview.restaurant_name) {
    body.append(el('div', { className: 'muted', text: preview.restaurant_name, style: 'font-weight:700;margin-bottom:4px' }));
  }
  for (const i of preview.items || []) {
    body.append(el('div', { className: 'row-between', style: 'font-size:12px;padding:2px 0' }, [
      el('span', { text: `${i.qty} × ${i.name}` }),
      el('span', { text: `₹${i.price * i.qty}` }),
    ]));
  }
  body.append(el('div', { style: 'font-weight:800;font-size:13px;margin-top:5px', text: `Total ₹${preview.total} · ETA ${preview.eta_min} min` }));
  body.append(el('div', { className: 'muted', text: `Deliver to: ${preview.address}` }));
  if (preview.needs_high_value_ack) {
    body.append(el('div', { style: 'color:var(--warn);font-weight:700;font-size:12px;margin-top:4px', text: 'High-value order (>₹2,000): confirm total to generate order ID.' }));
    $('confirmYesBtn').textContent = `Confirm ₹${preview.total}`;
  } else {
    $('confirmYesBtn').textContent = 'Yes, place order';
  }
  card.classList.remove('hidden');
  updateCartIndicators();
}

async function setCartItem(dishId, qty) {
  try {
    const cart = await api('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id: dishId, qty }),
    });
    state.cart = cart;
    state.manualConfirmationId = null;
    state.manualHighValueAckNeeded = false;
    state.chatPending = false;
    if (state.previewSource === 'chat' || state.previewSource === 'manual') renderPreviewCard(null);
    updateCartIndicators();
    renderCartPane();
    if (!$('viewMenu').classList.contains('hidden') && state.currentRestaurantId) {
      openMenu(state.currentRestaurantId, true);
    }
    showToast(qty === 0 ? 'Removed from cart' : 'Cart updated');
  } catch (e) {
    showToast(e.message);
  }
}

function renderCartPane() {
  const pane = $('sideCartPane');
  pane.textContent = '';
  const c = state.cart;
  if (!c.items?.length) {
    pane.append(el('div', { className: 'empty-state', style: 'margin-top:20px' }, [
      el('div', { style: 'font-size:32px;margin-bottom:6px', text: '🛒' }),
      el('div', { style: 'font-weight:700;color:var(--text)', text: 'Your cart is empty' }),
      el('div', { className: 'muted', text: 'Add dishes from restaurants or ask Genie AI.' }),
    ]));
    return;
  }

  if (c.restaurant_name) {
    pane.append(el('div', { style: 'font-weight:800;font-size:15px', text: c.restaurant_name }));
  }

  const list = el('div');
  for (const item of c.items) {
    const ctrl = el('div', { className: 'qty-ctrl' }, [
      el('button', { text: '−', type: 'button', onClick: () => setCartItem(item.dish_id, item.qty - 1) }),
      el('span', { text: String(item.qty) }),
      el('button', { text: '+', type: 'button', onClick: () => setCartItem(item.dish_id, item.qty + 1) }),
    ]);
    list.append(el('div', { className: 'cart-row' }, [
      el('div', { style: 'flex:1;min-width:0' }, [
        el('div', { style: 'font-weight:700;font-size:13px', text: item.name }),
        el('div', { className: 'muted', text: `₹${item.price} each` }),
      ]),
      ctrl,
      el('div', { style: 'font-weight:700;min-width:48px;text-align:right', text: `₹${item.price * item.qty}` }),
    ]));
  }
  pane.append(list);

  pane.append(el('div', { className: 'cart-total' }, [
    el('span', { text: 'Total (no delivery fee)' }),
    el('span', { text: `₹${c.total}` }),
  ]));
  pane.append(el('div', { className: 'muted', text: `ETA ~${c.eta_min} min · Deliver to ${c.address}` }));
  if (c.max_total) {
    pane.append(el('div', { className: 'muted', style: 'color:var(--ok);font-weight:600', text: `Session budget cap: ₹${c.max_total}` }));
  }

  const actions = el('div', { className: 'stack', style: 'gap:8px;margin-top:8px' });
  if (state.manualConfirmationId) {
    actions.append(el('button', {
      className: 'btn ok',
      type: 'button',
      text: `Place order · ₹${c.total}`,
      onClick: placeManualOrder,
    }));
  } else {
    actions.append(el('button', {
      className: 'btn',
      type: 'button',
      text: state.manualHighValueAckNeeded ? `Accept ₹${c.total} & continue` : 'Preview & checkout',
      onClick: () => previewManualOrder(state.manualHighValueAckNeeded),
    }));
  }
  actions.append(el('button', {
    className: 'btn secondary sm',
    type: 'button',
    text: 'Clear cart',
    onClick: async () => {
      for (const i of [...c.items]) {
        await api('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: i.dish_id, qty: 0 }) });
      }
      state.cart = await api('/api/cart');
      state.manualConfirmationId = null;
      state.manualHighValueAckNeeded = false;
      renderPreviewCard(null);
      updateCartIndicators();
      renderCartPane();
    },
  }));
  pane.append(actions);
}

async function previewManualOrder(ackHigh = false) {
  try {
    const out = await api('/api/cart/preview', {
      method: 'POST',
      body: JSON.stringify({ acknowledge_high_value: Boolean(ackHigh) }),
    });
    if (out.needs_high_value_ack) {
      state.manualHighValueAckNeeded = true;
      state.manualConfirmationId = null;
      renderCartPane();
      renderPreviewCard(out, 'manual');
      switchSidebar('chat');
      showToast(`Total is ₹${out.total} (>₹2,000). Confirm to continue.`);
      return;
    }
    state.manualHighValueAckNeeded = false;
    state.manualConfirmationId = out.confirmation_id;
    renderCartPane();
    renderPreviewCard(out, 'manual');
    switchSidebar('chat');
  } catch (e) {
    showToast(e.message);
  }
}

async function placeManualOrder() {
  if (!state.manualConfirmationId) return;
  try {
    const order = await api('/api/cart/place', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: state.manualConfirmationId }),
    });
    state.manualConfirmationId = null;
    state.manualHighValueAckNeeded = false;
    renderPreviewCard(null);
    state.cart = await api('/api/cart');
    updateCartIndicators();
    renderCartPane();
    addChatMsg(`Order ${order.order_id} placed at ${order.restaurant_name}! Total ₹${order.total}. ETA ${order.eta_min} min.`, 'bot');
    showToast(`Order ${order.order_id} placed!`);
    startOrderStream(order.order_id);
    await refreshOrders();
    switchView('orders');
    switchSidebar('chat');
  } catch (e) {
    showToast(e.message);
  }
}

async function refreshRestaurants() {
  const params = new URLSearchParams();
  const q = $('searchInput').value.trim();
  if (q) params.set('query', q);
  if (state.activeCuisine) params.set('cuisine', state.activeCuisine);
  if (state.filters.veg_only) params.set('veg_only', 'true');
  if (state.filters.jain_only) params.set('jain_only', 'true');
  if (state.filters.spicy) params.set('min_spice', '3');
  if (state.filters.under300) params.set('max_price', '300');
  if (state.filters.fast) params.set('max_eta', '30');
  if (state.filters.open_only) params.set('open_only', 'true');

  try {
    const data = await api('/api/restaurants?' + params.toString());
    state.cuisines = data.cuisines || [];
    renderCuisineChips();
    renderRestaurantGrid(data.restaurants || []);
  } catch (e) {
    showToast(e.message);
  }
}

function renderCuisineChips() {
  const box = $('cuisineChips');
  box.textContent = '';
  box.append(el('button', {
    className: 'chip cuisine' + (state.activeCuisine === '' ? ' active' : ''),
    text: 'All cuisines',
    type: 'button',
    onClick: () => { state.activeCuisine = ''; refreshRestaurants(); },
  }));
  for (const c of state.cuisines) {
    box.append(el('button', {
      className: 'chip cuisine' + (state.activeCuisine === c ? ' active' : ''),
      text: `${CUISINE_STYLE[c]?.emoji || '🍽'} ${c}`,
      type: 'button',
      onClick: () => { state.activeCuisine = state.activeCuisine === c ? '' : c; refreshRestaurants(); },
    }));
  }
}

function renderRestaurantGrid(list) {
  $('restCount').textContent = `${list.length} restaurant${list.length === 1 ? '' : 's'} in ${state.profile?.city || ''}`;
  const grid = $('restGrid');
  grid.textContent = '';
  if (!list.length) {
    grid.append(el('div', { className: 'empty-state', style: 'grid-column:1/-1' }, [
      el('div', { style: 'font-weight:700;color:var(--text)', text: 'No restaurants match those filters' }),
      el('div', { className: 'muted', text: 'Try clearing a filter chip or ask Genie AI for safe alternatives.' }),
    ]));
    return;
  }

  for (const r of list) {
    const st = CUISINE_STYLE[r.cuisine] || { cls: 'c-north', emoji: '🍽' };
    const priceBand = '₹'.repeat(Math.max(1, Math.min(4, r.price_band || 2)));
    const card = el('article', {
      className: 'rest-card' + (r.open ? '' : ' closed'),
      onClick: () => openMenu(r.restaurant_id),
    }, [
      el('div', { className: 'rest-banner ' + st.cls }, [
        el('span', { className: 'banner-tag', text: r.cuisine }),
        el('div', { className: 'banner-bottom' }, [
          el('span', { className: 'banner-emoji', text: st.emoji }),
          el('span', { className: 'eta-pill', text: r.open ? `${r.eta_min} min` : 'CLOSED' }),
        ]),
      ]),
      el('div', { className: 'rest-body' }, [
        el('div', { className: 'row-between' }, [
          el('h3', { className: 'rest-name', text: r.name }),
          r.open
            ? el('span', { className: 'rating-pill' + (r.rating < 4 ? ' mid' : ''), text: `★ ${r.rating}` })
            : el('span', { className: 'closed-pill', text: 'Closed' }),
        ]),
        el('div', { className: 'muted', text: `${r.cuisine} · ${priceBand} · From ₹${r.min_price ?? '-'}` }),
        r.top_dishes?.length
          ? el('div', { className: 'muted', style: 'font-size:11px', text: r.top_dishes.join(' · ') })
          : null,
        el('div', {
          className: 'safety-note',
          text: `${r.safe_dish_count} safe dishes` + (r.hidden_count ? ` · ${r.hidden_count} hidden for your profile` : ''),
        }),
      ]),
    ]);
    grid.append(card);
  }
}

async function openMenu(restaurantId, keepView = false) {
  try {
    const m = await api(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`);
    state.currentRestaurantId = restaurantId;
    const hdr = $('menuHeader');
    hdr.textContent = '';
    hdr.append(el('div', { className: 'row-between' }, [
      el('div', {}, [
        el('h2', { style: 'margin:0;font-size:20px;font-weight:800', text: m.name }),
        el('div', { className: 'muted', text: `${m.cuisine} · Open hours ${m.open_hours} (IST)` }),
      ]),
      el('div', { className: 'row' }, [
        el('span', { className: 'rating-pill' + (m.rating < 4 ? ' mid' : ''), text: `★ ${m.rating}` }),
        m.open
          ? el('span', { className: 'shield-badge', text: 'Open now' })
          : el('span', { className: 'closed-pill', text: 'Closed' }),
      ]),
    ]));
    hdr.append(el('div', { className: 'muted', style: 'margin-top:8px;color:var(--ok);font-weight:700', text: `🛡 Showing ${m.dishes.length} safe dishes · ${m.hidden_count} hidden due to your diet/allergens` }));

    const list = $('dishList');
    list.textContent = '';
    if (!m.dishes.length) {
      list.append(el('div', { className: 'empty-state', text: 'No dishes at this restaurant match your safety profile.' }));
    } else {
      for (const d of m.dishes) {
        const qty = cartQtyOf(d.dish_id);
        const tags = el('div', { className: 'row', style: 'gap:5px;margin-top:4px' });
        if (d.jain_friendly) tags.append(el('span', { className: 'tag jain', text: 'Jain' }));
        if (d.spice > 0) tags.append(el('span', { className: 'tag', text: '🌶'.repeat(Math.min(5, d.spice)) }));
        tags.append(el('span', { className: 'tag', text: `★ ${d.rating}` }));
        tags.append(el('span', { className: 'tag', text: `${d.eta_min} min` }));
        for (const a of d.allergens || []) {
          tags.append(el('span', { className: 'tag allergen', text: a }));
        }

        const action = !m.open
          ? el('span', { className: 'closed-pill', text: 'Closed' })
          : qty > 0
            ? el('div', { className: 'qty-ctrl' }, [
                el('button', { text: '−', type: 'button', onClick: () => setCartItem(d.dish_id, qty - 1) }),
                el('span', { text: String(qty) }),
                el('button', { text: '+', type: 'button', onClick: () => setCartItem(d.dish_id, qty + 1) }),
              ])
            : el('button', { className: 'btn secondary sm', style: 'color:var(--ok);border-color:var(--ok);font-weight:800', text: '+ ADD', type: 'button', onClick: () => setCartItem(d.dish_id, 1) });

        list.append(el('div', { className: 'dish-card' }, [
          el('div', { style: 'flex:1;min-width:0' }, [
            el('div', { className: 'row', style: 'gap:7px' }, [
              el('span', { className: 'veg-dot ' + d.veg_type }),
              el('strong', { style: 'font-size:15px', text: d.name }),
            ]),
            el('div', { style: 'font-weight:800;margin-top:3px', text: `₹${d.price}` }),
            tags,
          ]),
          action,
        ]));
      }
    }
    if (!keepView) switchView('menu');
  } catch (e) {
    showToast(e.message);
  }
}

async function refreshUsual() {
  try {
    const { items } = await api('/api/usual');
    const wrap = $('usualWrap');
    const strip = $('usualStrip');
    strip.textContent = '';
    if (!items?.length) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    for (const u of items) {
      strip.append(el('div', { className: 'usual-card' }, [
        el('div', { style: 'font-weight:800;font-size:13px', text: u.name }),
        el('div', { className: 'muted', text: `${u.restaurant_name} · ×${u.times_ordered}` }),
        el('div', { className: 'row-between', style: 'margin-top:6px' }, [
          el('strong', { text: `₹${u.price}` }),
          u.safe_and_open
            ? el('button', { className: 'btn sm', text: '+ Reorder', type: 'button', onClick: () => setCartItem(u.dish_id, 1) })
            : el('span', { className: 'closed-pill', text: u.blocked_reasons?.[0] || 'Unavailable' }),
        ]),
      ]));
    }
  } catch {}
}

function renderLiveBanner(order) {
  const banner = $('liveBanner');
  if (!order || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
    banner.classList.add('hidden');
    return;
  }
  const idx = STEPS.indexOf(order.status);
  banner.textContent = '';
  banner.append(el('div', { className: 'row-between' }, [
    el('div', {}, [
      el('div', { style: 'font-weight:800;font-size:14px', text: `Live Order #${order.order_id} · ${order.restaurant_name}` }),
      el('div', { style: 'font-size:12px;opacity:0.8', text: `₹${order.total} · ${order.status.replace(/_/g, ' ')} · ${order.time_left_sec || 0}s left (demo speed)` }),
    ]),
    order.status === 'PLACED' || order.status === 'ACCEPTED'
      ? el('button', {
          className: 'btn danger sm',
          text: 'Cancel',
          type: 'button',
          onClick: () => cancelOrder(order.order_id),
        })
      : null,
  ]));
  const stepper = el('div', { className: 'stepper' });
  STEPS.forEach((s, i) => {
    stepper.append(el('div', {
      className: 'step' + (i < idx ? ' done' : i === idx ? ' curr' : ''),
      text: s.replace(/_/g, ' '),
    }));
  });
  banner.append(stepper);
  banner.classList.remove('hidden');
}

function startOrderStream(orderId) {
  if (state.streamOrderId === orderId && state.activeStream) return;
  if (state.activeStream) {
    state.activeStream.close();
    state.activeStream = null;
  }
  state.streamOrderId = orderId;
  let lastSeen = null;
  const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream`);
  state.activeStream = es;
  es.addEventListener('status', e => {
    const o = JSON.parse(e.data);
    renderLiveBanner(o);
    if (lastSeen && lastSeen !== o.status) {
      addChatMsg(`Order ${o.order_id} update: ${o.status.replace(/_/g, ' ')}.`, 'bot', { speak: true });
      refreshOrders();
    }
    lastSeen = o.status;
    if (o.status === 'DELIVERED' || o.status === 'CANCELLED') {
      es.close();
      state.activeStream = null;
      state.streamOrderId = null;
      refreshOrders();
    }
  });
  es.addEventListener('tick', e => {
    const d = JSON.parse(e.data);
    const active = state.orders.find(o => o.order_id === d.order_id);
    if (active) {
      active.time_left_sec = d.time_left_sec;
      renderLiveBanner({ ...active, status: d.status, time_left_sec: d.time_left_sec });
    }
  });
  es.onerror = () => {
    es.close();
    state.activeStream = null;
    state.streamOrderId = null;
  };
}

async function cancelOrder(orderId) {
  try {
    await api(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
    showToast(`Order ${orderId} cancelled`);
    await refreshOrders();
  } catch (e) {
    showToast(e.message);
  }
}

async function refreshOrders() {
  try {
    const { orders } = await api('/api/orders');
    state.orders = orders || [];
    const active = state.orders.find(o => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
    if (active) {
      renderLiveBanner(active);
      startOrderStream(active.order_id);
    } else {
      $('liveBanner').classList.add('hidden');
    }

    const box = $('ordersList');
    box.textContent = '';
    if (!state.orders.length) {
      box.append(el('div', { className: 'empty-state', text: 'No orders yet. Pick a restaurant or ask Genie AI to order!' }));
      return;
    }

    for (const o of state.orders) {
      const itemsText = (o.items || []).map(i => `${i.qty}× ${i.name}`).join(', ');
      const stepIdx = STEPS.indexOf(o.status);
      const card = el('div', { className: 'order-card' }, [
        el('div', { className: 'row-between' }, [
          el('div', {}, [
            el('strong', { style: 'font-size:15px', text: `${o.restaurant_name || 'Order'} ` }),
            el('span', { className: 'muted', text: `#${o.order_id}` }),
          ]),
          el('span', { className: 'status-pill ' + o.status, text: o.status.replace(/_/g, ' ') }),
        ]),
        el('div', { className: 'muted', style: 'margin:5px 0', text: itemsText }),
        el('div', { className: 'muted', text: `₹${o.total} · ETA ${o.eta_min} min · ${o.address}` }),
      ]);
      if (o.status !== 'CANCELLED') {
        const bar = el('div', { className: 'stepper', style: 'margin-top:10px' });
        STEPS.forEach((s, i) => {
          bar.append(el('div', {
            className: 'step' + (i < stepIdx ? ' done' : i === stepIdx ? ' curr' : ''),
            style: i < stepIdx ? 'background:var(--ok);color:#fff' : i === stepIdx ? 'background:var(--brand);color:#fff' : 'background:#eef0f3;color:var(--muted)',
            text: s.replace(/_/g, ' '),
          }));
        });
        card.append(bar);
      }
      const actions = el('div', { className: 'row', style: 'margin-top:10px' });
      if (o.status === 'PLACED' || o.status === 'ACCEPTED') {
        actions.append(el('button', {
          className: 'btn danger sm',
          text: 'Cancel order',
          type: 'button',
          onClick: () => cancelOrder(o.order_id),
        }));
      }
      actions.append(el('button', {
        className: 'btn secondary sm',
        text: 'Reorder',
        type: 'button',
        onClick: async () => {
          try {
            for (const i of o.items || []) {
              await api('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: i.dish_id, qty: i.qty }) });
            }
            state.cart = await api('/api/cart');
            updateCartIndicators();
            renderCartPane();
            switchSidebar('cart');
            showToast('Re-added safe items to cart');
          } catch (e) {
            showToast(e.message);
          }
        },
      }));
      card.append(actions);
      box.append(card);
    }
  } catch {}
}

function cleanForSpeech(text) {
  return String(text || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/₹/g, 'rupees ')
    .replace(/[#|*_~]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stopSpeaking() {
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
}

function speakText(text) {
  if (!('speechSynthesis' in window)) {
    showToast('Voice output not supported in this browser');
    return;
  }
  const clean = cleanForSpeech(text);
  if (!clean) return;
  stopSpeaking();
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = 'en-IN';
  utter.rate = 1.03;
  const voices = window.speechSynthesis.getVoices();
  const indian = voices.find(v => /en[-_]IN/i.test(v.lang)) || voices.find(v => /hi[-_]IN/i.test(v.lang));
  if (indian) utter.voice = indian;
  window.speechSynthesis.speak(utter);
}

function renderTtsButton() {
  const btn = $('ttsToggleBtn');
  if (!btn) return;
  btn.textContent = state.ttsEnabled ? '🔊' : '🔇';
  btn.classList.toggle('active', state.ttsEnabled);
  btn.title = state.ttsEnabled ? 'Auto-read ON (click to mute)' : 'Auto-read OFF (click to enable)';
}

function initVoiceInput() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('micBtn');
  if (!micBtn) return;
  if (!SR) {
    micBtn.title = 'Voice input requires Chrome / Edge';
    micBtn.addEventListener('click', () => showToast('Voice input is supported in Chrome & Edge'));
    return;
  }

  const rec = new SR();
  rec.lang = 'en-IN';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  state.recognition = rec;

  let finalTranscript = '';

  rec.onstart = () => {
    state.listening = true;
    finalTranscript = '';
    micBtn.classList.add('listening');
    micBtn.textContent = '■';
    $('msgInput').placeholder = 'Listening... speak now';
    stopSpeaking();
  };

  rec.onresult = event => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalTranscript += t + ' ';
      else interim += t;
    }
    $('msgInput').value = (finalTranscript + interim).trim();
  };

  rec.onerror = event => {
    const msg =
      event.error === 'not-allowed'
        ? 'Microphone permission denied'
        : event.error === 'no-speech'
          ? 'No speech detected — try again'
          : `Voice error: ${event.error}`;
    showToast(msg);
  };

  rec.onend = () => {
    state.listening = false;
    micBtn.classList.remove('listening');
    micBtn.textContent = '🎤';
    $('msgInput').placeholder = 'Type or tap 🎤 to tell Genie...';
    const text = finalTranscript.trim();
    if (text) sendChat(text);
  };

  micBtn.addEventListener('click', () => {
    if (state.listening) {
      rec.stop();
    } else {
      try { rec.start(); } catch {}
    }
  });
}

function addChatMsg(text, cls = 'bot', { speak = false } = {}) {
  const log = $('chatLog');
  if (cls === 'bot' && 'speechSynthesis' in window) {
    const wrap = el('div', { className: 'msg-wrap' }, [
      el('div', { className: 'msg bot', text }),
      el('button', {
        className: 'speak-btn',
        type: 'button',
        text: '🔊 Listen',
        onClick: () => speakText(text),
      }),
    ]);
    log.append(wrap);
    if (speak && state.ttsEnabled) speakText(text);
  } else {
    log.append(el('div', { className: 'msg ' + cls, text }));
  }
  log.scrollTop = log.scrollHeight;
}

function addTrace(t) {
  const summaryText = `⚙ ${t.name}${t.summary ? ' — ' + t.summary : ''}`;
  const detailText = `args: ${t.args || '{}'}\nresult: ${JSON.stringify(t.result, null, 2)}`;
  const d = el('details', { className: 'trace' }, [
    el('summary', { text: summaryText }),
    el('pre', { text: detailText }),
  ]);
  $('chatLog').append(d);
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
}

async function sendChat(text) {
  const clean = text.trim();
  if (!clean) return;
  $('msgInput').value = '';
  $('sendBtn').disabled = true;
  $('confirmYesBtn').disabled = true;
  $('confirmNoBtn').disabled = true;
  switchSidebar('chat');
  addChatMsg(clean, 'user');

  try {
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: clean }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let finalPayload = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() || '';
      for (const block of blocks) {
        let evt = 'message';
        let dataStr = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) evt = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        const data = JSON.parse(dataStr);
        if (evt === 'tool') addTrace(data);
        else if (evt === 'reply') addChatMsg(data.reply, 'bot', { speak: true });
        else if (evt === 'done') finalPayload = data;
        else if (evt === 'error') addChatMsg('Error: ' + data.error, 'err');
      }
    }
    if (finalPayload) {
      state.cart = finalPayload.cart || state.cart;
      state.chatPending = Boolean(finalPayload.pending_confirmation);
      if (finalPayload.provider) $('aiSub').textContent = `Active model: ${finalPayload.provider}`;
      renderPreviewCard(finalPayload.pending_confirmation ? finalPayload.preview : null, 'chat');
      updateCartIndicators();
      renderCartPane();
      if (finalPayload.order) {
        startOrderStream(finalPayload.order.order_id);
        await refreshOrders();
        await refreshUsual();
        switchView('orders');
      }
    }
  } catch (e) {
    addChatMsg('Error: ' + e.message, 'err');
  } finally {
    $('sendBtn').disabled = false;
    $('confirmYesBtn').disabled = false;
    $('confirmNoBtn').disabled = false;
  }
}

async function loadHealthBadge() {
  try {
    const h = await api('/api/health');
    const b = $('dbBadge');
    b.textContent = h.storage === 'postgres' ? 'DB: Postgres' : 'DB: Memory';
    b.classList.remove('hidden');
  } catch {}
}

async function refreshContext() {
  try {
    const ctx = await api('/api/context');
    const wb = $('weatherBadge');
    if (!wb) return;
    if (ctx.weather?.temp_c != null) {
      wb.textContent = `🌤 ${ctx.weather.temp_c}°C · ${ctx.weather.condition} · ${ctx.meal_slot}`;
    } else {
      wb.textContent = `🕒 ${ctx.time_ist} IST · ${ctx.meal_slot}`;
    }
    wb.title = ctx.suggestion_hint || '';
    wb.classList.remove('hidden');
  } catch {}
}

async function enterApp(profile) {
  renderProfile(profile);
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  loadHealthBadge();
  refreshContext();
  state.cart = await api('/api/cart').catch(() => ({ items: [], total: 0, eta_min: 0, address: '' }));
  updateCartIndicators();
  renderCartPane();
  await Promise.all([refreshRestaurants(), refreshOrders(), refreshUsual()]);
  if (!$('chatLog').childNodes.length) {
    addChatMsg('Hi! Browse restaurants on the left or tell me what you feel like eating.', 'bot');
  }
}

function exitApp() {
  stopSpeaking();
  if (state.listening && state.recognition) {
    try { state.recognition.stop(); } catch {}
  }
  if (state.activeStream) {
    state.activeStream.close();
    state.activeStream = null;
  }
  $('appView').classList.add('hidden');
  $('authView').classList.remove('hidden');
}

async function doAuth(kind) {
  $('authErr').textContent = '';
  try {
    const r = await api('/api/' + kind, {
      method: 'POST',
      body: JSON.stringify({
        email: $('email').value,
        password: $('password').value,
        diet: $('diet').value,
        city: $('city').value,
        allergens: $('allergens').value.split(',').map(s => s.trim()).filter(Boolean),
        budget: Number($('budget').value || 500),
      }),
    });
    $('chatLog').textContent = '';
    await enterApp(r.profile);
  } catch (e) {
    $('authErr').textContent = e.message;
  }
}

// Wire events
$('signupBtn').addEventListener('click', () => doAuth('signup'));
$('loginBtn').addEventListener('click', () => doAuth('login'));
$('logoutBtn').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); exitApp(); });
$('brandHome').addEventListener('click', () => switchView('browse'));
const groupConfirmations = {};
const groupHighValueAck = {};

async function refreshGroups() {
  try {
    const { groups } = await api('/api/groups');
    const box = $('groupsList');
    box.textContent = '';
    if (!groups?.length) {
      box.append(el('div', { className: 'empty-state', text: 'No group orders yet. Start one above and share the link!' }));
      return;
    }
    for (const g of groups) {
      const shareUrl = `${location.origin}/group.html?code=${encodeURIComponent(g.code)}`;
      const al = g.combined_constraints.allergens.length ? ` · no ${g.combined_constraints.allergens.join(', ')}` : '';
      const card = el('div', { className: 'panel-card' }, [
        el('div', { className: 'row-between' }, [
          el('div', {}, [
            el('strong', { style: 'font-size:16px', text: g.name }),
            el('div', { className: 'muted', text: `${g.city} · ${g.restaurant_name || 'Pick a restaurant'} · ${g.members.length} member(s)` }),
          ]),
          el('span', { className: 'status-pill ' + (g.status === 'PLACED' ? 'DELIVERED' : 'PLACED'), text: g.status === 'PLACED' ? `PLACED #${g.order_id}` : 'OPEN' }),
        ]),
        el('div', { className: 'shield-badge', style: 'margin-top:8px', text: `🛡 Combined: ${g.combined_constraints.diet}${al}` }),
        el('div', { className: 'row', style: 'margin-top:10px' }, [
          el('input', { value: shareUrl, readonly: 'true', style: 'flex:1;min-width:200px;padding:7px 9px;border:1px solid var(--border);border-radius:8px;font-size:12px' }),
          el('button', {
            className: 'btn secondary sm',
            type: 'button',
            text: 'Copy link',
            onClick: async () => {
              try { await navigator.clipboard.writeText(shareUrl); showToast('Group link copied!'); }
              catch { showToast(shareUrl); }
            },
          }),
          el('a', { className: 'btn secondary sm', href: shareUrl, target: '_blank', style: 'text-decoration:none', text: 'Open guest page' }),
        ]),
      ]);

      if (g.conflicts?.length) {
        card.append(el('div', {
          className: 'muted',
          style: 'margin-top:8px;color:var(--warn);font-weight:700',
          text: `⚠ Conflicts: ${g.conflicts.map(x => `${x.name} (${x.reasons.join(', ')})`).join('; ')}`,
        }));
      }

      if (g.items.length) {
        const list = el('div', { style: 'margin-top:10px' });
        for (const i of g.items) {
          list.append(el('div', { className: 'cart-row' }, [
            el('div', {}, [
              el('span', { style: 'font-weight:700', text: `${i.qty} × ${i.name}` }),
              el('span', { className: 'muted', text: ` — ${i.added_by}` }),
            ]),
            el('div', { className: 'row' }, [
              el('strong', { text: `₹${i.price * i.qty}` }),
              g.status === 'OPEN'
                ? el('button', {
                    className: 'btn secondary sm',
                    type: 'button',
                    text: 'Remove',
                    onClick: async () => {
                      await api(`/api/groups/${encodeURIComponent(g.code)}/items`, {
                        method: 'POST',
                        body: JSON.stringify({ dish_id: i.dish_id, qty: 0, added_by: i.added_by }),
                      });
                      delete groupConfirmations[g.code];
                      refreshGroups();
                    },
                  })
                : null,
            ]),
          ]));
        }
        list.append(el('div', { className: 'cart-total' }, [
          el('span', { text: `Total · ETA ~${g.eta_min} min` }),
          el('span', { text: `₹${g.total}` }),
        ]));
        card.append(list);
      }

      if (g.status === 'OPEN' && g.items.length) {
        const actions = el('div', { className: 'row', style: 'margin-top:10px' });
        if (groupConfirmations[g.code]) {
          actions.append(el('button', {
            className: 'btn ok sm',
            type: 'button',
            text: `Confirm & Place Group Order (₹${g.total})`,
            onClick: async () => {
              try {
                const res = await api(`/api/groups/${encodeURIComponent(g.code)}/place`, {
                  method: 'POST',
                  body: JSON.stringify({ confirmation_id: groupConfirmations[g.code] }),
                });
                delete groupConfirmations[g.code];
                delete groupHighValueAck[g.code];
                showToast(`Group order #${res.order.order_id} placed!`);
                startOrderStream(res.order.order_id);
                await refreshOrders();
                await refreshGroups();
                switchView('orders');
              } catch (e) {
                showToast(e.message);
              }
            },
          }));
        } else {
          actions.append(el('button', {
            className: 'btn sm',
            type: 'button',
            text: groupHighValueAck[g.code] ? `Accept ₹${g.total} (>₹2,000) & preview` : 'Preview group order',
            onClick: async () => {
              try {
                const prev = await api(`/api/groups/${encodeURIComponent(g.code)}/preview`, {
                  method: 'POST',
                  body: JSON.stringify({ acknowledge_high_value: Boolean(groupHighValueAck[g.code]) }),
                });
                if (prev.needs_high_value_ack) {
                  groupHighValueAck[g.code] = true;
                  showToast(`Total is ₹${prev.total} (>₹2,000). Click again to accept.`);
                } else {
                  groupHighValueAck[g.code] = false;
                  groupConfirmations[g.code] = prev.confirmation_id;
                  showToast('Group preview ready — click Confirm & Place!');
                }
                refreshGroups();
              } catch (e) {
                showToast(e.message);
              }
            },
          }));
        }
        actions.append(el('button', { className: 'btn secondary sm', type: 'button', text: 'Refresh', onClick: refreshGroups }));
        card.append(actions);
      }
      box.append(card);
    }
  } catch (e) {
    showToast(e.message);
  }
}

$('navBrowse').addEventListener('click', () => { switchView('browse'); refreshRestaurants(); });
$('navGroup').addEventListener('click', () => switchView('group'));
$('createGroupForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const res = await api('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ name: $('groupNameInput').value.trim() }),
    });
    $('groupNameInput').value = '';
    showToast('Group order created! Share the link with friends.');
    await refreshGroups();
    try { await navigator.clipboard.writeText(res.share_url); } catch {}
  } catch (err) {
    showToast(err.message);
  }
});
$('navOrders').addEventListener('click', () => switchView('orders'));
$('navSettings').addEventListener('click', () => switchView('settings'));
$('backBrowseBtn').addEventListener('click', () => switchView('browse'));
$('refreshOrdersBtn').addEventListener('click', refreshOrders);
$('sideChatTab').addEventListener('click', () => switchSidebar('chat'));
$('sideCartTab').addEventListener('click', () => switchSidebar('cart'));
$('miniCartBar').addEventListener('click', () => switchSidebar('cart'));

$('citySelect').addEventListener('change', async e => {
  const newCity = e.target.value;
  if (!state.profile || newCity === state.profile.city) return;
  const hadCart = (state.cart.items || []).length > 0;
  try {
    const p = await api('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({ city: newCity }),
    });
    renderProfile(p);
    state.activeCuisine = '';
    state.currentRestaurantId = null;
    state.manualConfirmationId = null;
    state.manualHighValueAckNeeded = false;
    state.chatPending = false;
    renderPreviewCard(null);
    state.cart = await api('/api/cart');
    updateCartIndicators();
    renderCartPane();
    switchView('browse');
    await Promise.all([refreshRestaurants(), refreshUsual(), refreshContext()]);
    showToast(hadCart ? `Switched to ${newCity} (cart cleared)` : `Switched to ${newCity}`);
  } catch (err) {
    e.target.value = state.profile.city;
    showToast(err.message);
  }
});

let searchTimer = null;
$('searchInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (!$('viewBrowse').classList.contains('hidden')) refreshRestaurants();
    else { switchView('browse'); refreshRestaurants(); }
  }, 220);
});

document.querySelectorAll('#filterChips .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.filter;
    state.filters[key] = !state.filters[key];
    btn.classList.toggle('active', state.filters[key]);
    refreshRestaurants();
  });
});

document.querySelectorAll('.quick-chip').forEach(btn => {
  btn.addEventListener('click', () => sendChat(btn.dataset.prompt));
});

$('chatForm').addEventListener('submit', e => { e.preventDefault(); sendChat($('msgInput').value); });

$('confirmYesBtn').addEventListener('click', () => {
  if (state.previewSource === 'manual') {
    if (state.manualHighValueAckNeeded) previewManualOrder(true);
    else placeManualOrder();
  } else {
    sendChat('yes');
  }
});

$('confirmNoBtn').addEventListener('click', () => {
  if (state.previewSource === 'manual') {
    state.manualConfirmationId = null;
    state.manualHighValueAckNeeded = false;
    renderPreviewCard(null);
    renderCartPane();
    showToast('Preview cancelled');
  } else {
    sendChat('no');
  }
});

$('resetChatBtn').addEventListener('click', async () => {
  stopSpeaking();
  await api('/api/chat/reset', { method: 'POST' });
  $('chatLog').textContent = '';
  state.chatPending = false;
  if (state.previewSource === 'chat') renderPreviewCard(null);
  addChatMsg('Started a fresh chat. Your cart is still intact.', 'bot');
});

$('ttsToggleBtn').addEventListener('click', () => {
  state.ttsEnabled = !state.ttsEnabled;
  localStorage.setItem('twiggy_tts', state.ttsEnabled ? '1' : '0');
  renderTtsButton();
  if (!state.ttsEnabled) stopSpeaking();
  showToast(state.ttsEnabled ? 'Voice replies enabled' : 'Voice replies muted');
});

renderTtsButton();
initVoiceInput();

$('profileForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('profileMsg').textContent = '';
  try {
    const p = await api('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        diet: $('pDiet').value,
        city: $('pCity').value,
        allergens: $('pAllergens').value.split(',').map(s => s.trim()).filter(Boolean),
        budget: Number($('pBudget').value),
        address: $('pAddress').value,
      }),
    });
    renderProfile(p);
    state.manualConfirmationId = null;
    state.manualHighValueAckNeeded = false;
    renderPreviewCard(null);
    state.cart = await api('/api/cart');
    updateCartIndicators();
    renderCartPane();
    await Promise.all([refreshRestaurants(), refreshUsual()]);
    $('profileMsg').textContent = 'Saved!';
    showToast('Profile updated');
  } catch (err) {
    $('profileMsg').textContent = err.message;
  }
});

$('genTokenBtn').addEventListener('click', async () => {
  try {
    const { token } = await api('/api/tokens', { method: 'POST' });
    const snippet = JSON.stringify({
      mcpServers: { twiggy: { url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
    }, null, 2);
    $('tokenOut').textContent = `Bearer Token:\n${token}\n\nCursor mcp.json:\n${snippet}`;
    $('tokenOut').classList.remove('hidden');
  } catch (err) {
    $('tokenOut').textContent = err.message;
    $('tokenOut').classList.remove('hidden');
  }
});

// Auto-restore session via httpOnly cookie
api('/api/profile').then(enterApp).catch(exitApp);
