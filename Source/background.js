'use strict';

const MANAGER_URL = browser.runtime.getURL('manager.html');
const readyManagers = new Set();
const pendingManagerRequests = new Map();

// Runs on install, extension update, and browser update. Never overwrite data.
browser.runtime.onInstalled.addListener(() => Store.fillDefaults({ version: 1 }));

// ---- Manager tab: only one may exist -------------------------------------

async function managerTabs() {
  const all = await browser.tabs.query({});
  return all
    .filter(t => t.url && (t.url === MANAGER_URL || t.url.startsWith(MANAGER_URL + '#')))
    .sort((a, b) => a.id - b.id);
}

async function focusTab(tab) {
  await browser.tabs.update(tab.id, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
}

function sendManagerRequest(tabId, req) {
  browser.runtime.sendMessage({
    type: 'manager-request', tabId,
    add: req.add || '', domain: req.domain || '', styleId: req.styleId || '', view: req.view || ''
  }).catch(() => {});
}

function askManager(tabId, req) {
  if (!req.add && !req.domain && !req.styleId && !req.view) return;
  const request = { add: req.add || '', domain: req.domain || '', styleId: req.styleId || '', view: req.view || '' };
  if (readyManagers.has(tabId)) {
    sendManagerRequest(tabId, request);
    return;
  }
  const queue = pendingManagerRequests.get(tabId) || [];
  queue.push(request);
  pendingManagerRequests.set(tabId, queue);
}

async function openManager(req = {}) {
  const [tab] = await managerTabs();
  if (!tab) {
    let hash = '';
    if (req.add) hash = '#add=' + encodeURIComponent(req.add);
    else if (req.domain) {
      hash = '#domain=' + encodeURIComponent(req.domain);
      if (req.styleId) hash += '&styleId=' + encodeURIComponent(req.styleId);
    } else if (req.styleId) hash = '#styleId=' + encodeURIComponent(req.styleId);
    await browser.tabs.create({ url: MANAGER_URL + hash, active: true });
    return;
  }
  await focusTab(tab);
  const request = (req.add || req.domain || req.styleId)
    ? req
    : { ...req, view: req.view || 'global' };
  askManager(tab.id, request);
}

// A manager page just loaded. If another one already exists, keep one tab and
// hand the request to that tab. Readiness is signaled separately by the page.
async function onManagerOpened(msg, sender) {
  const me = sender.tab;
  if (!me) return { keep: true, tabId: null };
  const [keeper] = await managerTabs();
  if (!keeper || keeper.id === me.id) return { keep: true, tabId: me.id };
  await focusTab(keeper);
  const request = (msg.add || msg.domain || msg.styleId)
    ? { add: msg.add, domain: msg.domain, styleId: msg.styleId }
    : { view: 'global' };
  askManager(keeper.id, request);
  await browser.tabs.remove(me.id);
  return { keep: false, tabId: me.id };
}

async function onManagerReady(sender) {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  readyManagers.add(tabId);
  const queue = pendingManagerRequests.get(tabId) || [];
  pendingManagerRequests.delete(tabId);
  for (const request of queue) sendManagerRequest(tabId, request);
}

async function applyToActiveTab() {
  const data = await Store.get();
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  // This message is used by the popup, whose active tab is the site. The
  // manager relies on storage.onChanged so it never refreshes its own tab.
  if (tab && /^https?:/i.test(tab.url || '')) {
    browser.tabs.sendMessage(tab.id, { type: 'refresh', data }).catch(() => {});
  }
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && tab.url && tab.url.startsWith(MANAGER_URL)) {
    readyManagers.delete(tabId);
  }
});

browser.tabs.onRemoved.addListener(tabId => {
  readyManagers.delete(tabId);
  pendingManagerRequests.delete(tabId);
  earlyByTab.delete(tabId);
  contentDone.delete(tabId);
  if (previewOwners.has(tabId)) clearPreviews(tabId);
});

// ---- Live preview ---------------------------------------------------------
// The manager sends the CSS being typed. It is shown, unsaved, on every open web
// page the style would apply to, and removed again on save, discard or close.
const previewOwners = new Map(); // manager tab id -> Set of preview ids it started
const webTabs = () => browser.tabs.query({ url: ['http://*/*', 'https://*/*'] });

