// 2026 NFR Fantasy Rodeo — all pages render from data.json
const $ = s => document.querySelector(s);
const fmt = n => '$' + (n < 100 && n % 1 ? n.toFixed(2) : Math.round(n).toLocaleString());
const COLORS = ['#d4a853', '#5fa8d3', '#e07a5f', '#7fb069', '#b48ead', '#f2cc8f', '#81b29a'];
let D, DRAFT = null, DB = null, LOCAL = false, DRAFT_SEL = { ev: null, name: null }, DRAFT_MSG = '';
const DRAFTS = { real: null };
const MODE = 'real';
const PATHS = { real: 'draft/state' };
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DRAFT_ON = () => DB || LOCAL;
function draftPicks() { // from the draft in use (real or practice), once it has picks
  if (!DRAFT || !DRAFT.log || !DRAFT.log.length) return null;
  const out = {}; for (const p of P()) out[p] = {};
  for (const l of DRAFT.log) if (out[l.p]) out[l.p][l.ev] = l.n;
  return out;
}
function picksOf(p) { const d = draftPicks(); return d ? d[p] : D.players[p].picks; }

fetch('data.json?' + Date.now()).then(r => { if (!r.ok) throw 0; return r.json(); }).then(d => { D = d; route(); startDraftStore(); })
  .catch(() => { $('#main').innerHTML = '<div class="empty">Scores did not load. Pull down to refresh, or try again in a minute.</div>'; });

// ---------- draft storage: Claude page database, or this device; never on the public site ----------
const EMPTY = () => ({ order: [], log: [], started: false });
function useLocal() {
  if (/github\.io$/.test(location.hostname)) return; // public site: no draft page
  LOCAL = true;
  for (const m of ['real']) { let v = null; try { v = JSON.parse(localStorage.getItem('nfrDraft_' + m)); } catch (e) {} DRAFTS[m] = v || EMPTY(); }
  DRAFT = DRAFTS[MODE]; route(true);
}
async function startDraftStore() {
  let db = null;
  try { if (window.claude && window.claude.use) db = await window.claude.use('db'); } catch (e) {}
  if (!db) return useLocal();
  DB = db;
  const timer = setTimeout(() => { if (!DRAFTS.real) { DRAFT_MSG = 'Draft data is slow to load. Check your connection.'; route(true); } }, 10000);
  for (const m of ['real']) {
    db.doc(PATHS[m]).onSnapshot(snap => {
      if (!snap.metadata.fromCache) { clearTimeout(timer); DRAFT_MSG = ''; }
      DRAFTS[m] = snap.exists ? JSON.parse(JSON.stringify(snap.data())) : EMPTY();
      DRAFT = DRAFTS[MODE]; route(true);
    }, e => { clearTimeout(timer); DRAFT_MSG = 'Could not reach the draft data (' + e.code + ').'; route(true); });
  }
}
async function saveDraft(next) {
  const prev = DRAFT;
  DRAFTS[MODE] = next; DRAFT = next; route(true);
  if (LOCAL) { try { localStorage.setItem('nfrDraft_' + MODE, JSON.stringify(next)); } catch (e) { DRAFT_MSG = 'This browser would not save the draft.'; route(true); } return; }
  try { await DB.doc(PATHS[MODE]).set(next); DRAFT_MSG = ''; }
  catch (e) { DRAFTS[MODE] = prev; DRAFT = prev; DRAFT_MSG = 'That pick did NOT save (' + (e.code || 'error') + '). Check signal and tap it again.'; route(true); }
}

// ---------- scoring ----------
const P = () => Object.keys(D.players);
const R = () => Object.keys(D.rounds).map(Number).sort((a, b) => a - b);
const color = n => COLORS[P().indexOf(n) % COLORS.length];
const roundPot = () => D.roundShare * P().length / 10;
const overallPot = () => D.overallShare * P().length;
const avgDone = () => Object.keys(D.average || {}).length > 0 && !!D.rounds['10'];

