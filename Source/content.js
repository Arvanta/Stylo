'use strict';

(() => {
  // One <style> element per rule set, so a broken rule (unclosed brace or
  // comment, misplaced @import) cannot spill into any other style.
  let styleNodes = [];
  let storedData = { enabled: true, styles: [], globalCss: '', globalEnabled: true };
  const DEFAULTS = { enabled: true, styles: [], globalCss: '', globalEnabled: true };

  // Unsaved CSS being typed in the manager: id (or 'global') -> css text, or null to hide the saved CSS.
  const preview = new Map();
  let reported = false;

  function load() {
    return browser.storage.local
      .get(DEFAULTS)
      .then(data => {
        storedData = data;
        render(data, location.href);
        if (!reported) {
          // Tells the background page that the early (pre-paint) CSS can be
          // removed: this script's own <style> elements are now in place.
          reported = true;
          browser.runtime.sendMessage({ type: 'content-applied' }).catch(() => {});
        }
      })
      .catch(() => {});
  }

  function render(data, url) {
    for (const node of styleNodes) node.remove();
    styleNodes = [];
    const parent = document.head || document.documentElement;
    for (const chunk of StyloCompose.build(data, url, preview)) {
      const node = document.createElement('style');
      node.setAttribute('data-stylo', '');
      node.textContent = StyloCompose.toText(chunk);
      parent.appendChild(node);
      styleNodes.push(node);
    }
  }

  browser.runtime.onMessage.addListener(message => {
    if (!message) return;
    if (message.type === 'refresh') {
      storedData = message.data || storedData;
      render(storedData, location.href);
    } else if (message.type === 'url-change') {
      render(storedData, message.url || location.href);
    } else if (message.type === 'preview') {
      if (message.clear) preview.delete(message.id); else preview.set(message.id, message.css);
      render(storedData, location.href);
    }
  });

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local') load();
  });

  // webNavigation handles pushState/replaceState; these cover history traversal
  // and fragments even in cases where the browser emits only a DOM event.
  window.addEventListener('popstate', () => render(storedData, location.href));
  window.addEventListener('hashchange', () => render(storedData, location.href));

  load();
})();
