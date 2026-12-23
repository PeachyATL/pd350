'use strict';
/* Preflop Drill — UI. All range math lives in core.js (window.PFD). */
const P = window.PFD;
const { ACTS, UNITS, STACKS, POS, SCEN, SCEN_NAME, HANDS, HAND, mix, isFold, played, fmtW } = P;
// action colours (Palette 1): fold slate, call gold, raise blue, jam purple. Green/red are reserved for right/wrong.
const HEX = ['#64748b', '#b07d00', '#2563eb', '#9333ea']; // gold deepened so white text reads (3.6:1)
const INK = ['#fff', '#fff', '#fff', '#fff']; // white text on every action colour (user's choice)
const TXT = a => (a ? `var(--t-${ACTS[a]})` : 'inherit'); // readable text colour per action, per theme
const LABELS = {
  open: ['Fold', 'Limp', 'Raise', 'Jam'], vs_raise: ['Fold', 'Call', '3-Bet', 'Jam'],
  vs_3bet: ['Fold', 'Call', '4-Bet', 'Jam'], vs_4bet: ['Fold', 'Call', '5-Bet', 'Jam'],
  vs_5bet: ['Fold', 'Call', 'Raise', 'Jam'], squeeze: ['Fold', 'Call', 'Squeeze', 'Jam'],
};
const GRADE = { off: 'RNG Off', low: 'RNG Low', high: 'RNG High' };
const APP_BUILD = 37; // keep in step with sw.js VERSION (pfd-v37)
const ACT_NAME = ['Fold', 'Call', 'Raise', 'Jam'];

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clone = o => JSON.parse(JSON.stringify(o));
const pct2 = x => x.toFixed(2) + '%';

// ---------- state ----------
const STORE = 'preflopDrill.v2';
let lib;
const DEFAULT_DRILL = { sets: [], stack: [], scen: [], hero: [], vil: 'any', grade: 'off', length: 20, deal: 'real', edge: true, mode: 'practice' };
const DEAL = { real: 'Real frequencies', border: 'Range + nearby folds', range: 'Range only' };

function freshLib() {
  const id = uid();
  return { sets: [{ id, name: 'My Ranges', group: 'B', created: Date.now(), slots: {} }], history: [],
    settings: { activeSetId: id, theme: 'auto', groupView: 'B', drill: { ...DEFAULT_DRILL, sets: [id] } } }; // build 31: new installs default to Group B
}
/* Drill setup: Stack and Scenario are multi-select lists ([] = Any). Older settings held one value or 'any'. */
const asList = v => (v === 'any' || v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const stackSel = d => asList(d.stack).map(Number).filter(x => STACKS.includes(x)).sort((a, b) => a - b);
const scenSel = d => { const l = asList(d.scen).map(String); return SCEN.map(x => x.id).filter(x => l.includes(x)); };
const heroSel = d => { const l = asList(d.hero).map(String); return POS.filter(x => l.includes(x)); }; // build 34: Hero is multi-select too
const pickOk = (sel, v) => !sel.length || sel.includes(v);
function normalizeSettings(l) {
  const st = (l.settings ||= {});
  if (!l.sets.some(s => s.id === st.activeSetId)) st.activeSetId = l.sets[0].id;
  st.theme ||= 'auto';
  st.drill ||= {};
  for (const [k, v] of Object.entries(DEFAULT_DRILL)) if (!(k in st.drill)) st.drill[k] = Array.isArray(v) ? v.slice() : v; // in place: never swap the object
  st.drill.sets = (st.drill.sets || []).filter(id => l.sets.some(s => s.id === id));
  if (!st.drill.sets.length) st.drill.sets = [st.activeSetId];
  st.drill.stack = stackSel(st.drill); st.drill.scen = scenSel(st.drill); st.drill.hero = heroSel(st.drill);
  if (!['off', 'low', 'high'].includes(st.drill.grade)) st.drill.grade = 'off';
  if (!DEAL[st.drill.deal]) st.drill.deal = 'real';
  if (typeof st.drill.edge !== 'boolean') st.drill.edge = true;
  if (!['practice', 'test'].includes(st.drill.mode)) st.drill.mode = 'practice';
  if (typeof st.trouble !== 'boolean') st.trouble = true; // Trouble Spot warnings: default ON
  if (typeof st.vibrate !== 'boolean') st.vibrate = true; // vibrate on a wrong answer: default ON
  if (!['A', 'B', 'all'].includes(st.groupView)) st.groupView = 'all'; // set-group toggle (Sets tab + Drill setup), remembered (new installs start on B: freshLib)
}
/* ---------- drill history store (build 31) ----------
   Ranges and settings stay in localStorage. Drill history lives in IndexedDB, which has far more room (localStorage holds
   ~5.2M characters and history alone would fill it). lib.history stays an ordinary in-memory array; save() works out
   what changed since the last write (answers added, an answer undone, history replaced or trimmed) and writes only that.
   Safety: answers not yet confirmed written to IndexedDB also ride along in localStorage ("histTail") and are merged
   back on the next start; an old-format history in localStorage is only removed after IndexedDB has it all. */
const HDB = 'preflopDrill-history', HST = 'h';
let hdb = null;            // the open database; null = IndexedDB unavailable, history stays in localStorage as before
let persisted = [];        // [{ e, k }]: entries confirmed in IndexedDB, in order (e is the same object as in lib.history)
let lsHasHistory = false;  // localStorage still holds the full history (until IndexedDB confirms it has everything)
let histLocked = false;    // stored history is in IndexedDB but it could not be opened: never overwrite it
let histChain = Promise.resolve();
const HIST_CAP = () => (hdb ? 100000 : 25000);
const histSig = e => [e.t, e.set, e.slot, e.hand, e.action].join('|');
function idbOpen() {
  return new Promise(res => {
    try {
      const r = indexedDB.open(HDB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(HST, { autoIncrement: true });
      r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
    } catch (e) { res(null); }
  });
}
function idbReadAll() {
  return new Promise((res, rej) => {
    const tx = hdb.transaction(HST), st = tx.objectStore(HST), v = st.getAll(), k = st.getAllKeys();
    tx.oncomplete = () => res(v.result.map((e, i) => ({ e, k: k.result[i] }))); tx.onerror = () => rej(tx.error);
  });
}
/* Unconfirmed tail: lib.history entries after the part known to be in IndexedDB. */
function histDiff() {
  const h = lib.history; let off = 0;
  if (persisted.length && (!h.length || persisted[0].e !== h[0])) { off = persisted.findIndex(p => p.e === h[0]); if (off < 0) off = persisted.length; }
  let i = 0; while (off + i < persisted.length && i < h.length && persisted[off + i].e === h[i]) i++;
  return { off, i };
}
function syncHistory() {
  histChain = histChain.then(() => new Promise((res, rej) => {
    const h = lib.history, { off, i } = histDiff();
    const drop = persisted.slice(0, off).concat(persisted.slice(off + i)), keep = persisted.slice(off, off + i);
    if (!drop.length && i === h.length) return res(false);
    const tx = hdb.transaction(HST, 'readwrite'), st = tx.objectStore(HST), added = [];
    if (drop.length && drop.length === persisted.length) st.clear(); else for (const p of drop) st.delete(p.k);
    for (const e of h.slice(i)) { const r = st.add(e); r.onsuccess = () => added.push({ e, k: r.result }); }
    tx.oncomplete = () => { persisted = keep.concat(added); res(true); };
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('write aborted'));
  })).catch(e => { toast('⚠️ Could not save drill history: ' + (e && e.message)); });
  return histChain;
}
function save() {
  const data = P.serialize(lib);
  if (hdb || histLocked) {
    data.historyIn = 'idb';
    if (!lsHasHistory) { data.histTail = lib.history.slice(histDiff().i); delete data.history; }
  }
  try { localStorage.setItem(STORE, JSON.stringify(data)); }
  catch (e) { toast('⚠️ Could not save: ' + e.message); }
  if (hdb) syncHistory();
}
async function load() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const data = JSON.parse(raw);
      let tailMerged = false;
      if (data && data.historyIn === 'idb') {
        if (hdb) {
          const rows = await idbReadAll(); persisted = rows;
          const hist = rows.map(x => x.e), have = new Set(hist.map(histSig));
          for (const e of Array.isArray(data.histTail) ? data.histTail : []) if (!have.has(histSig(e))) { hist.push(e); tailMerged = true; }
          data.history = hist;
        } else { histLocked = true; data.history = Array.isArray(data.histTail) ? data.histTail : []; migrationNote = '⚠️ Drill history could not be opened — restart the app'; }
      } else if (hdb && Array.isArray(data.history)) lsHasHistory = true; // old format: move it across, then drop it here
      const r = P.deserialize(data, uid);
      if (r.errors && r.errors.length) console.warn('Stored data issues:', r.errors);
      if (r.sets && r.sets.length) {
        lib = { sets: r.sets, history: r.history, settings: r.settings }; normalizeSettings(lib);
        const a = migrate(lib), b = migrateEP1(lib); // rename first, then EP1 (uses the new names)
        const g = r.sets.some(x => !x.groupFromFile); // sets that just got their default group: store it once, so it never shifts
        if (lsHasHistory) await moveHistoryToIdb(); // saves when done
        else if (a || b || g || tailMerged) save();
        return;
      }
    }
  } catch (e) { console.error(e); }
  lib = freshLib(); lib.settings.migrations = ['rename-2026-12', 'ep1-2026-12'];
  if (hdb) { persisted = []; await idbClearAll(); } // no saved library: any history left in IndexedDB is stale
}
/* One-time move of an old-format history (inside localStorage) into IndexedDB. localStorage keeps its full copy until
   IndexedDB holds exactly the same answers; only then is it removed there. If anything fails, it simply tries again next start. */
async function moveHistoryToIdb() {
  persisted = []; await idbClearAll();
  await syncHistory();
  let ok = persisted.length === lib.history.length && persisted.every((p, i) => p.e === lib.history[i]);
  if (ok) { const rows = await idbReadAll().catch(() => []); ok = rows.length === lib.history.length; }
  if (ok) lsHasHistory = false;
  save();
}
function idbClearAll() {
  return new Promise(res => { const tx = hdb.transaction(HST, 'readwrite'); tx.objectStore(HST).clear(); tx.oncomplete = () => res(); tx.onerror = () => res(); });
}
/* One-time migration (build 13): rename the user's LPP sets to the app's seat names.
   Matches current names (case/spacing-insensitive), runs once (flag in settings), never touches ids, slots or history. */
const RENAME_2026_12 = {
  'LPP Call vs 10bb Jam': '10bb Call vs JAM', 'LPP Short 15bb': '15bb RFI Short', 'LPP Short vs EP 20bb': '20bb vs EP2 Short',
  'LPP RFI all seats 25 BB': '25bb RFI All Seats', 'LPP BB vs EP 40bb': '40bb BB', 'LPP BTN 40bb': '40bb BTN', 'LPP CO 40bb': '40bb CO',
  'LPP EP 40bb': '40bb EP2', 'LPP HJ 40bb': '40bb HJ', 'LPP MP 40bb': '40bb EP3', 'LPP MP2 vs EP 40bb': '40bb LJ', 'LPP SB 40bb': '40bb SB',
  'LPP Squeeze 40bb': '40bb SQZ', 'LPP BB vs EP 100bb': '100bb BB', 'LPP BB vs CO 100bb': '100bb BB vs CO', 'LPP BTN 100bb': '100bb BTN',
  'LPP CO 100bb': '100bb CO', 'LPP EP 100bb': '100bb EP2', 'LPP HJ 100bb': '100bb HJ', 'LPP MP 100bb': '100bb EP3', 'LPP MP2 100bb': '100bb LJ',
  'LPP SB 100bb': '100bb SB', 'LPP Squeeze 100bb': '100bb SQZ',
};
let migrationNote = '';
function migrate(l) {
  const done = (l.settings.migrations ||= []);
  if (done.includes('rename-2026-12')) return false;
  const norm = x => String(x).trim().replace(/\s+/g, ' ').toLowerCase();
  const map = Object.fromEntries(Object.entries(RENAME_2026_12).map(([a, b]) => [norm(a), b]));
  let n = 0;
  for (const set of l.sets) { const to = map[norm(set.name)]; if (to) { set.name = to; n++; } }
  done.push('rename-2026-12');
  if (n) migrationNote = `Renamed ${n} set${n === 1 ? '' : 's'} — ranges and drill history unchanged`;
  return true;
}
/* One-time migration (build 14): 9-handed. Every range with EP2 as hero gets an EP1 copy as a starting point.
   EP2-only sets -> copies go to a "<stack>bb EP1" set; multi-seat sets -> the EP1 copy is added beside EP2.
   Never overwrites; skips spots that can't exist for EP1 (e.g. vs Raise: nobody acts before EP1). */
function migrateEP1(l) {
  const done = (l.settings.migrations ||= []);
  if (done.includes('ep1-2026-12')) return false;
  let copied = 0, skipped = 0, made = 0;
  for (const set of l.sets.slice()) {
    const keys = Object.keys(set.slots).filter(k => P.parseKey(k).hero === 'EP2'); if (!keys.length) continue;
    const heroes = new Set(Object.keys(set.slots).map(k => P.parseKey(k).hero));
    let target = set;
    if (heroes.size === 1) {
      const name = `${P.setStack(set)}bb EP1`;
      target = l.sets.find(x => x.name === name);
      if (!target) { target = { id: uid(), name, created: Date.now(), stackBb: P.setStack(set), slots: {} }; l.sets.push(target); made++; }
    }
    for (const k of keys) {
      const p = P.parseKey(k), nk = P.slotKey(p.stack, p.scen, 'EP1', p.vil, p.caller);
      if (!P.validKey(nk)) { skipped++; continue; }
      if (target.slots[nk]) continue;
      target.slots[nk] = { ...clone(set.slots[k]), updated: Date.now() }; copied++;
    }
  }
  done.push('ep1-2026-12');
  if (copied) migrationNote = (migrationNote ? migrationNote + '. ' : '') + `Added EP1: ${copied} EP2 range${copied === 1 ? '' : 's'} copied as a starting point${made ? ` (${made} new EP1 set${made === 1 ? '' : 's'})` : ''}`;
  return true;
}
const sortedSets = () => P.sortSets(lib.sets);
/* Sets visible under the group toggle (A | B | All); the other group is not rendered at all. */
const visibleSets = () => sortedSets().filter(s => lib.settings.groupView === 'all' || P.setGroup(s) === lib.settings.groupView);
const groupToggleHTML = () => `<div class="seg group-toggle" data-group-toggle role="group" aria-label="Set group">${[['A', 'Group A'], ['B', 'Group B'], ['all', 'All']].map(([v, l]) => `<button data-gview="${v}" class="${lib.settings.groupView === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
/* Drill setup: drop selected sets the toggle hides; if none remain, select the first visible one. */
function fitDrillSetsToGroup() {
  const d = lib.settings.drill, vis = visibleSets().map(s => s.id);
  d.sets = d.sets.filter(id => vis.includes(id));
  if (!d.sets.length && vis.length) { d.sets = [vis[0]]; Object.assign(d, { stack: [], scen: [], hero: [], vil: 'any' }); fitSetup(d, true); }
} // by stack (10, 15, 20, 25, 40, 100), then name
const activeSet = () => lib.sets.find(s => s.id === lib.settings.activeSetId) || lib.sets[0];
const setById = id => lib.sets.find(s => s.id === id);
const setName = id => (setById(id) || { name: '(deleted set)' }).name;
function applyTheme() { document.documentElement.dataset.theme = lib.settings.theme; }

// ---------- UI primitives ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2800);
}
function openModal(html, bind) { $('#sheet').innerHTML = html; $('#modal').hidden = false; $('#sheet').scrollTop = 0; if (bind) bind($('#sheet')); }
function closeModal() { $('#modal').hidden = true; $('#sheet').innerHTML = ''; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });

/* In-app dialog. Replaces window.prompt/confirm, which some browsers suppress silently.
   ask({title, message, input}) -> Promise: entered text | null (input mode), true | false (confirm mode). */
const dlgEl = document.createElement('div');
dlgEl.id = 'dlg'; dlgEl.className = 'modal dlg'; dlgEl.hidden = true;
dlgEl.innerHTML = '<div class="sheet" id="dlgSheet" role="dialog" aria-modal="true" aria-labelledby="dlgTitle"></div>';
document.body.appendChild(dlgEl);
function ask({ title, message = '', input = null, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    const sh = $('#dlgSheet');
    sh.innerHTML = `<h2 id="dlgTitle">${esc(title)}</h2>${message ? `<p class="muted">${esc(message)}</p>` : ''}
      ${input !== null ? `<input type="text" id="dlgInput" value="${esc(input)}" autocomplete="off" style="width:100%;font-size:16px">` : ''}
      <div id="dlgErr" class="err"></div>
      <div class="row" style="margin-top:12px"><button class="btn ${danger ? 'danger' : 'primary'}" id="dlgOk">${esc(ok)}</button><button class="btn" id="dlgCancel">${esc(cancel)}</button></div>`;
    dlgEl.hidden = false;
    const inp = $('#dlgInput');
    const done = v => { dlgEl.hidden = true; sh.innerHTML = ''; resolve(v); };
    $('#dlgOk').onclick = () => {
      if (!inp) return done(true);
      const v = inp.value.trim();
      if (!v) { $('#dlgErr').textContent = 'Please enter a name.'; return; }
      done(v);
    };
    $('#dlgCancel').onclick = () => done(inp ? null : false);
    if (inp) { inp.focus(); inp.select(); inp.onkeydown = e => { if (e.key === 'Enter') $('#dlgOk').click(); else if (e.key === 'Escape') $('#dlgCancel').click(); }; }
  });
}

/* Cell fill: explicit bars anchored at the cell's left edge, left→right raise, call, jam; width = stored weight.
   view = 'all' | action index. Returns '' for a 100% fold. */