// name matching: results sites spell names differently (Junior Nogueira / Junior Nunes Nogueira, Q Taylor / Quinten Taylor)
const norm = n => String(n || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
function sameRider(a, b) {
  const x = norm(a).split(' '), y = norm(b).split(' ');
  if (x.join(' ') === y.join(' ')) return true;
  const last = x[x.length - 1] === y[y.length - 1], first = x[0][0] === y[0][0];
  return last && first && (x[0].startsWith(y[0]) || y[0].startsWith(x[0]) || x.length !== y.length);
}
function money(evBlock, name) {
  if (!evBlock || !name) return 0;
  if (evBlock[name] != null) return evBlock[name];
  const k = Object.keys(evBlock).find(k => sameRider(k, name));
  return k ? evBlock[k] : 0;
}
function pickMoney(block, player) { // {t, by:{event:$}}
  const picks = picksOf(player); let t = 0; const by = {};
  for (const ev of D.events) { const v = money(block && block[ev], picks[ev]); by[ev] = v; t += v; }
  return { t, by };
}
const roundMoney = (r, p) => pickMoney(D.rounds[r], p).t;
const thruRound = (r, p) => R().filter(x => x <= r).reduce((s, x) => s + roundMoney(x, p), 0);
const avgMoney = p => avgDone() ? pickMoney(D.average, p).t : 0;
const total = p => thruRound(99, p) + avgMoney(p);

function ranked(fn) { // standard competition ranking, ties share a place
  const l = P().map(n => ({ name: n, amt: fn(n) })).sort((a, b) => b.amt - a.amt);
  l.forEach((x, i) => x.place = i && x.amt === l[i - 1].amt ? l[i - 1].place : i + 1);
  if (l.every(x => !x.amt)) l.forEach(x => x.place = '–');
  return l;
}
function payout(list, pot, split) {
  const pay = {}; let i = 0;
  while (i < list.length && i < split.length) {
    let j = i; while (j + 1 < list.length && list[j + 1].amt === list[i].amt) j++;
    if (list[i].amt <= 0) break;
    let s = 0; for (let k = i; k <= j; k++) s += split[k] || 0;
    for (let k = i; k <= j; k++) pay[list[k].name] = pot * s / (j - i + 1);
    i = j + 1;
  }
  return pay;
}
const roundPay = r => payout(ranked(p => roundMoney(r, p)), roundPot(), D.roundSplit);
function nightlyWon(p) { return R().reduce((s, r) => s + (roundPay(r)[p] || 0), 0); }
const placeAfter = (r, p) => ranked(n => thruRound(r, n)).find(x => x.name === p).place;

// ---------- shared bits ----------
const ord = n => typeof n !== 'number' ? n : n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
const face = (n, size = 44) => {
  const ph = D.players[n].photo;
  return ph ? `<img class="face" src="${ph}" style="width:${size}px;height:${size}px" alt="${esc(n)}">`
    : `<span class="face init" style="width:${size}px;height:${size}px;background:${color(n)};font-size:${size * .42}px">${esc(n[0] || '?')}</span>`;
};
const row = (x, right, extra = '') => `<a class="row" href="#team-${encodeURIComponent(x.name)}">
  <span class="rk">${x.place}</span>${face(x.name, 34)}<span class="nm">${esc(x.name)}${extra}</span><span class="amt">${right}</span></a>`;
// belt buckle for the nightly / overall payouts: gold for 1st money, silver for 2nd
const buckle = (gold = true) => {
  const k = gold ? 'g' : 's', hi = gold ? '#ffe9a8' : '#f4f6f9', lo = gold ? '#a87a26' : '#878e9a', ink = gold ? '#5c3f0c' : '#454b55';
  return `<svg class="buckle" viewBox="0 0 64 40" aria-hidden="true"><defs><linearGradient id="bk${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hi}"/><stop offset="1" stop-color="${lo}"/></linearGradient></defs>
    <ellipse cx="32" cy="20" rx="31" ry="19" fill="url(#bk${k})" stroke="${ink}" stroke-width="1.4"/>
    <ellipse cx="32" cy="20" rx="27" ry="15.5" fill="none" stroke="${ink}" stroke-width="1.2" stroke-dasharray="2 1.6" opacity=".75"/>
    <text x="32" y="26.5" text-anchor="middle" font-family="Rye, Georgia, serif" font-size="17" fill="${ink}">NFR</text></svg>`;
};
const payTag = (v, gold = true) => v ? `<span class="pay">${buckle(gold)}+${fmt(v)}</span>` : '';

// standings after a chosen round: tap a round, see bars 1st, 2nd, 3rd...
let SEL_ROUND = null;
function standingsBars(highlight) {
  const rs = R(); if (!rs.length) return '';
  const r = rs.includes(SEL_ROUND) ? SEL_ROUND : rs[rs.length - 1];
  const btns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => rs.includes(n)
    ? `<button class="rchip ${n === r ? 'on' : ''}" data-a="sr" data-r="${n}">R${n}</button>`
    : `<span class="rchip off">R${n}</span>`).join('');
  const l = ranked(n => thruRound(r, n)), max = Math.max(1, ...l.map(x => x.amt));
  const bars = l.map(x => `<a class="sbar ${highlight && highlight !== x.name ? 'dim' : ''}" href="#team-${esc(x.name)}">
    <span class="splace">${ord(x.place)}</span>
    <span class="strack"><span class="sfill" style="width:${Math.max(4, x.amt / max * 100)}%;background:${color(x.name)}"></span>
    <span class="slabel">${esc(x.name)}</span></span><span class="amt">${fmt(x.amt)}</span></a>`).join('');
  return `<div class="rchips">${btns}</div><div class="sub">Standings after Round ${r}</div>${bars}`;
}

