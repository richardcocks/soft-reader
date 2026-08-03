'use strict';

const el = (id) => document.getElementById(id);

let origin = null;
let tabId = null;
let settings = null;
let report = null;
let granted = true;

const ALL_SITES = { origins: ['<all_urls>'] };
let writeTimer = null;
let queued = {};

/**
 * Slider writes are debounced so dragging does not thrash storage. Patches
 * accumulate rather than replace, or nudging two sliders in quick succession
 * would drop the first change.
 */
function write(patch) {
  settings = Object.assign({}, settings, patch);
  Object.assign(queued, patch);
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    const batch = queued;
    queued = {};
    srSet(batch);
  }, 100);
}

/** Describe the page in the terms the assessment actually judged it on. */
function measurements(v) {
  const parts = [];
  if (v.bodyFontSize) parts.push(`${v.bodyFontSize.toFixed(0)}px`);
  if (v.bodyContrast) parts.push(`${v.bodyContrast.toFixed(1)}:1`);
  if (v.bodyLeading) parts.push(`${v.bodyLeading.toFixed(2)} leading`);
  return parts.join(' · ');
}

function renderStatus() {
  const box = el('status');
  const text = el('status-text');
  const force = el('force');
  const forced = origin !== null && settings.forced[origin] === true;

  el('permission').hidden = granted;

  // Without host access the addon cannot read the page at all, and it cannot
  // read the tab's URL either — so say that plainly instead of reporting a
  // per-site state that would be meaningless.
  if (!granted) {
    box.hidden = true;
    return;
  }

  if (!origin || !srIsActive(settings, origin)) {
    box.hidden = true;
    return;
  }

  if (report === null) {
    box.hidden = false;
    box.dataset.state = 'unknown';
    text.textContent = 'Not running on this page yet — reload it.';
    force.hidden = true;
    return;
  }

  box.hidden = false;
  box.dataset.state = report.state;
  force.hidden = false;

  if (report.state === 'standby') {
    const v = report.verdict;
    text.textContent = v && v.decided
      ? `This page already reads well (${measurements(v)}), so nothing was changed.`
      : 'Not enough text on this page to judge, so nothing was changed.';
    force.textContent = 'Apply here anyway';
  } else {
    const v = report.verdict;
    if (forced) {
      text.textContent = 'Always applied on this site.';
      force.textContent = 'Only when needed';
    } else if (v && v.reasons && v.reasons.length) {
      text.textContent = `Applied because ${v.reasons.join(', and ')}.`;
      force.textContent = 'Always apply here';
    } else {
      text.textContent = 'Applied to this page.';
      force.textContent = 'Always apply here';
    }
  }
}

function render() {
  const supported = origin !== null;
  const on = srIsActive(settings, origin);

  el('site-name').textContent = supported
    ? origin.replace(/^https?:\/\//, '')
    : 'Not available on this page';
  el('site-toggle').checked = on;
  el('site-toggle').disabled = !supported;
  el('controls').dataset.disabled = String(!settings.enabled);

  el('min-font').value = settings.minFontSize;
  el('out-font').textContent = `${settings.minFontSize}px`;

  el('min-contrast').value = settings.minContrast;
  el('out-contrast').textContent = settings.minContrast > 0
    ? `${settings.minContrast.toFixed(1)}:1`
    : 'off';

  el('min-line').value = settings.minLineHeight;
  el('out-line').textContent = settings.minLineHeight > 1
    ? settings.minLineHeight.toFixed(2)
    : 'off';

  el('serif').checked = settings.serif;
  el('scale-up').checked = settings.scaleUp;
  el('master').textContent = settings.enabled ? 'Disable everywhere' : 'Enable everywhere';
  renderStatus();
}

/**
 * Pin this site to always-treated, or release it back to being judged. Either
 * way the page has to re-run, so ask it to.
 */
el('force').addEventListener('click', async () => {
  if (!origin) return;
  const forced = Object.assign({}, settings.forced);
  if (forced[origin]) delete forced[origin];
  else forced[origin] = true;
  settings = await srSet({ forced });
  await refreshReport();
  render();
});

/**
 * Drive the switch from what it now reads, not from a blind flip: turning it on
 * while the addon is disabled everywhere has to enable both at once, and a flip
 * would undo itself.
 */
el('site-toggle').addEventListener('change', async (e) => {
  if (!origin) return;
  const want = e.target.checked;
  const patch = {};
  if (want && !settings.enabled) patch.enabled = true;

  const defaultOn = settings.defaultOn;
  const sites = Object.assign({}, settings.sites);
  if (want === defaultOn) delete sites[origin];
  else sites[origin] = want;
  patch.sites = sites;

  settings = await srSet(patch);
  render();
});

el('min-font').addEventListener('input', (e) => {
  write({ minFontSize: Number(e.target.value) });
  render();
});

el('min-contrast').addEventListener('input', (e) => {
  const value = Number(e.target.value);
  write({ minContrast: value <= 1 ? 0 : value });
  render();
});

el('min-line').addEventListener('input', (e) => {
  const value = Number(e.target.value);
  write({ minLineHeight: value <= 1 ? 0 : value });
  render();
});

el('serif').addEventListener('change', (e) => {
  write({ serif: e.target.checked });
  render();
});

el('scale-up').addEventListener('change', (e) => {
  write({ scaleUp: e.target.checked });
  render();
});

el('master').addEventListener('click', async () => {
  settings = await srSet({ enabled: !settings.enabled });
  render();
});

el('options').addEventListener('click', () => {
  browser.runtime.openOptionsPage();
  window.close();
});

/**
 * MV3 host permissions are not granted at install on Firefox — the user has to
 * allow them. Requesting must happen inside a user gesture, so it hangs off
 * this click. Firefox closes the popup to show its own dialog.
 */
el('grant').addEventListener('click', async () => {
  try {
    granted = await browser.permissions.request(ALL_SITES);
  } catch (e) {
    granted = false;
  }
  if (granted) {
    await refreshReport();
    render();
  }
});

/**
 * Ask the page itself what it did. Targeting frame 0 keeps the answer coming
 * from the top document rather than whichever iframe replies first.
 */
async function refreshReport() {
  if (tabId === null) return;
  // The content script re-runs on a settings change; give it a moment to land.
  await new Promise((r) => setTimeout(r, 150));
  try {
    report = await browser.tabs.sendMessage(tabId, { type: 'sr:status' }, { frameId: 0 });
  } catch (e) {
    report = null; // No content script here — page predates the addon, or is privileged.
  }
}

(async function init() {
  try {
    granted = await browser.permissions.contains(ALL_SITES);
  } catch (e) {
    granted = true; // Cannot tell; assume fine rather than nag.
  }

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  origin = tab && tab.url ? srOrigin(tab.url) : null;
  tabId = tab ? tab.id : null;
  settings = await srGet();
  render();
  await refreshReport();
  render();
})();
