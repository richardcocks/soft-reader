'use strict';

/**
 * Keeps the toolbar button honest about whether Soft Reader is running on the
 * tab in front of you, and handles the keyboard shortcut.
 */

const BADGE_OFF = '#8a8a8a';
const BADGE_STANDBY = '#4f8a4f';

// tabId -> what the content script reported. Cleared when the tab navigates,
// so a stale verdict never outlives the page it described.
const verdicts = new Map();

async function describe(tab) {
  const origin = tab && tab.url ? srOrigin(tab.url) : null;
  if (!origin) return { origin: null, on: false, supported: false };
  const settings = await srGet();
  return { origin, on: srIsActive(settings, origin), supported: true };
}

async function updateBadge(tab) {
  if (!tab || tab.id === undefined || tab.id === browser.tabs.TAB_ID_NONE) return;
  const state = await describe(tab);

  const reported = verdicts.get(tab.id);

  let text = '';
  let colour = BADGE_OFF;
  let title = 'Soft Reader';
  if (!state.supported) {
    title = 'Soft Reader — not available on this page';
  } else if (!state.on) {
    text = 'off';
    title = `Soft Reader — off for ${state.origin}`;
  } else if (reported === 'standby') {
    text = 'ok';
    colour = BADGE_STANDBY;
    title = 'Soft Reader — this page already reads well, so nothing was changed';
  } else {
    title = `Soft Reader — on for ${state.origin}`;
  }

  try {
    await browser.browserAction.setBadgeText({ tabId: tab.id, text });
    await browser.browserAction.setBadgeBackgroundColor({ tabId: tab.id, color: colour });
    await browser.browserAction.setTitle({ tabId: tab.id, title });
  } catch (e) {
    // Tab closed mid-flight; nothing to update.
  }
}

async function updateAllBadges() {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map(updateBadge));
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading') verdicts.delete(tabId);
  if (changeInfo.status === 'complete' || changeInfo.url) updateBadge(tab);
});

browser.tabs.onRemoved.addListener((tabId) => verdicts.delete(tabId));

browser.tabs.onActivated.addListener(async ({ tabId }) => {
  updateBadge(await browser.tabs.get(tabId));
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) updateAllBadges();
});

browser.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-site') return;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const origin = tab && tab.url ? srOrigin(tab.url) : null;
  if (!origin) return;

  const settings = await srGet();
  // The shortcut should always do something visible: if the master switch is
  // off, turning it back on is the useful interpretation.
  if (!settings.enabled) await srSet({ enabled: true, sites: Object.assign({}, settings.sites, { [origin]: true }) });
  else await srToggleSite(origin);
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message) return undefined;

  // Content scripts in cross-origin frames cannot see the tab's URL, so they ask.
  if (message.type === 'sr:origin') {
    return Promise.resolve(sender.tab && sender.tab.url ? srOrigin(sender.tab.url) : null);
  }

  if (message.type === 'sr:verdict' && sender.tab) {
    verdicts.set(sender.tab.id, message.state);
    updateBadge(sender.tab);
  }
  return undefined;
});

browser.runtime.onInstalled.addListener(updateAllBadges);
updateAllBadges();
