'use strict';

/**
 * Keeps the toolbar button honest about whether Soft Reader is running on the
 * tab in front of you, and handles the keyboard shortcut.
 *
 * Under MV3 this is an event page: it is torn down when idle and rebuilt on the
 * next event, so it holds no state between events. What a page decided is asked
 * of that page when needed, and pushed by the page when it decides.
 */

const BADGE_OFF = '#8a8a8a';
const BADGE_STANDBY = '#4f8a4f';

async function describe(tab) {
  const origin = tab && tab.url ? srOrigin(tab.url) : null;
  if (!origin) return { origin: null, on: false, supported: false };
  const settings = await srGet();
  return { origin, on: srIsActive(settings, origin), supported: true };
}

/**
 * Ask the page what it did. Frame 0 so the answer comes from the top document
 * rather than whichever iframe replies first. Null means no content script is
 * there to answer: a privileged page, a tab that predates the addon, or host
 * permissions not yet granted.
 */
async function askTab(tabId) {
  try {
    const reply = await browser.tabs.sendMessage(tabId, { type: 'sr:status' }, { frameId: 0 });
    return reply && reply.state ? reply.state : null;
  } catch (e) {
    return null;
  }
}

async function updateBadge(tab, knownState) {
  if (!tab || tab.id === undefined || tab.id === browser.tabs.TAB_ID_NONE) return;
  const state = await describe(tab);

  let text = '';
  let colour = BADGE_OFF;
  let title = 'Soft Reader';

  if (!state.supported) {
    title = 'Soft Reader — not available on this page';
  } else if (!state.on) {
    text = 'off';
    title = `Soft Reader — off for ${state.origin}`;
  } else {
    const reported = knownState !== undefined ? knownState : await askTab(tab.id);
    if (reported === 'standby') {
      text = 'ok';
      colour = BADGE_STANDBY;
      title = 'Soft Reader — this page already reads well, so nothing was changed';
    } else {
      title = `Soft Reader — on for ${state.origin}`;
    }
  }

  try {
    await browser.action.setBadgeText({ tabId: tab.id, text });
    await browser.action.setBadgeBackgroundColor({ tabId: tab.id, color: colour });
    await browser.action.setTitle({ tabId: tab.id, title });
  } catch (e) {
    // Tab closed mid-flight; nothing to update.
  }
}

async function updateAllBadges() {
  let tabs;
  try {
    tabs = await browser.tabs.query({});
  } catch (e) {
    return; // No tabs permission yet.
  }
  await Promise.all(tabs.map((tab) => updateBadge(tab)));
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // A navigating tab has no verdict yet; clear the old one rather than let it
  // describe the previous page.
  if (changeInfo.url || changeInfo.status === 'loading') updateBadge(tab, null);
  else if (changeInfo.status === 'complete') updateBadge(tab);
});

browser.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    updateBadge(await browser.tabs.get(tabId));
  } catch (e) {
    // Tab vanished between the event and the lookup.
  }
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
  if (!settings.enabled) {
    await srSet({ enabled: true, sites: Object.assign({}, settings.sites, { [origin]: true }) });
  } else {
    await srToggleSite(origin);
  }
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message) return undefined;

  // Content scripts in cross-origin frames cannot see the tab's URL, so they ask.
  if (message.type === 'sr:origin') {
    return Promise.resolve(sender.tab && sender.tab.url ? srOrigin(sender.tab.url) : null);
  }

  // A page reporting what it decided, as it decides it.
  if (message.type === 'sr:verdict' && sender.tab) {
    updateBadge(sender.tab, message.state);
  }
  return undefined;
});

// Only on the events that mean badges are genuinely unset. Top-level work runs
// every time the event page wakes, so it stays cheap.
browser.runtime.onInstalled.addListener(updateAllBadges);
browser.runtime.onStartup.addListener(updateAllBadges);
