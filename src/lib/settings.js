'use strict';

/**
 * Shared settings helpers. Loaded as a content script, as a background script,
 * and via <script> in the popup/options pages, so everything here is a plain
 * global — no modules, no bundler.
 */

const SR_DEFAULTS = Object.freeze({
  // Master switch. When false the addon does nothing anywhere.
  enabled: true,
  // Whether an unseen site gets Soft Reader by default.
  defaultOn: true,

  // Read the page first and step back entirely when it is already comfortable,
  // rather than restyling everything on principle.
  autoDetect: true,

  // Text is never rendered below this many CSS pixels.
  minFontSize: 16,
  // Scale the whole page proportionally when body text is under the minimum,
  // so headings keep their relative weight instead of everything flattening.
  scaleUp: true,
  // Ceiling on that proportional scale.
  maxScale: 1.5,

  // Minimum line-height, as a multiple of font size. 0 disables.
  minLineHeight: 1.5,

  // Minimum WCAG contrast ratio for body text. 0 disables.
  minContrast: 4.5,

  // Serif body text.
  serif: true,
  serifStack: 'Georgia, "Iowan Old Style", Charter, "Bitstream Charter", "Palatino Linotype", Palatino, "Times New Roman", serif',

  // Leave text alone when it sits on a background image or gradient, where the
  // real backdrop colour is unknowable and "fixing" it usually looks worse.
  skipTexturedBackgrounds: true,

  // origin -> true/false, overriding defaultOn.
  sites: {},

  // origin -> true, for sites where you want the treatment applied even though
  // the page reads well enough on its own.
  forced: {}
});

function srNormalize(raw) {
  const s = Object.assign({}, SR_DEFAULTS, raw || {});
  s.sites = Object.assign({}, raw && raw.sites);
  s.forced = Object.assign({}, raw && raw.forced);
  return s;
}

async function srGet() {
  const stored = await browser.storage.local.get('settings');
  return srNormalize(stored && stored.settings);
}

async function srSet(patch) {
  const next = Object.assign(await srGet(), patch);
  await browser.storage.local.set({ settings: next });
  return next;
}

/** Stable key for a page. Returns null for pages we should never touch. */
function srOrigin(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return null;
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
  if (u.protocol === 'file:') return 'file://';
  return null;
}

function srIsActive(settings, origin) {
  if (!settings.enabled) return false;
  if (!origin) return false;
  if (Object.prototype.hasOwnProperty.call(settings.sites, origin)) {
    return settings.sites[origin] === true;
  }
  return settings.defaultOn === true;
}

/** Whether this site should be assessed first rather than treated outright. */
function srShouldAssess(settings, origin) {
  return settings.autoDetect === true && settings.forced[origin] !== true;
}

/**
 * Flip one site. If the resulting state matches the global default we drop the
 * override entirely, so the site list stays short and meaningful.
 */
async function srToggleSite(origin) {
  const settings = await srGet();
  const next = !srIsActive(settings, origin);
  const sites = Object.assign({}, settings.sites);
  if (next === settings.defaultOn) delete sites[origin];
  else sites[origin] = next;
  await srSet({ sites });
  return next;
}
