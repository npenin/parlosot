'use strict';
const D = window.T262;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nf = n => n.toLocaleString('en-US');
const pct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '-';
const OUT = ['pass', 'fail', 'compile-error', 'crash', 'timeout', 'skip'];
const L = D.latest;

$('lead').textContent = `Run of ${L.date}: ${nf(L.total)} tests (a file counts once per mode). Score = passed / all tests, skipped included.`;
const stat = (v, l, cls, o) => `<div class="stat ${cls || ''}${o ? ' click' : ''}" ${o ? `data-o="${o}"` : ''}><b>${v}</b><span>${l}</span></div>`;
$('stats').innerHTML =
  stat(`${nf(L.passed)} / ${nf(L.total)}`, 'passed', 'big', 'pass') + stat(pct(L.passed, L.total), 'score', 'big') +
  stat(pct(L.passed, L.total - L.skipped), 'of tests not skipped') +
  stat(nf(L.skipped), 'skipped', '', 'skip') + stat(nf(L.failed), 'failed', '', 'fail') +
  stat(nf(L.compileErrors), 'compile errors', '', 'compile-error') + stat(nf(L.crashed), 'crashed', '', 'crash') + stat(nf(L.timedOut), 'timed out', '', 'timeout');
$('stats').addEventListener('click', e => { const s = e.target.closest('[data-o]'); if (s) browse({ outcome: s.dataset.o }); });

(function chart() {
  const full = D.history.filter(h => h.kind !== 'subset'), sub = D.history.filter(h => h.kind === 'subset');
  const all = D.history.map(h => Date.parse(h.date));
  const W = 800, H = 280, ml = 46, mr = 24, mt = 20, mb = 36;
  let t0 = Math.min(...all), t1 = Math.max(...all);
  if (t1 === t0) t1 = t0 + 864e5;
  const pad = (t1 - t0) * .06; t0 -= pad; t1 += pad;
  const rate = h => 100 * h.passed / h.total;
  const ymax = Math.max(5, Math.ceil(Math.max(...D.history.map(rate)) / 5) * 5);
  const x = t => ml + (t - t0) / (t1 - t0) * (W - ml - mr), y = v => mt + (1 - v / ymax) * (H - mt - mb);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Pass rate over time">`;
  const step = ymax <= 10 ? 2 : 5;
  for (let v = 0; v <= ymax; v += step) s += `<line class="grid" x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}"/><text x="${ml - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`;
  s += D.history.map(h => `<text x="${x(Date.parse(h.date))}" y="${H - 12}" text-anchor="middle">${h.date.slice(5)}</text>`).join('');
  if (full.length > 1) s += `<polyline class="line" points="${full.map(h => x(Date.parse(h.date)) + ',' + y(rate(h))).join(' ')}"/>`;
  for (const h of full) {
    const cx = x(Date.parse(h.date)), cy = y(rate(h));
    s += `<circle class="pt" cx="${cx}" cy="${cy}" r="5"><title>${h.date}: ${nf(h.passed)} / ${nf(h.total)} (${rate(h).toFixed(1)}%)</title></circle>` +
      `<text class="lbl" x="${cx}" y="${cy - 11}" text-anchor="${cx > W - 60 ? 'end' : 'middle'}">${rate(h).toFixed(1)}%</text>`;
  }
  for (const h of sub) {
    const cx = x(Date.parse(h.date)), cy = y(rate(h));
    s += `<rect class="sub" x="${cx - 5}" y="${cy - 5}" width="10" height="10" transform="rotate(45 ${cx} ${cy})"><title>${h.date} (subset): ${nf(h.passed)} / ${nf(h.total)} (${rate(h).toFixed(1)}%)</title></rect>` +
      `<text x="${cx}" y="${cy + 22}" text-anchor="middle">${rate(h).toFixed(1)}% subset</text>`;
  }
  $('chart').innerHTML = s + '</svg>';
  $('chartnote').textContent = 'Circles: whole-suite runs (the series). Diamonds: runs on a subset of the suite, not comparable with it. Hover a point for its counts.';
})();

(function cats() {
  const max = D.categories[0] ? D.categories[0].count : 1;
  $('cats').innerHTML = D.categories.slice(0, 40).map((c, i) =>
    `<button class="cat" type="button" data-i="${i}"><span class="bar" style="width:${100 * c.count / max}%"></span><span class="nm" title="${esc(c.category)}">${esc(c.category)}</span><span class="ct">${nf(c.count)}</span></button>`).join('') +
    (D.categories.length > 40 ? `<p class="hint">${D.categories.length - 40} more categories in the filter list below.</p>` : '');
  $('cats').addEventListener('click', e => { const b = e.target.closest('.cat'); if (b) browse({ category: D.categories[b.dataset.i].category }); });
})();

