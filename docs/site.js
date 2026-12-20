// Tiny syntax highlighter for <pre><code class="lang-tsn|bash|ts"> blocks.
const KW = new Set(('import export from function class interface return if else for while let const var new this ' +
  'as of in typeof async await extends implements public private protected static native owned copy borrow move clone drop ' +
  'readonly constructor true false null undefined void facet can embeds requires self type throw try catch finally ' +
  'struct inline enum abstract get set yield switch case break continue default instanceof with').split(' '));
const TYPES = new Set('i16 u16 i32 u32 u8 i64 u64 usize f32 f64 cstring ptr number string boolean any unknown bigint symbol'.split(' '));
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function hl(src, lang) {
  if (lang === 'plain') return esc(src);
  const re = lang === 'bash'
    ? /(#.*$)|("[^"\n]*"|'[^'\n]*')|(\B--?[\w-]+)|(\b\d+\b)|([A-Za-z_][\w-]*)/gm
    : /(\/\/.*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|()(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/gm;
  let out = '', last = 0, m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index)); last = re.lastIndex;
    const [t, c, s, f, n, w] = m;
    if (c) out += `<span class="tc">${esc(t)}</span>`;
    else if (s) out += `<span class="ts">${esc(t)}</span>`;
    else if (f) out += `<span class="tt">${esc(t)}</span>`;
    else if (n) out += `<span class="tn">${esc(t)}</span>`;
    else if (lang !== 'bash' && KW.has(w)) out += `<span class="tk">${w}</span>`;
    else if (lang !== 'bash' && TYPES.has(w)) out += `<span class="tt">${w}</span>`;
    else out += esc(t);
  }
  return out + esc(src.slice(last));
}
document.querySelectorAll('pre code').forEach(el => {
  const lang = (el.className.match(/lang-(\w+)/) || [, 'tsn'])[1];
  el.innerHTML = hl(el.textContent.replace(/^\n/, '').replace(/\s+$/, ''), lang);
});
document.querySelectorAll('nav a').forEach(a => {
  if (a.getAttribute('href') === location.pathname.split('/').pop() || (a.getAttribute('href') === 'index.html' && !location.pathname.split('/').pop())) a.classList.add('on');
});
// test262 figures: <b data-t262="passed">fallback</b> is filled from the last full run, so the pages follow the results page.
const figures = document.querySelectorAll('[data-t262]');
if (figures.length) fetch('test262/history.json').then(r => r.json()).then(history => {
  const run = history.filter(r => r.kind === 'full' && r.skipped !== undefined).pop();
  if (!run) return;
  const n = x => x.toLocaleString('en-US'), pct = x => (100 * x).toFixed(1) + '%';
  const values = {
    date: run.date, passed: n(run.passed), total: n(run.total), skipped: n(run.skipped), failed: n(run.failed),
    compileErrors: n(run.compileErrors), crashed: n(run.crashed), score: pct(run.passed / run.total),
    runScore: pct(run.passed / (run.total - run.skipped)),
  };
  figures.forEach(el => { if (values[el.dataset.t262] !== undefined) el.textContent = values[el.dataset.t262]; });
}).catch(() => { /* opened from disk: the written figures stay */ });
