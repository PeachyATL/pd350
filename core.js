/* Preflop Drill — data core. Pure functions, no DOM. Works in the browser (window.PFD) and Node (require).
   Internal weights: integer units of 0.05 (20 units = 1.0), per hand [fold, call, raise, jam].
   0.85 is stored as 17 units — exact, never snapped. A hand absent from a slot = 100% fold.
   A slot absent from a set = EMPTY ("Not set"). */
(function (root) {
  'use strict';
  const RANKS = 'AKQJT98765432';
  const ACTS = ['fold', 'call', 'raise', 'jam'];
  const UNITS = 20;
  const STACKS = [5, 10, 12, 15, 17, 20, 25, 30, 40, 50, 60, 80, 100];
  const POS = ['EP1', 'EP2', 'EP3', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']; // 9-handed (EP1 added in build 14)
  const SCEN = [
    { id: 'open', name: 'Open' }, { id: 'vs_raise', name: 'vs Raise' }, { id: 'vs_3bet', name: 'vs 3-Bet' },
    { id: 'vs_4bet', name: 'vs 4-Bet' }, { id: 'vs_5bet', name: 'vs 5-Bet' }, { id: 'squeeze', name: 'Squeeze' },
  ];
  const SCEN_NAME = Object.fromEntries(SCEN.map(s => [s.id, s.name]));
  const FILL_ORDER = [2, 1, 3]; // raise, call, jam — left to right

  // ---- hands, anchored on grid coordinates ----
  const HANDS = [];
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
    const name = i === j ? RANKS[i] + RANKS[j] : i < j ? RANKS[i] + RANKS[j] + 's' : RANKS[j] + RANKS[i] + 'o';
    HANDS.push({ name, i, j, combos: i === j ? 6 : i < j ? 4 : 12, type: i === j ? 'p' : i < j ? 's' : 'o' });
  }
  const HAND = Object.fromEntries(HANDS.map(h => [h.name, h]));
  const FOLD = () => [UNITS, 0, 0, 0];
  const mix = (slot, h) => (slot && slot.u[h]) || FOLD();
  const isFold = u => !u || u[0] === UNITS;
  const played = u => UNITS - u[0];
  const w = units => +(units / UNITS).toFixed(2); // units -> decimal weight (exact for 0.05 steps)
  const fmtW = units => w(units).toFixed(2);

  // ---- slot keys ----
  function villainsFor(scen, hero) {
    const h = POS.indexOf(hero);
    if (h < 0) return [];
    switch (scen) {
      case 'open': return hero === 'BB' ? [] : ['-'];
      case 'vs_raise': case 'vs_4bet': return POS.filter((p, i) => i < h && p !== 'BB');
      case 'squeeze': return POS.filter((p, i) => i < h - 1 && p !== 'BB');
      case 'vs_3bet': case 'vs_5bet': return hero === 'BB' ? [] : POS.filter((p, i) => i > h);
    }
    return [];
  }
  const callersFor = (scen, vil, hero) => scen === 'squeeze' ? POS.slice(POS.indexOf(vil) + 1, POS.indexOf(hero)) : ['-'];
  const heroesFor = scen => POS.filter(h => villainsFor(scen, h).length);
  const slotKey = (stack, scen, hero, vil, caller) => [stack, scen, hero, vil || '-', caller || '-'].join('|');
  function parseKey(k) {
    const [st, scen, hero, vil, caller] = k.split('|');
    return { stack: +st, scen, hero, vil, caller };
  }
  function validKey(k) {
    const p = parseKey(k);
    return STACKS.includes(p.stack) && !!SCEN_NAME[p.scen] && villainsFor(p.scen, p.hero).includes(p.vil) &&
      callersFor(p.scen, p.vil, p.hero).includes(p.caller);
  }
  function prettyKey(k) {
    const p = parseKey(k);
    let s = p.hero;
    if (p.scen === 'squeeze') s += ` vs ${p.vil} raise + ${p.caller} call`;
    else if (p.vil !== '-') s += ` vs ${p.vil}`;
    return `${s} · ${SCEN_NAME[p.scen]} · ${p.stack}bb`;
  }
  function sortKeys(a, b) {
    const p = parseKey(a), q = parseKey(b);
    return p.stack - q.stack || SCEN.findIndex(s => s.id === p.scen) - SCEN.findIndex(s => s.id === q.scen) ||
      POS.indexOf(p.hero) - POS.indexOf(q.hero) || POS.indexOf(p.vil) - POS.indexOf(q.vil) || POS.indexOf(p.caller) - POS.indexOf(q.caller);
  }

  // ---- totals: always computed, never stored ----
  function totals(slot) {
    const t = [0, 0, 0, 0];
    for (const h of HANDS) { const u = mix(slot, h.name); for (let a = 0; a < 4; a++) t[a] += h.combos * u[a]; }
    return t.map(x => (x / UNITS / 1326) * 100); // percent
  }

  // ---- weights & text parsing ----
  function parseWeight(str) {
    const s = String(str).trim();
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) throw new Error(`weight "${s}" is not a number between 0 and 1`);
    const v = parseFloat(s);
    if (v < 0 || v > 1) throw new Error(`weight ${s} is outside [0, 1]`);
    const u = v * UNITS;
    if (Math.abs(u - Math.round(u)) > 1e-9) throw new Error(`weight ${s} is not a 0.05 step`);
    return Math.round(u);
  }
  function unitsFromNumber(v) { // for JSON values (numbers)
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`weight ${JSON.stringify(v)} is not a number`);
    if (v < 0 || v > 1) throw new Error(`weight ${v} is outside [0, 1]`);
    const u = v * UNITS;
    if (Math.abs(u - Math.round(u)) > 1e-6) throw new Error(`weight ${v} is not a 0.05 step`);
    return Math.round(u);
  }

  const ri = c => RANKS.indexOf(c);
  /* Expands a hand token. Exact names (AA, AKs, AKo) plus shorthand: AK (both), 22+, A2s+, KTo+, 77-55, A5s-A2s. */
  function expandSpec(spec) {
    const s = spec.trim();
    const R = '([AKQJTakqjt2-9])';
    let m;
    const up = c => c.toUpperCase();
    const mk = (a, b, t) => {
      if (a === b) return [RANKS[a] + RANKS[a]];
      const [hi, lo] = a < b ? [a, b] : [b, a];
      const base = RANKS[hi] + RANKS[lo];
      return t ? [base + t] : [base + 's', base + 'o'];
    };
    if ((m = s.match(new RegExp(`^${R}${R}([so]?)(\\+?)$`)))) {
      let a = ri(up(m[1])), b = ri(up(m[2])); const t = m[3], plus = m[4];
      if (a > b) [a, b] = [b, a];
      if (a === b) {
        if (t) throw new Error(`unknown hand "${spec}" (pairs have no s/o)`);
        if (!plus) return mk(a, a);
        const out = []; for (let k = a; k >= 0; k--) out.push(...mk(k, k)); return out;
      }
      if (!plus) return mk(a, b, t);
      const out = []; for (let k = b; k > a; k--) out.push(...mk(a, k, t)); return out;
    }
    if ((m = s.match(new RegExp(`^${R}${R}([so]?)-${R}${R}([so]?)$`)))) {
      let a1 = ri(up(m[1])), b1 = ri(up(m[2])), a2 = ri(up(m[4])), b2 = ri(up(m[5]));
      if (a1 > b1) [a1, b1] = [b1, a1];
      if (a2 > b2) [a2, b2] = [b2, a2];
      if (a1 === b1 && a2 === b2 && !m[3] && !m[6]) {
        const out = []; for (let k = Math.min(a1, a2); k <= Math.max(a1, a2); k++) out.push(...mk(k, k)); return out;
      }
      if (a1 !== a2 || a1 === b1 || m[3] !== m[6]) throw new Error(`unknown hand range "${spec}"`);
      const out = []; for (let k = Math.min(b1, b2); k <= Math.max(b1, b2); k++) out.push(...mk(a1, k, m[3])); return out;
    }
    throw new Error(`unknown hand "${spec}"`);
  }

  const ACTION_ALIASES = {
    call: 1, limp: 1, flat: 1, overcall: 1,
    raise: 2, open: 2, '3bet': 2, '4bet': 2, '5bet': 2, squeeze: 2, iso: 2,
    jam: 3, shove: 3, push: 3, allin: 3,
  };
  /* Parse text into per-action lists. Lines may start with "Raise:", "Call:", "Jam:" (else defaultAct).
     Returns { lists: {actIdx: {hand: units}}, errors: [string] }. Nothing is dropped silently. */
  function parseImportText(text, defaultAct) {
    const lists = {}; const errors = [];
    for (const rawLine of String(text).split(/\n|;/)) {
      let line = rawLine.trim(); if (!line) continue;
      let act = defaultAct;
      const pm = line.match(/^([A-Za-z][A-Za-z0-9 \-]*?)\s*:\s*(.*)$/);
      if (pm) {
        const alias = pm[1].toLowerCase().replace(/[\s\-]/g, '');
        if (alias in ACTION_ALIASES) { act = ACTION_ALIASES[alias]; line = pm[2]; }
        else if (/^(fold|f)$/.test(alias)) { errors.push(`"${pm[1]}:" — fold is implicit; list only Raise/Call/Jam`); continue; }
      }
      const list = (lists[act] ||= {});
      for (const tok of line.split(/[,\s]+/).filter(Boolean)) {
        const parts = tok.split(':');
        if (parts.length > 2) { errors.push(`"${tok}" — too many ":"`); continue; }
        let units = UNITS;
        if (parts.length === 2) {
          try { units = parseWeight(parts[1]); } catch (e) { errors.push(`"${tok}" — ${e.message}`); continue; }
        }
        let hands;
        try { hands = expandSpec(parts[0]); } catch (e) { errors.push(`"${tok}" — ${e.message}`); continue; }
        for (const h of hands) {
          if (h in list) errors.push(`"${h}" is listed more than once for ${ACTS[act]}`);
          else list[h] = units;
        }
      }
    }
    return { lists, errors };
  }

  /* Replace whole action lists in a slot. Returns { u, errors }. Does not mutate. */
  function applyActionLists(slot, lists) {
    const u = {}; const errors = [];
    for (const h of HANDS) {
      const cur = mix(slot, h.name).slice();
      for (const a of Object.keys(lists)) cur[+a] = lists[a][h.name] || 0;
      const sum = cur[1] + cur[2] + cur[3];
      if (sum > UNITS) {
        errors.push(`${h.name}: ${[1, 2, 3].filter(a => cur[a]).map(a => `${ACTS[a]} ${fmtW(cur[a])}`).join(' + ')} = ${fmtW(sum)} > 1`);
        continue;
      }
      cur[0] = UNITS - sum;
      if (!isFold(cur)) u[h.name] = cur;
    }
    return { u, errors };
  }

  function actionListText(slot, a) {
    return HANDS.filter(h => mix(slot, h.name)[a] > 0).map(h => {
      const x = mix(slot, h.name)[a];
      return x === UNITS ? h.name : `${h.name}:${fmtW(x)}`;
    }).join(', ');
  }
  function slotToText(slot) {
    return FILL_ORDER.map(a => `${ACTS[a][0].toUpperCase() + ACTS[a].slice(1)}: ${actionListText(slot, a)}`).join('\n');
  }

  // ---- anomalies: plays more than a strictly stronger hand of the same family ----
  function anomalies(slot) {
    const out = {};
    if (!slot) return out;
    for (const h of HANDS) {
      const p = played(mix(slot, h.name)); if (!p) continue;
      const stronger = [];
      // nearest stronger first, so the flag names the most relevant comparison (Q6s -> Q7s)
      if (h.type === 'p') for (let k = h.i - 1; k >= 0; k--) stronger.push(HANDS[k * 13 + k]);
      else if (h.type === 's') for (let k = h.j - 1; k > h.i; k--) stronger.push(HANDS[h.i * 13 + k]);
      else for (let k = h.i - 1; k > h.j; k--) stronger.push(HANDS[k * 13 + h.j]);
      for (const s of stronger) { const q = played(mix(slot, s.name)); if (q < p) { out[h.name] = { name: s.name, q }; break; } }
    }
    return out;
  }

  // ---- set metadata ----
  /* A set's stack: its stored stackBb, else the stack all its slots share, else the smallest stack in it, else null. */
  function setStack(set) {
    if (set.stackBb != null && STACKS.includes(+set.stackBb)) return +set.stackBb;
    const st = [...new Set(Object.keys(set.slots || {}).map(k => parseKey(k).stack))].sort((a, b) => a - b);
    return st.length ? st[0] : null;
  }
  /* Set groups: "A" or "B". Default for a set with no group: name starting with "*" -> B, else A. */
  const defaultGroup = name => (String(name).trimStart().startsWith('*') ? 'B' : 'A');
  const setGroup = set => (set.group === 'A' || set.group === 'B' ? set.group : defaultGroup(set.name));
  /* Set lists sort by stack (numerically), then by name — never by name alone. Sets with no stack go last. */
  function sortSets(sets) {
    return sets.slice().sort((a, b) => {
      const x = setStack(a), y = setStack(b);
      return (x == null ? Infinity : x) - (y == null ? Infinity : y) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true });
    });
  }

  // ---- Trouble Spots: derived from drill history, nothing extra stored ----
  /* A trouble record is per spot-hand: set id + slot key + hand.
     Miss = an action the CURRENT range never plays for that hand (the RNG-Off definition), whatever mode it was drilled in.
     Flag (evaluated on a miss): >= 3 misses AND accuracy <= 50% over >= 4 attempts, OR the last 2 attempts both missed.
     Clear: 3 correct in a row while flagged. After a clear only a new miss can re-flag it.
     getMix(setId, slotKey, hand) -> [f,c,r,j] or null (slot gone). Returns Map key -> state. */
  function troubleKey(set, slot, hand) { return set + '#' + slot + '#' + hand; }
  function troubleMap(history, getMix) {
    const out = new Map();
    for (const e of history) {
      const u = getMix(e.set, e.slot, e.hand); const a = ACTS.indexOf(e.action);
      if (!u || (a < 0 && !e.help)) continue; // e.help: the answer was shown (build 32) — counts as a miss
      const k = troubleKey(e.set, e.slot, e.hand);
      let st = out.get(k);
      if (!st) out.set(k, st = { set: e.set, slot: e.slot, hand: e.hand, attempts: 0, misses: 0, streak: 0, missStreak: 0, flagged: false, everFlagged: false, cleared: false, clearedAt: null, last: 0, reopens: 0, firstMiss: null });
      const miss = !!e.help || u[a] === 0;
      st.attempts++; st.last = e.t;
      if (miss) {
        st.misses++; st.streak = 0; st.missStreak++; if (st.firstMiss === null) st.firstMiss = e.t;
        const bad = st.misses >= 3 && st.attempts >= 4 && st.misses / st.attempts >= 0.5;
        if (!st.flagged && (bad || st.missStreak >= 2)) { if (st.cleared) st.reopens++; st.flagged = true; st.everFlagged = true; st.cleared = false; } // build 37: a cleared spot flagged again = reopened
      } else {
        st.streak++; st.missStreak = 0;
        if (st.flagged && st.streak >= 3) { st.flagged = false; st.cleared = true; st.clearedAt = e.t; }
      }
    }
    return out;
  }

  // ---- library JSON (spec format, version 1) ----
  function serialize(lib) {
    return {
      version: 1,
      app: 'preflop-drill',
      exportedAt: new Date().toISOString(),
      sets: lib.sets.map(s => ({
        id: s.id, name: s.name, created: s.created, group: setGroup(s), stack_bb: setStack(s),
        slots: Object.keys(s.slots).sort(sortKeys).map(k => {
          const p = parseKey(k); const sl = s.slots[k];
          const o = { stack_bb: p.stack, scenario: p.scen, hero: p.hero, villain: p.vil === '-' ? null : p.vil };
          if (p.scen === 'squeeze') o.caller = p.caller;
          if (sl.facing && sl.facing !== 'auto') o.facing = sl.facing;
          if (sl.verified && sl.verified.length) o.verified = sl.verified.slice();
          o.actions = {};
          for (const a of FILL_ORDER) {
            o.actions[ACTS[a]] = {};
            for (const h of HANDS) { const x = mix(sl, h.name)[a]; if (x) o.actions[ACTS[a]][h.name] = w(x); }
          }
          return o;
        }),
      })),
      history: lib.history || [],
      settings: lib.settings || {},
    };
  }

  /* Validates everything first. Returns { sets, history, settings, errors }. Caller refuses if errors.length. */
  function deserialize(data, newId) {
    const errors = [];
    if (!data || typeof data !== 'object' || !Array.isArray(data.sets)) return { errors: ['Not a library file: no "sets" array.'] };
    if (data.version !== undefined && data.version !== 1) errors.push(`Unsupported version ${data.version}.`);
    const sets = data.sets.map((s, si) => {
      const name = String((s && s.name) || `Set ${si + 1}`);
      const where = `Set "${name}"`;
      const slots = {};
      (Array.isArray(s.slots) ? s.slots : []).forEach((o, i) => {
        const vil = o.villain == null ? '-' : String(o.villain);
        const caller = o.scenario === 'squeeze' ? (o.caller == null ? '' : String(o.caller)) : '-';
        const k = slotKey(o.stack_bb, o.scenario, o.hero, vil, caller);
        const at = `${where}, slot ${i + 1} (${o.stack_bb}bb ${o.scenario} ${o.hero}${vil !== '-' ? ' vs ' + vil : ''}${o.scenario === 'squeeze' ? ' caller ' + (caller || '?') : ''})`;
        if (!validKey(k)) { errors.push(`${at}: invalid stack/scenario/position combination`); return; }
        if (slots[k]) { errors.push(`${at}: duplicate slot`); return; }
        const lists = {};
        for (const [an, hands] of Object.entries(o.actions || {})) {
          const a = ACTS.indexOf(an);
          if (a < 1) { errors.push(`${at}: unknown action "${an}"`); continue; }
          lists[a] = {};
          for (const [h, v] of Object.entries(hands || {})) {
            if (!HAND[h]) { errors.push(`${at}: unknown hand "${h}"`); continue; }
            try { lists[a][h] = unitsFromNumber(v); } catch (e) { errors.push(`${at}: ${h} ${an} — ${e.message}`); }
          }
        }
        const res = applyActionLists(null, lists);
        res.errors.forEach(e => errors.push(`${at}: ${e}`));
        const facing = ['raise', 'jam'].includes(o.facing) ? o.facing : 'auto';
        const verified = Array.isArray(o.verified) ? o.verified.filter(h => HAND[h]) : [];
        slots[k] = { u: res.u, facing, verified, updated: Date.now() };
      });
      const stackBb = STACKS.includes(+s.stack_bb) ? +s.stack_bb : null; // set metadata; derived from slots when absent
      // group: kept when the file has one; otherwise a name starting with "*" is Group B, everything else Group A
      const hasGroup = s.group === 'A' || s.group === 'B';
      return { id: s.id ? String(s.id) : newId(), name, created: s.created || Date.now(), group: hasGroup ? s.group : defaultGroup(name), groupFromFile: hasGroup, stackBb, slots };
    });
    const history = Array.isArray(data.history) ? data.history.filter(e => e && e.set && e.slot && e.hand) : [];
    return { sets, history, settings: data.settings && typeof data.settings === 'object' ? data.settings : {}, errors };
  }

  // ---- drill: dealing, grading, presentation ----
  /* Related neighbours of a hand: grid neighbours OF THE SAME TYPE (suited-suited, offsuit-offsuit, pair-pair),
     i.e. next kicker or next top card, plus its suited/offsuit twin. Crossing the diagonal is not a relation. */
  const NEIGH = HANDS.map(h => {
    const out = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const i = h.i + di, j = h.j + dj;
      if ((di || dj) && i >= 0 && i < 13 && j >= 0 && j < 13 && HANDS[i * 13 + j].type === h.type) out.push(i * 13 + j);
    }
    if (h.type !== 'p') out.push(h.j * 13 + h.i); // twin: AKs <-> AKo
    return out;
  });
  /* Deal weights per hand.
     'range'  : combos x played weight — only hands the range plays (Fold is never correct).
     'border' : every hand the range plays (all its combos, so mixed-fold parts count too) PLUS pure-fold hands
                touching a played hand on the grid (8 neighbours) — the close fold decisions.
     'all'    : every hand by combos — real deal frequency, mostly folds. */
  function dealWeights(slot, mode = 'range') {
    if (mode === 'all') return HANDS.map(h => h.combos * UNITS);
    if (mode !== 'border') return HANDS.map(h => h.combos * played(mix(slot, h.name)));
    const isPlayed = HANDS.map(h => played(mix(slot, h.name)) > 0);
    return HANDS.map((h, idx) => (isPlayed[idx] || NEIGH[idx].some(n => isPlayed[n]) ? h.combos * UNITS : 0));
  }
  function dealHand(slot, rnd = Math.random, mode = 'range') {
    const ws = dealWeights(slot, mode); const tot = ws.reduce((a, b) => a + b, 0);
    if (!tot) return null;
    let r = rnd() * tot;
    for (let i = 0; i < ws.length; i++) { if ((r -= ws[i]) < 0) return HANDS[i]; }
    return HANDS[HANDS.length - 1];
  }
  /* Real-frequency session deck for one slot: k deals whose ACTION mix matches the range's totals
     (combos x weight / 1326). Counts per action = k x share, rounded so the expected value is exact and the
     total is exactly k (systematic sampling over the fractional parts). Within an action, hands are drawn
     by combos x that action's weight, so mixed hands appear in each action's pool at their true rate.
     Returns [{ hand, a }] in random order (a = the action pool it was drawn from). */
  /* Edge hands: mixed hands, played hands with a folded neighbour, fold hands with a played neighbour (see NEIGH). */
  function edgeHands(slot) {
    const p = HANDS.map(h => played(mix(slot, h.name)));
    const out = new Set();
    HANDS.forEach((h, idx) => {
      if (p[idx] > 0 && p[idx] < UNITS) { out.add(h.name); return; }
      if (NEIGH[idx].some(n => (p[n] > 0) !== (p[idx] > 0))) out.add(h.name);
    });
    return out;
  }
  /* edgeBoost multiplies edge hands' weight WITHIN each action pool; the action counts are unaffected. */
  function stratifiedDeals(slot, k, rnd = Math.random, edgeBoost = 1) {
    const edge = edgeBoost !== 1 ? edgeHands(slot) : null;
    const w = [0, 1, 2, 3].map(a => HANDS.map(h => h.combos * mix(slot, h.name)[a] * (edge && edge.has(h.name) ? edgeBoost : 1)));
    const share = [0, 1, 2, 3].map(a => HANDS.reduce((s, h) => s + h.combos * mix(slot, h.name)[a], 0));
    const tot = w.map(x => x.reduce((s, v) => s + v, 0));
    const all = share.reduce((s, v) => s + v, 0);
    const exact = share.map(t => (t / all) * k); // action mix from the TRUE range, never from boosted weights
    const counts = exact.map(Math.floor);
    const start = rnd(); let acc = 0;
    for (let a = 0; a < 4; a++) { const lo = acc; acc += exact[a] - counts[a]; counts[a] += Math.ceil(acc - start - 1e-12) - Math.ceil(lo - start - 1e-12); }
    const out = [];
    for (let a = 0; a < 4; a++) for (let n = 0; n < counts[a]; n++) {
      let r = rnd() * tot[a], i = 0;
      while (i < HANDS.length - 1 && (r -= w[a][i]) >= 0) i++;
      out.push({ hand: HANDS[i], a });
    }
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }
  /* RNG bands 1..100. low: aggressive actions take the low numbers (jam, raise, call, fold). high: reversed. */
  function rngBands(u, mode) {
    const order = mode === 'low' ? [3, 2, 1, 0] : [0, 1, 2, 3];
    const bands = []; let lo = 1;
    for (const a of order) { if (!u[a]) continue; const hi = lo + u[a] * 5 - 1; bands.push({ a, lo, hi }); lo = hi + 1; }
    return bands;
  }
  function grade(u, a, mode, roll) {
    if (mode === 'off') return u[a] > 0;
    const b = rngBands(u, mode).find(b => roll >= b.lo && roll <= b.hi);
    return !!b && b.a === a;
  }

  /* Error type of a wrong answer (build 31). Actions rank fold < call < raise < jam. The choice is compared with what the
     range allows: below everything allowed = too passive (Fold → Overfolding, otherwise Insufficient aggression); above
     everything allowed = too aggressive (Call → Overcalling, otherwise Excessive aggression); in between (e.g. Raise when only
     Fold or Jam is allowed) it is judged against the most frequent allowed action (a tie counts the less aggressive one).
     With RNG grading, picking an action that IS in the mix but not the one the roll called for is 'RNG' (execution), kept apart.
     Returns null for a correct answer. Incorrect sizing does not exist here: the app has no size choices (placeholder only). */
  const ERR_NAME = { OF: 'Overfolding', OC: 'Overcalling', EA: 'Excessive aggression', IA: 'Insufficient aggression', RNG: 'RNG execution', SZ: 'Incorrect sizing' };
  function errorType(u, a, mode, roll) {
    if (grade(u, a, mode, roll)) return null;
    if (u[a] > 0) return 'RNG';
    const allowed = [0, 1, 2, 3].filter(i => u[i] > 0); if (!allowed.length) return null;
    const lower = allowed.some(i => i < a), higher = allowed.some(i => i > a);
    let tooAggro = lower && !higher;
    if (lower && higher) { const top = allowed.reduce((b, i) => (u[i] > u[b] ? i : b)); tooAggro = top < a; }
    if (tooAggro) return a === 1 ? 'OC' : 'EA';
    return a === 0 ? 'OF' : 'IA';
  }

  /* Which error types were POSSIBLE on a hand (build 33), given the actions on the buttons: the opportunity-based
     denominators for error rates. Overfolding: fold was wrong. Overcalling: call was wrong and fold allowed.
     Excessive aggression: a raise/jam was wrong with something less aggressive allowed. Insufficient aggression:
     call/raise was wrong with something more aggressive allowed. */
  function errorOpps(u, acts) {
    const allowed = [0, 1, 2, 3].filter(i => u[i] > 0), o = { OF: false, OC: false, EA: false, IA: false };
    for (const a of acts) {
      if (u[a] > 0) continue;
      const lower = allowed.some(i => i < a), higher = allowed.some(i => i > a);
      if (a === 0) o.OF = true;
      if (a === 1 && lower) o.OC = true;
      if (a >= 2 && lower) o.EA = true;
      if ((a === 1 || a === 2) && higher) o.IA = true;
    }
    return o;
  }
  /* Stack bands for comparing spots (agreed with the user): ≤10 · 12–17 · 20–30 · 40–60 · 80–100. */
  const STACK_BANDS = [[0, 10, '≤10bb'], [11, 17, '12–17bb'], [18, 30, '20–30bb'], [31, 60, '40–60bb'], [61, 1000, '80–100bb']];
  const stackBand = st => (STACK_BANDS.find(([lo, hi]) => st >= lo && st <= hi) || STACK_BANDS[STACK_BANDS.length - 1])[2];

  /* Leak patterns (build 36, Phase 3; spec §7–8). recs: one per answer, already classified:
     { t, sess, err (OF/OC/EA/IA, or null when right), opps: {OF,OC,EA,IA}, ctx (string), hand, action, u, est, indep }.
     Only independent answers (normal drills and tests, not targeted re-drills) count. A pattern is one error direction
     in one context. Stages: Emerging (≥3 errors in ≥10 chances), Confirmed (≥5 in ≥20 chances, errors in ≥2 sessions),
     Improving (a pattern whose last `recent` chances have at most half the earlier error rate). Thresholds adjustable. */
  const PATTERN_RULES = { emergingErr: 3, emergingOpp: 10, confErr: 5, confOpp: 20, confSess: 2, recent: 20 };
  function leakPatterns(recs, rules = PATTERN_RULES) {
    const R = { ...PATTERN_RULES, ...rules }, g = new Map();
    const sorted = recs.filter(r => r.indep).sort((a, b) => a.t - b.t);
    for (const r of sorted) for (const type of ['OF', 'OC', 'EA', 'IA']) {
      if (!r.opps[type]) continue;
      const k = type + '|' + r.ctx;
      const x = g.get(k) || { type, ctx: r.ctx, chances: [] }; g.set(k, x);
      x.chances.push({ t: r.t, bad: r.err === type, sess: r.sess, hand: r.hand, action: r.action, u: r.u, est: r.est, key: r.key });
    }
    const out = [];
    for (const x of g.values()) {
      const c = x.chances, n = c.length, bad = c.filter(y => y.bad), k = bad.length;
      if (!k) continue;
      const sess = new Set(bad.map(y => y.sess)).size;
      let stage = k >= R.confErr && n >= R.confOpp && sess >= R.confSess ? 'confirmed' : k >= R.emergingErr && n >= R.emergingOpp ? 'emerging' : null;
      if (!stage) continue;
      const recent = c.slice(-R.recent), early = c.slice(0, -R.recent);
      const rate = a => (a.length ? a.filter(y => y.bad).length / a.length : 0);
      const improving = early.length >= R.emergingOpp && recent.length >= R.emergingOpp && rate(recent) <= rate(early) / 2;
      const hands = {};
      for (const y of c) { const h = (hands[y.hand] ||= { hand: y.hand, n: 0, bad: 0, chose: {}, u: y.u, items: new Set() }); h.n++; if (y.bad) { h.bad++; h.chose[y.action] = (h.chose[y.action] || 0) + 1; h.u = y.u; h.items.add(y.key); } }
      out.push({ type: x.type, ctx: x.ctx, stage, improving, n, k, sessions: sess, right: 1 - k / n, recentRight: 1 - rate(recent), recentN: recent.length,
        first: bad[0].t, last: bad[k - 1].t, est: c.some(y => y.est),
        hands: Object.values(hands).filter(h => h.bad).sort((a, b) => b.bad - a.bad || b.bad / b.n - a.bad / a.n).map(h => ({ ...h, items: [...h.items] })) });
    }
    const rank = p => (p.stage === 'confirmed' ? 0 : 1) + (p.improving ? 2 : 0);
    return out.sort((a, b) => rank(a) - rank(b) || a.right - b.right || b.n - a.n);
  }

  const round1 = x => Math.round(x * 10) / 10;
  function openSize(pos, S) { if (pos === 'SB') return S <= 25 ? 2.5 : 3; return S <= 15 ? 2 : S <= 25 ? 2.1 : S <= 40 ? 2.2 : 2.5; }
  /* Builds the action sequence before hero acts. Returns { steps, pot, toCall, contrib, facingAllIn, lastAggressor }. */
  function buildScript(key, slot) {
    const p = parseKey(key); const S = p.stack; const H = p.hero, V = p.vil, C = p.caller;
    const contrib = Object.fromEntries(POS.map(x => [x, 0])); contrib.SB = 0.5; contrib.BB = 1;
    const ante = 1; const steps = []; let bet = 1; let facingAllIn = false;
    const between = (a, b) => POS.slice(POS.indexOf(a) + 1, b ? POS.indexOf(b) : POS.length);
    const before = b => POS.slice(0, POS.indexOf(b));
    const fold = list => { for (const x of list) if (x !== H && x !== V && x !== C) steps.push({ pos: x, act: 'fold' }); };
    const hasAggro = slot && HANDS.some(h => { const u = mix(slot, h.name); return u[2] || u[3]; });
    const facing = (slot && slot.facing) || 'auto';
    const put = (pos, to, act) => { contrib[pos] = to; bet = Math.max(bet, to); steps.push({ pos, act, amt: to }); };
    const heroRaise = (to, act) => put(H, round1(Math.min(to, S * 0.6)), act);
    // the final villain aggression is the spot hero is facing
    const finalAggro = (pos, to, act) => {
      let jam = facing === 'jam' || (facing === 'auto' && (to >= S * 0.45 || ((p.scen === 'vs_raise' || p.scen === 'squeeze') && S <= 15 && !hasAggro)));
      if (facing === 'raise') jam = false;
      if (p.scen === 'vs_5bet' && facing !== 'raise') jam = true;
      if (jam || to >= S) { put(pos, S, 'jam'); facingAllIn = true; } else put(pos, round1(to), act);
    };
    switch (p.scen) {
      case 'open': fold(before(H)); break;
      case 'vs_raise': fold(before(V)); finalAggro(V, openSize(V, S), 'raise'); fold(between(V, H)); break;
      case 'squeeze': {
        fold(before(V)); const o = openSize(V, S); finalAggro(V, o, 'raise');
        fold(between(V, C)); put(C, Math.min(bet, S), facingAllIn ? 'call-allin' : 'call'); fold(between(C, H)); break;
      }
      case 'vs_3bet': {
        fold(before(H)); const o = openSize(H, S); put(H, o, 'raise'); fold(between(H, V));
        const ip = !['SB', 'BB'].includes(V); finalAggro(V, o * (ip ? 3 : 4), '3bet'); fold(between(V)); break;
      }
      case 'vs_4bet': {
        fold(before(V)); const o = openSize(V, S); put(V, o, 'raise'); fold(between(V, H));
        const ip = !['SB', 'BB'].includes(H); heroRaise(o * (ip ? 3 : 4), '3bet'); fold(between(H));
        finalAggro(V, contrib[H] * 2.3, '4bet'); break;
      }
      case 'vs_5bet': {
        fold(before(H)); const o = openSize(H, S); put(H, o, 'raise'); fold(between(H, V));
        const ip = !['SB', 'BB'].includes(V); const t = round1(Math.min(o * (ip ? 3 : 4), S * 0.35)); put(V, t, '3bet'); fold(between(V));
        heroRaise(t * 2.3, '4bet'); finalAggro(V, S, '5bet'); break;
      }
    }
    const pot = round1(ante + POS.reduce((s, x) => s + contrib[x], 0));
    return { steps, pot, toCall: round1(Math.min(bet, S) - contrib[H]), contrib, facingAllIn, stack: S, ante };
  }

  const PFD = {
    RANKS, ACTS, UNITS, STACKS, POS, SCEN, SCEN_NAME, FILL_ORDER, HANDS, HAND, FOLD, mix, isFold, played, w, fmtW,
    villainsFor, callersFor, heroesFor, slotKey, parseKey, validKey, prettyKey, sortKeys, totals,
    parseWeight, expandSpec, parseImportText, applyActionLists, actionListText, slotToText, anomalies,
    serialize, deserialize, setStack, sortSets, setGroup, defaultGroup, troubleKey, troubleMap, dealWeights, dealHand, stratifiedDeals, edgeHands, rngBands, grade, errorType, ERR_NAME, errorOpps, STACK_BANDS, stackBand, PATTERN_RULES, leakPatterns, buildScript,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PFD; else root.PFD = PFD;
})(typeof window !== 'undefined' ? window : globalThis);