function fillHTML(u, view) {
  const acts = view === 'all' ? P.FILL_ORDER : [view];
  let pos = 0, out = '';
  for (const a of acts) {
    if (!u[a]) continue;
    const p = u[a] * 5; // units of 0.05 -> percent
    out += `<i class="fill" data-a="${ACTS[a]}" style="left:${pos}%;width:${p}%;background:${HEX[a]}"></i>`;
    pos += p;
  }
  return out;
}
const CMP_COLOR = '#ff1f8f'; // compare overlay: the other range, in a colour used nowhere else
function gridHTML(slot, o = {}) {
  const view = o.view === undefined ? 'all' : o.view;
  const cells = HANDS.map(h => {
    if (!slot) return `<div class="cell" data-h="${h.name}"><span class="lbl">${h.name}</span></div>`;
    const u = mix(slot, h.name); let fills = fillHTML(u, view);
    if (o.compare) { // top half: this range (normal colours) · bottom half: the other range — pink = played, white = fold
      const v = mix(o.compare, h.name), w = (view === 'all' ? played(v) : v[view]) * 5;
      fills = `<div class="cmp-top">${fills}</div><div class="cmp-bot" data-cmp="${w}"><i style="width:${w}%"></i></div>`;
    }
    const cls = ['cell'];
    if (fills) cls.push('p');
    if (h.name === o.highlight) cls.push('hl');
    if (h.name === o.selected) cls.push('sel');
    if (o.anom && o.anom[h.name]) cls.push('anom');
    if (o.verified && o.verified.includes(h.name) && played(u)) cls.push('vok');
    if (o.notInOpen && o.notInOpen.includes(h.name)) cls.push('nf');
    // the dealt hand gets a frame drawn ABOVE its fill and around the outside, so its own colours stay visible
    const ring = h.name === o.highlight ? '<i class="hlring" aria-hidden="true"></i>' : '';
    return `<div class="${cls.join(' ')}" data-h="${h.name}">${fills}<span class="lbl">${h.name}</span>${ring}</div>`;
  }).join('');
  const overlay = slot ? '' : `<div class="empty-overlay"><b>Not set</b><small>This slot is EMPTY</small></div>`;
  return `<div class="grid${slot ? '' : ' empty'}${o.paint ? ' paint' : ''}${o.highlight ? ' has-hl' : ''}${o.compare ? ' cmp' : ''}">${cells}${overlay}</div>`;
}
function legendHTML(scen) {
  const lab = LABELS[scen] || ACT_NAME;
  return `<div class="legend">${[3, 2, 1].map(a => `<span><i style="background:${HEX[a]}"></i>${lab[a]}</span>`).join('')}<span><i style="background:var(--empty);border:1px solid var(--line)"></i>Fold</span></div>`;
}
function totalsHTML(slot, scen) {
  const t = P.totals(slot); const lab = LABELS[scen];
  // same left-to-right order as the drill buttons (Jam · Raise/3-Bet · Call/Limp · Fold), so each box sits under its button
  return `<div class="totals">${[3, 2, 1, 0].map(a => `<div><b style="color:${TXT(a)}" data-total="${ACTS[a]}">${pct2(t[a])}</b>${lab[a]}</div>`).join('')}</div>`;
}
const pctU = units => units * 5 + '%'; // 0.05-step units -> percent (exact: 17 -> 85%)
/* Stacked bar for one hand: only the actions it uses, raise | call | jam | fold, widths = weights, labelled in %.
   chosen (optional) outlines the segment the player picked. */
