/**
 * Drives the real content script inside jsdom against a fake browser.* API.
 * jsdom's cascade is thin, so this is not testing the typography decisions
 * (the colour maths has its own test) — it is testing traversal, idempotence,
 * and whether revert puts the page back byte-for-byte.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = path.join(__dirname, '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  if (!cond) { failures++; console.log('FAIL', name, extra === undefined ? '' : extra); }
  else console.log('ok  ', name, extra === undefined ? '' : extra);
}

const HTML = `
<html><body style="font-size:13px">
  <h1 id="h" style="color: rgb(20,20,20)">Heading</h1>
  <p id="p" style="font-size:13px; color: rgb(150,150,150)">Body text <span id="s" style="font-size:11px">with a span</span></p>
  <pre id="pre"><code id="code">const x = 1;</code></pre>
  <div id="icon" style="font-size:14px; font-family: 'Font Awesome 5 Free'">bell</div>
  <div id="pua" style="font-size:14px">\uE0AB</div>
  <script id="js">var ignored = 1;</script>
  <style id="css">.x { color: red }</style>
  <svg id="svg"><text id="svgtext">vector</text></svg>
  <div id="empty"><span id="deep">nested only</span></div>
  <input id="input" value="a field" />
  <div id="host"></div>
</body></html>`;

async function run(settingsPatch, fn, markup) {
  const dom = new JSDOM(markup || HTML, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;

  const host = window.document.getElementById('host');
  if (host) {
    const shadow = host.attachShadow({ mode: 'open' });
    // Explicit px size: jsdom reports "medium" otherwise, which the content
    // script correctly refuses to act on.
    shadow.innerHTML = '<p id="shadowtext" style="font-size:12px">inside a shadow root</p>';
  }

  let stored = { settings: Object.assign({}, settingsPatch) };
  const listeners = { storage: [], message: [] };

  window.browser = {
    storage: {
      local: {
        get: async () => JSON.parse(JSON.stringify(stored)),
        set: async (obj) => {
          Object.assign(stored, obj);
          for (const l of listeners.storage) l({ settings: {} }, 'local');
        }
      },
      onChanged: { addListener: (l) => listeners.storage.push(l) }
    },
    runtime: {
      sendMessage: async () => 'https://example.test',
      onMessage: { addListener: (l) => listeners.message.push(l) }
    }
  };

  // One eval, because separate evals get separate lexical scopes whereas the
  // real content scripts share a single global — mirror the real arrangement.
  window.eval([
    read('lib/settings.js'),
    read('lib/color.js'),
    read('content/soft-reader.js')
  ].join('\n;\n'));

  // Let sync()'s promise chain and the idle/timeout chunks drain.
  const settle = () => new Promise((r) => setTimeout(r, 60));
  await settle();
  await settle();

  await fn(window, { settle, setSettings: async (patch) => {
    stored.settings = Object.assign({}, stored.settings, patch);
    for (const l of listeners.storage) l({ settings: {} }, 'local');
    await settle();
    await settle();
  }});

  dom.window.close();
}

const BASE = {
  enabled: true, defaultOn: true, autoDetect: false, minFontSize: 20, scaleUp: true, maxScale: 1.5,
  minLineHeight: 1.5, minContrast: 4.5, serif: true,
  serifStack: 'Georgia, serif', skipTexturedBackgrounds: true, sites: {}, forced: {}
};

/** A page of prose at a given size/colour/leading, long enough to be judged. */
function page(style, paragraphs) {
  const text = 'Typography is the craft of endowing human language with a durable visual form, and its heritage is deeply rooted in the earliest scratches of quill on parchment. ';
  const body = Array.from({ length: paragraphs || 4 }, (_, i) =>
    `<p id="para${i}" style="${style}">${text}</p>`).join('');
  return `<html><body style="font-size:16px">${body}</body></html>`;
}

const COMFORTABLE = page('font-size:18px; line-height:29px; color:rgb(30,30,30)');
const CRAMPED = page('font-size:18px; line-height:21px; color:rgb(30,30,30)');
const TINY = page('font-size:12px; line-height:19px; color:rgb(30,30,30)');
const FAINT = page('font-size:18px; line-height:29px; color:rgb(178,178,178)');

