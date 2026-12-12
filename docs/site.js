// Tiny syntax highlighter for <pre><code class="lang-tsn|bash|ts"> blocks.
const KW = new Set(('import export from function class interface return if else for while let const var new this ' +
  'as of in typeof async await extends implements public private protected static native owned copy borrow move clone drop ' +
  'readonly constructor true false null undefined void facet can embeds requires self type throw try catch').split(' '));
const TYPES = new Set('i32 u32 u8 ptr number string boolean any unknown'.split(' '));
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

