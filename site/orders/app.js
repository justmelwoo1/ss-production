// S&S Orders: screens and saving. What to order is worked out in engine.js.
const $ = id => document.getElementById(id), esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt() + ';');
const NOW = (() => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); })(), TODAY = iso(NOW);
const T = { supplier: 'ss_order_supplier', item: 'ss_order_item', order: 'ss_order', receipt: 'ss_order_receipt', request: 'ss_order_request' };
const STEPS = [['draft', 'Draft'], ['quote', 'Getting a price'], ['ordered', 'Ordered'], ['paid', 'Paid'], ['sent', 'On its way']];
const PLATFORMS = ['AliExpress', 'Alibaba', 'PayPal', 'Bank transfer', 'Text or message', 'Other'];
const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem('sso:' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('sso:' + k, JSON.stringify(v)); } catch {} } };
const S = { tab: '', range: ls.get('range', 'bracelets'), q: '', open: '', pick: ls.get('pick', {}), qty: ls.get('qty', {}), season: '', all: {}, ask: null, busy: false };
let DB = { supplier: [], item: {}, order: [], receipt: [], request: [], old: {} }, items = [], byKey = {}, all = [], team = [], ready = false;

async function gql(query, variables) {
  const r = await fetch('shopify:admin/api/graphql.json', { method: 'POST', body: JSON.stringify({ query, variables }) }), j = await r.json();
  if (j.errors) throw new Error((j.errors[0]?.message || JSON.stringify(j.errors)).slice(0, 300));
  return j.data;
}
// Orders keeps its own name choice, so picking one here never changes who's working on the Make list
const who = () => ls.get('who', '');
const isMel = () => who() === 'Mel';
const nice = d => d ? new Date(day0(d)).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
const say = (t, err) => { $('msg').hidden = !t; $('msg').className = 'msg' + (err ? ' err' : ''); $('msg').textContent = t || ''; if (t) $('msg').scrollIntoView({ block: 'nearest' }); };
const num = v => v === '' || v == null || isNaN(v) ? 0 : Math.max(0, Math.round(Number(v)));

// ---- Shopify records ---------------------------------------------------------
const flat = n => { const f = { id: n.id, handle: n.handle }; n.fields.forEach(x => { if (x.value !== null) f[x.key] = x.value; }); if (f.lines) f.lines = JSON.parse(f.lines); if (f.history) f.history = JSON.parse(f.history); return f; };
async function records(type) {
  let after = null, out = [];
  do {
    const d = await gql(`query($t:String!,$after:String){ metaobjects(type:$t, first:250, after:$after){ pageInfo{ hasNextPage endCursor } nodes{ id handle fields{ key value } } } }`, { t: type, after });
    out.push(...d.metaobjects.nodes.map(flat)); after = d.metaobjects.pageInfo.hasNextPage ? d.metaobjects.pageInfo.endCursor : null;
  } while (after);
  return out;
}
const toFields = o => Object.entries(o).map(([key, v]) => ({ key, value: v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) }));
function fail(p) { if (p.userErrors.length) throw new Error(p.userErrors.map(e => e.message).join(', ')); return flat(p.metaobject); }
const NODE = 'metaobject{ id handle fields{ key value } } userErrors{ message }';
const create = async (type, o) => fail((await gql(`mutation($m:MetaobjectCreateInput!){ metaobjectCreate(metaobject:$m){ ${NODE} } }`, { m: { type, fields: toFields(o).filter(f => f.value !== '') } })).metaobjectCreate);
const update = async (id, o) => fail((await gql(`mutation($id:ID!,$m:MetaobjectUpdateInput!){ metaobjectUpdate(id:$id, metaobject:$m){ ${NODE} } }`, { id, m: { fields: toFields(o) } })).metaobjectUpdate);
const upsert = async (type, handle, o) => fail((await gql(`mutation($h:MetaobjectHandleInput!,$m:MetaobjectUpsertInput!){ metaobjectUpsert(handle:$h, metaobject:$m){ ${NODE} } }`, { h: { type, handle }, m: { fields: toFields(o) } })).metaobjectUpsert);
// Buttons ignore a second tap while saving. Typed changes (queue = true) wait their turn, so none get lost.
let chain = Promise.resolve();
function work(fn, done, queue) {
  if (S.busy && !queue) return Promise.resolve(); S.busy = true; say('Saving…');
  chain = chain.then(async () => { try { await fn(); say(done || 'Saved.'); } catch (e) { say("That didn't save: " + e.message, true); } S.busy = false; draw(); });
  return chain;
}
const saveItem = async (key, o) => { const i = byKey[key]; DB.item[key] = await upsert(T.item, key, { key, name: i ? label(i) : key, ...o }); };
const saveOrder = async (o, ch) => { const n = await update(o.id, ch); DB.order = DB.order.map(x => x.id === o.id ? n : x); return n; };

// ---- Loading -------------------------------------------------------------------
async function products(query) {
  let after = null, out = [];
  do {
    const d = await gql(`query($q:String!,$after:String){ products(first:100, after:$after, query:$q, sortKey:ID){ pageInfo{ hasNextPage endCursor } nodes{ id title productType tags status createdAt featuredMedia{ preview{ image{ url(transform:{maxWidth:240}) } } } variants(first:40){ nodes{ id title sku inventoryQuantity inventoryItem{ tracked } } } } } }`, { q: query, after });
    out.push(...d.products.nodes); after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
  } while (after);
  return out;
}
async function load() {
  const settings = gql(`{ metaobjectByHandle(handle:{type:"ss_production_settings", handle:"main"}){ team: field(key:"team"){ value } } }`).then(d => { team = JSON.parse(d.metaobjectByHandle?.team?.value || '[]'); }).catch(() => {}).then(drawWho);
  const [active, hidden, sales, sup, item, order, receipt, request, old] = await Promise.all([
    products('status:active'), products("status:draft AND (tag:'collection:easter' OR tag:'collection:christmas')"),
    gql(`{ shopifyqlQuery(query:"FROM sales SHOW net_items_sold GROUP BY product_variant_id, week SINCE -62w UNTIL today HAVING net_items_sold >= 1 LIMIT 100000"){ parseErrors tableData{ rows } } }`),
    records(T.supplier), records(T.item), records(T.order), records(T.receipt), records(T.request), records('sidekick_planner_status'), settings]);
  const q = sales.shopifyqlQuery; if (!q?.tableData) throw new Error('Sales figures did not load. ' + (q?.parseErrors || []).map(e => e.message || e).join(' '));
  DB = { supplier: sup, order, receipt, request, item: Object.fromEntries(item.map(i => [i.key, i])), old: Object.fromEntries(old.filter(o => o.target).map(o => ['v-' + String(o.target).split('/').pop(), o])) };
  const b = buildItems([...active, ...hidden], weekTable(q.tableData.rows), NOW); items = b.items; all = b.all; byKey = Object.fromEntries(items.map(i => [i.key, i]));
  ready = true; draw();
}

