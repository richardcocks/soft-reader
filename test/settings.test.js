/**
 * Per-site resolution rules. These decide whether the addon runs at all, so
 * they are worth pinning down independently of any DOM.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');

let store = {};
global.browser = {
  storage: {
    local: {
      get: async () => JSON.parse(JSON.stringify(store)),
      set: async (obj) => { Object.assign(store, obj); }
    }
  }
};

const src = fs.readFileSync(path.join(SRC, 'lib', 'settings.js'), 'utf8');
const api = eval(src + ';({ SR_DEFAULTS, srOrigin, srIsActive, srShouldAssess, srToggleSite, srGet, srSet, srNormalize })');

let failures = 0;
function check(name, cond, extra) {
  if (!cond) { failures++; console.log('FAIL', name, extra === undefined ? '' : extra); }
  else console.log('ok  ', name, extra === undefined ? '' : extra);
}

// --- origins
check('https origin', api.srOrigin('https://example.com/a/b?c=1#d') === 'https://example.com');
check('http origin', api.srOrigin('http://example.com:8080/x') === 'http://example.com:8080');
check('subdomains are distinct', api.srOrigin('https://a.example.com/') !== api.srOrigin('https://b.example.com/'));
check('file urls collapse to one key', api.srOrigin('file:///C:/tmp/x.html') === 'file://');
check('about: pages are excluded', api.srOrigin('about:config') === null);
check('moz-extension pages are excluded', api.srOrigin('moz-extension://abc/options.html') === null);
check('garbage is excluded', api.srOrigin('not a url') === null);

// --- activation matrix
const S = (patch) => api.srNormalize(Object.assign({ enabled: true, defaultOn: true, sites: {} }, patch));
const O = 'https://example.com';

check('default on, no override -> on', api.srIsActive(S({}), O) === true);
check('default off, no override -> off', api.srIsActive(S({ defaultOn: false }), O) === false);
check('override off beats default on', api.srIsActive(S({ sites: { [O]: false } }), O) === false);
check('override on beats default off', api.srIsActive(S({ defaultOn: false, sites: { [O]: true } }), O) === true);
check('master off beats override on', api.srIsActive(S({ enabled: false, sites: { [O]: true } }), O) === false);
check('null origin -> off', api.srIsActive(S({}), null) === false);
check('another site is unaffected', api.srIsActive(S({ sites: { [O]: false } }), 'https://other.com') === true);

// --- assess vs treat outright
const A = (patch) => api.srNormalize(Object.assign({ autoDetect: true, forced: {} }, patch));
check('auto-detect on -> assess first', api.srShouldAssess(A({}), O) === true);
check('auto-detect off -> treat outright', api.srShouldAssess(A({ autoDetect: false }), O) === false);
check('a forced site skips assessment', api.srShouldAssess(A({ forced: { [O]: true } }), O) === false);
check('forcing one site does not affect another',
  api.srShouldAssess(A({ forced: { [O]: true } }), 'https://other.com') === true);

// --- toggling keeps the override list minimal
(async () => {
  store = { settings: api.srNormalize({ enabled: true, defaultOn: true, sites: {} }) };

  let now = await api.srToggleSite(O);
  check('first toggle turns the site off', now === false);
  check('an exception is recorded', (await api.srGet()).sites[O] === false);

  now = await api.srToggleSite(O);
  check('second toggle turns it back on', now === true);
  check('redundant exception is dropped', Object.keys((await api.srGet()).sites).length === 0,
    JSON.stringify((await api.srGet()).sites));

  store = { settings: api.srNormalize({ enabled: true, defaultOn: false, sites: {} }) };
  now = await api.srToggleSite(O);
  check('with defaultOn false the first toggle turns it on', now === true);
  check('that exception is kept', (await api.srGet()).sites[O] === true);

  // --- defaults survive a partial stored object
  store = { settings: { minFontSize: 19 } };
  const loaded = await api.srGet();
  check('stored value wins', loaded.minFontSize === 19);
  check('missing values fall back to defaults', loaded.minContrast === api.SR_DEFAULTS.minContrast);
  check('missing sites becomes an object', typeof loaded.sites === 'object' && loaded.sites !== null);

  store = {};
  const empty = await api.srGet();
  check('empty storage yields defaults', empty.minFontSize === api.SR_DEFAULTS.minFontSize);

  console.log(failures ? `\n${failures} FAILURES` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
