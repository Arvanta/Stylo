/*
 * Builds the CSS chunks that apply to one page. Shared by the content script
 * (which injects them as <style> elements) and the background page (which
 * inserts them early, before the content script has read storage).
 * Every chunk is kept separate so a mistake in one cannot affect the others.
 */
const StyloCompose = (() => {
  const cleanLabel = text => String(text || '').replace(/\*\//g, '* /').replace(/[\r\n]/g, ' ');

  function applyVariables(css, variables) {
    let rules = typeof css === 'string' ? css : '';
    for (const variable of Array.isArray(variables) ? variables : []) {
      if (!variable || typeof variable.token !== 'string' || !variable.token) continue;
      rules = rules.split(variable.token).join(String(variable.value ?? ''));
    }
    return rules;
  }

  // `preview` (optional) maps a style id, or 'global', to the CSS being typed in
  // the manager right now. It replaces the saved CSS for that id. A null or empty
  // value hides the saved CSS on this page; a non-empty value is applied.
  function build(data, url, preview = null) {
    const chunks = [];
    if (!data || !data.enabled) return chunks;
    const previewing = id => !!preview && preview.has(id);

    const globalCss = typeof data.globalCss === 'string' ? data.globalCss : '';
    if (!previewing('global') && data.globalEnabled !== false && globalCss) {
      chunks.push({ id: 'global', label: 'Stylo: Global CSS', css: globalCss });
    }

    const styles = Array.isArray(data.styles) ? data.styles : [];
    for (const style of styles) {
      if (!style || !style.enabled || previewing(String(style.id)) || !StyloMatch.matches(style, url)) continue;
      const rules = applyVariables(style.css, style.variables);
      if (rules) chunks.push({ id: String(style.id), label: cleanLabel(style.name), css: rules });
    }

    if (preview) {
      for (const [id, css] of preview) {
        if (typeof css !== 'string' || !css) continue;
        const chunk = { id, label: id === 'global' ? 'Stylo: Global CSS (preview)' : 'Stylo: preview', css };
        if (id === 'global') chunks.unshift(chunk); else chunks.push(chunk);
      }
    }
    return chunks;
  }

  const toText = chunk => `/* ${chunk.label} */\n${chunk.css}`;

  return Object.freeze({ build, toText, applyVariables });
})();