// ---------- pages ----------
function home() {
  const rs = R(), last = rs[rs.length - 1];
  let html = `<div class="pot"><div>Overall pot<b>${fmt(overallPot())}</b><span class="sub">top 2 at the end</span></div>
    <div>Each round<b>${fmt(roundPot())}</b><span class="sub">top 2 every night</span></div></div>`;
  if (!last) return html + `<div class="empty">Round 1 is Thursday, Dec 3.<br>Results post here the next morning.</div>`;
  const l = ranked(p => roundMoney(last, p)), pay = roundPay(last);
  html += `<div class="card"><h2>Last night · Round ${last}</h2>${l.map(x => row(x, fmt(x.amt), payTag(pay[x.name], x.place === 1))).join('')}
    <a class="more" href="#round-${last}">See Round ${last} details ›</a></div>`;
  html += leaderCard();
  html += `<div class="card"><h2>Standings by round</h2>${standingsBars()}</div>`;
  return html;
}
function leaderCard() {
  const l = ranked(total), pay = avgDone() && R().length === 10 ? payout(l, overallPot(), D.overallSplit) : {};
  return `<div class="card"><h2>Leaderboard · round money${avgDone() ? ' + average' : ''}</h2>
    ${l.map(x => row(x, fmt(x.amt), pay[x.name] ? `<span class="pay">${buckle(x.place === 1)}wins ${fmt(pay[x.name])}</span>` : '')).join('')}
    ${avgDone() ? '' : '<div class="sub note">Average money gets added once, after Round 10.</div>'}</div>`;
}
function leaderboard() {
  const nw = ranked(nightlyWon);
  return leaderCard() + `<div class="card"><h2>Standings by round</h2>${standingsBars()}</div>
    <div class="card"><h2>Nightly payouts won so far</h2>${nw.map(x => row(x, fmt(x.amt))).join('')}</div>`;
}
function teams() {
  const l = ranked(total);
  return `<div class="card"><h2>Pick a team</h2>${l.map(x => row(x, fmt(x.amt))).join('')}</div>`;
}
function team(p) {
  if (!D.players[p]) return '<div class="empty">No team by that name.</div>';
  const pk = picksOf(p), rs = R(), place = ranked(total).find(x => x.name === p).place;
  const rowsHtml = D.events.map(ev => {
    const tot = rs.reduce((s, r) => s + pickMoney(D.rounds[r], p).by[ev], 0) + (avgDone() ? pickMoney(D.average, p).by[ev] : 0);
    return `<div class="prow"><div><div class="ev">${ev}</div><div class="pk">${pk[ev] || '<span class=sub>not picked</span>'}</div></div><div class="amt">${fmt(tot)}</div></div>`;
  }).join('');
  const byRound = rs.map(r => `<a class="row" href="#round-${r}"><span class="nm">Round ${r}</span><span class="amt">${payTag(roundPay(r)[p], ranked(n => roundMoney(r, n)).find(x => x.name === p).place === 1)} ${fmt(roundMoney(r, p))}</span></a>`).join('');
  return `<div class="hero"><div class="bigface">${face(p, 150)}</div><div><div class="kick">${place === '–' ? 'No money yet' : ord(place) + ' place'}</div><h2 class="big">${esc(p)}</h2>
    <div class="sub">${fmt(total(p))} won · ${fmt(nightlyWon(p))} in nightly payouts</div></div></div>
    ${rs.length ? `<div class="card"><h2>Standings by round</h2>${standingsBars(p)}</div>` : ''}
    <div class="card"><h2>Team</h2>${rowsHtml}</div>
    ${rs.length ? `<div class="card"><h2>Money by round</h2>${byRound}${avgDone() ? `<div class="row"><span class="nm">Average (end of NFR)</span><span class="amt">${fmt(avgMoney(p))}</span></div>` : ''}</div>` : ''}`;
}
function rounds() {
  const rs = R();
  const btn = r => rs.includes(r) ? `<a class="rbtn" href="#round-${r}">Round ${r}</a>` : `<span class="rbtn off">Round ${r}</span>`;
  const avg = avgDone() ? `<div class="card"><h2>Average money (added after Round 10)</h2>${ranked(avgMoney).map(x => row(x, fmt(x.amt))).join('')}</div>` : '';
  return `<div class="card"><h2>Rounds</h2><div class="rgrid">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(btn).join('')}</div></div>${avg}`;
}
function round(r) {
  if (!D.rounds[r]) return '<div class="empty">No results for that round yet.</div>';
  const l = ranked(p => roundMoney(r, p)), pay = roundPay(r);
  const detail = l.map(x => {
    const by = pickMoney(D.rounds[r], x.name).by, pk = picksOf(x.name);
    const hits = D.events.filter(ev => by[ev]).map(ev => `<div class="hit"><span>${pk[ev]} <span class="sub">${ev}</span></span><span>${fmt(by[ev])}</span></div>`).join('');
    return `<div class="card"><h2>${x.place}. ${esc(x.name)} · ${fmt(x.amt)} ${payTag(pay[x.name], x.place === 1)}</h2>${hits || '<div class="sub">No picks placed this round.</div>'}</div>`;
  }).join('');
  const prev = D.rounds[r - 1] ? `<a href="#round-${r - 1}">‹ Round ${r - 1}</a>` : '<span></span>';
  const next = D.rounds[+r + 1] ? `<a href="#round-${+r + 1}">Round ${+r + 1} ›</a>` : '<span></span>';
  return `<div class="pager">${prev}${next}</div><div class="card"><h2>Round ${r} placings</h2>${l.map(x => row(x, fmt(x.amt), payTag(pay[x.name], x.place === 1))).join('')}</div>${detail}`;
}