const nodes = D.dirs.map(d => ({ path: d[0], depth: d[0].split('/').length, n: d.slice(1), kids: [] }));
const byPath = new Map(nodes.map(n => [n.path, n]));
const roots = [];
for (const n of nodes) { const p = byPath.get(n.path.split('/').slice(0, -1).join('/')); (p ? p.kids : roots).push(n); }
const COLS = [['Directory', 'path'], ['Score', 'score'], ['Tests', 0], ['pass', 1], ['fail', 2], ['compile-error', 3], ['crash', 4], ['timeout', 5], ['skip', 6]];
let sortKey = 'path', sortDir = 1; const open = new Set();
const val = (n, k) => k === 'path' ? n.path : k === 'score' ? n.n[1] / n.n[0] : n.n[k];
function renderDirs() {
  $('dirs').tHead.innerHTML = '<tr>' + COLS.map(([t, k], i) => `<th data-k="${k}" class="${i ? 'r ' : ''}${k === sortKey ? 's' + (sortDir < 0 ? '' : ' asc') : ''}">${t}</th>`).join('') + '</tr>';
  const rows = [];
  (function walk(list) {
    [...list].sort((a, b) => { const x = val(a, sortKey), y = val(b, sortKey); return (x < y ? -1 : x > y ? 1 : 0) * sortDir; })
      .forEach(n => { rows.push(n); if (open.has(n.path)) walk(n.kids); });
  })(roots);
  $('dirs').tBodies[0].innerHTML = rows.map(n => {
    const name = n.path.split('/').pop(), tg = n.kids.length ? `<span class="tg" data-t="${esc(n.path)}">${open.has(n.path) ? '▾' : '▸'}</span>` : '<span class="tg"></span>';
    const sc = n.n[1] / n.n[0] * 100;
    return `<tr><td style="padding-left:${(n.depth - 1) * 18 + 8}px">${tg}<a data-p="${esc(n.path)}">${esc(name)}</a></td><td class="r">${sc.toFixed(1)}%<span class="pbar"><i style="width:${sc}%"></i></span></td>` +
      n.n.map(v => `<td class="r">${nf(v)}</td>`).join('') + '</tr>';
  }).join('');
}
$('dirs').addEventListener('click', e => {
  const th = e.target.closest('th'), tg = e.target.closest('[data-t]'), a = e.target.closest('[data-p]');
  if (th) { const raw = th.dataset.k, k = isNaN(raw) ? raw : +raw; if (k === sortKey) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'path' ? 1 : -1; } renderDirs(); }
  else if (tg) { open.has(tg.dataset.t) ? open.delete(tg.dataset.t) : open.add(tg.dataset.t); renderDirs(); }
  else if (a) browse({ q: a.dataset.p + '/' });
});
renderDirs();

// per-file browser: results.jsonl.gz is loaded lazily with DecompressionStream and kept as columns
const R = { path: [], mode: [], oc: [], cat: [], detail: [], ms: [] }, catIx = new Map();
let filtered = [], page = 0, loaded = false; const PS = 100;
const state = { q: '', outcome: '', category: '' };
for (const o of OUT) $('fo').add(new Option(o, o));
for (const c of D.categories) $('fc').add(new Option(`${c.category} (${nf(c.count)})`, c.category));
function apply() {
  const q = state.q.toLowerCase(), oc = state.outcome ? OUT.indexOf(state.outcome) : -1, ci = state.category ? (catIx.has(state.category) ? catIx.get(state.category) : -2) : -1;
  const out = [];
  for (let i = 0; i < R.path.length; i++) {
    if (oc >= 0 && R.oc[i] !== oc) continue;
    if (ci !== -1 && R.cat[i] !== ci) continue;
    if (q && !R.path[i].toLowerCase().includes(q)) continue;
    out.push(i);
  }
  filtered = out; page = 0; draw();
}
function draw() {
  const pages = Math.max(1, Math.ceil(filtered.length / PS));
  $('files-t').tBodies[0].innerHTML = filtered.slice(page * PS, page * PS + PS).map(i =>
    `<tr><td class="p">${esc(R.path[i])}</td><td>${R.mode[i]}</td><td class="o-${OUT[R.oc[i]]}">${OUT[R.oc[i]]}</td><td class="d">${esc(R.detail[i])}</td><td class="r">${Math.round(R.ms[i])}</td></tr>`).join('');
  $('page').textContent = `page ${page + 1} / ${pages}`;
  $('prev').disabled = page === 0; $('next').disabled = page >= pages - 1;
  if (loaded) $('fstatus').textContent = `${nf(filtered.length)} of ${nf(R.path.length)} results`;
}
function browse(f) {
  Object.assign(state, { q: '', outcome: '', category: '' }, f);
  $('q').value = state.q; $('fo').value = state.outcome; $('fc').value = state.category;
  if (loaded) apply();
  $('files').scrollIntoView();
}
$('q').addEventListener('input', () => { state.q = $('q').value; if (loaded) apply(); });
$('fo').addEventListener('change', () => { state.outcome = $('fo').value; if (loaded) apply(); });
$('fc').addEventListener('change', () => { state.category = $('fc').value; if (loaded) apply(); });
$('clear').addEventListener('click', () => browse({}));
$('prev').addEventListener('click', () => { page--; draw(); });
$('next').addEventListener('click', () => { page++; draw(); });

async function load() {
  try {
    if (typeof DecompressionStream === 'undefined') throw new Error('this browser has no DecompressionStream');
    const res = await fetch('results.jsonl.gz');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const reader = res.body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
    let buf = '', n = 0;
    const add = line => {
      if (!line) return; const r = JSON.parse(line);
      let ci = catIx.get(r.category); if (ci === undefined) { ci = catIx.size; catIx.set(r.category, ci); }
      R.path.push(r.path); R.mode.push(r.mode === 'strict' ? 'strict' : 'sloppy'); R.oc.push(Math.max(0, OUT.indexOf(r.outcome))); R.cat.push(ci); R.detail.push(r.detail || ''); R.ms.push(r.ms || 0);
    };
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += value; const parts = buf.split('\n'); buf = parts.pop(); parts.forEach(add);
      if (++n % 8 === 0) $('fstatus').textContent = `Loading results… ${nf(R.path.length)}`;
    }
    add(buf);
    loaded = true; apply();
  } catch (e) {
    $('fstatus').innerHTML = `Could not load <code>results.jsonl.gz</code> (${esc(e.message)}). The list needs the page to be served over http(s), not opened from a file.`;
  }
}
draw(); load();