// ---- What's still to come -------------------------------------------------------
const openOrders = () => DB.order.filter(o => !['arrived', 'cancelled'].includes(o.status));
const gotOn = (o, lineId) => DB.receipt.filter(r => r.order === o.id).reduce((t, r) => t + r.lines.filter(l => l.id === lineId).reduce((a, l) => a + l.qty, 0), 0);
function comingMap() { const m = {}; for (const o of openOrders()) if (!['draft', 'quote'].includes(o.status)) for (const l of o.lines) if (l.key) m[l.key] = (m[l.key] || 0) + Math.max(0, l.qty - gotOn(o, l.id)); return m; }
function draftMap() { const m = {}; for (const o of openOrders()) if (['draft', 'quote'].includes(o.status)) for (const l of o.lines) if (l.key) m[l.key] = o; return m; }
const supOf = name => DB.supplier.find(s => s.name === name);
const short = t => t.replace(/^Stainless Steel (Earring Studs|Studs)?\s*[-|]?\s*/i, '').replace(/^HUGGIES - /, '').replace(/^ADD an? /i, '');
const label = i => short(i.name) + (i.variant ? ', ' + i.variant : '');
function planOf(i, coming) { const sv = DB.item[i.key] || {}; return plan(i, NOW, sv, coming[i.key] || 0, Number(supOf(sv.supplier)?.lead_weeks) || 0); }
function board() {
  const coming = comingMap(), drafts = draftMap();
  return items.map(i => {
    const sv = DB.item[i.key] || {}, old = DB.old[i.key], p = planOf(i, coming);
    const off = sv.decision === 'stop' || ['discontinued', 'excluded', 'snoozed'].includes(old?.status);
    const seasonal = !!i.season;   // Easter and Christmas lines are ordered from Seasons
    const oldPlaced = old?.status === 'order_list' && old.order_placed_on && (NOW - day0(old.order_placed_on)) / DAY < 120 ? old.order_placed_on : '';
    return { i, p, sv, off, seasonal, oldPlaced, oldList: old?.status === 'order_list' && !oldPlaced, draft: drafts[i.key], slow: i.slow && sv.decision !== 'keep' };
  });
}