function freqBarHTML(u, scen, chosen) {
  const lab = LABELS[scen];
  return `<div class="freqbar" data-handbar>${[2, 1, 3, 0].filter(a => u[a]).map(a =>
    `<div class="${a === chosen ? 'pick' : ''}" data-seg="${ACTS[a]}" style="width:${u[a] * 5}%;background:${HEX[a]};color:${INK[a]}">${u[a] >= 5 ? lab[a] + ' ' + pctU(u[a]) : u[a] >= 2 ? pctU(u[a]) : ''}</div>`).join('')}</div>`;
}
function chipsHTML(items, isOn, attr, o = {}) {
  return `<div class="chips">${items.map(it => {
    const v = typeof it === 'object' ? it.v : it; const l = typeof it === 'object' ? it.l : it;
    const dis = o.disabled && o.disabled(v); const has = o.has && o.has(v); const na = o.na && o.na(v);
    return `<button class="chip${o.multi ? ' multi' : ''}${isOn(v) ? ' on' : ''}${has ? ' has' : ''}${na ? ' na' : ''}" data-${attr}="${esc(v)}"${dis ? ' disabled' : ''}${na ? ' aria-disabled="true"' : ''}>${esc(l)}</button>`;
  }).join('')}</div>`;
}
const setSelectHTML = (id, selected) => `<select id="${id}">${sortedSets().map(s => `<option value="${s.id}"${s.id === selected ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;

// ---------- tabs ----------
let tab = 'drill';
function showTab(t) {
  tab = t;
  document.querySelectorAll('nav#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  for (const v of ['drill', 'edit', 'sets', 'stats', 'more']) $('#v-' + v).hidden = v !== t;
  render(); window.scrollTo(0, 0);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
$('#setBadge').addEventListener('click', () => showTab('sets'));
function render() {
  document.body.classList.remove('has-resbar');
  $('#setBadge').textContent = '🗂 ' + activeSet().name;
  ({ drill: renderDrill, edit: renderEditor, sets: renderSets, stats: renderStats, more: renderMore })[tab]();
}

// =====================================================================
// RANGE EDITOR
// =====================================================================
const ed = { stack: 100, scen: 'open', hero: 'EP2', vil: '-', caller: '-', view: 'all', mode: 'select', sel: null, paintAct: 2, paintW: UNITS, anom: false, err: '', compare: null };
const cmpSlot = () => { const c = ed.compare, s = c && setById(c.setId); return (s && s.slots[c.key]) || null; };
const undoStack = [];

function fixEd() {
  const heroes = P.heroesFor(ed.scen);
  if (!heroes.includes(ed.hero)) ed.hero = heroes[0];
  const vils = P.villainsFor(ed.scen, ed.hero);
  if (!vils.includes(ed.vil)) ed.vil = vils[vils.length - 1];
  const cs = P.callersFor(ed.scen, ed.vil, ed.hero);
  if (!cs.includes(ed.caller)) ed.caller = cs[cs.length - 1];
}
const edKey = () => P.slotKey(ed.stack, ed.scen, ed.hero, ed.vil, ed.caller);
const edSlot = () => activeSet().slots[edKey()] || null;
function gotoSlot(setId, key) {
  const p = P.parseKey(key); lib.settings.activeSetId = setId;
  Object.assign(ed, { stack: p.stack, scen: p.scen, hero: p.hero, vil: p.vil, caller: p.caller, sel: null });
  save(); showTab('edit');
}

function pushUndo(setId, key) {
  const s = setById(setId).slots[key];
  undoStack.push({ setId, key, prev: s ? clone(s) : null });
  if (undoStack.length > 80) undoStack.shift();
}
function undo() {
  const x = undoStack.pop(); if (!x) return;
  const set = setById(x.setId); if (!set) return render();
  if (x.prev) set.slots[x.key] = x.prev; else delete set.slots[x.key];
  gotoSlot(x.setId, x.key); toast('Undone');
}

/* Hands in a vs-3bet slot that are not in hero's open range at that stack (same set). null = open range not set. */
function notInOpen(set, key, slot) {
  const p = P.parseKey(key);
  if (p.scen !== 'vs_3bet' || !slot) return [];
  const open = set.slots[P.slotKey(p.stack, 'open', p.hero, '-', '-')];
  if (!open) return null;
  return HANDS.filter(h => played(mix(slot, h.name)) && !played(mix(open, h.name))).map(h => h.name);
}
function liveAnomalies(slot) {
  const an = P.anomalies(slot); const ver = (slot && slot.verified) || [];
  for (const h of ver) delete an[h];
  return an;
}

function renderEditor() {
  fixEd();
  const set = activeSet(); const key = edKey(); const slot = edSlot(); const lab = LABELS[ed.scen];
  const anyFor = pred => Object.keys(set.slots).some(k => pred(P.parseKey(k)));
  const nio = notInOpen(set, key, slot);
  const an = slot && ed.anom ? liveAnomalies(slot) : null;
  let h = `<div class="card">
    <div class="chiplabel">Stack</div>${chipsHTML(STACKS.map(s => ({ v: s, l: s + 'bb' })), v => +v === ed.stack, 'stack', { has: v => anyFor(p => p.stack === +v) })}
    <div class="chiplabel">Scenario</div>${chipsHTML(SCEN.map(s => ({ v: s.id, l: s.name })), v => v === ed.scen, 'scen', { has: v => anyFor(p => p.stack === ed.stack && p.scen === v) })}
    <div class="chiplabel">Hero</div>${chipsHTML(POS, v => v === ed.hero, 'hero', { disabled: v => !P.villainsFor(ed.scen, v).length, has: v => anyFor(p => p.stack === ed.stack && p.scen === ed.scen && p.hero === v) })}
    ${ed.scen === 'open' ? '' : `<div class="chiplabel">Villain — ${ed.scen === 'vs_3bet' || ed.scen === 'vs_5bet' ? '3-bettor' : ed.scen === 'vs_4bet' ? 'opener / 4-bettor' : 'raiser'}</div>
      ${chipsHTML(POS, v => v === ed.vil, 'vil', { disabled: v => !P.villainsFor(ed.scen, ed.hero).includes(v), has: v => anyFor(p => p.stack === ed.stack && p.scen === ed.scen && p.hero === ed.hero && p.vil === v) })}`}
    ${ed.scen === 'squeeze' ? `<div class="chiplabel">Caller</div>${chipsHTML(POS, v => v === ed.caller, 'caller', { disabled: v => !P.callersFor('squeeze', ed.vil, ed.hero).includes(v), has: v => !!set.slots[P.slotKey(ed.stack, ed.scen, ed.hero, ed.vil, v)] })}` : ''}
  </div><div class="card">
    <div class="statusbar"><b>${esc(P.prettyKey(key))}</b>${slot ? '<span class="pill set">SET</span>' : '<span class="pill empty">NOT SET</span>'}</div>
    ${slot ? `<div class="row" style="justify-content:flex-end;margin:6px 0 2px">
      <button class="btn small primary" data-do="drillrange"${HANDS.some(h => played(mix(slot, h.name))) ? '' : ' disabled'}>Drill this range</button>
      <button class="btn small" data-do="drillmisses"${Object.keys(missesIn(set.id, key)).length ? '' : ' disabled'}>Drill my misses</button></div>` : ''}`;
  const cs = slot && cmpSlot();
  if (slot && cs) {
    const ta = P.totals(slot), tb = P.totals(cs);
    let diff = 0, less = 0, more = 0;
    for (const x of HANDS) { const a = mix(slot, x.name), b = mix(cs, x.name); if (a.join() !== b.join()) { diff++; const d = played(b) - played(a); if (d < 0) less++; else if (d > 0) more++; } }
    const other = `${setName(ed.compare.setId)} · ${P.prettyKey(ed.compare.key)}`;
    h += `<div class="card cmp-card" data-compare-card><div class="row between"><b>Compare with: ${esc(other)}</b><span class="row"><button class="btn small" data-do="compare">Change</button><button class="btn small" data-do="compareoff">Close</button></span></div>
      <div style="font-size:14px;margin-top:4px">This range plays <b>${(100 - ta[0]).toFixed(2)}%</b> · the other plays <b>${(100 - tb[0]).toFixed(2)}%</b> · <b data-cmp-diff>${diff}</b> hand${diff === 1 ? '' : 's'} differ (${less} less, ${more} more in the other)</div>
      <div class="muted" style="font-size:13px;margin-top:4px">Top half of each square = this range (normal colours) · bottom half = the other: <i class="cmp-key"></i> played, white = fold</div></div>`;
  }
  if (slot) {
    h += totalsHTML(slot, ed.scen);
    h += `<div class="row between" style="margin:6px 0">
      <div class="seg">${[['all', 'All'], [2, lab[2]], [1, lab[1]], [3, lab[3]]].map(([v, l]) => `<button data-view="${v}" class="${String(ed.view) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg"><button data-mode="select" class="${ed.mode === 'select' ? 'on' : ''}">Select</button><button data-mode="paint" class="${ed.mode === 'paint' ? 'on' : ''}">Paint</button></div>
    </div>
    <label class="row muted" style="margin-bottom:6px"><input type="checkbox" id="anomT"${ed.anom ? ' checked' : ''}> Highlight anomalies${an ? ` — <b>${Object.keys(an).length}</b> flagged` : ''}</label>`;
    if (ed.mode === 'paint') {
      h += `<div class="card" style="background:var(--panel2);margin:6px 0">
        <div class="row">${[2, 1, 3].map(a => `<button class="btn small${ed.paintAct === a ? ' on' : ''}" data-pact="${a}" style="border-left:6px solid ${HEX[a]}">${lab[a]}</button>`).join('')}
          <button class="btn small${ed.paintAct === 0 ? ' on' : ''}" data-pact="0">Fold (clear)</button></div>
        ${ed.paintAct ? weightEditorRow('pw', ed.paintAct, ed.paintW, lab[ed.paintAct]) : ''}
        <div class="muted">Drag across cells. Sets ${ed.paintAct ? lab[ed.paintAct] + ' to the weight above; other actions stay unless they no longer fit' : 'cells to 100% fold'}.</div>
      </div>`;
    }
  } else {
    // the same range may exist in another set: say where, with a one-tap way to open it there
    const elsewhere = sortedSets().filter(x => x.id !== set.id && x.slots[key]);
    if (elsewhere.length) h += `<div class="elsewhere" data-elsewhere><b>Not in “${esc(set.name)}”, but this range is in:</b>
      ${elsewhere.map(x => `<button class="btn small primary" data-goset="${x.id}">Open in ${esc(x.name)}</button>`).join('')}</div>`;
    h += `<p class="muted">Nothing is stored here${elsewhere.length ? ` in “${esc(set.name)}”` : ''}. This slot stays EMPTY and cannot be drilled until you create it.</p>`;
  }
  if (nio === null) h += `<div class="warn">⚑ Hero's ${ed.hero} open range at ${ed.stack}bb is not set, so this vs-3bet range can't be checked against it.</div>`;
  else if (nio && nio.length) h += `<div class="warn">⚑ ${nio.length} hand${nio.length > 1 ? 's' : ''} not in your ${ed.hero} open range (kept, flagged ◥): ${nio.join(', ')}</div>`;
  h += `<div id="edGrid" style="margin-top:6px">${gridHTML(slot, { view: ed.view === 'all' ? 'all' : +ed.view, paint: slot && ed.mode === 'paint', selected: ed.mode === 'select' ? ed.sel : null, anom: an, verified: slot && ed.anom ? slot.verified : null, notInOpen: nio || [], compare: cs })}</div>${legendHTML(ed.scen)}`;
  if (slot && ed.mode === 'select') h += selectedPanel(slot, nio, lab);
  h += `<div class="row" style="margin-top:10px">${slot ? `
      <button class="btn small" data-do="import">Import text</button>
      <button class="btn small" data-do="text">Export text</button>
      <button class="btn small" data-do="copyto">Copy to…</button>
      <button class="btn small" data-do="copyfrom">Copy from…</button>
      <button class="btn small" data-do="compare">Compare with…</button>
      <button class="btn small" data-do="undo"${undoStack.length ? '' : ' disabled'}>↶ Undo</button>
      <button class="btn small danger" data-do="delete">Delete</button>`
    : `<button class="btn primary" data-do="create">Create (all fold)</button>
      <button class="btn" data-do="import">Import text</button>
      <button class="btn" data-do="copyfrom">Copy from…</button>
      ${undoStack.length ? '<button class="btn small" data-do="undo">↶ Undo</button>' : ''}`}</div>`;
  if (slot && ed.scen !== 'open') {
    const sc = P.buildScript(key, slot);
    h += `<label class="field" style="margin-top:10px"><span>Villain's bet in the drill (auto now shows: ${sc.facingAllIn ? 'ALL-IN' : 'a raise'})</span>
      <select id="facing"><option value="auto">Auto (all-in when the bet is ≥45% of the stack, or ≤15bb call/fold ranges)</option>
      <option value="raise"${slot.facing === 'raise' ? ' selected' : ''}>Always a raise</option><option value="jam"${slot.facing === 'jam' ? ' selected' : ''}>Always all-in</option></select></label>`;
  }
  h += '</div>';
  $('#v-edit').innerHTML = h;
  if (slot) bindEditorGrid();
  bindWeightRows($('#v-edit'));
  const at = $('#anomT'); if (at) at.onchange = () => { ed.anom = at.checked; renderEditor(); };
  const fc = $('#facing'); if (fc) fc.onchange = () => { pushUndo(set.id, key); slot.facing = fc.value; save(); renderEditor(); };
}

function weightEditorRow(id, a, units, label) {
  return `<div class="wedit" data-wrow="${id}" data-a="${a}"><span class="lab" style="color:${TXT(a)}">${esc(label)}</span>
    <input type="range" min="0" max="1" step="0.05" value="${fmtW(units)}" aria-label="${esc(label)} weight">
    <input type="number" min="0" max="1" step="0.05" value="${fmtW(units)}" inputmode="decimal" aria-label="${esc(label)} weight value"></div>`;
}
function selectedPanel(slot, nio, lab) {
  if (!ed.sel) return `<p class="muted" style="margin-top:8px">Tap a cell to edit its weights.</p>`;
  const h = ed.sel; const u = mix(slot, h); const an = P.anomalies(slot)[h]; const ver = (slot.verified || []).includes(h);
  return `<div class="card" style="background:var(--panel2);margin-top:8px" id="selPanel">
    <div class="row between"><b style="font-size:17px">${h}</b><span class="muted">${HAND[h].combos} combos · Fold ${fmtW(u[0])}</span></div>
    ${[2, 1, 3].map(a => weightEditorRow('cell', a, u[a], lab[a])).join('')}
    <div class="muted">Steps of 0.05. Fold = 1 − the others.</div>
    ${cmpSlot() ? `<div class="cmp-line" data-cmp-line><i class="cmp-key"></i> Other range: <b>${[2, 1, 3, 0].filter(a => mix(cmpSlot(), h)[a]).map(a => `${lab[a]} ${mix(cmpSlot(), h)[a] * 5}%`).join(' · ')}</b></div>` : ''}
    ${ed.err ? `<div class="err">${esc(ed.err)}</div>` : ''}
    ${nio && nio.includes(h) ? `<div class="warn">⚑ Not in your ${ed.hero} open range at ${ed.stack}bb.</div>` : ''}
    ${an || ver ? `<div class="row" style="margin-top:6px">${an ? `<span class="warn grow">⚠ Plays ${fmtW(played(u))}, more than stronger ${an.name} (${fmtW(an.q)})</span>` : '<span class="muted grow">Marked verified genuine</span>'}
      <button class="btn small" data-verify="${h}">${ver ? 'Unmark verified' : 'Verified genuine'}</button></div>` : ''}
  </div>`;
}

function bindWeightRows(root) {
  root.querySelectorAll('[data-wrow]').forEach(row => {
    const a = +row.dataset.a; const range = row.querySelector('input[type=range]'); const num = row.querySelector('input[type=number]');
    const commit = (str, fromSlider) => {
      let units;
      try { units = P.parseWeight(str); } catch (e) { ed.err = `${ACT_NAME[a]}: ${e.message}`; return renderErr(); }
      if (row.dataset.wrow === 'pw') { ed.paintW = units; range.value = num.value = fmtW(units); ed.err = ''; return; }
      const slot = edSlot(); const cur = mix(slot, ed.sel).slice();
      const others = [1, 2, 3].filter(x => x !== a).reduce((s, x) => s + cur[x], 0);
      if (others + units > UNITS) {
        if (fromSlider) units = UNITS - others; // the slider simply can't go past the space left
        else { ed.err = `${ed.sel}: ${ACT_NAME[a]} ${fmtW(units)} + other actions ${fmtW(others)} would exceed 1`; return renderErr(); }
      }
      if (cur[a] === units) { range.value = num.value = fmtW(units); return; }
      pushUndo(lib.settings.activeSetId, edKey());
      cur[a] = units; cur[0] = UNITS - (cur[1] + cur[2] + cur[3]);
      if (isFold(cur)) delete slot.u[ed.sel]; else slot.u[ed.sel] = cur;
      slot.updated = Date.now(); ed.err = ''; save(); renderEditor();
    };
    const renderErr = () => { renderEditor(); };
    range.addEventListener('input', () => { num.value = (+range.value).toFixed(2); });
    range.addEventListener('change', () => commit((+range.value).toFixed(2), true));
    num.addEventListener('change', () => commit(num.value, false));
  });
}

function paintUnits(u, a, units) {
  if (a === 0) return P.FOLD();
  const cur = u.slice(); cur[a] = units;
  const others = [1, 2, 3].filter(x => x !== a); const room = UNITS - units;
  const sumO = others.reduce((s, x) => s + cur[x], 0);
  if (sumO > room) { // shrink other actions proportionally, in whole 0.05 steps
    const raw = others.map(x => (cur[x] * room) / sumO); const fl = raw.map(Math.floor);
    let rem = room - fl.reduce((s, x) => s + x, 0);
    raw.map((x, i) => [x - fl[i], i]).sort((p, q) => q[0] - p[0]).forEach(([, i]) => { if (rem > 0) { fl[i]++; rem--; } });
    others.forEach((x, i) => (cur[x] = fl[i]));
  }
  cur[0] = UNITS - (cur[1] + cur[2] + cur[3]);
  return cur;
}

function bindEditorGrid() {
  const grid = $('#edGrid .grid');
  if (ed.mode === 'select') {
    grid.addEventListener('click', e => { const c = e.target.closest('.cell'); if (!c) return; ed.sel = c.dataset.h; ed.err = ''; renderEditor(); const sp = $('#selPanel'); if (sp) sp.scrollIntoView({ block: 'nearest' }); });
    return;
  }
  let painting = false, touched = null;
  const apply = el => {
    const cell = el && el.closest && el.closest('.cell'); if (!cell || !grid.contains(cell)) return;
    const h = cell.dataset.h; if (touched.has(h)) return; touched.add(h);
    const slot = edSlot(); const nu = paintUnits(mix(slot, h), ed.paintAct, ed.paintW);
    if (isFold(nu)) delete slot.u[h]; else slot.u[h] = nu;
    const fills = fillHTML(nu, ed.view === 'all' ? 'all' : +ed.view);
    cell.classList.toggle('p', !!fills); cell.innerHTML = `${fills}<span class="lbl">${h}</span>`;
  };
  grid.addEventListener('pointerdown', e => {
    const cell = e.target.closest('.cell'); if (!cell) return;
    e.preventDefault(); pushUndo(lib.settings.activeSetId, edKey());
    painting = true; touched = new Set(); grid.setPointerCapture(e.pointerId); apply(cell);
  });
  grid.addEventListener('pointermove', e => { if (painting) apply(document.elementFromPoint(e.clientX, e.clientY)); });
  const end = () => { if (!painting) return; painting = false; edSlot().updated = Date.now(); save(); renderEditor(); };
  grid.addEventListener('pointerup', end); grid.addEventListener('pointercancel', end);
}

$('#v-edit').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const d = b.dataset; const set = activeSet(); const key = edKey();
  if (d.stack) ed.stack = +d.stack;
  else if (d.scen) ed.scen = d.scen;
  else if (d.hero) ed.hero = d.hero;
  else if (d.vil) ed.vil = d.vil;
  else if (d.caller) ed.caller = d.caller;
  else if (d.view) ed.view = d.view;
  else if (d.mode) ed.mode = d.mode;
  else if (d.pact) ed.paintAct = +d.pact;
  else if (d.goset) { return gotoSlot(d.goset, key); }
  else if (d.verify) {
    const slot = edSlot(); pushUndo(set.id, key); slot.verified ||= [];
    const i = slot.verified.indexOf(d.verify); i < 0 ? slot.verified.push(d.verify) : slot.verified.splice(i, 1); save();
  } else if (d.do) {
    switch (d.do) {
      case 'create': pushUndo(set.id, key); set.slots[key] = { u: {}, facing: 'auto', verified: [], updated: Date.now() }; save(); break;
      case 'delete':
        return ask({ title: 'Delete this range?', message: `${P.prettyKey(key)} will become EMPTY (Not set). Undo can bring it back.`, ok: 'Delete', danger: true })
          .then(ok => { if (!ok) return; pushUndo(set.id, key); delete set.slots[key]; save(); renderEditor(); });
      case 'undo': return undo();
      case 'drillrange': return startSpotDrill(set.id, key, 'spot');
      case 'compare': return compareDialog();
      case 'compareoff': ed.compare = null; break;
      case 'drillmisses': return startSpotDrill(set.id, key, 'misses');
      case 'import': return importDialog();
      case 'copyto': return copyToDialog();
      case 'copyfrom': return copyFromDialog();
      case 'text': return textDialog(P.prettyKey(key), P.slotToText(edSlot()));
    }
  } else return;
  if (d.stack || d.scen || d.hero || d.vil || d.caller) { ed.sel = null; ed.err = ''; ed.compare = null; }
  renderEditor();
});

function textDialog(title, txt) {
  openModal(`<h2>Text export</h2><div class="muted">${esc(title)}</div><textarea readonly id="t" style="min-height:200px">${esc(txt)}</textarea>
    <div class="row"><button class="btn primary" id="cp">Copy</button><button class="btn" data-close>Close</button></div>`, root => {
    $('#cp', root).onclick = () => navigator.clipboard.writeText(txt).then(() => toast('Copied'), () => { $('#t', root).select(); toast('Select and copy manually'); });
  });
}

function importDialog() {
  const set = activeSet(); const key = edKey(); const lab = LABELS[ed.scen];
  openModal(`<h2>Import from text</h2><div class="muted">${esc(P.prettyKey(key))}</div>
    <label class="field"><span>Action list to replace</span><select id="act">${[2, 1, 3].map(a => `<option value="${a}">${lab[a]}</option>`).join('')}</select></label>
    <textarea id="txt" placeholder="AA, AKs, A3s:0.85, KQo:0.4"></textarea>
    <div class="muted">Format <code>hand</code> or <code>hand:weight</code> (0–1, 0.05 steps; bare hand = 1.0). Shorthand <code>22+</code> <code>A2s+</code> <code>KTo+</code> <code>77-55</code> also works. Lines starting <code>Raise:</code> <code>Call:</code> <code>Jam:</code> replace that action's list. The chosen action's whole list is replaced; other actions are kept.</div>
    <div id="pv"></div>
    <div class="row" style="margin-top:10px"><button class="btn" id="prev">Preview</button><button class="btn primary" id="ok" disabled>Confirm import</button><button class="btn" data-close>Cancel</button></div>`, root => {
    let ready = null;
    const preview = () => {
      ready = null; $('#ok', root).disabled = true;
      const res = P.parseImportText($('#txt', root).value, +$('#act', root).value);
      const pv = $('#pv', root);
      if (!Object.keys(res.lists).length && !res.errors.length) { pv.innerHTML = '<p class="err">Nothing to import.</p>'; return; }
      if (res.errors.length) { pv.innerHTML = `<p class="err"><b>Rejected — fix these and preview again:</b><br>${res.errors.map(esc).join('<br>')}</p>`; return; }
      const cur = set.slots[key] || null;
      const ap = P.applyActionLists(cur, res.lists);
      if (ap.errors.length) { pv.innerHTML = `<p class="err"><b>Rejected — weights for these hands would exceed 1:</b><br>${ap.errors.map(esc).join('<br>')}</p>`; return; }
      const next = { u: ap.u, facing: cur ? cur.facing : 'auto', verified: cur ? cur.verified : [] };
      const before = P.totals(cur), after = P.totals(next);
      const nio = notInOpen(set, key, next);
      pv.innerHTML = `<h3>Preview</h3>
        <div class="muted">${Object.entries(res.lists).map(([a, l]) => `${lab[a]}: ${Object.keys(l).length} hands`).join(' · ')}</div>
        <table style="width:100%;font-size:13px;margin:6px 0"><tr class="muted"><td></td><td>Before</td><td>After</td></tr>
        ${[2, 1, 3, 0].map(a => `<tr><td style="color:${TXT(a)};font-weight:700">${lab[a]}</td><td>${cur ? pct2(before[a]) : '—'}</td><td><b data-after="${ACTS[a]}">${pct2(after[a])}</b></td></tr>`).join('')}</table>
        ${nio === null ? `<div class="warn">⚑ ${ed.hero} open range not set — can't check these hands against it.</div>` : nio.length ? `<div class="warn">⚑ Kept but flagged — not in your ${ed.hero} open range: ${nio.join(', ')}</div>` : ''}
        ${gridHTML(next, { notInOpen: nio || [] })}`;
      ready = next; $('#ok', root).disabled = false;
    };
    $('#txt', root).oninput = () => { ready = null; $('#ok', root).disabled = true; };
    $('#act', root).onchange = () => { ready = null; $('#ok', root).disabled = true; };
    $('#prev', root).onclick = preview;
    $('#ok', root).onclick = () => {
      if (!ready) return;
      pushUndo(set.id, key); ready.updated = Date.now(); set.slots[key] = ready; save(); closeModal(); renderEditor(); toast('Imported');
    };
  });
}

function slotPickerHTML(p, x) {
  return `<div class="row"><label class="field grow"><span>Stack</span><select id="${x}st">${STACKS.map(s => `<option value="${s}"${s === p.stack ? ' selected' : ''}>${s}bb</option>`).join('')}</select></label>
  <label class="field grow"><span>Scenario</span><select id="${x}sc">${SCEN.map(s => `<option value="${s.id}"${s.id === p.scen ? ' selected' : ''}>${s.name}</option>`).join('')}</select></label></div>
  <div class="row"><label class="field grow"><span>Hero</span><select id="${x}h"></select></label>
  <label class="field grow"><span>Villain</span><select id="${x}v"></select></label>
  <label class="field grow"><span>Caller</span><select id="${x}c"></select></label></div>`;
}
function bindSlotPicker(root, p, x, onChange) {
  const sc = $(`#${x}sc`, root), h = $(`#${x}h`, root), v = $(`#${x}v`, root), c = $(`#${x}c`, root), st = $(`#${x}st`, root);
  const opt = (list, cur, pref) => { const ch = list.includes(cur) ? cur : list.includes(pref) ? pref : list[0]; return list.map(z => `<option value="${z}"${z === ch ? ' selected' : ''}>${z === '-' ? '—' : z}</option>`).join(''); };
  const fill = () => {
    h.innerHTML = opt(P.heroesFor(sc.value), h.value, p.hero);
    v.innerHTML = opt(P.villainsFor(sc.value, h.value), v.value, p.vil);
    c.innerHTML = opt(P.callersFor(sc.value, v.value, h.value), c.value, p.caller);
    v.disabled = sc.value === 'open'; c.disabled = sc.value !== 'squeeze';
    onChange && onChange();
  };
  [sc, h, v, c, st].forEach(el => (el.onchange = fill)); fill();
  return () => P.slotKey(+st.value, sc.value, h.value, v.value, c.value);
}

function copyToDialog() {
  const src = activeSet(); const sk = edKey();
  openModal(`<h2>Copy this range to…</h2><div class="muted">From: ${esc(src.name)} · ${esc(P.prettyKey(sk))}</div>
    <label class="field"><span>Target set</span>${setSelectHTML('tset', src.id)}</label>
    ${slotPickerHTML(P.parseKey(sk), 't')}<div id="msg" class="muted"></div>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok">Copy</button><button class="btn" data-close>Cancel</button></div>`, root => {
    let getKey;
    const upd = () => { if (!getKey) return; const ts = setById($('#tset', root).value); const tk = getKey(); $('#msg', root).textContent = ts.slots[tk] ? `⚠ ${P.prettyKey(tk)} already has a range in "${ts.name}" — you'll be asked before it's overwritten.` : `Target is empty.`; };
    getKey = bindSlotPicker(root, P.parseKey(sk), 't', upd); $('#tset', root).onchange = upd; upd();
    $('#ok', root).onclick = async () => {
      const ts = setById($('#tset', root).value); const tk = getKey();
      if (ts.id === src.id && tk === sk) { toast('That is the same slot'); return; }
      if (ts.slots[tk] && !(await ask({ title: 'Overwrite?', message: `${P.prettyKey(tk)} already has a range in "${ts.name}".`, ok: 'Overwrite', danger: true }))) return;
      pushUndo(ts.id, tk); ts.slots[tk] = { ...clone(src.slots[sk]), updated: Date.now() };
      save(); closeModal(); render(); toast(`Copied to ${ts.name}: ${P.prettyKey(tk)}`);
    };
  });
}
function compareDialog() {
  const key = edKey(), here = lib.settings.activeSetId;
  openModal(`<h2>Compare with another range</h2><div class="muted">Shown over: ${esc(P.prettyKey(key))}</div>
    <label class="field"><span>Set</span>${setSelectHTML('cset', ed.compare ? ed.compare.setId : here)}</label>
    <label class="field"><span>Range</span><select id="ckey"></select></label>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok">Compare</button><button class="btn" data-close>Cancel</button></div>`, root => {
    const fill = () => {
      const s = setById($('#cset', root).value);
      const keys = Object.keys(s.slots).filter(k => !(s.id === here && k === key)).sort(P.sortKeys);
      $('#ckey', root).innerHTML = keys.length ? keys.map(k => `<option value="${esc(k)}"${ed.compare && ed.compare.key === k ? ' selected' : ''}>${esc(P.prettyKey(k))}</option>`).join('') : '<option value="">(no other ranges in this set)</option>';
    };
    $('#cset', root).onchange = fill; fill();
    $('#ok', root).onclick = () => { const k = $('#ckey', root).value; if (!k) return; ed.compare = { setId: $('#cset', root).value, key: k }; closeModal(); renderEditor(); };
  });
}
function copyFromDialog() {
  const key = edKey();
  openModal(`<h2>Copy a range into this slot</h2><div class="muted">Into: ${esc(P.prettyKey(key))}</div>
    <label class="field"><span>Source set</span>${setSelectHTML('sset', lib.settings.activeSetId)}</label>
    <label class="field"><span>Source slot (only slots that are set)</span><select id="skey"></select></label><div id="pv"></div>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok">Copy here</button><button class="btn" data-close>Cancel</button></div>`, root => {
    const pv = () => { const s = setById($('#sset', root).value); const k = $('#skey', root).value; $('#pv', root).innerHTML = k ? totalsHTML(s.slots[k], P.parseKey(k).scen) + gridHTML(s.slots[k]) : ''; };
    const fill = () => {
      const s = setById($('#sset', root).value);
      const keys = Object.keys(s.slots).filter(k => !(s.id === lib.settings.activeSetId && k === key)).sort(P.sortKeys);
      $('#skey', root).innerHTML = keys.length ? keys.map(k => `<option value="${esc(k)}">${esc(P.prettyKey(k))}</option>`).join('') : '<option value="">(no slots set in this set)</option>';
      pv();
    };
    $('#sset', root).onchange = fill; $('#skey', root).onchange = pv; fill();
    $('#ok', root).onclick = async () => {
      const s = setById($('#sset', root).value); const k = $('#skey', root).value; if (!k) return;
      const set = activeSet();
      if (set.slots[key] && !(await ask({ title: 'Overwrite?', message: 'This slot already has a range.', ok: 'Overwrite', danger: true }))) return;
      pushUndo(set.id, key); set.slots[key] = { ...clone(s.slots[k]), updated: Date.now() };
      save(); closeModal(); renderEditor(); toast('Copied');
    };
  });
}

// =====================================================================
// DRILL
// =====================================================================
let drill = { phase: 'setup' };

function poolFor(d) {
  const out = [];
  for (const sid of d.sets) {
    const s = setById(sid); if (!s) continue;
    for (const [k, slot] of Object.entries(s.slots)) {
      const p = P.parseKey(k);
      if (!pickOk(stackSel(d), p.stack)) continue;
      if (!pickOk(scenSel(d), p.scen)) continue;
      if (!pickOk(heroSel(d), p.hero)) continue;
      if (d.vil !== 'any' && p.vil !== d.vil) continue;
      out.push({ setId: sid, key: k, playable: HANDS.some(h => played(mix(slot, h.name))) });
    }
  }
  return out;
}
function readback(d) {
  const hero = heroSel(d).length ? heroSel(d).join(' + ') : 'Any position';
  const sc = scenSel(d), st = stackSel(d), onlyOpen = sc.length === 1 && sc[0] === 'open';
  const vil = onlyOpen ? '' : d.vil === 'any' ? ' vs any villain' : ` vs ${d.vil}`;
  return `${hero}${vil} · ${sc.length ? sc.map(x => SCEN_NAME[x]).join(' + ') : 'Any scenario'} · ${st.length ? st.map(x => x + 'bb').join(' + ') : 'Any stack'}`;
}
/* What the selected sets actually contain (drillable slots only). Filters are derived from this, so a pick that
   doesn't exist in the sets can't be made. */
function coverage(d) {
  const out = [];
  for (const sid of d.sets) {
    const set = setById(sid); if (!set) continue;
    for (const [k, slot] of Object.entries(set.slots)) if (HANDS.some(h => played(mix(slot, h.name)))) out.push(P.parseKey(k));
  }
  return out;
}
const covWhere = (cov, d, skip) => cov.filter(p => (skip === 'stack' || pickOk(stackSel(d), p.stack)) &&
  (skip === 'scen' || pickOk(scenSel(d), p.scen)) && (skip === 'hero' || pickOk(heroSel(d), p.hero)) &&
  (skip === 'vil' || d.vil === 'any' || p.vil === d.vil));
const uniq = a => [...new Set(a)];
/* Options still available for each filter, given the other filters. */
function available(d, cov) {
  return {
    stack: uniq(covWhere(cov, d, 'stack').map(p => p.stack)), scen: uniq(covWhere(cov, d, 'scen').map(p => p.scen)),
    hero: uniq(covWhere(cov, d, 'hero').map(p => p.hero)), vil: uniq(covWhere(cov, d, 'vil').map(p => p.vil).filter(v => v !== '-')),
  };
}
/* Keep the setup valid: a pick the selection doesn't contain falls back to Any. On a change of sets (autoPick),
   a filter with exactly one option in the selection is picked automatically (stack, then hero). */
function fitSetup(d, autoPick) {
  d.stack = stackSel(d); d.scen = scenSel(d); d.hero = heroSel(d);
  const cov = coverage(d); if (!cov.length) return;
  for (let pass = 0; pass < 2; pass++) for (const f of ['stack', 'scen', 'hero', 'vil']) {
    const av = available(d, cov)[f].map(String);
    // multi-select picks are only dropped when the selected sets don't contain them at all — never because of another filter
    if (f === 'stack' || f === 'scen' || f === 'hero') { const inSets = uniq(cov.map(p => String(p[f]))); d[f] = d[f].filter(v => inSets.includes(String(v))); }
    else if (d[f] !== 'any' && !av.includes(String(d[f]))) d[f] = 'any';
  }
  if (autoPick) {
    const st = uniq(cov.map(p => p.stack)); if (st.length === 1) d.stack = [st[0]];
    const he = uniq(covWhere(cov, d, 'hero').map(p => p.hero)); if (he.length === 1) d.hero = [he[0]];
  }
}
/* "Covers:" — the hero seats and matchups in the selected sets. */
function coversText(cov) {
  if (!cov.length) return 'nothing yet — the selected sets have no ranges to drill';
  const by = {};
  for (const p of cov) { const h = (by[p.hero] ||= {}); const sc = (h[p.scen] ||= { vil: new Set(), stack: new Set() }); if (p.vil !== '-') sc.vil.add(p.vil); sc.stack.add(p.stack); }
  return POS.filter(h => by[h]).map(h => `<b>${h}</b> ${SCEN.filter(x => by[h][x.id]).map(x => {
    const v = [...by[h][x.id].vil].sort((a, b) => POS.indexOf(a) - POS.indexOf(b));
    return `${x.name}${v.length ? ' vs ' + v.join('/') : ''}`;
  }).join(' · ')} <span class="muted">(${uniq(Object.values(by[h]).flatMap(x => [...x.stack])).sort((a, b) => a - b).map(x => x + 'bb').join(', ')})</span>`).join('<br>');
}
let setupMsg = '';
const GROUP_NAME = { A: 'Group A', B: 'Group B', all: 'All' };
/* One line for the folded Sets section: how many are picked and the first two names. */
function setsSummary(d) {
  const names = d.sets.map(id => setName(id)).filter(Boolean);
  if (!names.length) return 'none picked';
  return `${names.length} picked: ${esc(names.slice(0, 2).join(', '))}${names.length > 2 ? ` +${names.length - 2} more` : ''}`;
}
/* Trouble Spots (derived from history; see core.troubleMap) */
const troubleGetMix = (set, slot, hand) => { const s = setById(set), sl = s && s.slots[slot]; return sl ? mix(sl, hand) : null; };
const troubleAll = () => P.troubleMap(lib.history, troubleGetMix);
const troubleOf = (set, slot, hand) => troubleAll().get(P.troubleKey(set, slot, hand)) || null;
const warningsOn = d => lib.settings.trouble && d.mode !== 'test';

function renderDrill() {
  if (drill.phase === 'play') return renderPlay();
  if (drill.phase === 'done') return renderDone();
  normalizeSettings(lib); fitDrillSetsToGroup(); const d = lib.settings.drill; // normalise, hide-aware set selection, then hold the live settings object
  fitSetup(d, false);
  const cov = coverage(d), av = available(d, cov);
  const pool = poolFor(d); const live = pool.filter(x => x.playable); const dead = pool.length - live.length;
  const pos = ['any', ...POS];
  const na = (f, v) => v !== 'any' && !av[f].map(String).includes(String(v)); // not in the selected sets (greyed, tap explains)
  let why = '';
  if (!live.length) why = !d.sets.length ? 'Pick at least one set.' : !cov.length ? (pool.length ? 'Every range in the selected sets is 100% fold — nothing to deal.' : 'The selected sets have no ranges yet — build them in Ranges.') : `No slots match ${readback(d)} in the selected sets.`;
  $('#v-drill').innerHTML = `<div class="card">
    <h2>Drill setup</h2>
    <details class="fold sets-fold" data-sets-fold${lib.settings.setsOpen !== false ? ' open' : ''}><summary><span class="grow">Sets <span class="muted" data-sets-summary>· ${GROUP_NAME[lib.settings.groupView] || ''} · ${setsSummary(d)}</span></span></summary>
      <div class="chiplabel">Sets — multi-select</div>${groupToggleHTML()}${chipsHTML(visibleSets().map(s => ({ v: s.id, l: s.name })), v => d.sets.includes(v), 'dset', { multi: true })}
      <div class="covers" data-covers>Covers: ${coversText(cov)}</div></details>
    <div class="chiplabel">Stack — pick one or more</div>${chipsHTML(['any', ...STACKS].map(s => ({ v: s, l: s === 'any' ? 'Any' : s + 'bb' })), v => (v === 'any' ? !d.stack.length : d.stack.includes(+v)), 'dstack', { na: v => na('stack', v), multi: true })}
    <div class="chiplabel">Scenario — pick one or more</div>${chipsHTML([{ v: 'any', l: 'Any' }, ...SCEN.map(s => ({ v: s.id, l: s.name }))], v => (v === 'any' ? !d.scen.length : d.scen.includes(v)), 'dscen', { na: v => na('scen', v), multi: true })}
    <div class="chiplabel">Hero position — pick one or more</div>${chipsHTML(pos.map(p => ({ v: p, l: p === 'any' ? 'Any' : p })), v => (v === 'any' ? !d.hero.length : d.hero.includes(v)), 'dhero', { na: v => na('hero', v), multi: true })}
    <div class="chiplabel">Villain position</div>${d.scen.length === 1 && d.scen[0] === 'open' ? '<div class="muted">— (open: no villain)</div>' : chipsHTML(pos.map(p => ({ v: p, l: p === 'any' ? 'Any' : p })), v => d.vil === v, 'dvil', { na: v => na('vil', v) })}
    ${setupMsg ? `<div class="warn" data-setup-msg style="margin-top:6px">${esc(setupMsg)}</div>` : ''}
    <div class="row" style="margin-top:6px">
      <label class="field grow"><span>Grading</span><select id="grade">
        <option value="off"${d.grade === 'off' ? ' selected' : ''}>RNG Off — any played action is correct</option>
        <option value="low"${d.grade === 'low' ? ' selected' : ''}>RNG Low — low roll = aggressive</option>
        <option value="high"${d.grade === 'high' ? ' selected' : ''}>RNG High — high roll = aggressive</option></select></label>
    </div>
    <div class="chiplabel">Deal</div>${chipsHTML(Object.entries(DEAL).map(([v, l]) => ({ v, l })), v => d.deal === v, 'ddeal')}
    <div class="muted" style="margin:-2px 0 4px">${{ real: 'Each session matches your range: if it raises 15%, about 15 of every 100 hands are raises and the rest folds — the same rhythm as the table.', border: 'Hands your range plays, plus the fold hands right next to them — the close decisions, not real frequencies.', range: 'Only hands your range plays. Fold is never the answer.' }[d.deal]}</div>
    ${d.deal === 'real' ? `<label class="row" style="margin:2px 0 6px"><input type="checkbox" id="edgeT"${d.edge ? ' checked' : ''}> Extra practice on edge hands <span class="muted">(hands next to the line between play and fold come up 3× more; the raise/fold mix stays the same)</span></label>` : ''}
    <div class="chiplabel">Mode</div>${chipsHTML([{ v: 'practice', l: 'Practice' }, { v: 'test', l: 'Test' }], v => d.mode === v, 'dmode')}
    <div class="muted" style="margin:-2px 0 4px">${d.mode === 'test' ? 'Test: no Trouble Spot warnings — like a real table. Scoring is the same.' : lib.settings.trouble ? 'Practice: hands you keep missing in a spot are flagged ⚠ Trouble Spot before you act.' : 'Practice: Trouble Spot warnings are turned off in More.'}</div>
    <div class="chiplabel">Session length</div>${chipsHTML([10, 20, 50, 0].map(n => ({ v: n, l: n ? n + ' hands' : 'Endless' })), v => +v === +d.length, 'dlen')}
  </div>
  <div class="readback" id="readback"><div class="muted">You will drill</div><div class="big">${esc(readback(d))}</div>
    <div class="muted">Sets: ${d.sets.map(id => esc(setName(id))).join(', ') || 'none'} · ${GRADE[d.grade]} · ${DEAL[d.deal]}${d.deal === 'real' && d.edge ? ' + edge practice' : ''} · ${d.mode === 'test' ? 'Test' : 'Practice'} · ${+d.length ? d.length + ' hands' : 'Endless'}</div>
    <div style="margin-top:4px"><b>${live.length}</b> slot${live.length === 1 ? '' : 's'} in the pool${dead ? ` <span class="muted">(${dead} all-fold slot${dead > 1 ? 's' : ''} skipped — nothing to deal)</span>` : ''}</div>
    ${live.length ? `<details style="margin-top:4px;text-align:left"><summary class="muted">Show slots</summary><div class="muted">${live.sort((a, b) => P.sortKeys(a.key, b.key)).map(x => esc(P.prettyKey(x.key)) + (d.sets.length > 1 ? ` <i>(${esc(setName(x.setId))})</i>` : '')).join('<br>')}</div></details>` : `<div class="muted">No set slots match. Empty slots can't be drilled — build them in Ranges.</div>`}
    ${why ? `<div class="warn" data-why-blocked style="margin-top:6px">${esc(why)}</div>` : ''}
    <button class="btn primary block" style="margin-top:8px" data-start${live.length ? '' : ' disabled'}>Start drill</button>
  </div>`;
  $('#grade').onchange = e => { d.grade = e.target.value; save(); renderDrill(); };
  const sf = $('#v-drill [data-sets-fold]'); if (sf) sf.addEventListener('toggle', () => { if ((lib.settings.setsOpen !== false) !== sf.open) { lib.settings.setsOpen = sf.open; save(); } }); // remembered
  const et = $('#edgeT'); if (et) et.onchange = () => { d.edge = et.checked; save(); renderDrill(); };
}

/* Trouble records for the given sets ('all' or [ids]): flagged first (most misses), then cleared (greyed). */
function troubleList(sets) {
  const want = sets === 'all' ? null : new Set(sets);
  return [...troubleAll().values()].filter(x => x.everFlagged && setById(x.set) && (!want || want.has(x.set)))
    .sort((a, b) => (b.flagged - a.flagged) || (b.misses - a.misses) || (b.last - a.last));
}
/* Open misses in one spot (set + slot): hand -> times missed. Like Trouble Spot clearing, a hand drops out once it
   has been answered right 3 times in a row since its last miss (5 times if missed 5+ times, build 36); a new miss brings it back with its full count. */
/* Build 36 (agreed): hands missed more need more right in a row to clear — 1–4 misses: 3 in a row; 5+ misses: 5 in a row. */
const missClear = misses => (misses >= 5 ? 5 : 3);
function missesIn(setId, key) {
  const st = {};
  for (const e of lib.history) {
    if (e.set !== setId || e.slot !== key) continue;
    const x = (st[e.hand] ||= { miss: 0, streak: 0 });
    if (e.correct) x.streak++; else { x.miss++; x.streak = 0; }
  }
  const m = {};
  for (const [h, x] of Object.entries(st)) if (x.miss && x.streak < missClear(x.miss)) m[h] = x.miss;
  return m;
}
const SPOT_LEN = 20;
/* kind 'spot': the whole range of one spot (current deal / edge / grading / mode settings), 20 hands.
   kind 'misses': only hands missed in that spot, weighted by how often each was missed, 20 hands. */
function startSpotDrill(setId, key, kind) {
  const set = setById(setId), slot = set && set.slots[key];
  if (!slot) { toast('That range no longer exists'); return; }
  const d = clone(lib.settings.drill); d.length = SPOT_LEN; d.spot = { setId, key, kind }; d.sets = [setId];
  if (kind === 'misses') {
    if (!Object.keys(missesIn(setId, key)).length) { toast('No open misses in this spot'); return; }
    d.deal = 'misses';
  } else if (!HANDS.some(h => played(mix(slot, h.name)))) { toast('This range folds everything — nothing to deal'); return; }
  drill = { phase: 'play', d, pool: [{ setId, key, playable: true }], n: 0, correct: 0, results: [], cur: null, queue: [], sid: uid() };
  nextSpot(); showTab('drill');
}
function startTroubleDrill(sets) {
  const d = clone(lib.settings.drill); d.troubleOnly = true; d.troubleSets = sets; d.deal = 'trouble';
  if (!troubleList(sets).some(x => x.flagged)) { toast('No trouble spots to drill'); return; }
  drill = { phase: 'play', d, pool: [], n: 0, correct: 0, results: [], cur: null, queue: [], sid: uid() };
  nextSpot(); showTab('drill'); // deal first, then show
}
/* List drills: a fixed list of hand-in-spot items (this session's mistakes, or hands missed across spots).
   Each stays in until answered right 3 times in a row in this drill (a miss resets it); the drill ends when all are cleared. */
const LIST_CLEAR = 3;
const listKey = x => x.set + '#' + x.slot + '#' + x.hand;
function startListDrill(items, kind) {
  const seen = new Set();
  items = items.filter(x => { const s = setById(x.set); if (!s || !s.slots[x.slot] || !HAND[x.hand] || seen.has(listKey(x))) return false; seen.add(listKey(x)); return true; });
  if (!items.length) { toast('Nothing to drill'); return; }
  const d = clone(lib.settings.drill); d.length = 0; d.deal = 'list'; d.list = { kind, items }; d.sets = [...new Set(items.map(x => x.set))];
  drill = { phase: 'play', d, pool: [], n: 0, correct: 0, results: [], cur: null, queue: [], sid: uid(), streak: {} };
  nextSpot(); showTab('drill');
}
const listLeft = () => drill.d.list.items.filter(x => (drill.streak[listKey(x)] || 0) < LIST_CLEAR);
/* What kind of session an answer came from: std (normal drill), spot / misses (spot drills), trouble, mistakes, across. */
const pctRight = (ok, n) => (n ? Math.round((100 * ok) / n) : 0);
const trainingMode = d => (d.ctx ? 'pattern' : d.list ? d.list.kind : d.spot ? d.spot.kind : d.troubleOnly ? 'trouble' : 'std');
function startDrill() {
  const d = clone(lib.settings.drill);
  const pool = poolFor(d).filter(x => x.playable); if (!pool.length) return;
  drill = { phase: 'play', d, pool, n: 0, correct: 0, results: [], cur: null, queue: [], sid: uid() };
  nextSpot();
}
/* Real frequencies: build the next block of deals. Slots are spread at random; within each slot the
   action mix matches that slot's range (core.stratifiedDeals). Endless sessions refill in blocks of 100. */
/* Pick the next range for a deal. With 2+ scenarios picked, each picked scenario is equally likely; with 2+ stacks picked,
   each picked stack is equally likely within it; then any matching range. With Any (or one pick) it's every range equally, as before. */
function pickSlot(pool, d) {
  const by = (list, key) => { const g = {}; for (const x of list) (g[key(x)] ||= []).push(x); const ks = Object.keys(g); return g[ks[Math.floor(Math.random() * ks.length)]]; };
  let c = pool;
  if (scenSel(d).length > 1) c = by(c, x => P.parseKey(x.key).scen);
  if (heroSel(d).length > 1) c = by(c, x => P.parseKey(x.key).hero); // build 34: each picked seat equally likely
  if (stackSel(d).length > 1) c = by(c, x => P.parseKey(x.key).stack);
  return c[Math.floor(Math.random() * c.length)];
}
function fillQueue(k) {
  const per = new Map();
  for (let i = 0; i < k; i++) { const it = pickSlot(drill.pool, drill.d); per.set(it, (per.get(it) || 0) + 1); }
  const q = [];
  for (const [it, n] of per) {
    const slot = setById(it.setId).slots[it.key];
    for (const x of P.stratifiedDeals(slot, n, Math.random, drill.d.edge ? 3 : 1)) q.push({ it, hand: x.hand, a: x.a });
  }
  for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; }
  drill.queue.push(...q);
}
function cardsFor(h) {
  const sh = ['s', 'h', 'd', 'c'].sort(() => Math.random() - 0.5);
  const a = P.RANKS[Math.min(h.i, h.j)], b = P.RANKS[Math.max(h.i, h.j)];
  if (h.type === 'p') return [[a, sh[0]], [a, sh[1]]];
  if (h.type === 's') return [[a, sh[0]], [b, sh[0]]];
  return [[a, sh[0]], [b, sh[1]]];
}
function nextSpot() {
  const { pool } = drill;
  if (+drill.d.length && drill.n >= +drill.d.length) { drill.phase = 'done'; return renderDrill(); }
  let it, hand, dealt = null;
  if (drill.d.spot && drill.d.spot.kind === 'misses') {
    const m = missesIn(drill.d.spot.setId, drill.d.spot.key), items = Object.entries(m);
    if (!items.length) { drill.phase = 'done'; drill.allMissesCleared = true; return renderDrill(); }
    let r = Math.random() * items.reduce((a, [, n]) => a + n, 0), pick = items[0][0];
    for (const [h, n] of items) { if ((r -= n) < 0) { pick = h; break; } }
    it = { setId: drill.d.spot.setId, key: drill.d.spot.key }; hand = HAND[pick];
  } else if (drill.d.list) {
    const left = listLeft();
    if (!left.length) { drill.phase = 'done'; drill.allListCleared = true; return renderDrill(); }
    const choices = left.length > 1 && drill.cur ? left.filter(x => !(x.set === drill.cur.setId && x.slot === drill.cur.key && x.hand === drill.cur.hand)) : left;
    const pick = choices[Math.floor(Math.random() * choices.length)];
    it = { setId: pick.set, key: pick.slot }; hand = HAND[pick.hand];
  } else if (drill.d.troubleOnly) {
    const items = troubleList(drill.d.troubleSets).filter(x => x.flagged);
    if (!items.length) { drill.phase = 'done'; drill.allCleared = true; return renderDrill(); }
    const choices = items.length > 1 && drill.cur ? items.filter(x => !(x.set === drill.cur.setId && x.slot === drill.cur.key && x.hand === drill.cur.hand)) : items;
    const pick = choices[Math.floor(Math.random() * choices.length)];
    it = { setId: pick.set, key: pick.slot }; hand = HAND[pick.hand];
  } else if (drill.d.ctx) {
    const m = drill.d.ctx.miss;
    if (m.length && Math.random() < 0.5) {
      let r = Math.random() * m.reduce((a, x) => a + x.n, 0), pick = m[0];
      for (const x of m) { if ((r -= x.n) < 0) { pick = x; break; } }
      it = { setId: pick.set, key: pick.slot }; hand = HAND[pick.hand];
    } else { it = pool[Math.floor(Math.random() * pool.length)]; hand = P.dealHand(setById(it.setId).slots[it.key], Math.random, 'border'); }
  } else if (drill.d.deal === 'real') {
    if (!drill.queue.length) fillQueue(+drill.d.length || 100);
    const q = drill.queue.shift(); it = q.it; hand = q.hand; dealt = q.a;
  } else {
    it = pickSlot(pool, drill.d);
    hand = P.dealHand(setById(it.setId).slots[it.key], Math.random, drill.d.deal);
  }
  dealSpot(it, hand, dealt);
}
/* Put a dealt hand on screen: snapshot its Trouble Spot state BEFORE the player acts. */
function dealSpot(it, hand, dealt = null) {
  const slot = setById(it.setId).slots[it.key];
  const tr = troubleOf(it.setId, it.key, hand.name);
  drill.cur = { ...it, dealt, trouble: tr && tr.flagged ? { misses: tr.misses, attempts: tr.attempts } : null, hand: hand.name, cards: cardsFor(hand), roll: 1 + Math.floor(Math.random() * 100), script: P.buildScript(it.key, slot), answered: false };
  renderDrill(); window.scrollTo(0, 0);
}

/* 4-colour deck: whole face in the suit colour, white rank + suit. Suit glyphs are inline SVG filled white,
   so iOS can never swap in a red emoji heart/diamond. */
const SUIT_NAME = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const RANK_NAME = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: 'Ten', 9: 'Nine', 8: 'Eight', 7: 'Seven', 6: 'Six', 5: 'Five', 4: 'Four', 3: 'Three', 2: 'Two' };
const SUIT_SVG = {
  h: '<path d="M50 90C21 67 5 50 5 31 5 16 16 6 30 6c9 0 16 5 20 13 4-8 11-13 20-13 14 0 25 10 25 25 0 19-16 36-45 59z"/>',
  d: '<path d="M50 3 87 50 50 97 13 50z"/>',
  s: '<path d="M50 4C36 24 8 39 8 60c0 13 10 22 22 22 7 0 13-3 17-8-1 10-5 16-13 21h32c-8-5-12-11-13-21 4 5 10 8 17 8 12 0 22-9 22-22C92 39 64 24 50 4z"/>',
  c: '<circle cx="50" cy="28" r="19"/><circle cx="27" cy="57" r="19"/><circle cx="73" cy="57" r="19"/><circle cx="50" cy="52" r="11"/><path d="M45 56c-1 17-5 29-13 39h36c-8-10-12-22-13-39z"/>',
};
const suitSvg = (s, cls) => `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">${SUIT_SVG[s]}</svg>`;
const validCard = c => typeof c === 'string' && /^[AKQJT2-9][shdc]$/.test(c);
/* card = 'Ah' style; size = '' (full) | 'mini' */
function cardHTML(card, size = '') {
  const rk = card[0], s = card[1];
  const r = rk === 'T' ? '10' : rk;
  // colour = suit; small white corner rank, small suit marker in a darker shade of the face, large white rank
  return `<div class="pc ${size} s-${s}" data-card="${card}" role="img" aria-label="${RANK_NAME[rk]} of ${SUIT_NAME[s]}">`
    + `<span class="rk">${r}</span>${suitSvg(s, 'cs')}<span class="big${rk === 'T' ? ' ten' : ''}">${r}</span></div>`;
}
const handCardsHTML = (cards, size) => `<span class="hand-cards">${cards.filter(validCard).map(c => cardHTML(c, size)).join('')}</span>`;
const ACT_WORD = { raise: 'Raise', '3bet': '3-Bet', '4bet': '4-Bet', '5bet': '5-Bet', jam: 'ALL-IN', call: 'Call', 'call-allin': 'Call (all-in)', fold: 'Fold' };
function tableHTML(p, sc) {
  const hIdx = POS.indexOf(p.hero);
  const last = {}; for (const s of sc.steps) last[s.pos] = s;
  const seats = POS.map((pos, i) => {
    const N = POS.length; const k = (i - hIdx + N) % N; const ang = Math.PI / 2 + (k * 2 * Math.PI) / N; // hero always at 6 o'clock
    // 9-handed geometry: tested against every valid spot (236) for zero seat overlaps at 360px wide
    const x = 50 + 41 * Math.cos(ang), y = 50 + 40 * Math.sin(ang) + (k === 0 ? 4 : 0); // wide oval sized for the user's phone (412px)
    const s = last[pos]; let cls = '', line = '';
    if (pos === p.hero) { cls = 'hero'; line = `${+(sc.stack - sc.contrib[pos]).toFixed(1)}bb`; }
    else if (s && s.act === 'fold') { cls = 'fold'; line = 'fold'; }
    else if (s) { cls = s.act === 'jam' ? 'jam' : s.act.startsWith('call') ? 'cal' : 'agg'; line = `${ACT_WORD[s.act]} ${s.amt}bb`; }
    else if (sc.contrib[pos]) line = `${sc.contrib[pos]}bb`;
    return `<div class="seat ${cls}" style="left:${x}%;top:${y}%"><span class="pn">${pos}${pos === 'BTN' ? ' <span class="dl">Ⓓ</span>' : ''}</span><span class="act">${line}</span></div>`;
  }).join('');
  return `<div class="table"><div class="felt"><span>Pot</span><b data-pot>${sc.pot}bb</b>${sc.toCall > 0 ? `<span>to call ${sc.toCall}bb</span>` : ''}</div>${seats}</div>`;
}
function historyText(sc) {
  const parts = []; let folds = [];
  const flush = () => { if (folds.length) parts.push(`${folds.join(', ')} fold`); folds = []; };
  for (const s of sc.steps) {
    if (s.act === 'fold') { folds.push(s.pos); continue; }
    flush(); parts.push(`<b>${s.pos} ${s.act === 'jam' ? 'goes ALL-IN ' + s.amt + 'bb' : ACT_WORD[s.act].toLowerCase() + 's ' + s.amt + 'bb'}</b>`);
  }
  flush();
  return parts.join(' → ') || 'Blinds posted';
}

function renderPlay() {
  const c = drill.cur; const p = P.parseKey(c.key); const slot = setById(c.setId).slots[c.key];
  const u = mix(slot, c.hand); const lab = LABELS[p.scen].slice(); const sc = c.script; const mode = drill.d.grade;
  const hasAggro = HANDS.some(h => { const x = mix(slot, h.name); return x[2] || x[3]; });
  let acts = [3, 2, 1, 0]; // left -> right: Jam, Raise/Squeeze, Call, Fold (Call/Fold nearest the right thumb)
  if (sc.facingAllIn && !hasAggro) { acts = [1, 0]; lab[1] = 'Call (all-in)'; }
  if (p.scen === 'vs_5bet' && sc.facingAllIn) lab[1] = 'Call (all-in)';
  const total = +drill.d.length;
  const canHold = !c.answered && drill.d.mode === 'practice';
  const warn = c.trouble && warningsOn(drill.d);
  const top = warn ? `<div class="progress trouble" data-trouble role="alert"><span>⚠ <b>Trouble Spot</b> — ${pctRight(c.trouble.attempts - c.trouble.misses, c.trouble.attempts)}% correct on this one in this spot (${c.trouble.attempts} hands). Take a second look.</span>
    <button class="btn small" data-end>End</button></div>` : `<div class="progress"><span>Hand <b>${drill.n + (c.answered ? 0 : 1)}${total ? '/' + total : ''}</b> · ${drill.d.list ? `<b data-left>${listLeft().length}</b> left · ` : ''}Score <b data-score>${drill.correct}/${drill.n}</b>${drill.n ? ` (${Math.round((drill.correct / drill.n) * 100)}%)` : ''}</span>
    <button class="btn small" data-end>End</button></div>`;
  let h = top + (drill.d.ctx ? `<div class="muted ctx-label" data-ctx-label>Drilling: ${esc(drill.d.ctx.label)}</div>` : '') + `
  <div class="card spot" data-spot="${esc(c.key)}">
    <div class="meta"${warn ? ' hidden' : ''}><span class="tag stack">${p.stack}bb</span><span class="tag">${SCEN_NAME[p.scen]}</span>${drill.d.sets.length > 1 ? `<span class="tag">${esc(setName(c.setId))}</span>` : ''}</div>
    ${tableHTML(p, sc)}
    <div class="history" data-history>${historyText(sc)}</div>
    <div class="muted">Effective stacks ${p.stack}bb · BB ante 1bb</div>
    <div class="cards"${canHold ? ' data-hold' : ''}>${c.cards.map(([rk, s]) => cardHTML(rk + s)).join('')}</div>
    <div class="muted">You: <b style="color:var(--text)" data-hand>${c.hand}</b> on the ${p.hero}${canHold ? ' <span class="hold-hint" data-hold-hint>· hold cards for the answer</span>' : ''}</div>
    ${mode !== 'off' ? `<div class="roll" data-roll>RNG ${c.roll}</div>` : ''}
    <div class="actions${acts.length === 2 ? ' two' : ''}">${acts.map(a => `<button data-ans="${a}" style="background:${HEX[a]};color:${INK[a]}"${c.answered ? ' disabled' : ''} class="${c.answered && c.chosen === a ? 'picked' : ''}">${lab[a]}</button>`).join('')}</div>
  </div>`;
  if (c.answered) {
    const playedActs = [2, 1, 3, 0].filter(a => u[a] > 0);
    let why;
    if (mode === 'off') {
      // RNG Off: every action with weight > 0 is correct, Fold included
      why = `${playedActs.map(a => `${lab[a]} ${pctU(u[a])}`).join(' / ')} — ${playedActs.length > 1 ? (playedActs.length === 2 ? 'both' : 'all') + ' correct' : 'correct play'}`;
    } else {
      const bands = P.rngBands(u, mode); const need = bands.find(b => c.roll >= b.lo && c.roll <= b.hi);
      why = `Roll <b>${c.roll}</b> → needed <b>${lab[need.a]}</b> (${need.lo}–${need.hi}).<br><span class="muted">Bands: ${bands.map(b => `${lab[b.a]} ${b.lo}–${b.hi}`).join(' · ')}</span>`;
    }
    h += `<div class="card" id="fb">
      <div class="result ${c.correct ? 'ok' : 'bad'}" data-result="${c.helped ? 'shown' : c.correct ? 'correct' : 'wrong'}">${c.helped ? '👁 Answer shown' : c.correct ? '✓ Correct' : '✗ Wrong'} <span class="muted" style="font-size:14px;font-weight:400">— ${c.helped ? 'counts as a miss' : 'you chose ' + lab[c.chosen]}</span></div>
      <div data-why class="why">${handCardsHTML(c.cards.map(([rk, s]) => rk + s), 'mini')}<span><b>${c.hand}</b>: ${why}</span></div>
      <div style="margin:6px 0">${freqBarHTML(u, p.scen, c.chosen)}</div>
      <div class="muted" style="margin:8px 0 4px">Full chart for this spot:</div>
      <div class="muted" style="margin-bottom:4px">${esc(P.prettyKey(c.key))}</div>
      ${gridHTML(slot, { highlight: c.hand })}${legendHTML(p.scen)}
      <div style="margin-top:8px" data-range-totals>${totalsHTML(slot, p.scen)}</div>
    </div>`;
  }
  if (c.answered) {
    const right = playedActsFor(u, mode, c.roll, lab);
    h += `<div class="resbar ${c.correct ? 'ok' : 'bad'}" data-resbar="${c.correct ? 'correct' : 'wrong'}" role="status">
      <div class="grow"><b>${c.helped ? '👁 Answer shown' : c.correct ? '✓ Correct' : '✗ Wrong'}<span class="you"> — ${c.helped ? 'miss' : 'you chose ' + lab[c.chosen]}</span></b>
        <div class="hbrow"><span class="hn">${c.hand}</span>${freqBarHTML(u, p.scen, c.chosen)}</div>
        ${c.graduated && warningsOn(drill.d) ? '<div class="grad" data-graduated>⚑ Trouble Spot cleared — 3 in a row.</div>' : ''}
        ${mode !== 'off' ? `<small>${right}</small>` : ''}
        ${c.helped ? '' : '<button class="undo-link" data-undo>↶ Misclick — undo this answer</button>'}</div>
      <button data-next>${+drill.d.length && drill.n >= +drill.d.length ? 'Finish' : 'Next →'}</button></div>`;
  }
  $('#v-drill').innerHTML = h;
  const hold = $('#v-drill [data-hold]'); if (hold) holdToReveal(hold);
  document.body.classList.toggle('has-resbar', !!c.answered); // page stays where it is: no forced scroll
}
/* short summary for the result bar */
function playedActsFor(u, mode, roll, lab) {
  if (mode === 'off') return '';
  const need = P.rngBands(u, mode).find(b => roll >= b.lo && roll <= b.hi);
  return `Roll ${roll} → ${lab[need.a]} (${need.lo}–${need.hi})`;
}
/* Misclick: take the last answer back out of the score and history, and let the same hand be answered again. */
function undoAnswer() {
  const c = drill.cur; if (!c || !c.answered) return;
  const i = lib.history.lastIndexOf(c.histEntry); if (i >= 0) lib.history.splice(i, 1);
  drill.n--; if (c.correct) drill.correct--;
  drill.results.pop();
  if (drill.d.list && c.prevStreak !== undefined) drill.streak[listKey({ set: c.setId, slot: c.key, hand: c.hand })] = c.prevStreak;
  c.answered = false; delete c.chosen; delete c.correct; delete c.graduated; delete c.histEntry;
  save(); renderPlay(); toast('Answer removed — choose again');
}
/* a = -1: you held the cards to see the answer (Practice only). It counts as a miss: scored wrong, in Mistakes, resets a
   trouble spot's 3-in-a-row, and is saved with help: true (no error type, since you chose nothing). */
function answer(a) {
  const c = drill.cur; if (!c || c.answered) return;
  const help = a === -1; if (help && drill.d.mode !== 'practice') return;
  const u = mix(setById(c.setId).slots[c.key], c.hand);
  c.answered = true; c.chosen = a; c.helped = help; c.correct = help ? false : P.grade(u, a, drill.d.grade, c.roll);
  drill.n++; if (c.correct) drill.correct++;
  const cards = c.cards.map(([rk, s]) => rk + s);
  drill.results.push({ key: c.key, setId: c.setId, hand: c.hand, cards, chosen: a, help, correct: c.correct, dealt: c.dealt, grade: drill.d.grade, roll: c.roll });
  const e = { t: Date.now(), set: c.setId, slot: c.key, hand: c.hand, cards, action: help ? 'help' : ACTS[a], correct: c.correct, mode: drill.d.grade };
  if (help) e.help = true;
  if (drill.d.grade !== 'off') e.roll = c.roll;
  // build 31: context kept with every answer (older answers lack these; reports treat them as unavailable, never as 0)
  const set = setById(c.setId);
  e.sid = drill.sid; e.tm = trainingMode(drill.d); e.pm = drill.d.mode; e.g = P.setGroup(set); e.u = u.slice(0, 4);
  if (!c.correct && !help) e.err = P.errorType(u, a, drill.d.grade, c.roll);
  lib.history.push(e); if (lib.history.length > HIST_CAP()) lib.history.splice(0, lib.history.length - HIST_CAP());
  c.histEntry = e;
  if (drill.d.list) { const k = listKey({ set: c.setId, slot: c.key, hand: c.hand }); c.prevStreak = drill.streak[k] || 0; drill.streak[k] = c.correct ? c.prevStreak + 1 : 0; }
  if (!c.correct && !help && lib.settings.vibrate && navigator.vibrate) { try { navigator.vibrate(120); } catch (err) { /* not supported */ } }
  if (c.trouble) { const after = troubleOf(c.setId, c.key, c.hand); c.graduated = !!(after && !after.flagged && after.cleared); }
  save(); renderPlay();
}
/* Press and hold the cards for half a second to see the answer (Practice). Moving the finger, lifting early or scrolling cancels. */
const HOLD_MS = 500;
function holdToReveal(el) {
  let timer = null, x0 = 0, y0 = 0;
  const stop = () => { clearTimeout(timer); timer = null; el.classList.remove('holding'); };
  el.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; el.classList.add('holding'); timer = setTimeout(() => { stop(); answer(-1); }, HOLD_MS); });
  el.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 12) stop(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => el.addEventListener(t, stop));
  el.addEventListener('contextmenu', e => e.preventDefault()); // no long-press menu on Android
}
/* Real-frequency sessions: show the hand mix that was dealt (by the action pool each hand was dealt from). */
function mixLine(r) {
  const dealt = r.filter(x => x.dealt !== null && x.dealt !== undefined); if (!dealt.length) return '';
  const n = [0, 0, 0, 0]; dealt.forEach(x => n[x.dealt]++);
  return `<div class="muted" data-mix style="margin-top:6px">Hands dealt: ${[2, 1, 3, 0].filter(a => n[a]).map(a => `${ACT_NAME[a]} ${n[a]}`).join(' · ')}</div>`;
}
/* Mistakes list: what you chose (plain text) / the correct play in its action colour. RNG Off: every action in the mix,
   most frequent first ("Raise or Call"); with RNG grading: the action the roll called for. */
function mistakeActsHTML(x) {
  const slot = setById(x.setId) && setById(x.setId).slots[x.key]; const lab = LABELS[P.parseKey(x.key).scen];
  let right = [];
  if (slot) {
    const u = mix(slot, x.hand);
    if (!x.grade || x.grade === 'off') right = [0, 1, 2, 3].filter(a => u[a] > 0).sort((a, b) => u[b] - u[a]);
    else { const b = P.rngBands(u, x.grade).find(b => x.roll >= b.lo && x.roll <= b.hi); if (b) right = [b.a]; }
  }
  return `<span class="mistake-acts" data-mistake-acts><span data-chose>${x.help ? 'Answer shown' : lab[x.chosen]}</span>${right.length ? ` / ${right.map(a => `<b data-should="${ACTS[a]}" style="color:var(--t-${ACTS[a]})">${lab[a]}</b>`).join(' or ')}` : ''}</span>`;
}
function renderDone() {
  const r = drill.results; const wrong = r.filter(x => !x.correct);
  const allClear = drill.allCleared ? `<div class="card" data-all-cleared style="text-align:center"><b>All trouble spots in this selection are cleared.</b></div>`
    : drill.allMissesCleared ? `<div class="card" data-all-cleared style="text-align:center"><b>All misses in this spot are cleared.</b></div>`
    : drill.allListCleared ? `<div class="card" data-all-cleared style="text-align:center"><b>All ${drill.d.list.items.length} cleared — each answered right 3 times in a row.</b></div>` : '';
  const mistakeItems = [...new Map(wrong.map(x => { const it = { set: x.setId, slot: x.key, hand: x.hand }; return [listKey(it), it]; })).values()];
  $('#v-drill').innerHTML = `<div class="done-screen">` + allClear + `<div class="card" style="text-align:center"><h2>Session complete</h2>
    <div style="font-size:34px;font-weight:800">${drill.correct}/${drill.n}</div><div class="muted">${drill.n ? Math.round((drill.correct / drill.n) * 100) : 0}% · ${GRADE[drill.d.grade]}</div>${mixLine(r)}</div>
    ${wrong.length ? `<div class="card"><h3>Mistakes</h3><div class="list">${wrong.map(x => `<div class="item">${handCardsHTML(x.cards, 'mini')}<b>${x.hand}</b><span class="grow muted">${esc(P.prettyKey(x.key))}</span>${mistakeActsHTML(x)}</div>`).join('')}</div>
      <button class="btn primary block" style="margin-top:10px" data-drill-mistakes>Drill these mistakes (${mistakeItems.length})</button>
      <div class="muted" style="margin-top:6px">Each stays in until you get it right 3 times in a row.</div></div>` : ''}
    <div class="row"><button class="btn primary grow" data-again>Same drill again</button><button class="btn grow" data-setup>Change setup</button></div></div>`;
}

$('#v-drill').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const d = b.dataset; const ds = lib.settings.drill;
  if (d.undo !== undefined) return undoAnswer();
  if (d.ans !== undefined) return answer(+d.ans);
  if (d.next !== undefined) return nextSpot();
  if (d.end !== undefined) { drill.phase = drill.n ? 'done' : 'setup'; return renderDrill(); }
  if (d.start !== undefined) return startDrill();
  if (d.drillMistakes !== undefined) { const w = drill.results.filter(x => !x.correct).map(x => ({ set: x.setId, slot: x.key, hand: x.hand })); return startListDrill(w, 'mistakes'); }
  if (d.again !== undefined && drill.d && drill.d.ctx) return startContextDrill(drill.d.ctx.key, drill.d.ctx.type, drill.d.ctx.label);
  if (d.again !== undefined && drill.d && drill.d.list) return startListDrill(drill.d.list.items, drill.d.list.kind);
  if (d.again !== undefined) return drill.d && drill.d.spot ? startSpotDrill(drill.d.spot.setId, drill.d.spot.key, drill.d.spot.kind) : drill.d && drill.d.troubleOnly ? startTroubleDrill(drill.d.troubleSets) : startDrill();
  if (d.setup !== undefined) { drill = { phase: 'setup' }; return renderDrill(); }
  if (b.classList.contains('na')) {
    const what = d.dstack ? d.dstack + 'bb' : d.dscen ? SCEN_NAME[d.dscen] : d.dhero ? d.dhero : d.dvil ? 'vs ' + d.dvil : '';
    setupMsg = `No ${what} slots in the selected sets.`; return renderDrill();
  }
  setupMsg = '';
  if (d.gview) { lib.settings.groupView = d.gview; fitDrillSetsToGroup(); save(); return renderDrill(); }
  if (d.dset) {
    const i = ds.sets.indexOf(d.dset);
    if (i < 0) ds.sets.push(d.dset); else if (ds.sets.length > 1) ds.sets.splice(i, 1); else { toast('Pick at least one set'); return; }
    Object.assign(ds, { stack: [], scen: [], hero: [], vil: 'any' }); fitSetup(ds, true); // the sets bring their own setup
  }
  else if (d.dstack) { const l = stackSel(ds), v = +d.dstack; ds.stack = d.dstack === 'any' ? [] : l.includes(v) ? l.filter(x => x !== v) : [...l, v].sort((a, b) => a - b); }
  else if (d.dscen) { const l = scenSel(ds); ds.scen = d.dscen === 'any' ? [] : l.includes(d.dscen) ? l.filter(x => x !== d.dscen) : SCEN.map(x => x.id).filter(x => x === d.dscen || l.includes(x)); }
  else if (d.dhero) { const l = heroSel(ds); ds.hero = d.dhero === 'any' ? [] : l.includes(d.dhero) ? l.filter(x => x !== d.dhero) : POS.filter(x => x === d.dhero || l.includes(x)); }
  else if (d.dvil) ds.vil = d.dvil;
  else if (d.dlen !== undefined) ds.length = +d.dlen;
  else if (d.ddeal) ds.deal = d.ddeal;
  else if (d.dmode) ds.mode = d.dmode;
  else return;
  save(); renderDrill();
});
document.addEventListener('keydown', e => {
  if (tab !== 'drill' || drill.phase !== 'play' || !$('#modal').hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase(); const map = { 1: 0, 2: 1, 3: 2, 4: 3, f: 0, c: 1, r: 2, j: 3 };
  const c = drill.cur;
  if (!c.answered && k in map && document.querySelector(`[data-ans="${map[k]}"]`)) { e.preventDefault(); answer(map[k]); }
  else if (c.answered && (k === 'enter' || k === ' ' || k === 'n')) { e.preventDefault(); nextSpot(); }
});

// =====================================================================
// SETS
// =====================================================================
function uniqueName(base) { let n = base, i = 2; while (lib.sets.some(s => s.name === n)) n = `${base} (${i++})`; return n; }
function newSetDialog() {
  openModal(`<h2>New set</h2><p class="muted">Every slot in the new set starts EMPTY. Its stack is stored with the set: drill setup and the Ranges editor open at it.</p>
    <label class="field"><span>Name</span><input type="text" id="nsName" value="${esc(uniqueName('New set'))}" style="font-size:16px"></label>
    <label class="field"><span>Stack</span><select id="nsStack">${STACKS.map(x => `<option value="${x}"${x === 100 ? ' selected' : ''}>${x}bb</option>`).join('')}</select></label>
    <div id="nsErr" class="err"></div>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="nsOk">Create set</button><button class="btn" data-close>Cancel</button></div>`, root => {
    $('#nsOk', root).onclick = () => {
      const name = $('#nsName', root).value.trim(); if (!name) { $('#nsErr', root).textContent = 'Please enter a name.'; return; }
      const stackBb = +$('#nsStack', root).value;
      const ns = { id: uid(), name, created: Date.now(), group: lib.settings.groupView === 'B' ? 'B' : 'A', stackBb, slots: {} };
      lib.sets.push(ns); lib.settings.activeSetId = ns.id; ed.stack = stackBb;
      save(); closeModal(); render(); toast(`Created "${ns.name}" (${stackBb}bb) — all slots empty`);
    };
  });
}
function renderSets() {
  const act = lib.settings.activeSetId;
  const vis = visibleSets();
  $('#v-sets').innerHTML = `<div class="card"><div class="row between"><h2>Range sets</h2><button class="btn small primary" data-s="new">+ New empty set</button></div>
    ${groupToggleHTML()}
    ${vis.length ? '' : `<p class="muted" data-group-empty>No sets in Group ${lib.settings.groupView} yet.</p>`}
    <div class="list">${vis.map(s => {
      const n = Object.keys(s.slots).length; const st = P.setStack(s);
      return `<div class="item" data-setrow="${esc(s.name)}"><div class="grow"><div class="name">${esc(s.name)} ${s.id === act ? '<span class="badge-active">EDITING</span>' : ''}</div>
        <div class="muted">${st ? st + 'bb · ' : ''}${n} slot${n === 1 ? '' : 's'} set · all others EMPTY</div>
        <div class="row" style="margin-top:5px">
          ${s.id === act ? '' : `<button class="btn small primary" data-s="use" data-id="${s.id}">Edit this set</button>`}
          <button class="btn small" data-s="slots" data-id="${s.id}">Slots</button>
          <button class="btn small" data-s="rename" data-id="${s.id}">Rename</button>
          <button class="btn small" data-s="dup" data-id="${s.id}">Duplicate</button>
          <button class="btn small" data-s="move" data-id="${s.id}">Move to Group ${P.setGroup(s) === 'A' ? 'B' : 'A'}</button>
          <button class="btn small" data-s="text" data-id="${s.id}">Text</button>
          <button class="btn small danger" data-s="del" data-id="${s.id}">Delete</button>
        </div></div></div>`;
    }).join('')}</div></div>
    <div class="card"><h2>Merge two sets</h2><p class="muted">Makes a new set with the union of both sets' slots. Where both have the same slot with different ranges, you choose which wins for each one.</p>
      <button class="btn" data-s="merge"${lib.sets.length < 2 ? ' disabled' : ''}>Merge sets…</button></div>
    <div class="card"><h2>Copy one slot</h2><p class="muted">Open the slot in Ranges and use <b>Copy to…</b> — any set, stack, scenario or positions.</p></div>`;
}
$('#v-sets').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const s = b.dataset.id && setById(b.dataset.id);
  if (b.dataset.gview) { lib.settings.groupView = b.dataset.gview; save(); return renderSets(); }
  switch (b.dataset.s) {
    case 'move': {
      s.group = P.setGroup(s) === 'A' ? 'B' : 'A';
      toast(`"${s.name}" moved to Group ${s.group}`); break;
    }
    case 'new': return newSetDialog();
    case 'use': lib.settings.activeSetId = s.id; if (P.setStack(s)) ed.stack = P.setStack(s); break;
    case 'slots': return slotsDialog(s);
    case 'rename': {
      const name = await ask({ title: 'Rename set', message: 'Ranges and drill history stay with this set.', input: s.name, ok: 'Rename' });
      if (!name) return;
      s.name = name.trim(); toast('Renamed — ranges and history kept'); break;
    }
    case 'dup': {
      const ns = { id: uid(), name: uniqueName(s.name + ' copy'), created: Date.now(), group: P.setGroup(s), slots: clone(s.slots) };
      lib.sets.splice(lib.sets.indexOf(s) + 1, 0, ns); toast('Duplicated'); break;
    }
    case 'text': {
      const keys = Object.keys(s.slots).sort(P.sortKeys);
      return textDialog(s.name, keys.map(k => `## ${P.prettyKey(k)}\n${P.slotToText(s.slots[k])}`).join('\n\n') || '(no slots set)');
    }
    case 'del': {
      if (lib.sets.length === 1) { toast('You need at least one set'); return; }
      if (!(await ask({ title: `Delete "${s.name}"?`, message: `Its ${Object.keys(s.slots).length} slots will be deleted. Drill history is kept.`, ok: 'Delete set', danger: true }))) return;
      lib.sets = lib.sets.filter(x => x !== s); normalizeSettings(lib); break;
    }
    case 'merge': return mergeDialog();
    default: return;
  }
  save(); render();
});
function slotsDialog(s) {
  const keys = Object.keys(s.slots).sort(P.sortKeys);
  openModal(`<h2>${esc(s.name)}</h2><div class="muted">${keys.length} slots set. Tap one to edit.</div>
    <div class="list">${keys.map(k => { const t = P.totals(s.slots[k]); return `<div class="item"><button class="btn small grow" style="text-align:left" data-k="${esc(k)}">${esc(P.prettyKey(k))}</button><span class="muted">${(100 - t[0]).toFixed(1)}%</span></div>`; }).join('') || '<p class="muted">Every slot is EMPTY.</p>'}</div>
    <button class="btn" data-close style="margin-top:8px">Close</button>`, root => {
    root.querySelectorAll('[data-k]').forEach(b => (b.onclick = () => { closeModal(); gotoSlot(s.id, b.dataset.k); }));
  });
}
const sameSlot = (x, y) => JSON.stringify(HANDS.map(h => mix(x, h.name))) === JSON.stringify(HANDS.map(h => mix(y, h.name))) && (x.facing || 'auto') === (y.facing || 'auto');
function mergeDialog() {
  const other = lib.sets.find(s => s.id !== lib.settings.activeSetId);
  openModal(`<h2>Merge sets</h2>
    <div class="row"><label class="field grow"><span>Set A</span>${setSelectHTML('ma', lib.settings.activeSetId)}</label>
    <label class="field grow"><span>Set B</span>${setSelectHTML('mb', other.id)}</label></div>
    <label class="field"><span>New set name</span><input type="text" id="nm"></label>
    <div id="body"></div>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok" disabled>Create merged set</button><button class="btn" data-close>Cancel</button></div>`, root => {
    let choice = {}; let conflicts = [];
    const build = () => {
      const a = setById($('#ma', root).value), b = setById($('#mb', root).value);
      if (!$('#nm', root).dataset.t) $('#nm', root).value = uniqueName(`${a.name} + ${b.name}`);
      choice = {};
      if (a === b) { $('#body', root).innerHTML = '<p class="err">Pick two different sets.</p>'; return upd(); }
      const all = [...new Set([...Object.keys(a.slots), ...Object.keys(b.slots)])].sort(P.sortKeys);
      conflicts = all.filter(k => a.slots[k] && b.slots[k] && !sameSlot(a.slots[k], b.slots[k]));
      const same = all.filter(k => a.slots[k] && b.slots[k]).length - conflicts.length;
      $('#body', root).innerHTML = `<p class="muted">${all.length} slots in the union · ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}${same ? ` · ${same} identical in both` : ''}.</p>
        ${conflicts.length ? `<div class="row"><b class="grow">Choose a winner for each conflict</b><button class="btn small" data-all="a">All A</button><button class="btn small" data-all="b">All B</button></div>
        ${conflicts.map(k => { const ta = P.totals(a.slots[k]), tb = P.totals(b.slots[k]); return `<div class="conflict need" data-c="${esc(k)}"><b>${esc(P.prettyKey(k))}</b>
          <div class="row" style="margin-top:4px"><button class="btn small grow" data-pick="a">A: ${esc(a.name)} (${(100 - ta[0]).toFixed(2)}% played)</button>
          <button class="btn small grow" data-pick="b">B: ${esc(b.name)} (${(100 - tb[0]).toFixed(2)}% played)</button></div></div>`; }).join('')}` : ''}`;
      root.querySelectorAll('[data-pick]').forEach(btn => (btn.onclick = () => { choice[btn.closest('[data-c]').dataset.c] = btn.dataset.pick; upd(); }));
      root.querySelectorAll('[data-all]').forEach(btn => (btn.onclick = () => { conflicts.forEach(k => (choice[k] = btn.dataset.all)); upd(); }));
      upd();
    };
    const upd = () => {
      root.querySelectorAll('[data-c]').forEach(el => {
        const ch = choice[el.dataset.c]; el.classList.toggle('need', !ch);
        el.querySelectorAll('[data-pick]').forEach(btn => btn.classList.toggle('on', btn.dataset.pick === ch));
      });
      const a = $('#ma', root).value, b = $('#mb', root).value;
      $('#ok', root).disabled = a === b || conflicts.some(k => !choice[k]);
    };
    $('#nm', root).oninput = () => ($('#nm', root).dataset.t = 1);
    $('#ma', root).onchange = build; $('#mb', root).onchange = build; build();
    $('#ok', root).onclick = () => {
      const a = setById($('#ma', root).value), b = setById($('#mb', root).value);
      if (conflicts.some(k => !choice[k])) return;
      const slots = {};
      for (const k of new Set([...Object.keys(a.slots), ...Object.keys(b.slots)])) {
        const pick = a.slots[k] && b.slots[k] ? (conflicts.includes(k) ? (choice[k] === 'a' ? a : b) : a) : a.slots[k] ? a : b;
        slots[k] = clone(pick.slots[k]);
      }
      const ns = { id: uid(), name: ($('#nm', root).value || '').trim() || uniqueName('Merged set'), created: Date.now(), slots };
      lib.sets.push(ns); save(); closeModal(); render(); toast(`Created "${ns.name}" with ${Object.keys(slots).length} slots`);
    };
  });
}

