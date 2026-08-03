'use strict';

const el = (id) => document.getElementById(id);

let settings = null;
let statusTimer = null;

function note(message) {
  el('status').textContent = message;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el('status').textContent = ''; }, 1600);
}

async function update(patch) {
  settings = await srSet(patch);
  render();
  note('Saved');
}

/**
 * Show the settings on live text, including the contrast correction, so the
 * numbers mean something before you go looking for a page to try them on.
 */
function renderPreview() {
  const box = el('preview');
  const surface = SRColor.parse(getComputedStyle(box).backgroundColor) || SRColor.WHITE;
  const bg = surface.a < 1 ? SRColor.over(surface, SRColor.WHITE) : surface;

  const size = settings.minFontSize;
  const family = settings.serif ? settings.serifStack : '';
  const leading = settings.minLineHeight > 1 ? String(settings.minLineHeight) : '';

  for (const p of box.querySelectorAll('p')) {
    p.style.fontSize = `${size}px`;
    p.style.lineHeight = leading;
    p.style.fontFamily = family;
    p.style.color = '';
  }
  box.querySelector('.preview-heading').style.fontSize = `${(size * 1.5).toFixed(1)}px`;

  const faint = box.querySelector('.preview-faint');
  const grey = { r: 150, g: 150, b: 158, a: 1 };
  const target = settings.minContrast > 0 ? settings.minContrast : 0;
  const fixed = target > 0 ? SRColor.ensureContrast(grey, bg, target) : null;
  faint.style.color = SRColor.toCss(fixed || grey);
  faint.textContent = target > 0
    ? `This grey text was corrected to ${SRColor.contrast(fixed || grey, bg).toFixed(1)}:1.`
    : 'Contrast correction is off, so this grey text is left as it is.';
}

function describeSite(origin) {
  const has = Object.prototype.hasOwnProperty.call(settings.sites, origin);
  const labels = [];
  if (has) labels.push(settings.sites[origin] === true ? 'always on' : 'always off');
  if (settings.forced[origin] === true) labels.push('always applied, without assessing');
  return labels.join(', ');
}

function renderSites() {
  const list = el('sites');
  const origins = Array.from(
    new Set(Object.keys(settings.sites).concat(Object.keys(settings.forced)))
  ).sort();
  list.textContent = '';
  el('sites-empty').hidden = origins.length > 0;

  for (const origin of origins) {
    const name = document.createElement('span');
    name.className = 'origin';
    name.textContent = origin;

    const state = document.createElement('span');
    state.className = 'state';
    state.textContent = describeSite(origin);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      const sites = Object.assign({}, settings.sites);
      const forced = Object.assign({}, settings.forced);
      delete sites[origin];
      delete forced[origin];
      update({ sites, forced });
    });

    const row = document.createElement('li');
    row.append(name, state, remove);
    list.append(row);
  }
}

function render() {
  el('auto-detect').checked = settings.autoDetect;
  el('min-font').value = settings.minFontSize;
  el('out-font').textContent = `${settings.minFontSize}px`;

  el('scale-up').checked = settings.scaleUp;
  el('max-scale').value = settings.maxScale;
  el('max-scale').disabled = !settings.scaleUp;
  el('out-scale').textContent = `${settings.maxScale.toFixed(1)}x`;

  el('min-line').value = settings.minLineHeight;
  el('out-line').textContent = settings.minLineHeight > 1 ? settings.minLineHeight.toFixed(2) : 'off';

  el('min-contrast').value = settings.minContrast;
  el('out-contrast').textContent = settings.minContrast > 0 ? `${settings.minContrast.toFixed(1)}:1` : 'off';
  el('skip-textured').checked = settings.skipTexturedBackgrounds;

  el('serif').checked = settings.serif;
  el('serif-stack').disabled = !settings.serif;
  if (document.activeElement !== el('serif-stack')) el('serif-stack').value = settings.serifStack;

  el('default-on').checked = settings.defaultOn;

  renderPreview();
  renderSites();
}

el('auto-detect').addEventListener('change', (e) => update({ autoDetect: e.target.checked }));
el('min-font').addEventListener('input', (e) => update({ minFontSize: Number(e.target.value) }));
el('scale-up').addEventListener('change', (e) => update({ scaleUp: e.target.checked }));
el('max-scale').addEventListener('input', (e) => update({ maxScale: Number(e.target.value) }));

el('min-line').addEventListener('input', (e) => {
  const value = Number(e.target.value);
  update({ minLineHeight: value <= 1 ? 0 : value });
});

el('min-contrast').addEventListener('input', (e) => {
  const value = Number(e.target.value);
  update({ minContrast: value <= 1 ? 0 : value });
});

el('skip-textured').addEventListener('change', (e) => update({ skipTexturedBackgrounds: e.target.checked }));
el('serif').addEventListener('change', (e) => update({ serif: e.target.checked }));

el('serif-stack').addEventListener('change', (e) => {
  const value = e.target.value.trim();
  update({ serifStack: value || SR_DEFAULTS.serifStack });
});

el('default-on').addEventListener('change', (e) => update({ defaultOn: e.target.checked }));

el('reset').addEventListener('click', () => {
  // Thresholds go back to stock; the site list is a record of your decisions.
  update(Object.assign({}, SR_DEFAULTS, { sites: settings.sites, forced: settings.forced }));
});

(async function init() {
  settings = await srGet();
  render();
})();