// ---------- router ----------
function dupes() {
  const out = [];
  for (const ev of D.events) { const seen = {};
    for (const p of P()) { const n = picksOf(p)[ev]; if (!n) continue;
      if (seen[n]) out.push(`${n} (${ev}) picked by ${seen[n]} and ${p}`); else seen[n] = p; } }
  return out.length ? `<div class="card warn"><h2>Pick problem</h2>${out.map(x => `<div class="sub">${x}</div>`).join('')}</div>` : '';
}
// ---------- draft (owner only) ----------
const PICKS_EACH = () => D.events.length;
function draftTurn() {
  const n = DRAFT.order.length, t = DRAFT.log.length, total = n * PICKS_EACH();
  return t >= total ? null : { player: DRAFT.order[t % n], pick: t + 1, total, round: Math.floor(t / n) + 1 };
}
function takenBy(ev, name) { const l = DRAFT.log.find(x => x.ev === ev && x.n === name); return l ? l.p : null; }
function draft() {
  if (!DRAFT_ON()) return '<div class="empty">The draft page only works on your private copy.</div>';
  const modeBar = '';
  if (!DRAFT) return modeBar + '<div class="empty">Loading draft...</div>';
  const msg = DRAFT_MSG ? `<div class="card warn"><div class="sub">${esc(DRAFT_MSG)}</div></div>` : '';
  if (!DRAFT.order.length) {
    return modeBar + msg + `<div class="card"><h2>Set the draft order</h2><div class="sub">Tap shuffle to draw a random order, then start.</div>
      <div class="btns"><button data-a="shuffle" class="btn">Shuffle order</button></div></div>`;
  }
  const turn = draftTurn(), dp = draftPicks() || Object.fromEntries(P().map(p => [p, {}]));
  const orderStrip = `<div class="order">${DRAFT.order.map((p, i) => `<span class="${turn && turn.player === p ? 'now' : ''}">${i + 1}. ${esc(p)}</span>`).join('')}</div>`;
  let top;
  if (!DRAFT.log.length && !DRAFT.started) {
    top = `<div class="card"><h2>Draft order</h2>${orderStrip}<div class="btns"><button data-a="shuffle" class="btn ghost">Shuffle again</button><button data-a="start" class="btn">Start draft</button></div></div>`;
  } else if (!turn) {
    top = `<div class="card"><h2>Draft complete</h2><div class="sub">All ${DRAFT.log.length} picks are in. Teams are live on every page.</div><div class="btns"><a class="btn" href="#teams">See teams</a></div></div>`;
  } else {
    const mine = dp[turn.player];
    const open = D.events.filter(ev => !mine[ev]);
    if (DRAFT_SEL.ev && !open.includes(DRAFT_SEL.ev)) DRAFT_SEL = { ev: null, name: null };
    const ev = DRAFT_SEL.ev;
    // the person on the clock: their team so far, every event tappable if still open
    const slots = D.events.map(e => mine[e]
      ? `<div class="slot done"><span class="ev">${esc(e)}</span><span class="pk">${esc(mine[e])}</span></div>`
      : `<button class="slot ${e === ev ? 'on' : ''}" data-a="ev" data-ev="${esc(e)}"><span class="ev">${esc(e)}</span><span class="pk">${D.roster[e].filter(n => !takenBy(e, n)).length} left · tap</span></button>`).join('');
    top = `<div class="card clock"><div class="clockrow">${face(turn.player, 56)}<div><div class="kick">On the clock · pick ${turn.pick} of ${turn.total}</div><h2 class="big">${esc(turn.player)}</h2></div></div>${orderStrip}</div>
      <div class="card"><h2>${esc(turn.player)}'s team · tap an open event</h2><div class="slots">${slots}</div></div>`;
    if (ev) {
      const avail = D.roster[ev].filter(n => !takenBy(ev, n)), gone = D.roster[ev].filter(n => takenBy(ev, n));
      top += `<div class="card"><h2>${esc(ev)} · ${avail.length} available</h2>
        ${avail.map(n => `<button class="cand ${DRAFT_SEL.name === n ? 'sel' : ''}" data-a="cand" data-n="${esc(n)}"><span>${esc(n)}</span><span class="sub">${DRAFT_SEL.name === n ? 'selected' : 'tap'}</span></button>`).join('')}
        ${gone.length ? `<div class="gone"><div class="sub">Already taken</div>${gone.map(n => `<div class="cand off"><span>${esc(n)}</span><span class="sub">${esc(takenBy(ev, n))}</span></div>`).join('')}</div>` : ''}</div>
        ${DRAFT_SEL.name ? `<div class="confirm"><button data-a="pick" class="btn big">Draft ${esc(DRAFT_SEL.name)} to ${esc(turn.player)}</button></div>` : ''}`;
    }
  }
  const board = `<div class="card"><h2>Draft board</h2><div class="scroll"><table class="board"><tr><th></th>${DRAFT.order.map(p => `<th>${esc(p)}</th>`).join('')}</tr>
    ${D.events.map(e => `<tr><td class="sub">${esc(e)}</td>${DRAFT.order.map(p => `<td>${esc(dp[p][e] || '')}</td>`).join('')}</tr>`).join('')}</table></div></div>`;
  const last = DRAFT.log[DRAFT.log.length - 1];
  const tools = `<div class="card"><h2>Fix mistakes</h2>
    ${last ? `<button data-a="undo" class="btn ghost">Undo last pick (${esc(last.n)} to ${esc(last.p)})</button>` : ''}
    <button data-a="reset" class="btn ghost danger">${DRAFT.resetArmed ? 'Tap again to erase this draft' : 'Reset draft'}</button></div>`;
  return modeBar + msg + top + board + tools;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  if (b.dataset.a === 'sr') { SEL_ROUND = +b.dataset.r; route(true); return; }
  if (!DRAFT) return;
  const a = b.dataset.a, base = JSON.parse(JSON.stringify(DRAFT)); delete base.resetArmed;
  if (a === 'shuffle') { const o = P().slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; } saveDraft({ ...base, order: o, log: [], started: false }); }
  else if (a === 'start') saveDraft({ ...base, started: true });
  else if (a === 'ev') { DRAFT_SEL = { ev: b.dataset.ev, name: null }; route(true); const c = document.querySelector('.clock'); const t = document.querySelectorAll('.card')[3]; if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (a === 'cand') { DRAFT_SEL.name = b.dataset.n; route(true); }
  else if (a === 'pick') {
    const t = draftTurn(); if (!t || !DRAFT_SEL.name || takenBy(DRAFT_SEL.ev, DRAFT_SEL.name)) return;
    const log = base.log.concat([{ p: t.player, ev: DRAFT_SEL.ev, n: DRAFT_SEL.name }]);
    DRAFT_SEL = { ev: null, name: null }; saveDraft({ ...base, log }); window.scrollTo(0, 0);
  }
  else if (a === 'undo') { DRAFT_SEL = { ev: null, name: null }; saveDraft({ ...base, log: base.log.slice(0, -1) }); }
  else if (a === 'reset') {
    if (DRAFT.resetArmed) { DRAFT_SEL = { ev: null, name: null }; saveDraft({ order: [], log: [], started: false }); }
    else { DRAFT.resetArmed = true; route(true); setTimeout(() => { if (DRAFT) { delete DRAFT.resetArmed; route(true); } }, 4000); }
  }
});

