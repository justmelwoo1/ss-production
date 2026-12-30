// S&S Orders: works out what to order. No screens in here, so it can be tested on its own.
// Rules agreed with Mel 30 Dec 2026: compare slow sellers inside their own range, never reorder Q or sale lines,
// bracelets = plain bracelet + word charm + clip, circle pieces = print + base (prints shared by dangles and 12mm studs).
const DAY = 86400000;
const iso = d => new Date(d).toISOString().slice(0, 10);
const day0 = s => Date.parse(String(s).slice(0, 10) + 'T00:00:00Z');
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const tidy = s => String(s || '').replace(/^[\s|>:*-]+/, '').replace(/\s*\((?:[\d-]+[A-Z-]*)?\)\s*$/i, '').replace(/\s+/g, ' ').trim();
const cap = s => s.toLowerCase().replace(/(^|[\s(+&-])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/(\d+)Mm/g, '$1mm');

// lead = usual weeks from ordering to arriving. Pouches 8 and word charms 12 came from Mel, the rest are starting guesses she can change per supplier.
const RANGES = {
  bracelets: { name: 'Bracelets', lead: 6, parts: true },
  circles:   { name: 'Circle studs + dangles', lead: 6, parts: true },
  stainless: { name: 'Stainless studs', lead: 6, min: 15 },
  huggies:   { name: 'Huggies', lead: 6, min: 10 },
  sterling:  { name: 'Sterling studs', lead: 6, min: 10 },
  acrylic:   { name: 'Acrylic, resin + statement', lead: 6, min: 15 },
  charms:    { name: 'Word charms', lead: 12, min: 50 },
  pouches:   { name: 'Pouches + gift bags', lead: 8, min: 50 },
  lanyards:  { name: 'Lanyards', lead: 8, min: 20 },
  necklaces: { name: 'Fine necklaces', lead: 6, min: 10 },
  apparel:   { name: 'Apparel', lead: 6, min: 5, quiet: true },
  other:     { name: 'Pins, bags + other', lead: 6, min: 10 },
};
const COVER_WEEKS = 12;   // an order should last about 3 months once it lands
const BUFFER_WEEKS = 2;

function rangeOf(p) {
  const t = p.title || '', pt = p.productType || '', both = t + ' ' + pt, tags = (p.tags || []).map(x => x.toLowerCase());
  if (/gift (card|voucher)/i.test(both) || /gwp|free gift/i.test(both) || tags.includes('free gift') || tags.includes('product_type:free_gift')) return '';
  if (/resize|upsize|shorten|customisation/i.test(both)) return '';
  if (/change this word charm/i.test(t)) return 'charmstock';
  if (/lucky dip|mystery|bundle|jewellery sets?|earring sets?|duo\b/i.test(both)) return 'made';       // made up from other stock
  if (/create your own/i.test(t)) return 'made';
  if (/lanyard/i.test(pt)) return 'lanyards';
  if (/velour|pouch|gift bag/i.test(t)) return /keyring|earring|necklace|bracelet/i.test(t) ? 'made' : 'pouches';
  if (/hidden/i.test(pt)) return /word charm/i.test(t) ? 'charms' : '';
  if (/^charms$/i.test(pt)) return 'charms';
  if (/circle pendant|ombre pendant|circle keyring/i.test(pt)) return 'phaseout';                     // plated pendants and keyrings are being used up, not reordered
  if (/bracelet|sweetheart/i.test(both)) return 'bracelets';
  if (/8mm circle|12mm circle|circle dangle|sparklefest/i.test(pt)) return 'circles';
  if (/huggie|^hoops$/i.test(pt)) return 'huggies';
  if (/stainless/i.test(pt) && !/necklace/i.test(pt)) return 'stainless';
  if (/necklace/i.test(pt)) return 'necklaces';
  if (/acrylic|resin|dangle|statement/i.test(pt)) return 'acrylic';
  if (/sterling/i.test(both)) return 'sterling';
  if (/shirt|hoodie|tank|crew/i.test(pt)) return 'apparel';
  if (/^studs$/i.test(pt)) return /stainless/i.test(t) ? 'stainless' : /resin|acrylic|glitter/i.test(t) ? 'acrylic' : 'sterling';
  return 'other';
}
const neverOrder = (p, sku) => /q$/i.test((sku || '').trim()) || (p.tags || []).some(t => t.toLowerCase() === 'collection:sale');
const METAL = t => /rose gold|copper/i.test(t) ? 'Rose gold' : /vintage gold/i.test(t) ? 'Vintage gold' : /vintage silver/i.test(t) ? 'Vintage silver' : /black/i.test(t) ? 'Black' : /silver/i.test(t) ? 'Silver' : /gold/i.test(t) ? 'Gold' : 'Colour not in the name';

function braceletBase(title) {
  let t = tidy(title).replace(/^(pink|teal) collection\s*-?\s*/i, '').replace(/^(precious )?(lava )?stone bracelet\s*-\s*/i, '').replace(/^the strong women collection\s*/i, '');
  const m = t.match(/^(.*?)\b(6|8|10)\s?mm\b(.*)$/i); if (!m) return '';
  let name = m[1]; if (!name.trim()) name = m[3].split(/\s-\s?|\bwith\b/i)[0];
  name = name.replace(/\b(beads?|stones?|bracelets?|large|and|marbled?)\b/gi, w => /and|marble/i.test(w) ? w : '').replace(/[-+]\s*$/, '').replace(/\s+/g, ' ').trim();
  return name ? cap(name) + ' ' + m[2] + 'mm' : '';
}
function circleParts(p) {
  const t = tidy(p.title), pt = p.productType || '', bits = t.split(/\s*-\s+/);
  const kind = /8mm/i.test(pt + t) ? '8mm' : /dangle/i.test(pt + ' ' + t) ? 'dangle' : '12mm';
  let print = bits.length > 1 ? bits[bits.length - 1] : '';
  if (/circle studs|dangles|earrings/i.test(print)) print = '';
  return { kind, print: cap(print.trim()), metal: METAL(bits.slice(0, -1).join(' - ') || t) };
}

// ---- Sales by week -------------------------------------------------------
function weekTable(rows) { const w = {}; for (const r of rows) { if (!r.product_variant_id) continue; (w[r.product_variant_id] ||= []).push([day0(r.week), Number(r.net_items_sold) || 0]); } return w; }
const addWeeks = list => { const m = new Map(); for (const ws of list) for (const [d, n] of ws || []) m.set(d, (m.get(d) || 0) + n); return [...m].sort((a, b) => a[0] - b[0]); };
const between = (ws, from, to) => { let t = 0; for (const [d, n] of ws || []) if (d >= from && d < to) t += n; return t; };

function stats(ws, now, createdAt) {
  const s8 = between(ws, now - 56 * DAY, now + DAY), s26 = between(ws, now - 182 * DAY, now + DAY), s52 = between(ws, now - 364 * DAY, now + DAY);
  const ly8 = between(ws, now - 420 * DAY, now - 364 * DAY);
  const age = createdAt ? (now - Date.parse(createdAt)) / DAY : 9999;
  const trend = ly8 >= 10 ? Math.min(1.5, Math.max(0.5, s8 / ly8)) : 1;
  const steady = s26 / Math.min(182, Math.max(28, age));
  const two = between(ws, now - 16 * DAY, now + DAY) / 14, before = between(ws, now - 72 * DAY, now - 16 * DAY) / 56;
  return { ws, s8, s26, s52, ly8, age, trend, steady, hot: two * 14 >= 8 && two >= before * 2, perMonth: s26 / (Math.min(182, Math.max(28, age)) / 30.4) };
}
// What should sell between now and `days` from now: same dates last year, moved up or down with this product's own trend
function demand(st, now, days) {
  const floor = st.steady * days;
  if (st.age < 400) return floor;
  const ly = between(st.ws, now - 364 * DAY, now - 364 * DAY + days * DAY) * st.trend;
  return Math.max(ly, floor * 0.75);   // if it was sold out a lot last year, last year's sales undersell it
}
const median = a => { const b = a.filter(x => x > 0).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
const roundUp = (n, step) => Math.ceil(n / step) * step;

// ---- Turn products into things we order ------------------------------------
function buildItems(products, weeks, now) {
  const items = [], parts = {}, charmStock = {}, all = [];
  const part = (key, range, group, name, o = {}) => (parts[key] ||= { key, range, group, name, unit: 'pieces', min: 20, step: 10, made: 0, used: [], ws: [], img: '', ...o });
  for (const p of products) {
    const r = rangeOf(p); if (!r) continue;
    const draft = p.status && p.status !== 'ACTIVE';   // drafts only count in Seasons (last Easter's studs are hidden now)
    const img = p.featuredMedia?.preview?.image?.url || '';
    for (const v of p.variants.nodes) {
      const id = v.id.split('/').pop(), ws = weeks[id] || [], tracked = v.inventoryItem?.tracked !== false, stock = Math.max(0, v.inventoryQuantity ?? 0);
      const vt = v.title === 'Default Title' ? '' : v.title, dead = neverOrder(p, v.sku);
      const tags = (p.tags || []).map(t => t.toLowerCase());
      const season = tags.includes('collection:easter') ? 'easter' : tags.some(t => t === 'christmas' || t.startsWith('collection:christmas')) ? 'christmas' : '';
      all.push({ id, key: 'v-' + id, range: r, name: tidy(p.title), variant: vt, sku: v.sku || '', img, stock, ws, dead, season, tracked, draft, createdAt: p.createdAt });
      if (draft) continue;
      if (r === 'charmstock') { charmStock[slug(vt)] = (charmStock[slug(vt)] || 0) + stock; continue; }
      if (r === 'made' || r === 'phaseout') continue;
      if (r === 'bracelets') {
        const stacker = /stacker/i.test(p.title), size = (p.title.match(/(6|8|10)\s?mm/i) || [])[1] || '8';
        const base = stacker ? cap(vt) + ' ' + size + 'mm' : /sweetheart/i.test(p.title + p.productType) ? '' : braceletBase(p.title);
        if (base && !dead) { const q = part('base-' + slug(base), 'bracelets', 'Plain bracelets', base, { unit: 'bracelets', min: 10, step: 10, img }); q.made += stock; q.ws.push(ws); q.used.push(id); q.created = Math.min(q.created ?? Infinity, Date.parse(p.createdAt) || 0); }
        if (!stacker && vt) {
          const word = cap(vt), metal = METAL(p.title);
          const c = part('charm-' + slug(vt), 'bracelets', 'Bracelet word charms', word, { unit: 'charms', min: 50, step: 50, lead: 12, metals: {} });
          c.ws.push(ws); c.used.push(id); c.metals[metal] = (c.metals[metal] || 0) + between(ws, now - 182 * DAY, now + DAY); c.made += stock;
          const k = part('clip-' + slug(metal), 'bracelets', 'Clips', metal + ' bracelet clips', { unit: 'clips', min: 100, step: 100 }); k.ws.push(ws); k.used.push(id); k.made += stock;
        }
        continue;
      }
      if (r === 'circles') {
        const c = circleParts(p), eight = c.kind === '8mm';
        if (c.print && !dead) { const q = part('print-' + (eight ? '8-' : '12-') + slug(c.print), 'circles', eight ? '8mm prints' : '12mm prints (studs + dangles)', c.print, { unit: 'prints', per: 2, min: 50, step: 10, img }); q.ws.push(ws); q.used.push(id); q.made += stock; q.season = season; }
        const nm = c.metal + (c.kind === 'dangle' ? ' dangle bases' : ` ${c.kind} stud bases`);
        const b = part('cbase-' + slug(nm), 'circles', 'Bases', nm, { unit: 'bases', per: 2, min: 100, step: 50 }); b.ws.push(ws); b.used.push(id); b.made += stock;
        continue;
      }
      if (!tracked || dead) continue;
      items.push({ key: 'v-' + id, variantId: id, range: r, group: '', name: tidy(p.title), variant: vt, sku: v.sku || '', img, unit: r === 'charms' ? 'charms' : 'pieces', per: 1, min: RANGES[r].min, step: 5, made: stock, ws, season, createdAt: p.createdAt, bought: true });
    }
  }
  for (const q of Object.values(parts)) {
    q.ws = addWeeks(q.ws); q.per ||= 1; q.variant = ''; q.sku = '';
    if (q.key.startsWith('charm-')) q.shopLoose = charmStock[q.key.slice(6)];
    items.push(q);
  }
  for (const i of items) i.st = stats(i.ws, now, i.createdAt || (i.created ? new Date(i.created).toISOString() : ''));
  const typical = {};
  for (const r of Object.keys(RANGES)) for (const g of new Set(items.filter(i => i.range === r).map(i => i.group))) typical[r + '|' + g] = median(items.filter(i => i.range === r && i.group === g).map(i => i.st.perMonth));
  for (const i of items) {
    i.typical = typical[i.range + '|' + i.group]; i.isNew = i.st.age < 90;
    i.slow = !i.isNew && i.st.perMonth < i.typical / 2; i.best = !i.slow && i.st.perMonth >= i.typical * 1.75;
  }
  return { items, all, typical };
}

// saved = what Mel or the team typed (loose count, supplier, decision). onOrder = still to arrive.
function plan(i, now, saved = {}, onOrder = 0, supplierLead = 0) {
  const lead = Number(saved.lead_weeks) || i.lead || supplierLead || RANGES[i.range].lead;
  const looseKnown = saved.loose !== undefined && saved.loose !== '';
  const loose = looseKnown ? Number(saved.loose) : (i.shopLoose ?? 0);
  const have = i.made * i.per + loose, position = have + onOrder;
  const d = w => demand(i.st, now, w * 7) * i.per;
  const untilLands = d(lead + BUFFER_WEEKS), need = Math.max(0, d(lead + COVER_WEEKS) - position);
  // days left at the pace we expect over the next few weeks
  let left = 0; if (have > 0) { left = 52; for (let w = 1; w <= 52; w++) if (d(w) >= have) { left = w; break; } }
  const sells = i.st.s26 >= 6 || i.st.s8 >= 3;   // one or two sales in six months isn't worth an order
  const now_ = sells && position < untilLands, soon = sells && !now_ && position < d(lead + BUFFER_WEEKS + 4);
  const qty = need > 0 ? Math.max(i.min, roundUp(need, i.step)) : 0;
  return { lead, loose, looseKnown, needsCount: !i.bought && !looseKnown && i.shopLoose === undefined, have, onOrder, weeksLeft: left, when: now_ ? 'now' : soon ? 'soon' : '', qty };
}

// ---- Seasons ---------------------------------------------------------------
function easter(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = (h + l - 7 * m + 114) % 31 + 1; return Date.UTC(y, mo - 1, da); }
function nth(y, m, dow, n) { const d = new Date(Date.UTC(y, m, 1)); return Date.UTC(y, m, 1 + ((dow - d.getUTCDay() + 7) % 7) + (n - 1) * 7); }
// window = weeks before the day that the sales come in. onSite = weeks before the day it should be up on the site.
const SEASONS = [
  { id: 'valentines', name: "Valentine's Day", date: y => Date.UTC(y, 1, 14), window: 4, onSite: 5 },
  { id: 'easter', name: 'Easter', date: easter, window: 7, onSite: 7 },
  { id: 'mothers', name: "Mother's Day", date: y => nth(y, 4, 0, 2), window: 5, onSite: 6 },
  { id: 'blackfriday', name: 'Black Friday', date: y => nth(y, 10, 4, 4) + DAY, window: 3, onSite: 4 },
  { id: 'christmas', name: 'Christmas', date: y => Date.UTC(y, 11, 25), window: 10, onSite: 12 },
];
const ORDER_WEEKS = 10; // delivery, cards, making and photos
function nextSeasons(now) {
  return SEASONS.map(s => { const y = new Date(now).getUTCFullYear(); let d = s.date(y), yr = y; if (d < now) d = s.date(yr = y + 1); return { ...s, year: yr, day: d, last: s.date(yr - 1), onSiteBy: d - s.onSite * 7 * DAY, orderBy: d - (s.onSite + ORDER_WEEKS) * 7 * DAY }; }).sort((a, b) => a.day - b.day);
}
function seasonBest(s, all, onOrderOf, skip) {
  const from = s.last - s.window * 7 * DAY, to = s.last + DAY;
  return all.filter(v => v.tracked && !v.draft && !v.dead && !v.season && !skip.has(v.key) && RANGES[v.range] && !['charms', 'pouches', 'apparel'].includes(v.range))
    .map(v => ({ ...v, sold: between(v.ws, from - 6 * DAY, to), onOrder: onOrderOf(v.key), parts: !!RANGES[v.range].parts }))
    .filter(v => v.sold >= 5).sort((a, b) => b.sold - a.sold).slice(0, 15).map(v => ({ ...v, gap: Math.max(0, v.sold - v.stock - v.onOrder) }));
}
function seasonLines(s, all, onOrderOf) {
  const from = s.last - s.window * 7 * DAY, to = s.last + DAY, out = [];
  for (const v of all) {
    if (!v.tracked || !['stainless', 'huggies', 'sterling', 'acrylic', 'lanyards', 'necklaces', 'apparel', 'other', 'bracelets', 'circles'].includes(v.range)) continue;
    const sold = between(v.ws, from - 6 * DAY, to); if (sold < 5) continue;
    const year = between(v.ws, to - 364 * DAY + 0, to + 364 * DAY), weeks = v.ws.length ? Math.max(8, (Math.max(...v.ws.map(w => w[0])) - v.ws[0][0]) / (7 * DAY) + 1) : 1;
    const usual = Math.max(0, year - sold) / Math.max(4, weeks - s.window) * s.window;
    const own = v.season === s.id, other = v.season && !own;
    if (other || !(own || (sold >= 8 && sold >= usual * 1.8))) continue;
    const onOrder = onOrderOf(v.key);
    out.push({ ...v, sold, usual, own, onOrder, gap: v.dead ? 0 : Math.max(0, sold - v.stock - onOrder), parts: !!RANGES[v.range].parts });
  }
  return out.sort((a, b) => b.sold - a.sold);
}
if (typeof module !== 'undefined') module.exports = { buildItems, plan, weekTable, nextSeasons, seasonLines, seasonBest, RANGES, braceletBase, circleParts, rangeOf, easter, iso };