// =====================================================================
// STATS
// =====================================================================
let statsSet = 'all';
/* What Stats covers: 'all' (every set, toggle on All) or a list of set ids — the chosen set, or every set in the visible group. */
function statsScope() {
  if (statsSet !== 'all' && !visibleSets().some(x => x.id === statsSet)) statsSet = 'all'; // chosen set now hidden by the toggle
  if (statsSet !== 'all') return [statsSet];
  return lib.settings.groupView === 'all' ? 'all' : visibleSets().map(x => x.id);
}
let acrossItems = []; // Stats: the unresolved hand-in-spot items in Hand-level analysis (for "Drill these spots")
let handItems = {}; // hand -> its items, for a hand's own "Drill these spots"
const handFilter = { pos: '', band: '', scen: '', err: '' }; // Hand-level analysis filters (while the app is open)
/* ---------- Hand-level analysis (build 37, Phase 4; spec §9) ----------
   Replaces "Missed across spots". Secondary to Leak patterns: it never calls a hand a leak. Each hand opens to the spots
   behind its mistakes (chose / correct, mistake type, status). Ranked by % right with the number of times the hand came up
   taken into account (smoothed), not by total misses. Status per spot: Active / Reopened / Cleared (Trouble Spots), or
   Open / Fixed (missed, then 3 right in a row). */