(async () => {
  // ---------------------------------------------------------------- applies
  await run(BASE, async (w) => {
    const $ = (id) => w.document.getElementById(id);
    const inline = (id) => $(id).getAttribute('style') || '';

    check('marks the document', w.document.documentElement.getAttribute('data-soft-reader') === 'on');
    check('styles a paragraph', /font-size/.test(inline('p')), inline('p'));
    check('styles a nested span', /font-size/.test(inline('s')));
    check('styles text in a shadow root',
      /font-size/.test($('host').shadowRoot.getElementById('shadowtext').getAttribute('style') || ''));
    check('leaves <script> alone', inline('js') === '');
    check('leaves <style> alone', inline('css') === '');
    check('leaves <svg> text alone', inline('svgtext') === '');
    check('no serif on <code>', !/font-family/.test(inline('code')), inline('code'));
    check('icon font is resized but not reserifed',
      /font-size:[^;]*important/.test(inline('icon')) && !/font-family[^;]*important/.test(inline('icon')),
      inline('icon'));
    check('skips a private-use-area glyph', inline('pua') === 'font-size:14px', inline('pua'));
    check('no serif on a form control', !/font-family/.test(inline('input')), inline('input'));
    check('serif on the paragraph', /font-family/.test(inline('p')));
    check('container with no direct text untouched', inline('empty') === '');
    check('all writes are !important',
      (inline('p').match(/;|$/g) || []).length > 0 && !/font-size:\s*[^;]*(?<!important)(;|$)/.test(inline('p')),
      inline('p'));
  });

  // ------------------------------------------------------- revert fidelity
  await run(BASE, async (w, { setSettings }) => {
    const $ = (id) => w.document.getElementById(id);
    const before = {
      p: 'font-size:13px; color: rgb(150,150,150)',
      h: 'color: rgb(20,20,20)',
      s: 'font-size:11px'
    };
    await setSettings({ enabled: false });

    check('unmarks the document', w.document.documentElement.hasAttribute('data-soft-reader') === false);
    for (const id of Object.keys(before)) {
      const now = $(id).getAttribute('style') || '';
      const norm = (s) => s.replace(/\s+/g, '').replace(/;$/, '').toLowerCase();
      check(`#${id} restored to its own inline style`, norm(now) === norm(before[id]), `-> "${now}"`);
    }
    check('no leftover !important', !/important/i.test(w.document.body.innerHTML));
  });

  // ------------------------------------------------------------ site rules
  await run(Object.assign({}, BASE, { sites: { 'https://example.test': false } }), async (w) => {
    check('per-site off wins', !w.document.documentElement.hasAttribute('data-soft-reader'));
    check('per-site off leaves the page clean', (w.document.getElementById('p').getAttribute('style') || '') === 'font-size:13px; color: rgb(150,150,150)');
  });

  await run(Object.assign({}, BASE, { defaultOn: false }), async (w) => {
    check('defaultOn false stays off', !w.document.documentElement.hasAttribute('data-soft-reader'));
  });

  await run(Object.assign({}, BASE, { defaultOn: false, sites: { 'https://example.test': true } }), async (w) => {
    check('per-site on beats defaultOn false', w.document.documentElement.hasAttribute('data-soft-reader'));
  });

  // ------------------------------------------------------------- toggling
  await run(BASE, async (w, { setSettings }) => {
    const styleOf = () => w.document.getElementById('p').getAttribute('style') || '';
    const first = styleOf();
    await setSettings({ enabled: false });
    await setSettings({ enabled: true });
    check('re-enabling reproduces the same styling', styleOf() === first, `"${first}" vs "${styleOf()}"`);
  });

  // ------------------------------------------------------------- mutations
  await run(BASE, async (w, { settle }) => {
    const p = w.document.createElement('p');
    p.id = 'late';
    p.style.fontSize = '13px';
    p.textContent = 'arrived after the first pass';
    w.document.body.appendChild(p);
    await new Promise((r) => setTimeout(r, 400));
    await settle();
    check('late content gets styled', /font-size/.test(p.getAttribute('style') || ''), p.getAttribute('style'));
  });

  // ------------------------------------------------------ feature switches
  await run(Object.assign({}, BASE, { serif: false }), async (w) => {
    check('serif off means no font-family', !/font-family/.test(w.document.getElementById('p').getAttribute('style') || ''));
  });

  await run(Object.assign({}, BASE, { minLineHeight: 0 }), async (w) => {
    check('line spacing off means no line-height', !/line-height/.test(w.document.getElementById('p').getAttribute('style') || ''));
  });

  // ------------------------------------------------------- auto-detection
  const AUTO = Object.assign({}, BASE, { autoDetect: true, minFontSize: 16 });
  const untouched = (w) => !/important/.test(w.document.body.innerHTML);
  const mark = (w) => w.document.documentElement.getAttribute('data-soft-reader');

  await run(AUTO, async (w) => {
    check('comfortable page is left completely alone', untouched(w), mark(w));
    check('comfortable page is marked standby', mark(w) === 'standby');
  }, COMFORTABLE);

  await run(AUTO, async (w) => {
    check('small body text triggers treatment', !untouched(w));
    check('treated page is marked on', mark(w) === 'on');
  }, TINY);

  await run(AUTO, async (w) => {
    check('faint body text triggers treatment', !untouched(w));
  }, FAINT);

  await run(AUTO, async (w) => {
    check('cramped leading triggers treatment', !untouched(w));
  }, CRAMPED);

  // Leading below the minimum but not actually cramped must not tip the page:
  // 1.44 is under the 1.5 target yet nowhere near the 1.25 bar for judging.
  await run(AUTO, async (w) => {
    check('slightly-under leading does not tip a good page', untouched(w), mark(w));
  }, page('font-size:18px; line-height:26px; color:rgb(30,30,30)'));

  // One faint caption among good prose is under the 20% share.
  await run(AUTO, async (w) => {
    check('a single faint caption does not tip a good page', untouched(w), mark(w));
  }, `<html><body style="font-size:16px">
        ${Array.from({ length: 6 }, (_, i) => `<p id="p${i}" style="font-size:18px; line-height:29px; color:rgb(30,30,30)">Typography is the craft of endowing human language with a durable visual form, rooted in the earliest scratches of quill on parchment.</p>`).join('')}
        <p id="caption" style="font-size:18px; line-height:29px; color:rgb(190,190,190)">A faint caption.</p>
      </body></html>`);

  await run(AUTO, async (w) => {
    check('a page with almost no text is left alone', untouched(w), mark(w));
  }, '<html><body style="font-size:11px"><p id="x" style="font-size:11px">Short.</p></body></html>');

  // --- overrides
  await run(Object.assign({}, AUTO, { forced: { 'https://example.test': true } }), async (w) => {
    check('forced site is treated despite reading well', !untouched(w));
  }, COMFORTABLE);

  await run(Object.assign({}, AUTO, { autoDetect: false }), async (w) => {
    check('auto-detect off treats everything', !untouched(w));
  }, COMFORTABLE);

  await run(Object.assign({}, AUTO, { sites: { 'https://example.test': false } }), async (w) => {
    check('a disabled site is not even assessed', mark(w) === null);
  }, TINY);

  // --- late content can change the verdict
  await run(AUTO, async (w, { settle }) => {
    check('empty shell starts in standby', w.document.documentElement.getAttribute('data-soft-reader') === 'standby');
    const article = w.document.createElement('div');
    article.innerHTML = Array.from({ length: 5 }, (_, i) =>
      `<p style="font-size:11px; line-height:17px; color:rgb(30,30,30)">Typography is the craft of endowing human language with a durable visual form, rooted in the earliest scratches of quill on parchment.</p>`).join('');
    w.document.body.appendChild(article);
    await new Promise((r) => setTimeout(r, 1200));
    await settle();
    check('late small text flips standby into treatment',
      w.document.documentElement.getAttribute('data-soft-reader') === 'on' && /important/.test(w.document.body.innerHTML));
  }, '<html><body style="font-size:16px"><div id="shell"></div></body></html>');

  console.log(failures ? `\n${failures} FAILURES` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