async function onPreview(msg, sender) {
  const owner = sender.tab && sender.tab.id;
  const id = String(msg.id || '');
  if (owner == null || !id) return;
  if (!previewOwners.has(owner)) previewOwners.set(owner, new Set());
  previewOwners.get(owner).add(id);
  const draft = { matchType: msg.matchType, target: msg.target };
  for (const tab of await webTabs()) {
    let css = null; // null: the saved version of this style must not show on this page
    if (msg.enabled !== false && (msg.scope === 'global' || StyloMatch.matches(draft, tab.url))) css = String(msg.css ?? '');
    browser.tabs.sendMessage(tab.id, { type: 'preview', id, css }).catch(() => {});
  }
}

async function endPreview(id, owner) {
  id = String(id || '');
  if (!id) return;
  if (owner != null && previewOwners.has(owner)) previewOwners.get(owner).delete(id);
  for (const tab of await webTabs()) {
    browser.tabs.sendMessage(tab.id, { type: 'preview', id, clear: true }).catch(() => {});
  }
}

async function clearPreviews(owner) {
  const ids = previewOwners.get(owner);
  previewOwners.delete(owner);
  if (ids) for (const id of ids) await endPreview(id, owner);
}

// ---- Early injection ------------------------------------------------------
// A content script has to read storage asynchronously, so a page can paint once
// before its styles arrive. At navigation commit the background page (which
// keeps the data in memory) inserts the same CSS with tabs.insertCSS. The
// content script then reports that its own <style> elements are in place and
// the early copy is removed again. Set to false to rely on the content script only.
const EARLY_INJECTION = true;

let dataCache = null;
browser.storage.onChanged.addListener((changes, area) => { if (area === 'local') dataCache = null; });
function currentData() {
  if (!dataCache) dataCache = Store.get().catch(error => { dataCache = null; throw error; });
  return dataCache;
}

const earlyByTab = new Map(); // tabId -> { codes, ready }
const contentDone = new Set(); // tabs whose content script has applied its own styles

async function removeEarly(tabId, entry) {
  if (earlyByTab.get(tabId) !== entry) return;
  earlyByTab.delete(tabId);
  await Promise.all(entry.codes.map(code =>
    browser.tabs.removeCSS(tabId, { code, frameId: 0 }).catch(() => {})));
}

function insertEarly(details) {
  if (!EARLY_INJECTION || details.frameId !== 0 || details.tabId < 0 || !/^https?:/i.test(details.url || '')) return;
  const tabId = details.tabId;
  contentDone.delete(tabId);
  const entry = { codes: [], ready: null };
  earlyByTab.set(tabId, entry); // a new document: any older entry died with the old one
  entry.ready = (async () => {
    try {
      const chunks = StyloCompose.build(await currentData(), details.url);
      entry.codes = chunks.map(StyloCompose.toText);
      await Promise.all(entry.codes.map(code =>
        browser.tabs.insertCSS(tabId, { code, frameId: 0, runAt: 'document_start' }).catch(() => {})));
    } catch {}
    // The content script may have finished while we were still inserting.
    if (contentDone.has(tabId)) await removeEarly(tabId, entry);
  })();
}

async function onContentApplied(sender) {
  if (!sender.tab || sender.frameId !== 0) return;
  const tabId = sender.tab.id;
  contentDone.add(tabId);
  const entry = earlyByTab.get(tabId);
  if (!entry) return;
  await entry.ready;
  await removeEarly(tabId, entry);
}

browser.webNavigation.onCommitted.addListener(insertEarly);

// URL-prefix and regex rules must be re-evaluated after SPA history changes.
function refreshAfterRouteChange(details) {
  if (details.frameId !== 0 || details.tabId < 0 || !/^https?:/i.test(details.url || '')) return;
  browser.tabs.sendMessage(details.tabId, { type: 'url-change', url: details.url }).catch(() => {});
}

browser.webNavigation.onHistoryStateUpdated.addListener(refreshAfterRouteChange);
browser.webNavigation.onReferenceFragmentUpdated.addListener(refreshAfterRouteChange);

// Not async on purpose: returning undefined leaves messages for other
// extension pages unanswered by this listener.
browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg) return;
  if (msg.type === 'open-manager') return openManager(msg);
  if (msg.type === 'manager-opened') return onManagerOpened(msg, sender);
  if (msg.type === 'manager-ready') return onManagerReady(sender);
  if (msg.type === 'apply') return applyToActiveTab();
  if (msg.type === 'content-applied') return onContentApplied(sender);
  if (msg.type === 'preview') return onPreview(msg, sender);
  if (msg.type === 'preview-end') return endPreview(msg.id, sender.tab && sender.tab.id);
  if (msg.type === 'preview-clear-all') return clearPreviews(sender.tab && sender.tab.id);
});