function spotStatus(tm, set, slot, hand) {
  const x = tm.get(P.troubleKey(set, slot, hand));
  if (!x) return 'Open';
  if (x.flagged) return x.reopens ? 'Reopened' : 'Active';
  if (x.everFlagged) return 'Cleared';
  return x.streak >= 3 ? 'Fixed' : 'Open';
}
const UNRESOLVED = new Set(['Active', 'Reopened', 'Open']);
function handLevelHTML(hist) {
  const f = handFilter, H = {};
  const okCtx = p => (!f.pos || p.hero === f.pos) && (!f.band || P.stackBand(p.stack) === f.band) && (!f.scen || p.scen === f.scen);
  for (const e of hist) {
    if (e.help) continue;
    const p = P.parseKey(e.slot); if (!okCtx(p)) continue;
    const c = classifyAnswer(e); if (!c) continue;
    if (f.err && !c.opps[f.err]) continue; // with a mistake type picked: only hands where that mistake was possible
    const bad = !e.correct && (!f.err || c.err === f.err);
    const h = (H[e.hand] ||= { hand: e.hand, n: 0, bad: 0, spots: {} }); h.n++;
    if (!bad) { const sp = h.spots[e.set + '#' + e.slot]; if (sp) sp.n++; continue; }
    h.bad++;
    const sp = (h.spots[e.set + '#' + e.slot] ||= { set: e.set, slot: e.slot, n: 0, bad: 0, chose: {}, err: {}, u: c.u }); sp.n++; sp.bad++;
    sp.chose[e.action] = (sp.chose[e.action] || 0) + 1; if (c.err) sp.err[c.err] = (sp.err[c.err] || 0) + 1; sp.u = c.u;
  }
  const hands = Object.values(H).filter(h => h.bad >= 2)
    .sort((a, b) => (a.n - a.bad + 1) / (a.n + 2) - (b.n - b.bad + 1) / (b.n + 2) || b.bad - a.bad); // smoothed % right: few hands can't top the list by luck
  const lab = { fold: 'Fold', call: 'Call', raise: 'Raise', jam: 'Jam' }, tm = troubleAll(), TOP = 15;
  acrossItems = []; handItems = {};
  const rows = hands.map((h, hi) => {
    const spots = Object.values(h.spots).filter(sp => sp.bad).map(sp => ({ ...sp, status: spotStatus(tm, sp.set, sp.slot, h.hand) }))
      .sort((a, b) => UNRESOLVED.has(b.status) - UNRESOLVED.has(a.status) || b.bad - a.bad);
    const open = spots.filter(sp => UNRESOLVED.has(sp.status));
    const items = (open.length ? open : spots).map(sp => ({ set: sp.set, slot: sp.slot, hand: h.hand }));
    handItems[h.hand] = items; if (hi < TOP) acrossItems.push(...open.map(sp => ({ set: sp.set, slot: sp.slot, hand: h.hand })));
    const scen = new Set(spots.map(sp => P.parseKey(sp.slot).scen)).size;
    return `<details class="fold handrow" data-hand="${esc(h.hand)}"${foldOpen['hand' + h.hand] ? ' open' : ''}><summary><b class="ph-hand">${esc(h.hand)}</b><span class="grow muted">${spots.length} spot${spots.length === 1 ? '' : 's'} · ${scen} scenario${scen === 1 ? '' : 's'} · ${h.bad} mistakes${open.length ? ` · <span data-open-count style="color:var(--bad)">${open.length} open</span>` : ''}</span><span class="pat-pct"><b>${pctRight(h.n - h.bad, h.n)}%</b> right · ${h.n}</span></summary>
      <div class="list">${spots.map(sp => {
        const chose = Object.entries(sp.chose).sort((a, b) => b[1] - a[1]).map(([a]) => lab[a] || a).join(', ');
        const right = [0, 1, 2, 3].filter(a => sp.u[a] > 0).sort((a, b) => sp.u[b] - sp.u[a]).map(a => `<b style="color:var(--t-${ACTS[a]})">${lab[ACTS[a]]}</b>`).join(' or ');
        const et = Object.entries(sp.err).sort((a, b) => b[1] - a[1])[0];
        return `<div class="item hl-spot" data-hand-spot="${esc(sp.status)}"><div class="grow"><div>${esc(P.prettyKey(sp.slot))}${setById(sp.set) && (lib.settings.groupView === 'all' || statsSet === 'all') ? ` <span class="muted">· ${esc(setName(sp.set))}</span>` : ''}</div>
          <div class="muted">${et ? P.ERR_NAME[et[0]] : 'Answer shown'} · ${sp.bad} of ${sp.n} wrong · <span class="mistake-acts">${chose} / ${right}</span></div></div><span class="hl-status st-${sp.status.toLowerCase()}">${sp.status}</span></div>`;
      }).join('')}</div>
      <button class="btn small block" style="margin-top:6px" data-hand-drill="${esc(h.hand)}">Drill these spots (${items.length})</button></details>`;
  });
  const sel = (id, cur, opts) => `<select data-hf="${id}">${opts.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const filters = `<div class="hl-filters">
    ${sel('pos', f.pos, [['', 'Any position'], ...POS.map(x => [x, x])])}
    ${sel('band', f.band, [['', 'Any stack'], ...P.STACK_BANDS.map(b => [b[2], b[2]])])}
    ${sel('scen', f.scen, [['', 'Any scenario'], ...SCEN.map(x => [x.id, x.name])])}
    ${sel('err', f.err, [['', 'Any mistake type'], ...ERR_ORDER.map(t => [t, P.ERR_NAME[t]])])}</div>`;
  const filtered = f.pos || f.band || f.scen || f.err;
  return `<div class="card" data-hand-level><h2>Hand-level analysis</h2>
    <p class="muted">Hands you've missed 2+ times, lowest % right first (hands you've seen only a few times count less). Each opens to the spots behind it. A hand alone isn't a leak — see Leak patterns.</p>
    ${filters}
    ${hands.length ? `<details class="fold" data-fold="across"${foldOpen.across ? ' open' : ''}><summary>Hands (${hands.length})${filtered ? ' · filtered' : ''}</summary>
      ${rows.slice(0, TOP).join('')}${rows.length > TOP ? `<details class="fold" data-fold="handMore"${foldOpen.handMore ? ' open' : ''}><summary>Show all ${rows.length}</summary>${rows.slice(TOP).join('')}</details>` : ''}</details>
      <button class="btn block" style="margin-top:8px" data-across-drill${acrossItems.length ? '' : ' disabled'}>Drill these spots (${acrossItems.length} open)</button>
      <div class="muted" style="margin-top:6px">Deals the open spots of the ${Math.min(TOP, hands.length) === hands.length ? '' : 'top ' + TOP + ' '}hands listed${filtered ? ' (with your filters)' : ''}; each stays in until you get it right 3 times in a row.</div>`
      : `<p class="muted">No hand missed 2+ times${filtered ? ' with these filters' : ''}.</p>`}</div>`;
}
const foldOpen = { active: false, cleared: false, across: false }; // Stats: all three lists start folded; remembered while the app is open
function troubleCardHTML() {
  const sets = statsScope();
  const list = troubleList(sets), active = list.filter(x => x.flagged), cleared = list.filter(x => !x.flagged);
  const row = (x, grey) => `<div class="item${grey ? ' cleared' : ''}" data-trouble-row="${esc(x.hand)}"><b style="min-width:38px">${esc(x.hand)}</b><span class="grow">${esc(setName(x.set))} · ${esc(P.prettyKey(x.slot))}</span><span class="muted">${grey ? 'cleared' : `${pctRight(x.attempts - x.misses, x.attempts)}% correct · ${x.attempts} hand${x.attempts === 1 ? '' : 's'}`}</span></div>`;
  return `<div class="card" data-trouble-card><h2>Trouble Spots</h2>
    <p class="muted">Hands you keep missing in a particular spot. In Practice they're flagged before you act; 3 right in a row clears one.</p>
    ${active.length ? `<details class="fold" data-fold="active"${foldOpen.active ? ' open' : ''}><summary>Active (${active.length})</summary>
      <div class="list">${active.map(x => row(x, false)).join('')}</div></details>` : '<p class="muted">No trouble spots right now.</p>'}
    ${cleared.length ? `<details class="fold" data-fold="cleared"${foldOpen.cleared ? ' open' : ''}><summary>Cleared (${cleared.length})</summary>
      <div class="list">${cleared.slice().sort((a, b) => (b.clearedAt || 0) - (a.clearedAt || 0)).map(x => row(x, true)).join('')}</div></details>` : ''}
    <button class="btn primary block" style="margin-top:10px" data-trouble-drill${active.length ? '' : ' disabled'}>Drill trouble spots only${active.length ? ` (${active.length})` : ''}</button>
    ${active.length ? '' : `<p class="muted" data-trouble-why style="margin-top:6px">Greyed out because nothing is flagged right now. A hand gets flagged in a spot when you miss it there 2 times in a row, or 3+ times and at least half the time. Getting it right 3 times in a row clears it.</p>`}
  </div>`;
}
/* ---------- Mistake types (build 33, Phase 2) ----------
   Every answer is classified by the direction of the error, judged against the range it was graded with (saved since
   build 31) or, for older answers, today's range (marked estimated). Answers from deleted ranges are unavailable.
   Rates use opportunities: e.g. Overfolding = wrong folds ÷ hands where folding was wrong. */
const ERR_ORDER = ['OF', 'OC', 'EA', 'IA'];
const ERR_HINT = { OF: 'Folded when the range continues', OC: 'Called when the range folds', EA: 'More aggressive than the range', IA: 'Less aggressive than the range' };
const slotActsCache = new Map();
function slotActs(setId, key, slot) { // the action buttons this spot shows (as in renderPlay)
  const k = setId + '#' + key; if (slotActsCache.has(k)) return slotActsCache.get(k);
  const hasAggro = HANDS.some(h => { const x = mix(slot, h.name); return x[2] || x[3]; });
  const acts = P.buildScript(key, slot).facingAllIn && !hasAggro ? [1, 0] : [3, 2, 1, 0];
  slotActsCache.set(k, acts); return acts;
}
let classCache = new WeakMap(); // per Stats render (ranges can change between renders)
function classifyAnswer(e) {
  if (classCache.has(e)) return classCache.get(e);
  const r = classifyRaw(e); classCache.set(e, r); return r;
}
function classifyRaw(e) {
  const set = setById(e.set), slot = set && set.slots[e.slot];
  if (!slot && !e.u) return null;
  const u = e.u || mix(slot, e.hand), est = !e.u, a = ACTS.indexOf(e.action);
  const acts = slot ? slotActs(e.set, e.slot, slot) : [3, 2, 1, 0];
  const err = e.correct ? null : e.help ? 'HELP' : e.err || P.errorType(u, a, e.mode || 'off', e.roll);
  const p = P.parseKey(e.slot), band = P.stackBand(p.stack);
  return { u, est, err, opps: P.errorOpps(u, acts), ctx: `${p.hero} · ${SCEN_NAME[p.scen]} · ${band}`, typeKey: `${p.hero}|*|${p.scen}|${band}`, patKey: `${p.hero}|${p.vil}|${p.scen}|${band}` };
}
/* Context keys: hero|villain|scenario|stack band ('*' = any villain, '-' = none). */
function ctxLabel(k) {
  const [hero, vil, scen, band] = k.split('|');
  return `${hero}${vil !== '*' && vil !== '-' ? ' vs ' + vil : ''} · ${SCEN_NAME[scen]} · ${band}`;
}
/* Independent answers count toward patterns: normal drills, tests and whole-spot drills, plus old answers (mode unknown).
   Targeted re-drills of missed hands (misses, trouble, mistakes, across, pattern) don't. A shown answer is no decision. */
const TARGETED = new Set(['misses', 'trouble', 'mistakes', 'across', 'pattern']);
const sessOf = e => e.sid || 'day:' + new Date(e.t).toDateString(); // old answers: one day = one session (agreed, estimated)
let patternsShown = [];
function leakPatternsHTML(hist) {
  const recs = [];
  for (const e of hist) {
    if (e.help) continue;
    const c = classifyAnswer(e); if (!c) continue;
    recs.push({ t: e.t, sess: sessOf(e), err: c.err, opps: c.opps, ctx: c.patKey, hand: e.hand, action: e.action, u: c.u, est: c.est || !e.sid, indep: !TARGETED.has(e.tm), key: e.set + '#' + e.slot });
  }
  const pats = patternsShown = P.leakPatterns(recs);
  const pct = x => Math.round(100 * x) + '%';
  const day = t => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const STAGE = { confirmed: ['Confirmed', 'bad'], emerging: ['Emerging', 'warn'] };
  const PAT_TOP = 6;
  const rows = pats.map((x, i) => {
    const [st, cls] = x.improving ? ['Improving', 'ok'] : STAGE[x.stage];
    const lab = { fold: 'Fold', call: 'Call', raise: 'Raise', jam: 'Jam' };
    const hands = x.hands.slice(0, 8).map(h => {
      const chose = Object.entries(h.chose).sort((a, b) => b[1] - a[1]).map(([a]) => lab[a] || a).join(', ');
      const right = [0, 1, 2, 3].filter(a => h.u[a] > 0).sort((a, b) => h.u[b] - h.u[a]).map(a => `<b style="color:var(--t-${ACTS[a]})">${lab[ACTS[a]]}</b>`).join(' or ');
      return `<div class="item" data-pat-hand><b class="ph-hand">${h.hand}</b><span class="grow muted">${h.bad} of ${h.n} wrong</span><span class="mistake-acts">${chose} / ${right}</span></div>`;
    }).join('');
    return `<details class="fold pattern" data-pattern="${i}"${foldOpen['pat' + x.type + x.ctx] ? ' open' : ''}><summary><span class="pat-stage ${cls}" data-stage>${st}</span><span class="grow"><b>${P.ERR_NAME[x.type]}</b><br><span class="muted pat-ctx">${ctxLabel(x.ctx).split(' · ').map(v => `<span>${esc(v)}</span>`).join(' · ')}</span></span><span class="pat-pct"><b>${pct(x.right)}</b> right</span></summary>
      <div class="pat-body">
        <div data-pat-stats>${x.n} chances · ${x.k} mistakes · <b>${pct(x.right)} right</b></div>
        <div class="muted" data-pat-recent>Last ${x.recentN}: <b style="color:var(--text)">${pct(x.recentRight)}</b> right · all-time ${pct(x.right)}${x.improving ? ` · <span style="color:var(--ok)">improving</span>${x.stage === 'confirmed' ? ' (was Confirmed)' : ' (was Emerging)'}` : ''}</div>
        <div class="muted">Mistakes in ${x.sessions} session${x.sessions === 1 ? '' : 's'} · first ${day(x.first)} · last ${day(x.last)}${x.est ? ' · <i>estimated</i>' : ''}</div>
        <div class="muted">Retention: not tested yet</div>
        <div class="list" style="margin-top:4px">${hands}</div>
        <button class="btn primary block" style="margin-top:8px" data-pattern-drill="${i}">Drill this</button>
      </div></details>`;
  });
  const R = P.PATTERN_RULES;
  return `<div class="card" data-leak-patterns><h2>Leak patterns</h2>
    <p class="muted">Mistakes that repeat in one direction in one kind of spot. <b>Emerging</b>: ${R.emergingErr}+ mistakes in ${R.emergingOpp}+ chances. <b>Confirmed</b>: ${R.confErr}+ in ${R.confOpp}+ chances, in ${R.confSess}+ sessions. Only normal drills count, not re-drills of missed hands.</p>
    ${pats.length ? `<div class="muted" data-pat-counts style="margin-bottom:4px">${['confirmed', 'emerging'].map(st => { const n = pats.filter(x => x.stage === st && !x.improving).length; return n ? `<b style="color:var(--text)">${n}</b> ${st}` : ''; }).filter(Boolean).concat(pats.some(x => x.improving) ? [`<b style="color:var(--text)">${pats.filter(x => x.improving).length}</b> improving`] : []).join(' · ')} — worst first</div>
      ${rows.slice(0, PAT_TOP).join('')}${rows.length > PAT_TOP ? `<details class="fold" data-fold="patMore"${foldOpen.patMore ? ' open' : ''}><summary>Show all ${rows.length}</summary>${rows.slice(PAT_TOP).join('')}</details>` : ''}` : '<p class="muted">No patterns yet — keep drilling.</p>'}</div>`;
}
/* "Drill this" for a context (a pattern, or a Mistake types row): every range of that hero / villain / scenario / stack band
   in the sets on show, 20 hands; half the deals are hands you missed there (weighted by misses), half the range + nearby folds. */
function startContextDrill(ctxKey, errType, label) {
  const [hero, vil, scen, band] = ctxKey.split('|');
  const scope = statsScope(), sets = scope === 'all' ? visibleSets().map(x => x.id) : scope;
  const pool = [];
  for (const sid of sets) { const set = setById(sid); if (!set) continue;
    for (const [k, slot] of Object.entries(set.slots)) { const p = P.parseKey(k);
      if (p.hero === hero && (vil === '*' || p.vil === vil) && p.scen === scen && P.stackBand(p.stack) === band && HANDS.some(h => played(mix(slot, h.name)))) pool.push({ setId: sid, key: k, playable: true }); } }
  if (!pool.length) { toast('No ranges for this spot in the sets on show'); return; }
  const inPool = new Set(pool.map(x => x.setId + '#' + x.key)), w = {};
  for (const e of lib.history) {
    if (e.correct || e.help || !inPool.has(e.set + '#' + e.slot)) continue;
    const c = classifyAnswer(e); if (!c || (errType && c.err !== errType)) continue;
    const k = e.set + '#' + e.slot + '#' + e.hand; w[k] = (w[k] || 0) + 1;
  }
  const d = clone(lib.settings.drill); d.length = SPOT_LEN; d.sets = sets; d.deal = 'border';
  d.ctx = { key: ctxKey, type: errType, label, miss: Object.entries(w).map(([k, n]) => { const [set, slot, hand] = k.split('#'); return { set, slot, hand, n }; }) };
  drill = { phase: 'play', d, pool, n: 0, correct: 0, results: [], cur: null, queue: [], sid: uid() };
  nextSpot(); showTab('drill');
}
function mistakeTypesHTML(hist) {
  const n = { OF: 0, OC: 0, EA: 0, IA: 0, RNG: 0, HELP: 0 }, opp = { OF: 0, OC: 0, EA: 0, IA: 0 }, ctx = { OF: {}, OC: {}, EA: {}, IA: {} };
  let est = 0, unavailable = 0, classified = 0, wrong = 0;
  for (const e of hist) {
    const c = classifyAnswer(e); if (!c) { unavailable++; continue; }
    classified++; if (c.est) est++;
    if (!e.help) for (const t of ERR_ORDER) if (c.opps[t]) { const x = (ctx[t][c.ctx] ||= { n: 0, o: 0, key: c.typeKey }); x.o++; opp[t]++; } // a shown answer was no decision: not a chance either way
    if (c.err) { wrong++; if (n[c.err] !== undefined) n[c.err]++; if (ctx[c.err]) (ctx[c.err][c.ctx] ||= { n: 0, o: 0, key: c.typeKey }).n++; }
  }
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
  const combined = lib.settings.groupView === 'all' && statsSet === 'all';
  const rows = ERR_ORDER.map(t => {
    const top = Object.entries(ctx[t]).filter(([, x]) => x.n).sort((a, b) => b[1].n - a[1].n || b[1].n / b[1].o - a[1].n / a[1].o).slice(0, 6);
    return `<details class="fold errtype" data-errtype="${t}"${foldOpen['err' + t] ? ' open' : ''}><summary><span class="et-name">${P.ERR_NAME[t]}</span><span class="et-share"><b>${pct(n[t], wrong)}%</b> of mistakes</span></summary>
      <div class="muted et-rate" data-err-rate>${ERR_HINT[t]}: <b>${n[t]}</b> times in ${opp[t].toLocaleString()} chances — <b>${100 - pct(n[t], opp[t])}% right</b></div>
      ${top.length ? `<div class="list">${top.map(([k, x]) => `<div class="item" data-err-ctx><span class="grow">${esc(k)}</span><span class="muted"><b style="color:var(--text)">${100 - pct(x.n, x.o)}%</b> right · ${x.o}</span><button class="btn small" data-ctx-drill="${t}#${esc(x.key)}">Drill</button></div>`).join('')}</div>` : '<p class="muted">None yet.</p>'}</details>`;
  }).join('');
  return `<div class="card" data-mistake-types><h2>Mistake types</h2>
    <p class="muted">Which way your mistakes go. Tap one to see where it happens (position · scenario · stack) and how often you get those hands right.${combined ? ' <b>Groups A + B combined.</b>' : ''}</p>
    ${wrong ? rows : '<p class="muted">No mistakes logged yet.</p>'}
    <div class="muted et-foot" data-err-foot>${n.HELP ? `Answer shown: ${n.HELP} · ` : ''}${n.RNG ? `RNG execution: ${n.RNG} · ` : ''}Incorrect sizing: not available (no size choices)<br>
      ${est ? `${est.toLocaleString()} of ${classified.toLocaleString()} answers judged against today's ranges (estimated — saved before build 31)` : 'Every answer judged against the range as it was when you answered'}${unavailable ? ` · ${unavailable} from deleted ranges not counted` : ''}</div></div>`;
}
/* Build 35: every Stats section folds when its title is tapped. Open by default; what you fold stays folded
   (remembered per section title, across visits and app restarts). */
function foldStatsCards() {
  const closed = (lib.settings.statsFolded ||= {});
  document.querySelectorAll('#v-stats > .card').forEach(card => {
    const h = card.querySelector(':scope > h2'); if (!h) return;
    const key = h.textContent.replace(/\(.*$|—.*$/, '').trim();
    const det = document.createElement('details'); det.className = 'statfold'; det.dataset.statfold = key; det.open = !closed[key];
    const sum = document.createElement('summary'); sum.appendChild(h.cloneNode(true)); det.appendChild(sum);
    while (h.nextSibling) det.appendChild(h.nextSibling);
    h.replaceWith(det);
    det.addEventListener('toggle', () => { if (det.open === !closed[key]) return; if (det.open) delete closed[key]; else closed[key] = true; save(); }); // setting .open at render also fires toggle: save only real changes
  });
}
let trendSpot = null; // null = all spots, else 'setId#slotKey'
/* The 4 spots with the most hands (for the chart's spot chips). */
function trendSpots(hist) {
  const m = {};
  for (const e of hist) { const k = e.set + '#' + e.slot; (m[k] ||= { k, slot: e.slot, n: 0 }).n++; }
  return Object.values(m).sort((a, b) => b.n - a.n).slice(0, 4);
}
const weekStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }; // Monday
/* Weekly accuracy: one line, the latest value labelled; tap a week for its score and hands. */
function drawTrend(hist) {
  const box = $('#trend'), tip = $('#trendTip'); if (!box) return;
  const rows = hist.filter(e => !trendSpot || e.set + '#' + e.slot === trendSpot);
  const wk = {};
  for (const e of rows) { const w = weekStart(e.t); (wk[w] ||= { w, n: 0, c: 0 }).n++; if (e.correct) wk[w].c++; }
  const pts = Object.values(wk).sort((a, b) => a.w - b.w).map(x => ({ ...x, acc: (100 * x.c) / x.n }));
  const fmtW = w => new Date(w).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const say = p => `Week of ${fmtW(p.w)}: <b>${Math.round(p.acc)}%</b> · ${p.n} hand${p.n === 1 ? '' : 's'}`;
  if (pts.length < 2) {
    box.innerHTML = `<p class="muted">${pts.length ? 'One week of drills so far — the trend line appears after your second week.' : 'No hands yet.'}</p>`;
    tip.innerHTML = pts.length ? say(pts[0]) : ''; return;
  }
  const W = box.clientWidth || 340, H = 190, L = 38, R = 16, T = 18, B = 26;
  const lo = Math.max(0, Math.floor((Math.min(...pts.map(p => p.acc)) - 5) / 20) * 20);
  const w0 = pts[0].w, w1 = pts[pts.length - 1].w;
  const x = w => L + ((w - w0) / (w1 - w0)) * (W - L - R), y = v => T + ((100 - v) / (100 - lo)) * (H - T - B);
  let g = '';
  for (let v = lo; v <= 100; v += 20) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--dim)">${v}%</text>`;
  const every = Math.ceil(pts.length / 4);
  pts.forEach((p, i) => { if (i % every === 0 || i === pts.length - 1) g += `<text x="${x(p.w)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}" font-size="11" fill="var(--dim)">${fmtW(p.w)}</text>`; });
  const line = `<polyline points="${pts.map(p => `${x(p.w)},${y(p.acc)}`).join(' ')}" fill="none" stroke="var(--text)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const dots = pts.map((p, i) => `<circle cx="${x(p.w)}" cy="${y(p.acc)}" r="4.5" fill="var(--text)" stroke="var(--panel)" stroke-width="2"/><circle data-wk="${i}" cx="${x(p.w)}" cy="${y(p.acc)}" r="16" fill="transparent" style="cursor:pointer"/>`).join('');
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2], below = prev.acc > last.acc; // put the label on the side the line is NOT coming from
  const lab = `<text x="${x(last.w) - 10}" y="${y(last.acc) + (below ? 20 : -10)}" text-anchor="end" font-size="13" font-weight="800" fill="var(--text)">${Math.round(last.acc)}%</text>`;
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Accuracy by week, latest ${Math.round(last.acc)}%">${g}${line}${dots}${lab}</svg>`;
  tip.innerHTML = say(last);
  box.querySelectorAll('[data-wk]').forEach(c => c.addEventListener('click', () => { tip.innerHTML = say(pts[+c.dataset.wk]); }));
}
function renderStats() {
  classCache = new WeakMap();
  const scope = statsScope();
  const hist = lib.history.filter(e => scope === 'all' || scope.includes(e.set));
  const group = fn => { const m = {}; for (const e of hist) { const k = fn(e); (m[k] ||= { n: 0, c: 0 }); m[k].n++; if (e.correct) m[k].c++; } return m; };
  const table = (m, order, label) => {
    const rows = order.filter(k => m[k]);
    return rows.length ? rows.map(k => { const r = m[k]; const acc = r.c / r.n; return `<div class="stat"><span>${esc(label(k))}</span><div class="bar"><i style="width:${acc * 100}%;background:${acc >= 0.8 ? 'var(--ok)' : acc >= 0.6 ? 'var(--warn)' : 'var(--bad)'}"></i></div><b>${Math.round(acc * 100)}%</b></div><div class="muted" style="text-align:right;margin-top:-4px;font-size:11px">${r.c}/${r.n}</div>`; }).join('') : '<p class="muted">No hands yet.</p>';
  };
  const byScen = group(e => P.parseKey(e.slot).scen), byStack = group(e => P.parseKey(e.slot).stack), byPos = group(e => P.parseKey(e.slot).hero);
  const spots = {};
  for (const e of hist) {
    const k = e.set + '#' + e.slot; const s = (spots[k] ||= { set: e.set, slot: e.slot, n: 0, miss: 0, hands: {} });
    s.n++; if (!e.correct) { s.miss++; s.hands[e.hand] = (s.hands[e.hand] || 0) + 1; }
  }
  const leaks = Object.values(spots).filter(s => s.miss).sort((a, b) => b.miss - a.miss || a.n - b.n).slice(0, 15);
  const tot = hist.length, ok = hist.filter(e => e.correct).length;
  $('#v-stats').innerHTML = `<div class="card"><label class="field"><span>Show stats for</span><select id="sset"><option value="all">${lib.settings.groupView === 'all' ? 'All sets' : `All Group ${lib.settings.groupView} sets`}</option>${visibleSets().map(s => `<option value="${s.id}"${s.id === statsSet ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <div><b style="font-size:22px">${tot ? Math.round((ok / tot) * 100) : 0}%</b> <span class="muted">correct over ${tot} hands</span></div></div>
    <div class="card" data-trend-card><h2>Accuracy by week</h2>
      <div class="chips" data-trend-chips>${[['', 'All spots'], ...trendSpots(hist).map(x => [x.k, P.prettyKey(x.slot)])].map(([v, l]) => `<button class="chip${(trendSpot || '') === v ? ' on' : ''}" data-trend="${esc(v)}">${esc(l)}</button>`).join('')}</div>
      <div id="trend" class="trend"></div><div id="trendTip" class="trend-tip"></div></div>
    ${troubleCardHTML()}
    ${leakPatternsHTML(hist)}
    ${mistakeTypesHTML(hist)}
    ${handLevelHTML(hist)}
    <div class="card"><h2>Leaks — spots with the most mistakes</h2>${leaks.length ? `<div class="list">${leaks.map(s => `<div class="item"><div class="grow"><button class="btn small" style="text-align:left" data-leak="${esc(s.set)}#${esc(s.slot)}">${esc(P.prettyKey(s.slot))}</button>
        <div class="muted">${esc(setName(s.set))} · missed ${Object.entries(s.hands).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([h, n]) => `${h}${n > 1 ? ' ×' + n : ''}`).join(', ')}</div></div><div class="leak-side"><div class="leak-pct" data-leak-pct title="${s.n - s.miss} of ${s.n} right"><b style="color:${(s.n - s.miss) / s.n < ok / tot ? 'var(--bad)' : 'var(--text)'}">${Math.round(100 * (s.n - s.miss) / s.n)}%</b><span class="muted">correct · ${s.n} hand${s.n > 1 ? 's' : ''}</span></div>
        <button class="btn small primary" data-leak-drill="${esc(s.set)}#${esc(s.slot)}">Drill spot</button>
        <button class="btn small" data-leak-misses="${esc(s.set)}#${esc(s.slot)}"${Object.keys(missesIn(s.set, s.slot)).length ? '' : ' disabled'}>Drill my misses</button></div></div>`).join('')}</div>` : '<p class="muted">No mistakes logged yet.</p>'}</div>
    <div class="card"><h2>By scenario</h2>${table(byScen, SCEN.map(s => s.id), k => SCEN_NAME[k])}</div>
    <div class="card"><h2>By stack</h2>${table(byStack, STACKS.map(String), k => k + 'bb')}</div>
    <div class="card"><h2>By hero position</h2>${table(byPos, POS, k => k)}</div>
    <div class="card"><h2>Drill log</h2><div class="muted">Latest 40 of ${tot}</div>${hist.slice(-40).reverse().map(e => `<div class="logrow"><span>${new Date(e.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>${Array.isArray(e.cards) && e.cards.length === 2 && e.cards.every(validCard) ? handCardsHTML(e.cards, 'mini') : ''}<span class="grow">${esc(setName(e.set))} · ${esc(P.prettyKey(e.slot))} · <b>${esc(e.hand)}</b> ${e.help ? 'answer shown' : esc(e.action)}${e.roll ? ' @' + e.roll : ''} · ${GRADE[e.mode] || e.mode}</span><b style="color:${e.correct ? 'var(--ok)' : 'var(--bad)'}">${e.correct ? '✓' : '✗'}</b></div>`).join('')}</div>`;
  $('#sset').onchange = e => { statsSet = e.target.value; trendSpot = null; renderStats(); };
  document.querySelectorAll('#v-stats details[data-fold]').forEach(d => d.addEventListener('toggle', () => { foldOpen[d.dataset.fold] = d.open; }));
  foldStatsCards();
  document.querySelectorAll('#v-stats [data-hf]').forEach(sl => sl.addEventListener('change', () => { handFilter[sl.dataset.hf] = sl.value; foldOpen.across = true; renderStats(); }));
  document.querySelectorAll('#v-stats details[data-hand]').forEach(d => d.addEventListener('toggle', () => { foldOpen['hand' + d.dataset.hand] = d.open; }));
  document.querySelectorAll('#v-stats details[data-pattern]').forEach(d => d.addEventListener('toggle', () => { const x = patternsShown[+d.dataset.pattern]; if (x) foldOpen['pat' + x.type + x.ctx] = d.open; }));
  document.querySelectorAll('#v-stats details[data-errtype]').forEach(d => d.addEventListener('toggle', () => { foldOpen['err' + d.dataset.errtype] = d.open; }));
  if (trendSpot && !trendSpots(hist).some(x => x.k === trendSpot)) trendSpot = null;
  drawTrend(hist);
  const tb = $('[data-trouble-drill]'); if (tb) tb.onclick = () => startTroubleDrill(statsScope());
}
$('#v-stats').addEventListener('click', e => {
  const tc = e.target.closest('[data-trend]');
  if (tc) { trendSpot = tc.dataset.trend || null; return renderStats(); }
  if (e.target.closest('[data-across-drill]')) return startListDrill(acrossItems, 'across');
  const hd = e.target.closest('[data-hand-drill]'); if (hd) return startListDrill(handItems[hd.dataset.handDrill] || [], 'across');
  const pd = e.target.closest('[data-pattern-drill]');
  if (pd) { const x = patternsShown[+pd.dataset.patternDrill]; if (x) return startContextDrill(x.ctx, x.type, `${P.ERR_NAME[x.type]} · ${ctxLabel(x.ctx)}`); return; }
  const cd = e.target.closest('[data-ctx-drill]');
  if (cd) { const [t, k] = cd.dataset.ctxDrill.split('#'); return startContextDrill(k, t, `${P.ERR_NAME[t]} · ${ctxLabel(k)}`); }
  const dr = e.target.closest('[data-leak-drill],[data-leak-misses]');
  if (dr) {
    const [sid, key] = (dr.dataset.leakDrill || dr.dataset.leakMisses).split('#');
    if (!setById(sid)) { toast('That set was deleted'); return; }
    return startSpotDrill(sid, key, dr.dataset.leakDrill ? 'spot' : 'misses');
  }
  const b = e.target.closest('[data-leak]'); if (!b) return;
  const [sid, key] = b.dataset.leak.split('#');
  if (!setById(sid)) { toast('That set was deleted'); return; }
  gotoSlot(sid, key);
});

// =====================================================================
// MORE: backup, theme
// =====================================================================
// =====================================================================
// UPDATES: check on every open / return to the app; apply automatically (never mid-drill).
// =====================================================================
let swReg = null, updateWaiting = false;
async function latestBuild() { // the server's current build number, read from sw.js, bypassing every cache
  const t = await (await fetch('sw.js?check=' + Date.now(), { cache: 'no-store' })).text();
  const m = t.match(/pfd-v(\d+)/); return m ? +m[1] : null;
}
function applyUpdate() { reloading = true; location.reload(); }
function showUpdateBar() {
  updateWaiting = true;
  if ($('#updBar')) return;
  const b = document.createElement('button'); b.id = 'updBar'; b.className = 'updbar';
  b.textContent = 'Update ready — tap to apply (your ranges are kept)';
  b.onclick = applyUpdate; document.body.appendChild(b);
}
async function setupUpdates() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadForUpdate(); });
  try { swReg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }); } catch (e) { return; }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  window.addEventListener('pageshow', e => { if (e.persisted) checkForUpdate(); });
  checkForUpdate();
}
let reloading = false, checking = false;
function reloadForUpdate() {
  if (reloading) return;
  if (drill.phase === 'play') return showUpdateBar(); // never wipe a session in progress
  reloading = true; location.reload();
}
/* Doesn't rely on the 'controllerchange' event alone (WebKit may not fire it): asks the server which build is
   current, installs it, waits until it's active, then reloads. Guarded so a host serving mismatched files
   can't cause a reload loop (at most one automatic reload per target build per session). */
async function checkForUpdate() {
  if (!swReg || checking || reloading) return;
  checking = true;
  try {
    const n = await latestBuild();
    if (!n || n <= APP_BUILD) return;
    if (sessionStorage.getItem('pfdReloadFor') === String(n)) return;
    try { await swReg.update(); } catch (e) { /* still try below */ }
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (!swReg.installing && !swReg.waiting && swReg.active && (await caches.keys()).includes('pfd-v' + n)) break;
      await new Promise(r => setTimeout(r, 300));
    }
    try { sessionStorage.setItem('pfdReloadFor', String(n)); } catch (e) { /* ignore */ }
    reloadForUpdate();
  } catch (e) { /* offline: try again next time */ } finally { checking = false; }
}
async function forceRefresh() {
  // Data lives in localStorage, which this does not touch.
  const btn = $('[data-x=force]'); if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }
  try {
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k); // drop the offline copy
    const reg = swReg || ('serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null);
    if (reg) {
      await reg.update(); // fetch sw.js from the server; installs a newer build if there is one
      const nw = reg.installing || reg.waiting;
      if (nw) await new Promise(r => { nw.addEventListener('statechange', () => { if (nw.state === 'activated' || nw.state === 'redundant') r(); }); setTimeout(r, 10000); });
    }
    // Re-download the app files. While the service worker is in control these go through it (always revalidated);
    // cache: 'reload' also replaces any copy in the browser's own HTTP cache.
    await Promise.all(['./', 'index.html', 'styles.css', 'core.js', 'app.js', 'manifest.webmanifest'].map(u => fetch(u, { cache: 'reload' })));
  } catch (e) { /* reload anyway */ }
  location.reload();
}

function renderMore() {
  const nSlots = lib.sets.reduce((s, x) => s + Object.keys(x.slots).length, 0);
  $('#v-more').innerHTML = `<div class="card"><h2>Backup & transfer</h2>
      <p class="muted">Everything lives on this phone only (${lib.sets.length} sets, ${nSlots} slots, ${lib.history.length} logged hands). The JSON export is your backup — it includes drill history.</p>
      <div class="row"><button class="btn primary" data-x="export">Export library (.json)</button><button class="btn" data-x="import">Import library…</button></div>
      <input type="file" id="file" accept="application/json,.json,text/plain" hidden></div>
    <div class="card" id="verCard"><h2>App version</h2>
      <div>This phone is running <b data-build-now>build ${APP_BUILD}</b>. <span id="verStatus" class="muted">Checking the server…</span></div>
      <p class="muted">Updates install automatically when you open the app. If something looks out of date, Force refresh re-downloads the app. Your ranges and history are not affected.</p>
      <div class="row"><button class="btn" data-x="force">Force refresh</button></div></div>
    <div class="card"><h2>Drill</h2><div class="row between"><span>Trouble Spot warnings</span>
      <div class="seg" data-trouble-toggle>${[[true, 'On'], [false, 'Off']].map(([v, l]) => `<button data-trouble-set="${v}" class="${lib.settings.trouble === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <p class="muted">Flags hands you keep missing in a spot before you act (Practice mode only). The Stats page lists them either way.</p>
      <div class="row between" style="margin-top:10px"><span>Vibrate on a wrong answer</span>
      <div class="seg" data-vib-toggle>${[[true, 'On'], [false, 'Off']].map(([v, l]) => `<button data-vib-set="${v}" class="${lib.settings.vibrate === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <p class="muted">A short buzz when you get one wrong; nothing when you're right.</p></div>
    <div class="card"><h2>Appearance</h2><div class="seg" style="display:inline-flex">${['auto', 'dark', 'light'].map(t => `<button data-theme="${t}" class="${lib.settings.theme === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></div>
    <div class="card"><h2>Danger zone</h2><button class="btn danger" data-x="wipe">Erase everything on this device</button></div>
    <p class="muted" style="text-align:center">Preflop Drill · <b data-build>build ${APP_BUILD}</b> · works offline · no account</p>`;
  $('#file').onchange = onImportFile;
  latestBuild().then(n => {
    const el = $('#verStatus'); if (!el) return;
    if (n === null) el.textContent = '';
    else if (n > APP_BUILD) { el.innerHTML = `<b style="color:var(--warn)">Build ${n} is available.</b>`; $('[data-x=force]').classList.add('primary'); $('[data-x=force]').textContent = `Update to build ${n}`; }
    else el.textContent = '✓ Up to date.';
  }).catch(() => { const el = $('#verStatus'); if (el) el.textContent = 'Offline — can’t check right now.'; });
}
function exportLibrary() {
  const json = JSON.stringify(P.serialize(lib), null, 1);
  const name = `preflop-library-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([json], { type: 'application/json' });
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    navigator.share({ files: [file], title: name }).catch(err => { if (err.name !== 'AbortError') download(blob, name); });
  } else download(blob, name);
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
function onImportFile(e) {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  f.text().then(txt => {
    let r;
    try { r = P.deserialize(JSON.parse(txt), uid); } catch (err) { r = { errors: ['Not valid JSON: ' + err.message] }; }
    if (r.errors.length) {
      return openModal(`<h2>Import rejected</h2><p class="muted">Nothing was changed. Fix these ${r.errors.length} item(s) in the file and try again:</p>
        <div class="err" style="max-height:50vh;overflow:auto">${r.errors.map(esc).join('<br>')}</div><button class="btn" data-close style="margin-top:8px">OK</button>`);
    }
    const n = r.sets.reduce((s, x) => s + Object.keys(x.slots).length, 0);
    const upd = r.sets.filter(x => setById(x.id)), add = r.sets.filter(x => !setById(x.id));
    openModal(`<h2>Import library</h2><p>${r.sets.length} set(s), ${n} slots, ${r.history.length} logged hands. All valid.</p>
      <p class="muted"><b>Import</b> updates the ${upd.length} set(s) you already have (matched by their ID — names, stack and the slots in the file) and adds ${add.length} new one(s). Nothing is deleted: slots and history not in the file are kept, and history stays attached.</p>
      <div class="list">${P.sortSets(r.sets).map(x => `<div class="item"><span class="grow">${esc(x.name)}</span><span class="muted">${Object.keys(x.slots).length} slots · ${setById(x.id) ? 'update' + (setById(x.id).name !== x.name ? ` (was “${esc(setById(x.id).name)}”)` : '') : 'new'}</span></div>`).join('')}</div>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="merge">Import</button><button class="btn" data-close>Cancel</button></div>
      <p class="muted" style="margin-top:14px">Or start over from this file — deletes your current library:</p>
      <button class="btn danger" id="rep">Replace everything</button>`, root => {
      $('#merge', root).onclick = () => {
        const res = mergeLibrary(r);
        save(); closeModal(); render(); toast(`Updated ${res.updated}, added ${res.added} set(s) — nothing deleted`);
      };
      $('#rep', root).onclick = async () => {
        if (!(await ask({ title: 'Replace everything?', message: 'Your current sets, ranges and history will be replaced by this file.', ok: 'Replace', danger: true }))) return;
        lib = { sets: r.sets, history: r.history, settings: { ...r.settings } }; normalizeSettings(lib); applyTheme();
        drill = { phase: 'setup' }; undoStack.length = 0; save(); closeModal(); render(); toast('Library replaced');
      };
    });
  });
}
/* Merge an imported library by set ID: existing sets are updated in place (name, stack, the slots in the file);
   new IDs are added; nothing is deleted; history entries not already present are added. */
function mergeLibrary(r) {
  let updated = 0, added = 0;
  for (const s of r.sets) {
    const ex = setById(s.id);
    if (ex) {
      ex.name = s.name; if (s.stackBb != null) ex.stackBb = s.stackBb;
      if (s.groupFromFile) ex.group = s.group;
      for (const [k, slot] of Object.entries(s.slots)) ex.slots[k] = slot;
      updated++;
    } else { lib.sets.push(s); added++; }
  }
  const sig = h => [h.t, h.set, h.slot, h.hand, h.action].join('|');
  const have = new Set(lib.history.map(sig));
  for (const h of r.history) if (!have.has(sig(h)) && setById(h.set)) lib.history.push(h);
  lib.history.sort((x, y) => x.t - y.t);
  return { updated, added };
}
$('#v-more').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.theme) { lib.settings.theme = b.dataset.theme; applyTheme(); save(); return renderMore(); }
  if (b.dataset.troubleSet) { lib.settings.trouble = b.dataset.troubleSet === 'true'; save(); return renderMore(); }
  if (b.dataset.vibSet) { lib.settings.vibrate = b.dataset.vibSet === 'true'; save(); if (lib.settings.vibrate && navigator.vibrate) { try { navigator.vibrate(120); } catch (err) { /* ignore */ } } return renderMore(); }
  switch (b.dataset.x) {
    case 'export': return exportLibrary();
    case 'force': return forceRefresh();
    case 'import': return $('#file').click();
    case 'wipe':
      if (!(await ask({ title: 'Erase everything?', message: 'ALL sets, ranges and drill history on this device will be deleted. Export first if you want a backup.', ok: 'Erase everything', danger: true }))) return;
      lib = freshLib(); drill = { phase: 'setup' }; undoStack.length = 0; applyTheme(); save(); render(); toast('Erased');
  }
});

// ---------- boot ----------
const booted = (async () => {
  hdb = await idbOpen();
  if (hdb && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); // ask the browser not to evict it
  await load(); applyTheme(); render();
  if (migrationNote) toast(migrationNote);
  setupUpdates();
})();
window.__tableHTML = (p, sc) => tableHTML(p, sc);
window.__app = { get lib() { return lib; }, booted, flushHistory: () => histChain, get historyInIdb() { return !!hdb && !lsHasHistory; }, idbCount: async () => (hdb ? (await idbReadAll()).length : -1), save, render, cardHTML, dealSpot: (setId, key, hand) => { if (drill.phase !== 'play') return; dealSpot({ setId, key }, HAND[hand]); }, APP_BUILD, latestBuild, get swReg() { return swReg; }, get updateWaiting() { return updateWaiting; }, get drill() { return drill; } };