// ---- Drawing --------------------------------------------------------------------
const opt = (list, v, first) => (first === undefined ? '' : `<option value="">${esc(first)}</option>`) + list.map(x => { const [a, b] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(a)}"${a === v ? ' selected' : ''}>${esc(b)}</option>`; }).join('');
const pic = u => u ? `<img class="thumb" src="${esc(u)}" alt="" loading="lazy">` : '<div class="thumb"></div>';
const supNames = () => DB.supplier.map(s => s.name).sort();
function drawWho() { const me = who(); $('who').innerHTML = opt(['Mel', ...team.filter(t => t !== 'Mel')], me, 'Pick your name'); }
function tabs() {
  const n = openOrders(), t = isMel() ? [['order', 'To order'], ['orders', `Orders (${n.length})`], ['checkin', 'Check in'], ['seasons', 'Seasons'], ['ask', 'Need something?'], ['suppliers', 'Suppliers']] : [['checkin', 'Check in'], ['ask', 'Need something?']];
  if (!t.some(x => x[0] === S.tab)) S.tab = t[0][0];
  $('nav').innerHTML = t.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${S.tab === k}">${l}</button>`).join('');
}
const amount = (l, q = l.qty) => l.unit === 'bracelets' ? `${Math.ceil(q / 2)} strands (${q} bracelets)` : `${q} ${l.unit === 'pieces' || !l.unit ? 'pcs' : l.unit}`;

function rowHtml(b) {
  const { i, p, sv } = b, open = S.open === i.key, on = !!S.pick[i.key], q = S.qty[i.key] ?? (p.qty || i.min);
  const left = p.have <= 0 ? '<b class="red">None</b><span>left</span>' : `<b class="${p.weeksLeft <= 4 ? 'red' : ''}">${p.weeksLeft >= 52 ? '52+' : p.weeksLeft} wk</b><span>left</span>`;
  const tags = [i.st.hot && '<span class="tag r">Taking off</span>', i.best && '<span class="tag b">Best seller</span>', i.isNew && '<span class="tag">New</span>', b.slow && '<span class="tag">Slow for its range</span>', p.needsCount && '<span class="tag r">Count loose ones first</span>', b.oldPlaced && `<span class="tag r">Old list says ordered ${nice(b.oldPlaced)}</span>`, b.oldList && `<span class="tag">On the old order list</span>`, b.draft && `<span class="tag">In draft: ${esc(b.draft.name)}</span>`].filter(Boolean).join('');
  const made = i.per > 1 ? `${i.made} pairs made up` : i.bought ? `${i.made} in stock` : i.unit === 'clips' ? `${i.made} bracelets made up` : `${i.made} made up`;
  const loose = i.bought ? (p.looseKnown && p.loose ? `, ${p.loose} loose` : '') : p.looseKnown || i.shopLoose !== undefined ? `, ${p.loose} loose` : '';
  const metals = i.metals ? Object.entries(i.metals).filter(x => x[1]).sort((a, c) => c[1] - a[1]) : [], mt = metals.reduce((a, x) => a + x[1], 0);
  return `<div class="row${p.have <= 0 || p.weeksLeft <= 3 ? ' hot' : ''}${on ? ' on' : ''}">
    <input type="checkbox" data-pick="${i.key}" aria-label="Order ${esc(label(i))}"${on ? ' checked' : ''}>${pic(i.img)}
    <div class="info"><div class="nm">${esc(label(i))}</div><div class="m">${made}${loose}${p.onOrder ? `, <b class="ok">${p.onOrder} coming</b>` : ''}</div>${tags}<div><button class="lk" data-open="${i.key}" aria-expanded="${open}">${open ? 'Close' : 'Details'}</button></div></div>
    <span class="sp"></span><div class="c">${left}</div><div class="c"><b>${i.st.s8}</b><span>sold 8 weeks</span></div><div class="c"><b>${i.st.s26}</b><span>sold 6 months</span></div>
    <div class="qty"><input class="f q" type="number" min="0" inputmode="numeric" data-qty="${i.key}" value="${q}" aria-label="How many ${esc(label(i))}"><div class="m" data-amt="${i.key}">${i.unit === 'bracelets' ? Math.ceil(q / 2) + ' strands' : i.unit === 'pieces' ? 'to order' : i.unit}</div></div>
    ${open ? `<div class="more"><label>Supplier<select class="f" data-isup="${i.key}">${opt(supNames(), sv.supplier || '', 'Pick one')}</select></label><label>What they call it<input class="f" data-theirs="${i.key}" value="${esc(sv.supplier_name)}" placeholder="Code or name"></label>
      <label>${i.bought ? 'Extra ones not in Shopify' : `Loose ${i.unit} counted`}<input class="f" type="number" min="0" inputmode="numeric" data-loose="${i.key}" value="${esc(sv.loose ?? '')}" placeholder="?"></label>
      ${sv.loose_date ? `<span class="m">Counted ${nice(sv.loose_date)}${sv.loose_by ? ' by ' + esc(sv.loose_by) : ''}</span>` : ''}<button class="btn g" data-stop="${i.key}">Don't reorder</button>${b.slow ? `<button class="btn g" data-keep="${i.key}">Keep, it's worth it</button>` : ''}
      <span class="m" style="flex-basis:100%">Usual for this range is ${i.typical.toFixed(1)} a month, this one sells ${i.st.perMonth.toFixed(1)}. Amount allows ${p.lead} weeks to arrive, then lasts to about 3 months from today or longer.${mt ? ' Charm colours sold: ' + metals.map(x => `${esc(x[0])} ${Math.round(x[1] / mt * 100)}%`).join(', ') + '.' : ''}</span></div>` : ''}</div>`;
}
const bySales = (a, b) => (b.p.have <= 0) - (a.p.have <= 0) || a.p.weeksLeft - b.p.weeksLeft || b.i.st.s26 - a.i.st.s26;
function section(title, note, rows, id, closed) {
  if (!rows.length) return ''; const max = S.all[id] ? 9999 : 12;
  const body = rows.slice(0, max).map(rowHtml).join('') + (rows.length > max ? `<button class="btn g" data-all="${id}" style="margin-top:12px">Show all ${rows.length}</button>` : '');
  return closed ? `<details ${S.all['o' + id] ? 'open' : ''} data-det="o${id}"><summary>${title} (${rows.length})</summary><div class="m">${note}</div>${body}</details>` : `<h2>${title} (${rows.length})</h2><div class="m">${note}</div>${body}`;
}
function orderView() {
  const B = board(), live = B.filter(b => !b.off && !b.seasonal && !b.draft), need = live.filter(b => b.p.when === 'now' && !b.slow && !b.oldPlaced);
  const reqs = DB.request.filter(r => r.status === 'new'), seas = nextSeasons(NOW).filter(s => s.orderBy - NOW < 28 * DAY && s.onSiteBy > NOW - 14 * DAY);
  let h = '';
  if (reqs.length) h += `<h2>Sent by the team (${reqs.length})</h2>` + reqs.map(r => `<div class="req"><div><b>${esc(r.what)}</b><div class="m">${[r.qty_left && r.qty_left + ' left', r.notes, r.sent_by, nice(r.sent_on)].filter(Boolean).map(esc).join(' · ')}</div></div><div class="tool" style="margin:0">${r.key && byKey[r.key] ? `<button class="btn" data-reqpick="${r.id}">Add to order</button>` : ''}<button class="btn g" data-reqdone="${r.id}">Clear</button></div></div>`).join('');
  if (seas.length) h += `<div class="soon">${seas.map(s => `<div><b>${esc(s.name)}, ${nice(iso(s.day))}</b> <span class="${s.orderBy < NOW ? 'red' : 'm'}">${s.orderBy < NOW ? 'Order date passed' : 'Order by ' + nice(iso(s.orderBy))}</span></div>`).join('')}<button class="lk" data-tab="seasons">Open Seasons</button></div>`;
  h += `<div class="tiles">${Object.entries(RANGES).map(([k, r]) => { const n = need.filter(b => b.i.range === k), out = n.filter(b => b.p.have <= 0).length; return `<button data-range="${k}" aria-pressed="${S.range === k && !S.q}"><b>${r.name}</b><span>${!n.length ? 'All good' : r.quiet ? n.length + ' low, your call' : n.length + ' to order' + (out ? `, ${out} at zero` : '')}</span></button>`; }).join('')}</div>`;
  h += `<div class="tool"><input class="f" id="q" type="search" value="${esc(S.q)}" placeholder="Search anything" aria-label="Search everything we order" style="flex:1 1 220px"></div>`;
  if (S.q) { const w = S.q.toLowerCase().split(/\s+/), hit = B.filter(b => { const t = (label(b.i) + ' ' + b.i.sku + ' ' + b.i.group).toLowerCase(); return w.every(x => t.includes(x)); }).sort((a, b) => b.i.st.s26 - a.i.st.s26); return h + (section('Found', 'Everything that matches, whether it needs ordering or not.', hit, 'found') || '<div class="empty">Nothing matches that.</div>'); }
  const R = live.filter(b => b.i.range === S.range), groups = [...new Set(R.map(b => b.i.group))].sort((a, b) => ['Plain bracelets', 'Bracelet word charms', 'Clips'].indexOf(a) - ['Plain bracelets', 'Bracelet word charms', 'Clips'].indexOf(b));
  h += `<h2 style="font-size:24px">${RANGES[S.range].name}</h2>`; let any = 0;
  for (const g of groups) {
    const G = R.filter(b => b.i.group === g).sort(bySales), due = G.filter(b => b.p.when === 'now' && !b.oldPlaced && !b.slow), pre = g ? g + ': ' : '';
    const best = due.filter(b => b.i.best || b.i.st.hot), rest = due.filter(b => !b.i.best && !b.i.st.hot), id = S.range + slug(g);
    any += due.length;
    h += section(pre + 'best sellers', "These would run out before a new order lands.", best, id + 'b') + section(pre + (best.length ? 'the rest' : 'to order'), 'Steady sellers that will also run out in time.', rest, id + 'r');
    h += section(pre + 'getting low', "Not urgent. Worth adding if you're ordering anyway.", G.filter(b => b.p.when === 'soon' && !b.slow), id + 's', true);
    h += section(pre + 'the old list says these are ordered', 'Check before you order again.', G.filter(b => b.p.when && b.oldPlaced), id + 'p', true);
    h += section(pre + 'slow sellers, think twice', "Under half the usual for this range. The app won't count them as needing an order.", G.filter(b => b.p.when && b.slow && !b.oldPlaced), id + 'w', true);
  }
  if (!any) h += '<div class="empty">Nothing here needs ordering right now.</div>';
  const off = B.filter(b => b.i.range === S.range && b.sv.decision === 'stop');
  if (off.length) h += `<details><summary>Not reordering (${off.length})</summary>${off.map(b => `<div class="req"><b>${esc(label(b.i))}</b><button class="btn g" data-keep="${b.i.key}">Bring back</button></div>`).join('')}</details>`;
  if (S.range === 'bracelets') h += '<p class="m">Create your own bracelets and duos aren\'t counted in these amounts yet. Lines ending in Q and sale lines are left out on purpose.</p>';
  return h;
}

const orderText = o => { const s = supOf(o.supplier); return (s?.greeting || `Hi${o.supplier ? ' ' + o.supplier : ''}, could I please order:`) + '\n\n' + o.lines.map(l => `${l.theirs || l.name}: ${amount(l)}${l.note ? ' (' + l.note + ')' : ''}`).join('\n') + '\n\n' + (s?.signoff || 'Thank you!'); };
const sheetRows = o => [['Photo', 'Item', 'Supplier name or code', 'Quantity', 'Unit', 'Notes'], ...o.lines.map(l => [l.img ? `=IMAGE("${l.img}")` : '', l.name, l.theirs || '', l.unit === 'bracelets' ? Math.ceil(l.qty / 2) : l.qty, l.unit === 'bracelets' ? 'strands' : l.unit, l.note || ''])];
function ordersView() {
  const L = openOrders().sort((a, b) => (b.created_on || '').localeCompare(a.created_on || '')), past = DB.order.filter(o => ['arrived', 'cancelled'].includes(o.status)).sort((a, b) => (b.created_on || '').localeCompare(a.created_on || ''));
  return `<div class="tool"><button class="btn" id="newo">Start an empty order</button><span class="m">Or tick lines in To order or Seasons.</span></div>` + (L.map(o => {
    const at = STEPS.findIndex(s => s[0] === o.status), late = o.expected_on && day0(o.expected_on) < NOW, open = S.open === o.id;
    return `<div class="card"><header><div><h3>${esc(o.name)}</h3><div class="m">${o.lines.length} ${o.lines.length === 1 ? 'line' : 'lines'}${o.for_event ? ' · ' + esc(o.for_event) : ''}${o.expected_on ? ` · <span class="${late ? 'red' : ''}">${late ? 'Late, was due ' : 'Due '}${nice(o.expected_on)}</span>` : ''}</div></div><button class="btn g" data-open="${o.id}" aria-expanded="${open}">${open ? 'Close' : 'Open'}</button></header>
      <div class="steps">${STEPS.map(([k, l], n) => { const d = { ordered: o.ordered_on, paid: o.paid_on, sent: o.sent_on }[k]; return `<button data-step="${k}" data-o="${o.id}" aria-pressed="${n === at}" class="${n < at ? 'past' : ''}">${l}${d ? ' ' + nice(d).replace(/ \d{4}$/, '') : ''}</button>`; }).join('')}</div>
      ${open ? `<div class="grid"><label>Supplier<select class="f" data-of="supplier" data-o="${o.id}">${opt(supNames(), o.supplier || '', 'Pick one')}</select></label><label>Ordering through<select class="f" data-of="platform" data-o="${o.id}">${opt(PLATFORMS, o.platform || '', 'Pick one')}</select></label><label>Their order number or link<input class="f" data-of="reference" data-o="${o.id}" value="${esc(o.reference)}"></label><label>Tracking<input class="f" data-of="tracking" data-o="${o.id}" value="${esc(o.tracking)}"></label>
        <label>Date ordered<input class="f" type="date" data-of="ordered_on" data-o="${o.id}" value="${esc(o.ordered_on)}"></label><label>Date paid<input class="f" type="date" data-of="paid_on" data-o="${o.id}" value="${esc(o.paid_on)}"></label><label>Due to arrive<input class="f" type="date" data-of="expected_on" data-o="${o.id}" value="${esc(o.expected_on)}"></label><label>Total paid<input class="f" data-of="total" data-o="${o.id}" value="${esc(o.total)}" placeholder="e.g. US$1,652"></label></div>
        ${o.lines.map(l => `<div class="line">${pic(l.img)}<div class="nmc"><b>${esc(l.name)}</b>${gotOn(o, l.id) ? `<div class="m">${gotOn(o, l.id)} already in</div>` : ''}</div><input class="f full" data-lf="theirs" data-l="${l.id}" data-o="${o.id}" value="${esc(l.theirs)}" placeholder="What they call it" aria-label="Supplier's name for ${esc(l.name)}"><input class="f full" type="number" min="0" inputmode="numeric" data-lf="qty" data-l="${l.id}" data-o="${o.id}" value="${l.qty}" aria-label="Quantity of ${esc(l.name)}"><span class="m full">${esc(amount(l).replace(/^\d+ (?!strands)/, ''))}</span><button class="x" data-lx="${l.id}" data-o="${o.id}" aria-label="Remove ${esc(l.name)}">×</button></div>`).join('')}
        <div class="tool"><input class="f" id="add-${o.id}" placeholder="Add something new, e.g. Plain cross dangle, pink" style="flex:1 1 240px" aria-label="Add a line"><input class="f" id="addq-${o.id}" type="number" min="1" inputmode="numeric" placeholder="Qty" style="width:90px" aria-label="Quantity"><button class="btn g" data-addl="${o.id}">Add line</button></div>
        <h3 style="margin-top:20px">Ready to send</h3><textarea class="f" rows="${Math.min(14, o.lines.length + 5)}" id="txt-${o.id}" aria-label="Message to the supplier">${esc(orderText(o))}</textarea>
        <div class="tool"><button class="btn" data-copy="${o.id}">Copy message</button><button class="btn g" data-sheet="${o.id}">Copy for Google Sheets</button><button class="btn g" data-csv="${o.id}">Download spreadsheet</button></div>
        <label class="m">Notes<textarea class="f" rows="2" data-of="notes" data-o="${o.id}">${esc(o.notes)}</textarea></label>
        <div class="m" style="margin-top:8px">${(o.history || []).map(x => esc(x)).join(' · ')}</div><button class="lk" data-cancel="${o.id}">${S.sure === o.id ? 'Tap again to cancel this order' : 'Cancel this order'}</button>` : ''}</div>`;
  }).join('') || '<div class="empty">No orders open.</div>') + (past.length ? `<details><summary>Finished orders (${past.length})</summary>${past.slice(0, 60).map(o => `<div class="req"><div><b>${esc(o.name)}</b><div class="m">${o.status === 'cancelled' ? 'Cancelled' : 'Arrived ' + nice(o.arrived_on)} · ${o.lines.map(l => `${esc(l.name)}: ${gotOn(o, l.id)} of ${l.qty}`).join(', ')}</div></div></div>`).join('')}</details>` : '');
}
function checkinView() {
  const L = openOrders().filter(o => !['draft', 'quote'].includes(o.status)).sort((a, b) => (a.expected_on || '9').localeCompare(b.expected_on || '9')), done = [...DB.receipt].sort((a, b) => (b.received_on || '').localeCompare(a.received_on || ''));
  return `<h2>Has something arrived?</h2><div class="m">Find the order, count what's in the box and press save. If only half came, save what came. The rest stays open.</div>` + (L.map(o => `<div class="card"><header><div><h3>${esc(o.name)}</h3><div class="m">Ordered ${nice(o.ordered_on)}${o.expected_on ? ', due ' + nice(o.expected_on) : ''}</div></div></header>${o.lines.map(l => { const g = gotOn(o, l.id); return `<div class="line ci">${pic(l.img)}<div class="nmc"><b>${esc(l.name)}</b>${l.theirs ? `<div class="m">${esc(l.theirs)}</div>` : ''}</div><span>${l.qty} ordered</span><span class="${g >= l.qty ? 'ok' : 'm'}">${g ? g + ' already in' : ''}</span><input class="f cnt" type="number" min="0" inputmode="numeric" data-count="${l.id}" data-o="${o.id}" placeholder="Count" aria-label="How many ${esc(l.name)} arrived"></div>`; }).join('')}
    <div class="tool"><input class="f" id="rn-${o.id}" placeholder="Anything wrong? e.g. 3 broken" style="flex:1 1 220px" aria-label="Notes on this delivery"><button class="btn" data-receive="${o.id}">Save this delivery</button>${isMel() && DB.receipt.some(r => r.order === o.id) ? `<button class="btn g" data-close="${o.id}">Close it, the rest isn't coming</button>` : ''}</div></div>`).join('') || '<div class="empty">Nothing is on its way.</div>') +
    `<h2>A box with no order listed?</h2><div class="tool"><input class="f" id="un" placeholder="What's in it?" style="flex:1 1 240px" aria-label="What's in the box"><input class="f" id="uq" type="number" min="1" inputmode="numeric" placeholder="Count" style="width:100px" aria-label="How many"><button class="btn g" id="ur">Save</button></div>` +
    (done.length ? `<h2>Arrived</h2>${done.slice(0, 40).map(r => `<div class="req"><div><b>${esc(r.name)}</b><div class="m">${r.lines.map(l => `${esc(l.name)}: ${l.qty}`).join(', ')}${r.notes ? ' · ' + esc(r.notes) : ''}</div></div><div class="m">${esc(r.received_by)}, ${nice(r.received_on)}</div></div>`).join('')}` : '') + '<p class="m">Checking in here keeps the record. It doesn\'t change stock in Shopify, so stock still gets added the usual way.</p>';
}
function seasonsView() {
  const L = nextSeasons(NOW), s = L.find(x => x.id === S.season) || L.find(x => x.onSiteBy > NOW) || L[0], coming = comingMap(), on = k => coming[k] || 0, grow = Number(ls.get('grow', 100));
  const own = seasonLines(s, all, on), best = seasonBest(s, all, on, new Set(own.map(v => v.key))), themed = own.filter(v => v.own), lift = own.filter(v => !v.own), wk = Math.round((s.orderBy - NOW) / (7 * DAY));
  const line = v => { const gap = v.dead ? 0 : Math.max(0, Math.ceil(v.sold * grow / 100) - v.stock - v.onOrder), can = !v.parts && !v.dead && !!(byKey[v.key] || v.draft); return `<div class="srow">${can ? `<input type="checkbox" data-pick="${v.key}" data-sq="${gap}" ${S.pick[v.key] ? 'checked' : ''} aria-label="Order ${esc(label(v))}">` : '<span></span>'}${pic(v.img)}<div class="info"><b>${esc(label(v))}</b>${v.draft ? '<div class="m">Hidden on the site right now</div>' : ''}</div><div class="c"><b>${v.sold}</b><span>sold last time</span></div><div class="c"><b>${v.stock}</b><span>in stock</span></div><div class="c"><b>${v.onOrder}</b><span>coming</span></div><div class="sg">${v.dead ? '<span class="m">End of line, not reordered</span>' : gap ? `<b class="red">${v.parts ? 'Make' : 'Order'} ${gap}</b>` : '<span class="ok">Enough here</span>'}</div></div>`; };
  const sec = (t, n, a, id) => a.length ? `<h2>${t} (${a.length})</h2><div class="m">${n}</div>${a.slice(0, S.all[id] ? 999 : 15).map(line).join('')}${a.length > 15 && !S.all[id] ? `<button class="btn g" data-all="${id}" style="margin-top:12px">Show all ${a.length}</button>` : ''}` : '';
  return `<div class="tiles">${L.map(x => `<button data-season="${x.id}" aria-pressed="${x.id === s.id}"><b>${esc(x.name)}</b><span>${nice(iso(x.day))}<br>${x.orderBy < NOW ? 'Order date passed' : 'Order by ' + nice(iso(x.orderBy))}</span></button>`).join('')}</div>
    <div class="card"><header><h3>${esc(s.name)} ${s.year}</h3><label class="m">Plan for <select class="f" id="grow">${opt([['70', '30% less than last time'], ['85', '15% less than last time'], ['100', 'Same as last time'], ['115', '15% more than last time'], ['130', '30% more than last time']], String(grow))}</select></label></header>
    <div class="grid"><div><div class="m">Order new stock by</div><b class="${wk < 0 ? 'red' : ''}">${nice(iso(s.orderBy))}</b><div class="m">${wk < 0 ? 'Already passed, so ask for the fastest option' : wk + ' weeks away'}</div></div><div><div class="m">On the site by</div><b>${nice(iso(s.onSiteBy))}</b></div><div><div class="m">The day</div><b>${nice(iso(s.day))}</b></div><div><div class="m">Last time we counted</div><b>${nice(iso(s.last - s.window * 7 * DAY))} to ${nice(iso(s.last))}</b></div></div>
    ${s.orderBy < Date.UTC(new Date(NOW).getUTCFullYear() + (new Date(NOW).getUTCMonth() > 2 ? 1 : 0), 1, 20) && s.day > Date.UTC(new Date(NOW).getUTCFullYear() + (new Date(NOW).getUTCMonth() > 2 ? 1 : 0), 1, 1) ? '<div class="m">Watch Chinese New Year: factories and couriers slow right down from late January.</div>' : ''}</div>` +
    sec('Made for ' + esc(s.name), 'Lines tagged for this season, and what they sold last time.', themed, s.id + 'a') + sec('Lifts at this time of year', 'Everyday lines that sold at least 1.8 times their usual. A sale can cause this too, so use your judgement.', lift, s.id + 'b') + sec('Best sellers in those weeks', 'Not seasonal, but you need plenty of them.', best, s.id + 'c') || '<div class="empty">No sales history for this one yet.</div>';
}
function askView() {
  const a = S.ask, mine = DB.request.filter(r => r.status === 'new');
  return `<h2>What do we need?</h2><div class="m">Tell Mel what's running out. You can add a note if it isn't in the list.</div><div class="tool"><input class="f" id="aq" type="search" placeholder="Search, or type what it is" value="${esc(a?.name ?? S.aq ?? '')}" style="flex:1 1 280px" aria-label="What do we need"></div><div class="hits" id="hits"></div>
    <div class="tool"><input class="f" id="al" type="number" min="0" inputmode="numeric" placeholder="How many left?" style="width:170px" aria-label="How many left"><input class="f" id="an" placeholder="Note" style="flex:1 1 220px" aria-label="Note"><button class="btn" id="as">Send to Mel</button></div>` + (mine.length ? `<h2>Already sent (${mine.length})</h2>${mine.map(r => `<div class="req"><div><b>${esc(r.what)}</b><div class="m">${esc(r.sent_by)}, ${nice(r.sent_on)}${r.notes ? ' · ' + esc(r.notes) : ''}</div></div></div>`).join('')}` : '');
}
function suppliersView() {
  return `<h2>Suppliers</h2><div class="m">The weeks set how early the app tells you to order. The greeting goes at the top of the message you copy.</div>` + [...DB.supplier].sort((a, b) => a.name.localeCompare(b.name)).map(s => `<div class="card"><h3>${esc(s.name)}</h3><div class="grid"><label>What they supply<input class="f" data-sf="supplies" data-s="${s.id}" value="${esc(s.supplies)}"></label><label>Weeks to arrive<input class="f" type="number" min="0" inputmode="numeric" data-sf="lead_weeks" data-s="${s.id}" value="${esc(s.lead_weeks)}" placeholder="Not set"></label><label>How you order<select class="f" data-sf="platform" data-s="${s.id}">${opt(PLATFORMS, s.platform || '', 'Pick one')}</select></label><label>Shop or chat link<input class="f" data-sf="link" data-s="${s.id}" value="${esc(s.link)}"></label></div><div class="grid"><label>Greeting<input class="f" data-sf="greeting" data-s="${s.id}" value="${esc(s.greeting)}" placeholder="Hi ${esc(s.name)}, could I please order:"></label><label>Sign off<input class="f" data-sf="signoff" data-s="${s.id}" value="${esc(s.signoff)}" placeholder="Thank you!"></label></div></div>`).join('') + `<div class="tool"><input class="f" id="ns" placeholder="New supplier name" aria-label="New supplier name"><button class="btn" id="nsb">Add supplier</button></div>`;
}
const VIEWS = { order: orderView, orders: ordersView, checkin: checkinView, seasons: seasonsView, ask: askView, suppliers: suppliersView };
function draw() {
  if (!ready) return;
  // keep half-typed counts and the box she's typing in when the screen refreshes
  const sig = e => e.id ? '#' + CSS.escape(e.id) : e.tagName.toLowerCase() + [...e.attributes].filter(a => a.name.startsWith('data-')).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
  const act = document.activeElement, typing = act && $('view').contains(act) && /INPUT|TEXTAREA/.test(act.tagName) && act.type !== 'checkbox' ? [sig(act), act.value, act.value !== act.defaultValue] : null;
  const held = [...document.querySelectorAll('[data-count], [id^="rn-"], [id^="add-"], [id^="addq-"]')].filter(e => e.value).map(e => [sig(e), e.value]);
  tabs(); $('view').innerHTML = VIEWS[S.tab]();
  for (const [q, v] of held) { const e = $('view').querySelector(q); if (e) e.value = v; }
  if (typing) { const e = $('view').querySelector(typing[0]); if (e) { if (typing[2]) e.value = typing[1]; e.focus({ preventScroll: true }); } }
  drawBar(); ls.set('pick', S.pick); ls.set('qty', S.qty); ls.set('range', S.range);
}
function drawBar() {
  const n = Object.keys(S.pick).length; $('bar').hidden = !n || !isMel() || !['order', 'seasons'].includes(S.tab);
  $('bar').innerHTML = `<div><span><b>${n} ticked</b> <button class="lk" id="clr">Clear</button></span><button class="btn" id="mk">Make the order</button></div>`;
}

// ---- Doing things -----------------------------------------------------------------
const lid = () => Math.random().toString(36).slice(2, 9);
const stamp = t => `${t} ${nice(TODAY)}${who() ? ' by ' + who() : ''}`;
const nameFor = (sup) => `${sup || 'No supplier yet'}, ${nice(TODAY)}${(n => n ? ` (${n + 1})` : '')(DB.order.filter(o => o.created_on === TODAY && (o.supplier || '') === (sup || '')).length)}`;
async function makeOrders() {
  const coming = comingMap(), groups = {}, ev = S.tab === 'seasons' ? (() => { const L = nextSeasons(NOW), s = L.find(x => x.id === S.season) || L.find(x => x.onSiteBy > NOW) || L[0]; return `${s.name} ${s.year}`; })() : '';
  for (const k of Object.keys(S.pick)) {
    const i = byKey[k], v = i || all.find(x => x.key === k); if (!v) continue; const sv = DB.item[k] || {}, q = num(S.qty[k] ?? (i ? planOf(i, coming).qty || i.min : 0)); if (!q) continue;
    (groups[sv.supplier || ''] ||= []).push({ id: lid(), key: k, name: label(v), img: v.img || '', unit: v.unit || 'pieces', qty: q, theirs: sv.supplier_name || '' });
  }
  if (!Object.keys(groups).length) throw new Error('every ticked line has a quantity of 0');
  let first; for (const [sup, lines] of Object.entries(groups)) { const o = await create(T.order, { name: nameFor(sup), supplier: sup, status: 'draft', platform: supOf(sup)?.platform || '', lines, created_on: TODAY, for_event: ev, history: [stamp('Started')] }); DB.order.push(o); first ||= o; for (const l of lines) { delete S.pick[l.key]; delete S.qty[l.key]; } }
  S.tab = 'orders'; S.open = first.id; scrollTo(0, 0);
}
async function setStep(o, k) {
  const ch = { status: k, history: [...(o.history || []), stamp(STEPS.find(s => s[0] === k)[1])] }, d = { ordered: 'ordered_on', paid: 'paid_on', sent: 'sent_on' }[k];
  if (d && !o[d]) ch[d] = TODAY; if (['paid', 'sent'].includes(k) && !o.ordered_on) ch.ordered_on = TODAY;
  if (!o.expected_on && ['ordered', 'paid', 'sent'].includes(k)) { const w = Number(supOf(o.supplier)?.lead_weeks) || Math.max(...o.lines.map(l => byKey[l.key]?.lead || RANGES[byKey[l.key]?.range]?.lead || 6)); ch.expected_on = iso(NOW + w * 7 * DAY); }
  await saveOrder(o, ch);
}
async function receive(o, close) {
  const lines = close ? [] : [...document.querySelectorAll(`[data-count][data-o="${o.id}"]`)].map(e => ({ id: e.dataset.count, qty: num(e.value) })).filter(l => l.qty).map(l => { const x = o.lines.find(y => y.id === l.id); return { ...l, key: x.key, name: x.name }; });
  if (!close) { if (!lines.length) throw new Error('add at least one count first'); DB.receipt.push(await create(T.receipt, { name: o.name, order: o.id, lines, received_by: who(), received_on: TODAY, notes: $('rn-' + o.id).value.trim() })); }
  const full = o.lines.every(l => gotOn(o, l.id) >= l.qty);
  if (close || full) await saveOrder(o, { status: 'arrived', arrived_on: TODAY, history: [...(o.history || []), stamp(full ? 'All arrived' : 'Closed short')] });
}
async function copy(t, ok) { try { await navigator.clipboard.writeText(t); say(ok); } catch { const a = document.createElement('textarea'); a.value = t; document.body.append(a); a.select(); const y = document.execCommand('copy'); a.remove(); say(y ? ok : "Your browser blocked copying. Select the message and copy it by hand.", !y); } }
const needName = () => { if (who()) return true; say('Pick your name at the top first, so we know who did it.', true); return false; };
const ordOf = id => DB.order.find(o => o.id === id);

document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset, o = d.o && ordOf(d.o);
  if (d.tab) { S.tab = d.tab; S.open = ''; say(''); draw(); scrollTo(0, 0); }
  else if (d.range) { S.range = d.range; S.q = ''; S.open = ''; draw(); }
  else if (d.season) { S.season = d.season; draw(); }
  else if (d.all) { S.all[d.all] = 1; draw(); }
  else if (d.open) { S.open = S.open === d.open ? '' : d.open; S.sure = ''; draw(); }
  else if (b.id === 'clr') { S.pick = {}; S.qty = {}; draw(); }
  else if (b.id === 'mk') work(makeOrders, 'Order started. Check the amounts, then copy it across.');
  else if (d.stop) work(() => saveItem(d.stop, { decision: 'stop' }).then(() => { delete S.pick[d.stop]; }), "Got it, we won't suggest that one again.");
  else if (d.keep) work(() => saveItem(d.keep, { decision: 'keep' }), "Back in. It'll be suggested like anything else.");
  else if (d.step) work(() => setStep(o, d.step));
  else if (d.lx) work(() => saveOrder(o, { lines: o.lines.filter(l => l.id !== d.lx) }), 'Line removed.');
  else if (d.addl) { const n = $('add-' + d.addl).value.trim(), q = num($('addq-' + d.addl).value), x = ordOf(d.addl); if (!n || !q) return say('Add a name and a quantity.', true); work(() => saveOrder(x, { lines: [...x.lines, { id: lid(), key: '', name: n, unit: 'pieces', qty: q, img: '', theirs: '' }] }), 'Line added.').then(() => 0); $('add-' + d.addl).value = ''; $('addq-' + d.addl).value = ''; }
  else if (b.id === 'newo') work(async () => { const n = await create(T.order, { name: nameFor(''), status: 'draft', lines: [], created_on: TODAY, history: [stamp('Started')] }); DB.order.push(n); S.open = n.id; }, 'Empty order started.');
  else if (d.copy) copy($('txt-' + d.copy).value, 'Copied, ready to paste.');
  else if (d.sheet) copy(sheetRows(ordOf(d.sheet)).map(r => r.join('\t')).join('\n'), 'Copied. Click a cell in Google Sheets and paste. The photos fill in by themselves.');
  else if (d.csv) { const x = ordOf(d.csv), csv = '\ufeff' + sheetRows(x).map((r, n) => r.map((c, k) => k === 0 && n ? x.lines[n - 1].img : c).map(c => `"${String(c).replace(/^([=+@-])/, "'$1").replace(/"/g, '""')}"`).join(',')).join('\r\n'), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `Order - ${x.name.replace(/[^\w ]/g, '')}.csv`; a.click(); }
  else if (d.cancel) { if (S.sure !== d.cancel) { S.sure = d.cancel; return draw(); } S.sure = ''; const x = ordOf(d.cancel); work(() => saveOrder(x, { status: 'cancelled', history: [...(x.history || []), stamp('Cancelled')] }), 'Order cancelled.'); }
  else if (d.receive) { if (needName()) work(() => receive(ordOf(d.receive)).then(() => { document.querySelectorAll(`[data-count][data-o="${d.receive}"]`).forEach(e => e.value = ''); $('rn-' + d.receive).value = ''; }), 'Delivery saved. Thank you!'); }
  else if (d.close) work(() => receive(ordOf(d.close), true), 'Order closed.');
  else if (b.id === 'ur') { const n = $('un').value.trim(), q = num($('uq').value); if (!needName()) return; if (!n || !q) return say("Add what's in the box and how many.", true); work(async () => { DB.receipt.push(await create(T.receipt, { name: 'No order listed', order: '', lines: [{ id: lid(), name: n, qty: q }], received_by: who(), received_on: TODAY })); }, 'Saved. Mel can see it under Arrived.'); }
  else if (d.hit) { const i = byKey[d.hit]; S.ask = { key: d.hit, name: label(i) }; $('aq').value = label(i); $('hits').innerHTML = ''; }
  else if (b.id === 'as') { const n = $('aq').value.trim(); if (!needName()) return; if (!n) return say('Add what we need first.', true); const k = S.ask?.name === n ? S.ask.key : ''; work(async () => { DB.request.push(await create(T.request, { what: n, key: k, qty_left: $('al').value, notes: $('an').value.trim(), sent_by: who(), sent_on: TODAY, status: 'new' })); S.ask = null; S.aq = ''; }, 'Sent to Mel. Thank you!'); }
  else if (d.reqdone || d.reqpick) { const r = DB.request.find(x => x.id === (d.reqdone || d.reqpick)); if (d.reqpick) { S.pick[r.key] = 1; } work(async () => { const n = await update(r.id, { status: d.reqpick ? 'added' : 'cleared' }); DB.request = DB.request.map(x => x.id === r.id ? n : x); }, d.reqpick ? 'Ticked for your next order.' : 'Cleared.'); }
  else if (b.id === 'nsb') { const n = $('ns').value.trim(); if (!n) return; if (supOf(n)) return say('That supplier is already there.', true); work(async () => { DB.supplier.push(await create(T.supplier, { name: n })); }, 'Supplier added.'); }
});
document.addEventListener('change', e => {
  const t = e.target, d = t.dataset, v0 = String(t.value).trim();
  if (t.id === 'who') { ls.set('who', t.value); S.tab = ''; say(''); draw(); }
  else if (t.id === 'grow') { ls.set('grow', t.value); draw(); }
  else if (d.pick) { if (t.checked) { S.pick[d.pick] = 1; if (d.sq && num(d.sq)) S.qty[d.pick] = num(d.sq); } else { delete S.pick[d.pick]; delete S.qty[d.pick]; } t.closest('.row')?.classList.toggle('on', t.checked); drawBar(); ls.set('pick', S.pick); ls.set('qty', S.qty); }
  else if (d.isup) work(() => saveItem(d.isup, { supplier: v0 }), '', true);
  else if (d.theirs) work(() => saveItem(d.theirs, { supplier_name: v0 }), '', true);
  else if (d.loose) work(() => saveItem(d.loose, { loose: v0 === '' ? '' : num(v0), loose_date: v0 === '' ? '' : TODAY, loose_by: who() }).then(() => { delete S.qty[d.loose]; }), 'Count saved, and the amount updated.', true);
  else if (d.of) work(() => saveOrder(ordOf(d.o), { [d.of]: v0, ...(d.of === 'supplier' ? { name: nameFor(v0) } : {}) }), '', true);
  else if (d.lf) work(async () => { const o = ordOf(d.o), v = d.lf === 'qty' ? num(v0) : v0, l = o.lines.find(x => x.id === d.l); await saveOrder(o, { lines: o.lines.map(x => x.id === d.l ? { ...x, [d.lf]: v } : x) }); if (d.lf === 'theirs' && l.key) await saveItem(l.key, { supplier_name: v, ...(o.supplier ? { supplier: o.supplier } : {}) }); }, '', true);
  else if (d.sf) work(async () => { const n = await update(d.s, { [d.sf]: v0 }); DB.supplier = DB.supplier.map(s => s.id === d.s ? n : s); }, '', true);
});
let timer;
document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (d.qty) { S.qty[d.qty] = num(t.value); ls.set('qty', S.qty); const a = document.querySelector(`[data-amt="${d.qty}"]`), i = byKey[d.qty]; if (a && i.unit === 'bracelets') a.textContent = Math.ceil(num(t.value) / 2) + ' strands'; }
  else if (t.id === 'q') { clearTimeout(timer); timer = setTimeout(() => { S.q = t.value; const p = t.selectionStart; draw(); const n = $('q'); n.focus(); try { n.setSelectionRange(p, p); } catch {} }, 250); }
  else if (t.id === 'aq') { const w = t.value.toLowerCase().trim().split(/\s+/).filter(Boolean); S.ask = null; S.aq = t.value; $('hits').innerHTML = w.length && t.value.trim().length > 2 ? items.filter(i => { const x = (label(i) + ' ' + i.sku + ' ' + i.group).toLowerCase(); return w.every(y => x.includes(y)); }).sort((a, b) => b.st.s26 - a.st.s26).slice(0, 6).map(i => `<button data-hit="${i.key}">${pic(i.img)}<span><b>${esc(label(i))}</b><br><span class="m">${esc(i.group || RANGES[i.range].name)}</span></span></button>`).join('') : ''; }
});
document.addEventListener('toggle', e => { if (e.target.dataset?.det) S.all[e.target.dataset.det] = e.target.open; }, true);
drawWho();
load().catch(e => { $('view').innerHTML = `<div class="empty">Couldn't load: ${esc(e.message)}</div>`; });
