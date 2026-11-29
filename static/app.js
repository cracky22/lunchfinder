(() => {
'use strict';
const BUILD = (document.currentScript && new URL(document.currentScript.src).searchParams.get('v')) || 'dev';

/* ---------- Helfer ---------- */
const $ = (s, el = document) => el.querySelector(s);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

const ICONS = {
  event: 'M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7z',
  restaurant: 'M11 9H9V2H7v7H5V2H3v7c0 2.12 1.66 3.84 3.75 3.97V22h2.5v-9.03C11.34 12.84 13 11.12 13 9V2h-2v7zm5-3v8h2.5v8H21V2c-2.76 0-5 2.24-5 4z',
  cart: 'M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49c.08-.14.12-.31.12-.48 0-.55-.45-1-1-1H5.21l-.94-2H1zm16 16c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2z',
  person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  del: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  down: 'M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z',
  up: 'M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z',
};
const icon = (n) => { const s = h('span', { class: 'ic' }); s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`; return s; };
const btn = (label, cls, onclick) => h('button', { class: 'btn ' + cls, type: 'button', onclick }, label);
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);

const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* Speicher nicht verfügbar */ } },
};

/* Datum */
const pd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmt = (d, o) => d.toLocaleDateString('de-DE', o);
const isoWeek = (d) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};

/* ---------- Zustand & API ---------- */
const S = { me: null, users: [], plan: null, meals: [], shop: { stores: [], items: [] }, route: '', weekIdx: 0, mealFilter: '', live: false };
let ws = null, wsRetry = 0, pingT = null;

async function api(path, method = 'GET', body) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body ?? {}); }
  let r;
  try { r = await fetch('api/' + path, opt); } catch { throw new Error('Server nicht erreichbar.'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') { S.me = null; showLogin(); throw new Error(j.error || 'Nicht angemeldet.'); }
  if (!r.ok) throw new Error(j.error || `Fehler ${r.status}`);
  return j;
}

let toastT;
function toast(msg) {
  let el = $('#snack');
  if (!el) { el = h('div', { id: 'snack', class: 'snack', role: 'status' }); document.body.append(el); }
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 3500);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

function dialog({ title, body, actions = [], dismissable = true }) {
  const dlg = h('dialog', {}, h('div', { class: 'dlg-title' }, title), h('div', { class: 'dlg-body' }, body),
    actions.length ? h('div', { class: 'dlg-actions' }, actions) : h('div', { style: 'height:24px' }));
  dlg.addEventListener('close', () => dlg.remove());
  if (dismissable) dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  else dlg.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(dlg); dlg.showModal();
  return dlg;
}

/* ---------- Laden ---------- */
async function refreshUsers() { S.users = (await api('users')).users; }
async function refreshPlan() { S.plan = await api('plan'); if (S.route === 'week') renderWeek(); }
async function refreshMeals() {
  S.meals = (await api('meals')).meals;
  if (S.route === 'week') renderWeek(); else if (S.route === 'meals') drawMeals();
}
async function refreshShop(first) {
  const prev = new Map(S.shop.items.map((i) => [i.id, i]));
  S.shop = await api('shop');
  if (!first) {
    for (const i of S.shop.items) {
      const p = prev.get(i.id);
      if (i.checked && p && !p.checked && i.by && i.by !== S.me.username) toast(`${i.by} hat „${i.text}“ abgehakt`);
    }
  }
  drawShop();
}
const refreshAll = guard(() => Promise.all([refreshUsers(), refreshPlan(), refreshMeals(), refreshShop()]));

/* ---------- Live (WebSocket) ---------- */
function setLive(on) {
  S.live = on;
  const el = $('#live'); if (el) { el.classList.toggle('on', on); el.title = on ? 'Live verbunden' : 'Offline – verbinde neu …'; }
}
function connectWS() {
  if (!S.me || (ws && ws.readyState <= 1)) return;
  const u = new URL('ws', location.href);                 // relativ -> funktioniert hinter /lunchfinder/
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(u);
  ws.onopen = () => {
    const reconnect = wsRetry > 0; wsRetry = 0; setLive(true);
    clearInterval(pingT); pingT = setInterval(() => { if (ws && ws.readyState === 1) ws.send('ping'); }, 25000);
    if (reconnect) refreshAll();
  };
  ws.onmessage = guard(async (e) => {
    if (e.data === 'pong') return;
    const m = JSON.parse(e.data);
    if (m.type === 'plan') await refreshPlan();
    else if (m.type === 'meals') await refreshMeals();
    else if (m.type === 'shop') await refreshShop();
  });
  ws.onclose = () => {
    clearInterval(pingT); setLive(false);
    if (S.me) setTimeout(connectWS, Math.min(15000, 1000 * 2 ** wsRetry++));
  };
}

/* ---------- Login / Start ---------- */
function showLogin() {
  if ($('#login')) return;
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  S.route = '';
  if (ws) { try { ws.close(); } catch { /* egal */ } }
  const u = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true, autocapitalize: 'none', autofocus: true });
  const p = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const rem = h('input', { type: 'checkbox', checked: true });
  const msg = h('div', { class: 'error' });
  const form = h('form', {
    id: 'login', class: 'login',
    onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      try {
        const r = await api('login', 'POST', { username: u.value, password: p.value, remember: rem.checked, base: location.pathname.replace(/[^/]*$/, '') });
        S.me = r.user; await boot();
      } catch (err) { msg.textContent = err.message; }
    },
  }, h('h1', {}, 'lunchfinder'), h('p', {}, 'Melde dich an, um den Essensplan zu sehen.'),
  field('Benutzername', u), field('Passwort', p),
  h('label', { class: 'remember' }, rem, 'Angemeldet bleiben'), msg,
  h('button', { class: 'btn filled', type: 'submit' }, 'Anmelden'));
  $('#root').replaceChildren(form);
}

async function boot() {
  try { S.me = (await api('me')).user; } catch { return; }
  try { await Promise.all([refreshUsers(), refreshPlan(), refreshMeals(), refreshShop(true)]); } catch (e) { toast(e.message); }
  buildShell(); connectWS(); route();
  if (S.me.must_change) forcePassword();
}

const NAV = [
  { id: 'week', label: 'Woche', icon: 'event', title: 'Essensplan' },
  { id: 'meals', label: 'Gerichte', icon: 'restaurant', title: 'Gerichte' },
  { id: 'shop', label: 'Einkauf', icon: 'cart', title: 'Einkaufsliste' },
  { id: 'settings', label: 'Profil', icon: 'person', title: 'Einstellungen' },
];

function buildShell() {
  $('#root').replaceChildren(h('div', { class: 'shell' },
    h('header', { class: 'appbar' }, h('h1', { id: 'title' }, 'lunchfinder'), h('span', { id: 'live', class: 'live' })),
    h('main', { id: 'view' }),
    h('nav', { class: 'nav' }, NAV.map((n) => h('a', { href: '#/' + n.id, 'data-r': n.id }, h('span', { class: 'pill' }, icon(n.icon)), n.label)))));
  setLive(S.live);
}

function route() {
  if (!$('#view')) return;
  const id = (location.hash.match(/^#\/(\w+)/) || [])[1];
  const n = NAV.find((x) => x.id === id) || NAV[0];
  S.route = n.id;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.r === n.id));
  $('#title').textContent = n.title;
  ({ week: renderWeek, meals: renderMeals, shop: renderShop, settings: renderSettings })[n.id]();
  window.scrollTo(0, 0);
}

/* ---------- Woche ---------- */
function renderWeek() {
  const v = $('#view'), P = S.plan;
  if (!v || !P) return;                       // Oberfläche oder Plan noch nicht geladen
  const start = pd(P.start);
  const ws0 = addDays(start, 7 * S.weekIdx);
  const seg = h('div', { class: 'seg' }, Array.from({ length: P.weeks }, (_, i) =>
    h('button', { type: 'button', class: i === S.weekIdx ? 'on' : '', onclick: () => { S.weekIdx = i; renderWeek(); } },
      i === 0 ? 'Diese Woche' : i === 1 ? 'Nächste' : `KW ${isoWeek(addDays(start, 7 * i))}`)));
  const head = h('div', { class: 'week-head' }, h('b', {}, `KW ${isoWeek(ws0)}`),
    h('span', { class: 'muted' }, `${fmt(ws0, { day: 'numeric', month: 'short' })} – ${fmt(addDays(ws0, 6), { day: 'numeric', month: 'short' })}`));
  const cards = Array.from({ length: 7 }, (_, k) => {
    const d = addDays(ws0, k), key = iso(d), rec = P.days[key] || { att: {} };
    const meal = rec.meal_id ? S.meals.find((m) => m.id === rec.meal_id) : null;
    const title = meal ? meal.name : rec.custom || '';
    const absent = S.users.filter((u) => rec.att && rec.att[u.id] === 'out');
    const nIn = S.users.filter((u) => rec.att && rec.att[u.id] === 'in').length;
    return h('div', {
      class: 'day' + (key === P.today ? ' today' : '') + (key < P.today ? ' past' : ''), role: 'button', tabindex: 0,
      onclick: () => openDay(key), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDay(key); } },
    }, h('div', { class: 'date' }, h('small', {}, fmt(d, { weekday: 'short' }).replace('.', '')), h('b', {}, d.getDate())),
    h('div', { class: 'grow' }, h('div', { class: 'meal' + (title ? '' : ' empty') }, title || 'Noch nichts geplant'),
      nIn || absent.length ? h('div', { class: 'badges' }, nIn ? h('span', { class: 'badge muted' }, `${nIn} dabei`) : null,
        absent.map((u) => h('span', { class: 'badge' }, `${u.username} fehlt`))) : null));
  });
  v.replaceChildren(seg, head, ...cards);
}

function openDay(key) {
  const rec = S.plan.days[key] || { meal_id: null, custom: '', att: {} };
  const att = { ...(rec.att || {}) };
  const sel = h('select', {}, h('option', { value: '' }, '– kein Gericht –'),
    S.meals.map((m) => h('option', { value: m.id, selected: m.id === rec.meal_id }, m.name)));
  const custom = h('input', { type: 'text', value: rec.custom || '', maxlength: 120, disabled: !!rec.meal_id, placeholder: 'z. B. Restaurant, Reste, Pizza' });
  sel.addEventListener('change', () => { custom.disabled = !!sel.value; });
  const rows = S.users.map((u) => {
    const seg = h('div', { class: 'seg small' });
    const draw = () => seg.replaceChildren(...[['', '?'], ['in', 'Dabei'], ['out', 'Nicht da']].map(([val, lab]) =>
      h('button', { type: 'button', class: (att[u.id] || '') === val ? 'on' : '', onclick: () => { if (val) att[u.id] = val; else delete att[u.id]; draw(); } }, lab)));
    draw();
    return h('div', { class: 'att-row' }, h('span', {}, u.username), seg);
  });
  const body = h('div', {}, field('Gericht', sel), field('Oder freier Eintrag', custom),
    btn('Zutaten zur Einkaufsliste …', 'text', () => {
      const m = S.meals.find((x) => x.id === Number(sel.value));
      if (!m) return toast('Wähle zuerst ein Gericht aus.');
      pickIngredients(m.ingredients, m.name);
    }),
    h('h2', { style: 'margin-top:20px' }, 'Wer isst mit?'), rows);
  const save = guard(async () => {
    const mealId = sel.value ? Number(sel.value) : null, cust = mealId ? '' : custom.value.trim();
    if (mealId !== rec.meal_id || cust !== (rec.custom || '')) await api('plan/' + key, 'PUT', { meal_id: mealId, custom: cust });
    for (const u of S.users) {
      const a = att[u.id] || null, b = (rec.att || {})[u.id] || null;
      if (a !== b) await api(`plan/${key}/attendance`, 'PUT', { user_id: u.id, status: a });
    }
    dlg.close(); await refreshPlan();
  });
  const dlg = dialog({ title: fmt(pd(key), { weekday: 'long', day: 'numeric', month: 'long' }), body,
    actions: [btn('Abbrechen', 'text', () => dlg.close()), btn('Speichern', 'filled', save)] });
}

/* ---------- Gerichte ---------- */
function renderMeals() {
  const search = h('input', { type: 'search', placeholder: 'Gerichte oder Zutaten suchen …', value: S.mealFilter,
    oninput: (e) => { S.mealFilter = e.target.value; drawMeals(); } });
  $('#view').replaceChildren(h('div', { class: 'field' }, search), h('div', { id: 'meal-list' }),
    h('button', { class: 'fab', type: 'button', onclick: () => editMeal(null) }, icon('add'), 'Gericht'));
  drawMeals();
}

function drawMeals() {
  const list = $('#meal-list'); if (!list) return;
  const q = S.mealFilter.trim().toLowerCase();
  const ms = S.meals.filter((m) => !q || m.name.toLowerCase().includes(q) || m.ingredients.some((i) => i.toLowerCase().includes(q)));
  list.replaceChildren(...(ms.length ? ms.map((m) => h('div', {
    class: 'meal-card', role: 'button', tabindex: 0, onclick: () => editMeal(m),
    onkeydown: (e) => { if (e.key === 'Enter') editMeal(m); },
  }, h('b', {}, m.name), h('div', { class: 'muted' }, `${m.ingredients.length} Zutaten${m.recipe ? ' · mit Rezept' : ''}`)))
    : [h('p', { class: 'muted center' }, S.meals.length ? 'Nichts gefunden.' : 'Noch keine Gerichte. Lege das erste mit „Gericht“ an.')]));
}

const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function editMeal(m) {
  const name = h('input', { type: 'text', value: m ? m.name : '', maxlength: 100 });
  const ings = h('textarea', { rows: 6, placeholder: 'Eine Zutat pro Zeile, z. B.\n500 g Nudeln\n2 Zwiebeln' }, m ? m.ingredients.join('\n') : '');
  const rec = h('textarea', { rows: 6, placeholder: 'Rezept (optional)' }, m ? m.recipe : '');
  const save = guard(async () => {
    const data = { name: name.value, recipe: rec.value, ingredients: lines(ings.value) };
    if (m) await api('meals/' + m.id, 'PUT', data); else await api('meals', 'POST', data);
    dlg.close(); await refreshMeals();
  });
  const remove = guard(async () => {
    if (!confirm(`„${m.name}“ löschen? Geplante Tage mit diesem Gericht werden leer.`)) return;
    await api('meals/' + m.id, 'DELETE'); dlg.close(); await Promise.all([refreshMeals(), refreshPlan()]);
  });
  const dlg = dialog({ title: m ? 'Gericht bearbeiten' : 'Neues Gericht',
    body: h('div', {}, field('Name', name), field('Zutaten', ings), field('Rezept', rec),
      btn('Zutaten zur Einkaufsliste …', 'text', () => {
        const l = lines(ings.value); if (!l.length) return toast('Noch keine Zutaten eingetragen.');
        pickIngredients(l, name.value);
      })),
    actions: [m ? btn('Löschen', 'text danger', remove) : null, h('span', { class: 'grow' }), btn('Abbrechen', 'text', () => dlg.close()), btn('Speichern', 'filled', save)] });
  if (!m) name.focus();
}

function fillStores(sel, keep) {
  const cur = keep ?? sel.value;
  sel.replaceChildren(h('option', { value: '' }, 'Ohne Markt'), ...S.shop.stores.map((s) => h('option', { value: s.id }, s.name)));
  sel.value = S.shop.stores.some((s) => String(s.id) === String(cur)) ? cur : '';
}

function pickIngredients(list, mealName) {
  const checks = list.map((t) => h('input', { type: 'checkbox', checked: true }));
  const sel = h('select', {}); fillStores(sel, LS.get('lf-last-store', ''));
  let all = true;
  const add = guard(async () => {
    const chosen = list.filter((_, i) => checks[i].checked);
    if (!chosen.length) return toast('Keine Zutat ausgewählt.');
    LS.set('lf-last-store', sel.value);
    const r = await api('shop/items', 'POST', { items: chosen, store_id: sel.value ? Number(sel.value) : null });
    dlg.close(); toast(r.added ? `${r.added} Zutat${r.added > 1 ? 'en' : ''} hinzugefügt` : 'Alles schon auf der Liste');
    await refreshShop();
  });
  const dlg = dialog({ title: `Zutaten${mealName ? ' für ' + mealName : ''}`,
    body: h('div', {}, field('Einkaufen bei', sel), list.map((t, i) => h('label', { class: 'pick' }, checks[i], t))),
    actions: [btn('Alle / keine', 'text', () => { all = !all; checks.forEach((c) => { c.checked = all; }); }),
      h('span', { class: 'grow' }), btn('Abbrechen', 'text', () => dlg.close()), btn('Hinzufügen', 'filled', add)] });
}

/* ---------- Einkauf ---------- */
function renderShop() {
  const txt = h('input', { type: 'text', placeholder: 'Artikel hinzufügen …', maxlength: 200, autocomplete: 'off' });
  const sel = h('select', { id: 'store-sel', 'aria-label': 'Markt' }); fillStores(sel, LS.get('lf-last-store', ''));
  const add = guard(async () => {
    const t = txt.value.trim(); if (!t) return;
    LS.set('lf-last-store', sel.value); txt.value = '';
    const r = await api('shop/items', 'POST', { text: t, store_id: sel.value ? Number(sel.value) : null });
    if (!r.added) toast('Steht schon auf der Liste.');
    await refreshShop(); txt.focus();
  });
  $('#view').replaceChildren(
    h('form', { class: 'addrow', onsubmit: (e) => { e.preventDefault(); add(); } },
      h('div', { class: 'field grow' }, txt), sel, h('button', { class: 'btn filled icon', type: 'submit', 'aria-label': 'Hinzufügen' }, icon('add'))),
    h('div', { id: 'shop-list' }),
    h('div', { class: 'shop-actions' }, btn('Erledigte entfernen', 'text', clearChecked), btn('Märkte verwalten', 'tonal', manageStores)));
  drawShop();
}

const clearChecked = guard(async () => {
  if (!S.shop.items.some((i) => i.checked)) return toast('Nichts abgehakt.');
  if (!confirm('Alle abgehakten Artikel entfernen?')) return;
  await api('shop/checked', 'DELETE'); await refreshShop();
});

function drawShop() {
  const list = $('#shop-list'); if (!list) return;
  const fs = $('#store-sel'); if (fs) fillStores(fs);
  const groups = [...S.shop.stores, { id: null, name: 'Ohne Markt' }];
  const out = [];
  for (const g of groups) {
    const its = S.shop.items.filter((i) => i.store_id === g.id)
      .sort((a, b) => a.checked - b.checked || a.text.localeCompare(b.text, 'de'));
    if (!its.length) continue;
    const left = its.filter((i) => !i.checked).length, key = 'lf-open-' + (g.id ?? 'x');
    const det = h('details', { class: 'store', open: LS.get(key, '1') === '1' },
      h('summary', {}, h('span', { class: 'grow' }, g.name), h('span', { class: 'count' }, left ? String(left) : '✓'), icon('down')),
      h('ul', { class: 'items' }, its.map(itemRow)));
    det.addEventListener('toggle', () => LS.set(key, det.open ? '1' : '0'));
    out.push(det);
  }
  list.replaceChildren(...(out.length ? out : [h('p', { class: 'muted center' }, 'Die Einkaufsliste ist leer.')]));
}

function itemRow(i) {
  return h('li', { class: 'item' + (i.checked ? ' done' : '') },
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: i.checked, onchange: (e) => toggleItem(i, e.target.checked) }),
      h('span', { class: 'txt' }, i.text), i.checked && i.by ? h('small', {}, `von ${i.by}`) : null),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Bearbeiten', onclick: () => editItem(i) }, icon('edit')));
}

const toggleItem = guard(async (i, val) => {
  i.checked = val; i.by = val ? S.me.username : null; drawShop();            // sofort sichtbar
  try { await api('shop/items/' + i.id, 'PUT', { checked: val }); } catch (e) { await refreshShop(); throw e; }
});

function editItem(i) {
  const txt = h('input', { type: 'text', value: i.text, maxlength: 200 });
  const sel = h('select', {}); fillStores(sel, i.store_id ?? '');
  const save = guard(async () => {
    await api('shop/items/' + i.id, 'PUT', { text: txt.value, store_id: sel.value ? Number(sel.value) : null });
    dlg.close(); await refreshShop();
  });
  const remove = guard(async () => { await api('shop/items/' + i.id, 'DELETE'); dlg.close(); await refreshShop(); });
  const dlg = dialog({ title: 'Artikel bearbeiten', body: h('div', {}, field('Artikel', txt), field('Markt', sel)),
    actions: [btn('Löschen', 'text danger', remove), h('span', { class: 'grow' }), btn('Abbrechen', 'text', () => dlg.close()), btn('Speichern', 'filled', save)] });
}

function manageStores() {
  const body = h('div', {});
  const act = (fn) => guard(async (...a) => { await fn(...a); await refreshShop(); draw(); });
  const newName = h('input', { type: 'text', placeholder: 'Neuer Markt, z. B. Lidl', maxlength: 60 });
  const create = act(async () => { if (!newName.value.trim()) return; await api('shop/stores', 'POST', { name: newName.value }); });
  function draw() {
    body.replaceChildren(
      ...S.shop.stores.map((s, idx) => h('div', { class: 'store-row' },
        h('input', { type: 'text', value: s.name, maxlength: 60, 'aria-label': 'Name', onchange: act(async (e) => { await api('shop/stores/' + s.id, 'PUT', { name: e.target.value }); }) }),
        h('button', { class: 'icon-btn', type: 'button', disabled: idx === 0, 'aria-label': 'Nach oben', onclick: act(() => api(`shop/stores/${s.id}/move`, 'POST', { dir: -1 })) }, icon('up')),
        h('button', { class: 'icon-btn', type: 'button', disabled: idx === S.shop.stores.length - 1, 'aria-label': 'Nach unten', onclick: act(() => api(`shop/stores/${s.id}/move`, 'POST', { dir: 1 })) }, icon('down')),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Löschen', onclick: act(async () => {
          if (confirm(`„${s.name}“ löschen? Die Artikel wandern zu „Ohne Markt“.`)) await api('shop/stores/' + s.id, 'DELETE');
        }) }, icon('del')))),
      h('div', { class: 'store-row', style: 'margin-top:12px' }, newName, h('button', { class: 'btn tonal', type: 'button', onclick: create }, 'Hinzufügen')));
  }
  draw();
  const dlg = dialog({ title: 'Märkte verwalten', body, actions: [btn('Fertig', 'filled', () => dlg.close())] });
}

/* ---------- Einstellungen ---------- */
function applyTheme(v) {
  const r = document.documentElement;
  if (v === 'auto') { delete r.dataset.theme; LS.set('lf-theme', ''); } else { r.dataset.theme = v; LS.set('lf-theme', v); }
}

function passwordForm(onDone) {
  const o = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const n = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const msg = h('div', { class: 'error' });
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      if (n.value !== n2.value) { msg.textContent = 'Die neuen Passwörter stimmen nicht überein.'; return; }
      try {
        await api('password', 'POST', { old: o.value, new: n.value });
        S.me.must_change = false; toast('Passwort geändert'); e.target.reset(); if (onDone) onDone();
      } catch (err) { msg.textContent = err.message; }
    },
  }, field('Aktuelles Passwort', o), field('Neues Passwort (mind. 8 Zeichen)', n), field('Neues Passwort wiederholen', n2), msg,
  h('button', { class: 'btn filled', type: 'submit' }, 'Passwort speichern'));
}

function forcePassword() {
  const dlg = dialog({ title: 'Neues Passwort festlegen', dismissable: false,
    body: h('div', {}, h('p', { class: 'muted' }, 'Bitte ersetze dein Startpasswort durch ein eigenes.'), passwordForm(() => dlg.close())) });
}

const logout = guard(async () => {
  try { await api('logout', 'POST', { base: location.pathname.replace(/[^/]*$/, '') }); } finally { S.me = null; showLogin(); }
});

function renderSettings() {
  const seg = h('div', { class: 'seg' });
  const draw = (cur) => seg.replaceChildren(...[['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([v, l]) =>
    h('button', { type: 'button', class: v === cur ? 'on' : '', onclick: () => { applyTheme(v); draw(v); } }, l)));
  draw(LS.get('lf-theme', '') || 'auto');
  $('#view').replaceChildren(
    h('section', { class: 'card' }, h('h2', {}, 'Darstellung'), seg),
    h('section', { class: 'card' }, h('h2', {}, 'Passwort ändern'), passwordForm()),
    h('section', { class: 'card' }, h('h2', {}, 'Konto'), h('p', { class: 'muted' }, `Angemeldet als ${S.me.username} · Build ${BUILD}`), btn('Abmelden', 'tonal', logout)));
}

/* ---------- Start ---------- */
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me && $('#view')) { refreshAll(); connectWS(); } });
boot();
})();