// ---------- my board (owner only): best available per event, live with the draft ----------
let CHEAT = null;
function loadCheat() { if (CHEAT || !DRAFT_ON()) return; CHEAT = 'loading';
  fetch('cheat.json?' + Date.now()).then(r => r.json()).then(c => { CHEAT = c; route(true); }).catch(() => { CHEAT = null; }); }
function board() {
  if (!DRAFT_ON()) return '<div class="empty">Only on your private copy.</div>';
  loadCheat(); if (!CHEAT || CHEAT === 'loading' || !DRAFT) return '<div class="empty">Loading your board...</div>';
  const me = CHEAT.me, dp = draftPicks() || {}, mine = dp[me] || {}, turn = DRAFT.order.length ? draftTurn() : null;
  const myTurn = turn && turn.player === me;
  let html = `<div class="card ${myTurn ? 'clock' : ''}"><h2>${myTurn ? 'YOUR PICK NOW' : turn ? 'On the clock: ' + esc(turn.player) : DRAFT.order.length ? 'Draft complete' : 'Draft not started'}</h2>
    <div class="sub">Updates live as picks go in. Gold = best 2 still open.</div></div>`;
  // which event to take next: value of the best one still open + how much you lose if you wait (drop to the 3rd best open)
  const pri = ev => { const open = (CHEAT.events[ev] || []).filter(([n]) => !takenBy(ev, n));
    if (!open.length) return { score: -1 }; const best = open[0], third = open[Math.min(2, open.length - 1)];
    return { score: best[2] + (best[2] - third[2]) + ((CHEAT.boost || {})[ev] || 0), best: best[0], val: best[2], drop: best[2] - third[2], next: third[0] }; };
  const ranked = D.events.filter(ev => !mine[ev]).map(ev => ({ ev, ...pri(ev) })).sort((a, b) => b.score - a.score);
  if (ranked.length) html += `<div class="card clock"><h2>Smartest pick order right now</h2>${ranked.map((r, i) => `<div class="brow ${i === 0 ? 'top' : ''}"><div><span class="bn">${i + 1}. ${esc(r.ev)}: ${esc(r.best || '-')}</span>
    <div class="sub">~$${r.val}k value · wait and you drop ~$${r.drop}k (to ${esc(r.next || '-')})</div></div>${i === 0 ? '<span class="tag">TAKE</span>' : ''}</div>`).join('')}
    <div class="sub note">${esc(CHEAT.note || '')}</div></div>`;
  html += `<div class="card"><h2>My team</h2>${D.events.map(ev => `<div class="prow"><div><div class="ev">${esc(ev)}</div><div class="pk">${mine[ev] ? esc(mine[ev]) : '<span class=sub>open</span>'}</div></div></div>`).join('')}</div>`;
  const evs = ranked.map(r => r.ev).concat(D.events.filter(ev => mine[ev]));
  for (const ev of evs) {
    const list = CHEAT.events[ev] || [];
    let shown = 0;
    const rows = list.map(([n, why]) => {
      const by = takenBy(ev, n);
      if (by) return `<div class="brow gone2"><span class="bn">${esc(n)}</span><span class="sub">${esc(by)}</span></div>`;
      shown++;
      const top = shown <= 2, hm = shown > 2 && shown <= 4;
      return `<div class="brow ${top ? 'top' : hm ? 'hm' : 'rest'}"><div><span class="bn">${top ? '★ ' : ''}${esc(n)}</span>${top || hm ? `<div class="sub">${esc(why)}</div>` : ''}</div>${top ? '<span class="tag">BEST</span>' : hm ? '<span class="tag hmt">HM</span>' : ''}</div>`;
    }).join('');
    html += `<div class="card ${mine[ev] ? 'done' : ''}"><h2>${esc(ev)}${mine[ev] ? ' · picked: ' + esc(mine[ev]) : ''}</h2>${mine[ev] ? '' : rows}</div>`;
  }
  return html;
}

// ---------- router ----------
function route(keepScroll) {
  if (!D) return;
  const raw = decodeURIComponent(location.hash.slice(1)), i = raw.indexOf('-');
  const h = i > 0 ? [raw.slice(0, i), raw.slice(i + 1)] : [raw];
  const page = h[0] || 'home';
  $('#upd').textContent = 'Updated: ' + D.updated;
  $('#test').style.display = D.test ? 'block' : 'none';
  const tabs = { home: 'Home', leaderboard: 'Leaders', teams: 'Teams', rounds: 'Rounds' };
  if (DRAFT_ON()) { tabs.draft = 'Draft'; tabs.board = 'My Board'; }
  const active = page === 'team' ? 'teams' : page === 'round' ? 'rounds' : page;
  $('#nav').innerHTML = Object.entries(tabs).map(([k, v]) => `<a class="${k === active ? 'on' : ''}" href="#${k}">${v}</a>`).join('');
  $('#main').innerHTML = (page === 'draft' || page === 'board' ? '' : dupes()) + (page === 'leaderboard' ? leaderboard() : page === 'teams' ? teams() : page === 'team' ? team(h[1])
    : page === 'rounds' ? rounds() : page === 'round' ? round(+h[1]) : page === 'draft' ? draft() : page === 'board' ? board() : home());
  if (keepScroll !== true) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => route());
