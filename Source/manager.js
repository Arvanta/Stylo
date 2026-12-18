'use strict';

const $ = id => document.getElementById(id);

let data = { ...Store.DEFAULTS };
let selectedId = ''; // the style shown in the editor (view 'cards')
let view = 'global'; // 'cards' | 'global'
let myTabId = null;
let globalEd = null; // Global CSS editor
const editors = new Map(); // style id -> its CSS editor
let helpOpen = null; // the Variables help popup that is currently showing
const drafts = Object.create(null); // style id -> unsaved fields, including variables
const variableSignature = new Map(); // style id -> last variables the editor was checked with

/* ---------- helpers ---------- */

const esc = x => String(x).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const styleById = id => data.styles.find(s => s && String(s.id) === String(id));
const fieldsOf = s => ({
  name: typeof s.name === 'string' ? s.name : '',
  css: typeof s.css === 'string' ? s.css : '',
  target: typeof s.target === 'string' ? s.target : '',
  matchType: ['domain', 'prefix', 'regex'].includes(s.matchType) ? s.matchType : 'domain',
  variables: Array.isArray(s.variables)
    ? s.variables.filter(v => v && typeof v === 'object').map(v => ({ token: String(v.token ?? ''), value: String(v.value ?? '') }))
    : []
});
const cardEl = id => document.querySelector(`.card[data-id="${CSS.escape(String(id))}"]`);
const newStyleId = styles => {
  const used = new Set(styles.filter(Boolean).map(s => String(s.id)));
  let id = Date.now();
  while (used.has(String(id))) id += 1;
  return id;
};

const BACKUP_LIMITS = Object.freeze({
  fileBytes: 4 * 1024 * 1024,
  jsonChars: 4 * 1024 * 1024,
  styles: 1000,
  styleText: 3 * 1024 * 1024,
  styleName: 200,
  styleCss: 500000,
  globalCss: 1500000,
  variables: 100,
  variableToken: 500,
  variableValue: 5000
});

// With a `skipped` array, a style whose target is no longer valid (for example
// a legacy "*.example.com", which could never match) is left out and reported
// instead of rejecting the whole backup. Without it (export), validation is strict.
function normalizeBackup(backup, skipped = null) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    throw new Error('The backup must be a JSON object.');
  }
  const json = JSON.stringify(backup);
  if (!Array.isArray(backup.styles)) throw new Error('The backup does not contain a styles array.');
  if (backup.styles.length > BACKUP_LIMITS.styles || json.length > BACKUP_LIMITS.jsonChars) {
    throw new Error('The backup is too large.');
  }

  const ids = new Set();
  let textSize = 0;
  const styles = backup.styles.map((style, index) => {
    if (!style || typeof style !== 'object' || Array.isArray(style)) {
      throw new Error(`Style ${index + 1} is not a valid object.`);
    }

    let id = style.id;
    if (typeof id === 'number') {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error(`Style ${index + 1} has an invalid ID.`);
    } else if (typeof id === 'string') {
      id = id.trim();
      if (!id || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id)) {
        throw new Error(`Style ${index + 1} has an invalid ID.`);
      }
    } else {
      throw new Error(`Style ${index + 1} has an invalid ID.`);
    }
    const idKey = String(id);
    if (ids.has(idKey)) throw new Error(`Duplicate style ID: ${idKey}`);
    ids.add(idKey);

    const name = style.name === undefined ? '' : style.name;
    const enabled = style.enabled === undefined ? true : style.enabled;
    const matchType = style.matchType === undefined ? 'domain' : style.matchType;
    const rawTarget = style.target;
    const css = style.css === undefined ? '' : style.css;
    if (typeof name !== 'string' || name.length > BACKUP_LIMITS.styleName) throw new Error(`Style ${index + 1} has an invalid name.`);
    if (typeof enabled !== 'boolean') throw new Error(`Style ${index + 1} has an invalid enabled value.`);
    if (!['domain', 'prefix', 'regex'].includes(matchType)) throw new Error(`Style ${index + 1} has an invalid match type.`);
    if (typeof rawTarget !== 'string') throw new Error(`Style ${index + 1} is missing its target.`);
    if (typeof css !== 'string' || css.length > BACKUP_LIMITS.styleCss) throw new Error(`Style ${index + 1} has invalid or oversized CSS.`);

    let target;
    try { target = StyloMatch.validateTarget(matchType, rawTarget); }
    catch (error) {
      if (!skipped) throw new Error(`Style ${index + 1}: ${error.message}`);
      skipped.push({ target: rawTarget.slice(0, 80), reason: error.message });
      return null;
    }

    const rawVariables = style.variables === undefined ? [] : style.variables;
    if (!Array.isArray(rawVariables) || rawVariables.length > BACKUP_LIMITS.variables) {
      throw new Error(`Style ${index + 1} has an invalid variables list.`);
    }
    const tokens = new Set();
    const variables = rawVariables.map((variable, variableIndex) => {
      if (!variable || typeof variable !== 'object' || Array.isArray(variable) ||
          typeof variable.token !== 'string' || typeof variable.value !== 'string') {
        throw new Error(`Style ${index + 1}, variable ${variableIndex + 1} is invalid.`);
      }
      const token = variable.token.trim();
      if (!token || token.length > BACKUP_LIMITS.variableToken || variable.value.length > BACKUP_LIMITS.variableValue) {
        throw new Error(`Style ${index + 1}, variable ${variableIndex + 1} is too long or empty.`);
      }
      if (tokens.has(token)) throw new Error(`Style ${index + 1} contains a duplicate variable token.`);
      tokens.add(token);
      textSize += token.length + variable.value.length;
      return { token, value: variable.value };
    });

    const normalizedName = name.trim() || target.slice(0, BACKUP_LIMITS.styleName);
    textSize += normalizedName.length + target.length + css.length;
    if (textSize > BACKUP_LIMITS.styleText) throw new Error('The backup contains too much style text.');
    return {
      id,
      name: normalizedName,
      enabled,
      matchType,
      target,
      css,
      variables
    };
  }).filter(Boolean);

  const values = { styles };
  if (backup.globalCss !== undefined) {
    if (typeof backup.globalCss !== 'string' || backup.globalCss.length > BACKUP_LIMITS.globalCss) {
      throw new Error('The backup has invalid or oversized global CSS.');
    }
    values.globalCss = backup.globalCss;
  }
  if (backup.enabled !== undefined) {
    if (typeof backup.enabled !== 'boolean') throw new Error('The backup has an invalid global enabled value.');
    values.enabled = backup.enabled;
  }
  if (backup.globalEnabled !== undefined) {
    if (typeof backup.globalEnabled !== 'boolean') throw new Error('The backup has an invalid Global CSS enabled value.');
    values.globalEnabled = backup.globalEnabled;
  }
  if (backup.theme !== undefined) {
    if (!['auto', 'dark', 'light'].includes(backup.theme)) throw new Error('The backup has an invalid theme.');
    values.theme = backup.theme;
  }
  return values;
}


function backupInput(values) {
  return {
    styles: Array.isArray(values.styles) ? values.styles : [],
    globalCss: typeof values.globalCss === 'string' ? values.globalCss : '',
    enabled: typeof values.enabled === 'boolean' ? values.enabled : true,
    globalEnabled: typeof values.globalEnabled === 'boolean' ? values.globalEnabled : true,
    theme: ['auto', 'dark', 'light'].includes(values.theme) ? values.theme : 'auto'
  };
}

function backupExportContent(values) {
  const backup = normalizeBackup(backupInput(values));
  const content = JSON.stringify(backup, null, 2);
  if (new Blob([content]).size > BACKUP_LIMITS.fileBytes) {
    throw new Error('This backup would exceed the maximum import file size. Reduce the saved CSS and try again.');
  }
  return content;
}

function backupMetrics(styles, globalCss, enabled, theme) {
  const raw = { styles, globalCss, enabled, theme };
  let backup = raw;
  try { backup = normalizeBackup(raw); } catch {}

  let styleText = 0;
  const list = Array.isArray(backup.styles) ? backup.styles : (Array.isArray(styles) ? styles : []);
  for (const style of list) {
    if (!style || typeof style !== 'object') continue;
    const name = typeof style.name === 'string' ? style.name : '';
    const target = typeof style.target === 'string' ? style.target : '';
    const css = typeof style.css === 'string' ? style.css : '';
    styleText += name.length + target.length + css.length;
    if (Array.isArray(style.variables)) {
      for (const variable of style.variables) {
        if (!variable || typeof variable !== 'object') continue;
        styleText += String(variable.token ?? '').trim().length + String(variable.value ?? '').length;
      }
    }
  }

  const compact = JSON.stringify(backup);
  const pretty = JSON.stringify(backup, null, 2);
  return {
    styles: Array.isArray(styles) ? styles.length : 0,
    styleText,
    globalCss: typeof globalCss === 'string' ? globalCss.length : 0,
    jsonChars: compact.length,
    exportBytes: new Blob([pretty]).size
  };
}

// Permit an existing over-limit profile to be reduced incrementally, but do
// not let any edit make a breached backup-size limit worse.
function backupSizeError(styles, globalCss, enabled, theme, previousStyles, previousGlobalCss, previousEnabled, previousTheme) {
  const after = backupMetrics(styles, globalCss, enabled, theme);
  const before = Array.isArray(previousStyles)
    ? backupMetrics(previousStyles, previousGlobalCss, previousEnabled, previousTheme)
    : null;
  const checks = [
    ['styles', BACKUP_LIMITS.styles, 'A backup can contain at most 1,000 styles.'],
    ['styleText', BACKUP_LIMITS.styleText, 'The combined style text exceeds the backup limit. Reduce CSS or variables.'],
    ['globalCss', BACKUP_LIMITS.globalCss, 'Global CSS exceeds the backup limit. Reduce it before saving.'],
    ['jsonChars', BACKUP_LIMITS.jsonChars, 'The backup data exceeds the import limit. Reduce the saved content.'],
    ['exportBytes', BACKUP_LIMITS.fileBytes, 'The exported backup would exceed the import file-size limit. Reduce the saved content.']
  ];
  for (const [key, limit, message] of checks) {
    if (after[key] > limit && (!before || after[key] > before[key])) return message;
  }
  return '';
}

function applyTheme(t) {
  document.body.classList.toggle('light', t === 'light' || (t === 'auto' && matchMedia('(prefers-color-scheme: light)').matches));
}

function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Content scripts react to storage.onChanged; the manager must not send an
// active-tab refresh because the active tab is usually this manager page.

/* ---------- dialogs (always resolve, even when closed with Esc) ---------- */

function openDialog(d) {
  return new Promise(resolve => {
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue), { once: true });
    d.showModal();
  });
}

async function askInput(title, message, value) {
  const d = $('input-dialog');
  $('input-title').textContent = title;
  $('input-message').textContent = message;
  $('domain-input').style.display = 'block';
  $('domain-input').value = value;
  $('cancel-input').style.display = 'inline-block';
  $('confirm-input').textContent = 'Continue';
  const r = openDialog(d);
  $('domain-input').focus();
  $('domain-input').select();
  const result = await r;
  return result.startsWith('ok:') ? result.slice(3) : '';
}

async function askNotice(title, message) {
  const d = $('input-dialog');
  $('input-title').textContent = title;
  $('input-message').textContent = message;
  $('domain-input').style.display = 'none';
  $('cancel-input').style.display = 'none';
  $('confirm-input').textContent = 'OK';
  await openDialog(d);
}

async function askConfirm() {
  return (await openDialog($('confirm-dialog'))) === 'yes';
}

// Resolves to 'save' | 'discard' | '' (cancel)
function askUnsaved(message) {
  $('unsaved-message').textContent = message;
  return openDialog($('unsaved-dialog'));
}

/* ---------- unsaved-changes tracking ---------- */

function clearDraft(id) {
  delete drafts[id];
  syncPreview(id);
}

function draftDiffers(id) {
  const d = drafts[id], s = styleById(id);
  if (!d || !s) return false;
  const base = fieldsOf(s);
  return Object.keys(base).some(k => Array.isArray(base[k])
    ? JSON.stringify(base[k]) !== JSON.stringify(d[k])
    : base[k] !== d[k]);
}

function dirtyIds() {
  return Object.keys(drafts).filter(id => {
    if (draftDiffers(id)) return true;
    clearDraft(id);
    return false;
  });
}

const globalDirty = () => !!globalEd && globalEd.get() !== (data.globalCss || '');
const syncGlobalDirty = () => {
  $('global-panel').classList.toggle('dirty', globalDirty());
  syncPreview('global');
};

function readDraft(id) {
  const card = cardEl(id);
  if (!card) return;
  drafts[id] = {
    name: card.querySelector('[data-name]').value,
    css: cssOf(id),
    target: card.querySelector('[data-target]').value,
    matchType: card.querySelector('[data-match]').value,
    variables: Array.from(card.querySelectorAll('.variable-row')).map(row => ({
      token: row.querySelector('[data-var-token]').value,
      value: row.querySelector('[data-var-value]').value
    }))
  };
  const signature = JSON.stringify(drafts[id].variables);
  if (variableSignature.get(id) !== signature) { // a variable changed: re-run the CSS checks
    variableSignature.set(id, signature);
    editors.get(id)?.relint();
  }
  if (!draftDiffers(id)) clearDraft(id);
  card.classList.toggle('dirty', !!drafts[id]);
  card.querySelector('[data-error]').textContent = '';
  document.querySelector(`.style-link[data-style-id="${CSS.escape(String(id))}"]`)?.classList.toggle('dirty', !!drafts[id]);
  syncPreview(id);
}

// The editor holds the live text; fall back to the saved value if it is missing.
function cssOf(id) {
  const ed = editors.get(String(id));
  if (ed) return ed.get();
  const style = styleById(id);
  return (drafts[id] && drafts[id].css) ?? (style ? fieldsOf(style).css : '');
}

/* ---------- live preview ---------- */

// While a style (or Global CSS) has unsaved edits, its draft is shown on the
// open web pages it applies to. The background page decides which tabs match.
const previewTimers = new Map();

function previewPayload(id) {
  if (id === 'global') {
    if (!globalDirty()) return null;
    return { scope: 'global', id, enabled: data.globalEnabled !== false, css: globalEd.get() };
  }
  const draft = drafts[id];
  const style = styleById(id);
  if (!draft || !style) return null;
  return {
    scope: 'style', id, enabled: !!style.enabled,
    matchType: draft.matchType, target: draft.target,
    css: StyloCompose.applyVariables(draft.css, draft.variables)
  };
}

function syncPreview(id) {
  id = String(id);
  clearTimeout(previewTimers.get(id));
  previewTimers.set(id, setTimeout(() => {
    previewTimers.delete(id);
    const payload = previewPayload(id);
    const message = payload ? { type: 'preview', ...payload } : { type: 'preview-end', id };
    try { browser.runtime.sendMessage(message).catch(() => {}); } catch {}
  }, 150));
}

function validate(f, original = null) {
  try {
    f.target = StyloMatch.validateTarget(f.matchType, f.target);
  } catch (error) {
    return error.message || 'Enter a valid matching target.';
  }

  f.name = String(f.name ?? '').trim() || f.target.slice(0, BACKUP_LIMITS.styleName);
  f.css = String(f.css ?? '');
  const oldName = typeof original?.name === 'string' ? original.name : '';
  const oldCss = typeof original?.css === 'string' ? original.css : '';
  if (f.name.length > BACKUP_LIMITS.styleName && f.name.length >= oldName.length) {
    return `Style names can be at most ${BACKUP_LIMITS.styleName} characters.`;
  }
  if (f.css.length > BACKUP_LIMITS.styleCss && f.css.length >= oldCss.length) {
    return `CSS can be at most ${BACKUP_LIMITS.styleCss.toLocaleString()} characters per style.`;
  }

  const variables = Array.isArray(f.variables) ? f.variables : [];
  const seen = new Set();
  for (const variable of variables) {
    const token = String(variable.token || '').trim();
    const value = String(variable.value ?? '');
    if (!token) return 'Each variable needs a non-empty token.';
    if (token.length > BACKUP_LIMITS.variableToken || value.length > BACKUP_LIMITS.variableValue) {
      return 'A variable is too long.';
    }
    if (seen.has(token)) return `The variable token “${token}” is repeated.`;
    seen.add(token);
    variable.token = token;
    variable.value = value;
  }
  if (variables.length > BACKUP_LIMITS.variables) return `A style can have at most ${BACKUP_LIMITS.variables} variables.`;
  f.variables = variables;
  return '';
}

/* ---------- writing (always re-read fresh data, touch one key) ---------- */

async function commitStyles(fn) {
  data.styles = await Store.update('styles', fn);
}

async function saveDrafts(ids) {
  const patch = Object.create(null);
  let bad = false;
  let hasChanges = false;
  for (const id of ids) {
    const style = styleById(id);
    if (!style) continue;
    const source = drafts[id] || fieldsOf(style);
    const f = {
      ...source,
      target: String(source.target ?? '').trim(),
      variables: Array.isArray(source.variables) ? source.variables.map(v => ({ ...v })) : []
    };
    f.name = String(f.name || '').trim() || f.target.slice(0, BACKUP_LIMITS.styleName);
    const err = validate(f, fieldsOf(style));
    if (err) {
      const box = cardEl(id)?.querySelector('[data-error]');
      if (box) box.textContent = err;
      bad = true;
    }
    if (draftDiffers(id)) hasChanges = true;
    patch[id] = f;
  }
  if (bad) return false;
  // A click on Save also validates unchanged/legacy values, but should not
  // create a storage write if the style is already valid and clean.
  if (!hasChanges) return true;

  try {
    await commitStyles(styles => {
      const next = styles.map(s => (s && patch[String(s.id)] ? { ...s, ...patch[String(s.id)] } : s));
      const sizeError = backupSizeError(
        next, data.globalCss || '', data.enabled, data.theme,
        styles, data.globalCss || '', data.enabled, data.theme
      );
      if (sizeError) throw new Error(sizeError);
      return next;
    });
  } catch (error) {
    const box = cardEl(ids[0])?.querySelector('[data-error]');
    if (box) box.textContent = error.message || 'Could not save this style.';
    return false;
  }
  ids.forEach(id => clearDraft(id));
  drawStyleList();
  syncCards();
  return true;
}

async function saveGlobal() {
  const value = globalEd.get();
  try {
    await Store.update('globalCss', current => {
      const previous = typeof current === 'string' ? current : '';
      if (value.length > BACKUP_LIMITS.globalCss && value.length >= previous.length) {
        throw new Error(`Global CSS can be at most ${BACKUP_LIMITS.globalCss.toLocaleString()} characters.`);
      }
      const sizeError = backupSizeError(
        data.styles, value, data.enabled, data.theme,
        data.styles, previous, data.enabled, data.theme
      );
      if (sizeError) throw new Error(sizeError);
      return value;
    });
    data.globalCss = value;
    $('global-error').textContent = '';
    syncGlobalDirty();
    updateGlobalFlag();
    return true;
  } catch (error) {
    $('global-error').textContent = error.message || 'Could not save Global CSS.';
    return false;
  }
}

/* Ask before leaving the current editing context. true = safe to continue. */
async function guardLeave() {
  const ids = dirtyIds();
  const gd = globalDirty();
  if (!ids.length && !gd) return true;

  const parts = [];
  if (ids.length === 1) {
    const s = styleById(ids[0]) || {};
    parts.push(`the style “${(drafts[ids[0]].name || s.name || s.target || ids[0])}”`);
  } else if (ids.length > 1) {
    parts.push(`${ids.length} styles`);
  }
  if (gd) parts.push('Global CSS');
  const answer = await askUnsaved(`You have unsaved changes in ${parts.join(' and ')}. Do you want to save them?`);

  if (answer === 'save') {
    if (ids.length && !(await saveDrafts(ids))) return false;
    if (gd && !(await saveGlobal())) return false;
    return true;
  }
  if (answer === 'discard') {
    ids.forEach(id => clearDraft(id));
    globalEd.set(data.globalCss || '');
    syncGlobalDirty();
    if (view === 'cards') draw();
    return true;
  }
  return false;
}

/* ---------- CSS problems ---------- */

// Counts for the saved text of a style (or Global CSS). Cached, because the
// sidebar asks for every style each time it is redrawn.
const problemCache = new Map();
function countProblems(key, css, variables) {
  const text = typeof css === 'string' ? css : '';
  if (!text.trim()) return { errors: 0, warnings: 0 };
  const cacheKey = key + '\n' + JSON.stringify(variables || []) + '\n' + text;
  let result = problemCache.get(cacheKey);
  if (!result) {
    result = { errors: 0, warnings: 0 };
    try {
      for (const d of StyloEditor.check(text, variables)) result[d.severity === 'error' ? 'errors' : 'warnings']++;
    } catch {}
    if (problemCache.size > 300) problemCache.clear();
    problemCache.set(cacheKey, result);
  }
  return result;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const problemSummary = ({ errors, warnings }) =>
  [errors ? plural(errors, 'error') : '', warnings ? plural(warnings, 'warning') : ''].filter(Boolean).join(', ');

const FLAG_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v5M12 18h.01"/></svg>';

// The list under the editor: what the browser will ignore, with a link to each line.
function renderProblems(box, list, editor) {
  box.textContent = '';
  box.hidden = list.length === 0;
  if (!list.length) return;
  const counts = { errors: list.filter(d => d.severity === 'error').length };
  counts.warnings = list.length - counts.errors;
  box.classList.toggle('has-error', counts.errors > 0);
  const head = document.createElement('p');
  head.className = 'problems-head';
  head.textContent = problemSummary(counts);
  const items = document.createElement('ul');
  for (const d of list.slice(0, 4)) {
    const li = document.createElement('li');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'problem-line';
    jump.textContent = 'Line ' + d.line;
    jump.onclick = () => editor()?.goTo(d.from);
    const text = document.createElement('span');
    text.textContent = d.message;
    li.append(jump, text);
    items.appendChild(li);
  }
  if (list.length > 4) {
    const more = document.createElement('li');
    more.className = 'problems-more';
    more.textContent = `and ${list.length - 4} more (see the markers in the editor)`;
    items.appendChild(more);
  }
  box.append(head, items);
}

function flash(note, message, warn) {
  if (!note) return;
  note.textContent = message;
  note.classList.toggle('warn', !!warn);
  clearTimeout(note._timer);
  note._timer = setTimeout(() => { note.textContent = ''; note.classList.remove('warn'); }, warn ? 6000 : 2000);
}

const savedText = counts => (counts.errors || counts.warnings ? `Saved. ${problemSummary(counts)} found.` : 'Saved');

async function saveStyleNow(id) {
  readDraft(id);
  const hadChanges = !!drafts[id];
  if (!(await saveDrafts([id]))) return false;
  const note = cardEl(id)?.querySelector('[data-saved]');
  const style = styleById(id);
  const counts = style && hadChanges ? countProblems(id, style.css, style.variables) : { errors: 0, warnings: 0 };
  flash(note, hadChanges ? savedText(counts) : 'No changes', counts.errors || counts.warnings);
  return true;
}

async function saveGlobalNow() {
  const hadChanges = globalDirty();
  if (!(await saveGlobal())) return false;
  const counts = hadChanges ? countProblems('global', data.globalCss, []) : { errors: 0, warnings: 0 };
  flash($('global-saved'), hadChanges ? savedText(counts) : 'No changes', counts.errors || counts.warnings);
  return true;
}

function updateGlobalFlag() {
  const counts = countProblems('global', data.globalCss, []);
  const flag = $('global-flag');
  flag.hidden = !(counts.errors || counts.warnings);
  flag.classList.toggle('err', counts.errors > 0);
  flag.title = problemSummary(counts);
  flag.setAttribute('aria-label', problemSummary(counts) ? 'Global CSS has ' + problemSummary(counts) : '');
}

let saving = false;
async function saveCurrent() {
  if (saving) return;
  saving = true;
  try {
    if (view === 'global') await saveGlobalNow();
    else if (view === 'cards' && selectedId && styleById(selectedId)) await saveStyleNow(selectedId);
  } finally {
    saving = false;
  }
}

/* ---------- views ---------- */

function setView(v) {
  view = v;
  $('cards').classList.toggle('hidden', v !== 'cards');
  $('global-panel').classList.toggle('hidden', v !== 'global');
  if (v === 'global' && globalEd) globalEd.refresh();
  $('nav-global').classList.toggle('active', v === 'global');
  $('nav-global').setAttribute('aria-current', v === 'global' ? 'page' : 'false');
}

function focusStyle(id) {
  if (id == null || id === '') return;
  const card = cardEl(id);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  editors.get(String(id))?.focus();
}

async function selectStyle(id, { programmatic = false } = {}) {
  id = String(id ?? '');
  if (!id || !styleById(id)) return;
  if (view === 'cards' && selectedId === id) {
    if (programmatic) focusStyle(id);
    return;
  }
  if (!(await guardLeave())) return;
  selectedId = id;
  if (programmatic) $('search').value = ''; // make sure the selected row is visible
  setView('cards');
  drawStyleList();
  draw();
  document.querySelector('.style-link.active')?.scrollIntoView({ block: 'nearest' });
  if (programmatic) focusStyle(id);
}

// Used by the popup and by links: open one style, or the first style of a site.
async function selectStyleById(id, fallbackTarget = '') {
  if (styleById(id)) return selectStyle(id, { programmatic: true });
  const first = fallbackTarget && data.styles.find(s => s && s.target === fallbackTarget);
  if (first) return selectStyle(first.id, { programmatic: true });
}

async function selectFirstForSite(site) {
  const wanted = String(site ?? '').trim();
  if (!wanted) return;
  let normalized = wanted;
  try { normalized = StyloMatch.validateTarget('domain', wanted); } catch {}
  const first = data.styles.find(s => s && (s.target === wanted || s.target === normalized));
  if (first) return selectStyle(first.id, { programmatic: true });
  await askNotice('No style found', `There is no style for “${wanted}” yet.`);
}

async function showGlobal() {
  if (view === 'global') return;
  if (!(await guardLeave())) return;
  setView('global');
  drawStyleList();
}

function showGlobalEnabled(on) {
  $('global-toggle').checked = on;
  $('global-panel').classList.toggle('off', !on);
}

function clearSearch() {
  $('search').value = '';
  drawStyleList();
}

/* Create a style for `target` and show it. Requests from the popup or a link
   (allowDuplicate false) select the site's existing style instead of adding another. */
async function addStyleFor(target, { allowDuplicate = false } = {}) {
  try { target = StyloMatch.validateTarget('domain', target); }
  catch (error) { await askNotice('Invalid domain', error.message); return null; }
  let createdId = '';
  let existingId = '';
  try {
    data.styles = await Store.update('styles', cur => {
      const existing = cur.find(s => s && s.target === target);
      if (existing && !allowDuplicate) { existingId = String(existing.id); return cur; }
      // Name the style after the site; add a number when that name is taken.
      const names = new Set(cur.filter(Boolean).map(s => String(s.name || '')));
      let name = target;
      for (let n = 2; names.has(name); n++) name = `${target} ${n}`;
      const style = { id: newStyleId(cur), name, enabled: true, matchType: 'domain', target, css: '/* Start writing CSS */\n', variables: [] };
      const next = [style, ...cur];
      const sizeError = backupSizeError(
        next, data.globalCss || '', data.enabled, data.theme,
        cur, data.globalCss || '', data.enabled, data.theme
      );
      if (sizeError) throw new Error(sizeError);
      createdId = String(style.id);
      return next;
    });
  } catch (error) {
    await askNotice('Could not add style', error.message || 'The backup size limit would be exceeded.');
    return null;
  }
  selectedId = createdId || existingId;
  $('search').value = '';
  setView('cards');
  drawStyleList();
  draw();
  document.querySelector('.style-link.active')?.scrollIntoView({ block: 'nearest' });
  if (createdId) {
    editors.get(createdId)?.focusEnd();
  }
  return { id: selectedId, created: !!createdId };
}

/* ---------- rendering ---------- */

// Rows are sorted by name, ignoring case and accents, with numbers in natural
// order ("Site 2" before "Site 10"). Only the list is sorted; storage keeps its own order.
const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function compareStyles(a, b) {
  const fa = fieldsOf(a);
  const fb = fieldsOf(b);
  return nameCollator.compare(fa.name || fa.target, fb.name || fb.target)
    || nameCollator.compare(fa.target, fb.target)
    || String(a.id).localeCompare(String(b.id));
}

// One row per style: name first, site (target) underneath. The search box
// matches either of them.
function drawStyleList() {
  const q = ($('search').value || '').trim().toLowerCase();
  const rows = data.styles.filter(style => {
    if (!style || typeof style !== 'object') return false;
    if (!q) return true;
    const f = fieldsOf(style);
    return f.name.toLowerCase().includes(q) || f.target.toLowerCase().includes(q);
  }).sort(compareStyles);
  $('clear-search').disabled = !q;
  updateGlobalFlag();
  if (!rows.length) {
    $('domain-list').innerHTML = `<div role="listitem"><p class="list-empty">${q ? 'No styles match your search.' : 'No styles yet. Press + to add one.'}</p></div>`;
    return;
  }
  $('domain-list').innerHTML = rows.map(style => {
    const id = String(style.id);
    const f = fieldsOf(style);
    const active = view === 'cards' && selectedId === id;
    const classes = ['style-link', active ? 'active' : '', style.enabled ? '' : 'off', drafts[id] ? 'dirty' : ''].filter(Boolean).join(' ');
    const state = style.enabled ? 'on' : 'off';
    const counts = countProblems(id, style.css, style.variables);
    const summary = problemSummary(counts);
    const flag = summary ? `<span class="style-flag${counts.errors ? ' err' : ''}" title="${esc(summary)}">${FLAG_ICON}</span>` : '';
    return `<div role="listitem"><button class="${classes}" type="button" aria-pressed="${active}" data-style-id="${esc(id)}"><span class="dot" aria-hidden="true"></span><span class="style-text"><span class="style-name">${esc(f.name || f.target || 'Untitled style')}</span><span class="style-target">${esc(f.target)}</span></span>${flag}<span class="sr-only"> (${state}${summary ? ', ' + esc(summary) : ''})</span></button></div>`;
  }).join('');
}

const TYPE_LABELS = { domain: 'Domain', prefix: 'URL prefix', regex: 'Regex' };

const visibleStyles = () => {
  const style = selectedId ? styleById(selectedId) : null;
  return style && typeof style === 'object' ? [style] : [];
};

function renderVariables(card, variables) {
  const box = card.querySelector('[data-variables]');
  box.textContent = '';
  if (!variables.length) {
    const empty = document.createElement('p');
    empty.className = 'variables-empty';
    empty.textContent = 'No variables yet. Hover the ? above for an example.';
    box.appendChild(empty);
  }
  variables.forEach((variable, index) => {
    const row = document.createElement('div');
    row.className = 'variable-row';
    row.innerHTML = `<label>Token<input data-var-token type="text" aria-label="Variable token ${index + 1}"></label><label>Replacement value<input data-var-value type="text" aria-label="Variable replacement ${index + 1}"></label><button data-remove-variable="${index}" type="button" aria-label="Remove variable ${index + 1}">Remove</button>`;
    row.querySelector('[data-var-token]').value = variable.token;
    row.querySelector('[data-var-value]').value = variable.value;
    box.appendChild(row);
  });
}

// Title, type, target, and the enable switch always follow the saved data.
function updateCardHeader(card, s) {
  const f = fieldsOf(s);
  const label = f.name || f.target;
  card.querySelector('h3').textContent = label || 'Untitled style';
  card.querySelector('.pill').textContent = TYPE_LABELS[f.matchType];
  card.querySelector('.meta').textContent = f.target;
  card.querySelector('[data-del]').setAttribute('aria-label', `Delete style ${label}`);
  const toggle = card.querySelector('[data-toggle]');
  toggle.setAttribute('aria-label', `Enable style ${label}`);
  if (toggle.checked !== !!s.enabled) toggle.checked = !!s.enabled;
}

// Fill values through DOM properties so imported/user text is never parsed as
// HTML. Drafts survive re-rendering and external storage updates.
function fillCard(card, s) {
  const id = String(s.id);
  const f = drafts[id] || fieldsOf(s);
  updateCardHeader(card, s);
  let editor = editors.get(id);
  if (!editor) {
    editor = StyloEditor.create({
      parent: card.querySelector('.css-editor'),
      doc: f.css,
      label: 'Style CSS',
      onChange: () => readDraft(id),
      getVariables: () => (drafts[id] || fieldsOf(styleById(id) || {})).variables,
      onDiagnostics: list => { const box = cardEl(id)?.querySelector('[data-problems]'); if (box) renderProblems(box, list, () => editors.get(id)); }
    });
    editors.set(id, editor);
  } else {
    editor.set(f.css);
  }
  card.querySelector('[data-name]').value = f.name;
  card.querySelector('[data-target]').value = f.target;
  card.querySelector('[data-match]').value = f.matchType;
  renderVariables(card, f.variables);
  card.classList.toggle('dirty', !!drafts[id]);
}

function draw() {
  const list = visibleStyles();
  helpOpen = null;
  for (const editor of editors.values()) editor.destroy();
  editors.clear();
  variableSignature.clear();
  $('cards').innerHTML = list.map(s => {
    const id = String(s.id);
    const name = typeof s.name === 'string' ? s.name : '';
    const target = typeof s.target === 'string' ? s.target : '';
    const matchType = ['domain', 'prefix', 'regex'].includes(s.matchType) ? s.matchType : 'domain';
    const typeLabel = TYPE_LABELS[matchType];
    return `<article class="card" data-id="${esc(id)}">
<div class="card-top"><div class="card-title"><div class="title-row"><h3>${esc(name || target || 'Untitled style')}</h3><span class="pill">${typeLabel}</span><span class="dirty-badge">Unsaved changes</span><span class="saved-note" data-saved aria-live="polite"></span></div>
<div class="meta">${esc(target)}</div></div>
<div class="actions"><button data-del="${esc(id)}" type="button" title="Delete style" aria-label="Delete style ${esc(name || target)}"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg></button><label class="toggle"><input data-toggle="${esc(id)}" type="checkbox" aria-label="Enable style ${esc(name || target)}" ${s.enabled ? 'checked' : ''}><span aria-hidden="true"></span></label></div></div>
<div class="editor">
  <div class="fields">
    <label>Name<input data-name type="text" aria-label="Style name"></label>
    <label>Match<select data-match aria-label="Match type"><option value="domain">Domain</option><option value="prefix">URL prefix</option><option value="regex">Regex</option></select></label>
    <label>Target<input data-target type="text" aria-label="Match target"></label>
    <div class="save-area"><button class="save" data-save="${esc(id)}" type="button">Save changes</button></div>
  </div>
  <div class="error" data-error aria-live="polite"></div>
  <div class="css-editor"></div>
  <div class="problems" data-problems hidden></div>
  <section class="variables-editor" aria-label="CSS variables">
    <div class="variables-heading"><span class="variables-title">Variables
        <span class="help-wrap"><button class="help-btn" type="button" aria-label="How variables work" aria-describedby="var-help-${esc(id)}">?</button><span class="help-pop" role="tooltip" id="var-help-${esc(id)}"><b>Reusable values for this style</b>Add a token and a value, then use the token in your CSS. Stylo swaps it for the value before applying the style (exact, case-sensitive text match).<span class="help-example">Token: <code>{{accent}}</code> &nbsp; Value: <code>#ff6600</code><br><code>a { color: {{accent}}; }</code><br>becomes <code>a { color: #ff6600; }</code></span></span></span></span><button class="add-variable" data-add-variable type="button">Add variable</button></div>
    <div data-variables></div>
  </section>
</div></article>`;
  }).join('');
  for (const s of list) {
    const card = cardEl(s.id);
    if (card) fillCard(card, s);
  }
}

// Bring the visible cards up to date without rebuilding them. A change made
// somewhere else (the popup, another window, a toggle) must not steal focus,
// scroll position or undo history from the style being edited.
function syncCards() {
  const list = visibleStyles();
  const want = list.map(s => String(s.id));
  const have = Array.from($('cards').children).map(card => card.dataset.id);
  if (want.length !== have.length || want.some((id, i) => id !== have[i])) {
    draw(); // a different style is selected, or the selected one is gone
    return;
  }
  for (const s of list) {
    const id = String(s.id);
    const card = cardEl(id);
    if (!card) continue;
    updateCardHeader(card, s);
    card.classList.toggle('dirty', !!drafts[id]);
    if (drafts[id]) continue; // keep the user's unsaved text
    const f = fieldsOf(s);
    editors.get(id)?.set(f.css);
    for (const [selector, value] of [['[data-name]', f.name], ['[data-target]', f.target], ['[data-match]', f.matchType]]) {
      const el = card.querySelector(selector);
      if (el.value !== value) el.value = value;
    }
    const shown = Array.from(card.querySelectorAll('.variable-row')).map(row => ({
      token: row.querySelector('[data-var-token]').value,
      value: row.querySelector('[data-var-value]').value
    }));
    if (JSON.stringify(shown) !== JSON.stringify(f.variables)) renderVariables(card, f.variables);
  }
}

/* ---------- Variables help popup ---------- */

// The popup is position:fixed, so it can never be clipped by the card. It opens
// below the "?" button when it fits, otherwise above, and is kept on screen.
function placeHelp(wrap) {
  const btn = wrap.querySelector('.help-btn');
  const pop = wrap.querySelector('.help-pop');
  const margin = 8;
  const gap = 8;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const rect = btn.getBoundingClientRect();
  const width = Math.min(310, vw - margin * 2);

  pop.style.maxHeight = '';
  pop.style.width = width + 'px';
  const height = pop.offsetHeight;
  const roomBelow = vh - rect.bottom - gap - margin;
  const roomAbove = rect.top - gap - margin;

  let top;
  if (height <= roomBelow) {
    top = rect.bottom + gap;
  } else if (height <= roomAbove) {
    top = rect.top - gap - height;
  } else if (roomBelow >= roomAbove) {
    pop.style.maxHeight = Math.max(roomBelow, 80) + 'px';
    top = rect.bottom + gap;
  } else {
    pop.style.maxHeight = Math.max(roomAbove, 80) + 'px';
    top = rect.top - gap - pop.offsetHeight;
  }
  pop.style.top = Math.max(margin, top) + 'px';
  pop.style.left = Math.min(Math.max(rect.left - 8, margin), vw - width - margin) + 'px';
}

let helpTimer = 0;
function openHelp(wrap) {
  clearTimeout(helpTimer);
  if (helpOpen && helpOpen !== wrap) helpOpen.classList.remove('open');
  helpOpen = wrap;
  wrap.classList.add('open');
  placeHelp(wrap);
}
function closeHelp() {
  clearTimeout(helpTimer);
  if (helpOpen) helpOpen.classList.remove('open');
  helpOpen = null;
}
const closeHelpSoon = () => { clearTimeout(helpTimer); helpTimer = setTimeout(closeHelp, 120); };

/* ---------- init ---------- */

async function init() {
  // Only one manager tab may exist. If another one is open, the background
  // hands our request over to it and closes this tab.
  const hash = new URLSearchParams(location.hash.slice(1));
  try {
    const r = await browser.runtime.sendMessage({ type: 'manager-opened', add: hash.get('add') || '', domain: hash.get('domain') || '', styleId: hash.get('styleId') || '' });
    if (r && r.keep === false) return;
    if (r) myTabId = r.tabId;
  } catch {}

  data = { ...Store.DEFAULTS, ...(await Store.get()) };
  applyTheme(data.theme);
  $('theme').value = data.theme;
  globalEd = StyloEditor.create({
    parent: $('global-editor'),
    doc: data.globalCss || '',
    label: 'Global CSS rules',
    placeholderText: 'body { … }',
    onChange: () => { $('global-error').textContent = ''; syncGlobalDirty(); },
    onDiagnostics: list => renderProblems($('global-problems'), list, () => globalEd)
  });
  $('global-error').textContent = '';
  showGlobalEnabled(data.globalEnabled !== false);
  setView('global');
  drawStyleList();

  // dialogs
  // The typed value travels in returnValue, so it is read at the moment the dialog closes.
  const submitInput = () => $('input-dialog').close('ok:' + $('domain-input').value.trim());
  $('confirm-input').onclick = submitInput;
  $('cancel-input').onclick = () => $('input-dialog').close('');
  $('domain-input').onkeydown = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // otherwise the Enter keypress lands on the button that opened the dialog
    submitInput();
  };
  $('confirm-delete').onclick = () => $('confirm-dialog').close('yes');
  $('cancel-delete').onclick = () => $('confirm-dialog').close('');
  $('unsaved-save').onclick = () => $('unsaved-dialog').close('save');
  $('unsaved-discard').onclick = () => $('unsaved-dialog').close('discard');
  $('unsaved-cancel').onclick = () => $('unsaved-dialog').close('');
  $('cancel-import').onclick = () => $('import-confirm-dialog').close('');
  $('confirm-import').onclick = () => $('import-confirm-dialog').close('yes');
  $('about-button').onclick = () => $('about-dialog').showModal();
  $('close-about').onclick = () => $('about-dialog').close();

  $('theme').onchange = async () => {
    const theme = $('theme').value;
    data.theme = theme;
    applyTheme(theme);
    await Store.update('theme', () => theme);
  };

  // Sidebar
  $('nav-global').onclick = showGlobal;
  $('clear-search').onclick = clearSearch;
  $('search').oninput = drawStyleList; // filters the list only; never re-renders the editor
  $('domain-list').onclick = e => {
    const a = e.target.closest('[data-style-id]');
    if (a) selectStyle(a.dataset.styleId);
  };

  $('new').onclick = async () => {
    if (!(await guardLeave())) return;
    const target = await askInput('New style', 'Enter a domain for this style:', 'example.com');
    if (!target) return;
    await addStyleFor(target, { allowDuplicate: true });
  };

  $('global-toggle').onchange = async () => {
    const on = $('global-toggle').checked;
    data.globalEnabled = on;
    showGlobalEnabled(on);
    await Store.update('globalEnabled', () => on);
  };
  $('save-global').onclick = () => { if (!saving) { saving = true; saveGlobalNow().finally(() => { saving = false; }); } };

  // Ctrl+S (Cmd+S on a Mac) saves what is open instead of the browser's "Save page".
  // e.code keeps it working on non-Latin keyboard layouts such as Persian.
  document.addEventListener('keydown', e => {
    if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (e.code !== 'KeyS' && String(e.key).toLowerCase() !== 's') return;
    e.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    saveCurrent();
  });

  // cards (event delegation, so drafts survive re-rendering)
  const cards = $('cards');
  const idOf = el => el.closest('.card')?.dataset.id;
  const helpWrapOf = e => e.target.closest?.('.help-wrap');
  cards.addEventListener('pointerover', e => { const w = helpWrapOf(e); if (w) openHelp(w); });
  cards.addEventListener('pointerout', e => { const w = helpWrapOf(e); if (w && !w.contains(e.relatedTarget)) closeHelpSoon(); });
  cards.addEventListener('focusin', e => { const w = helpWrapOf(e); if (w) openHelp(w); });
  cards.addEventListener('focusout', e => { const w = helpWrapOf(e); if (w && !w.contains(e.relatedTarget)) closeHelpSoon(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && helpOpen) closeHelp(); });
  const repositionHelp = () => { if (helpOpen && helpOpen.isConnected) placeHelp(helpOpen); };
  window.addEventListener('resize', repositionHelp);
  window.addEventListener('scroll', repositionHelp, true);

  // Closing or reloading this tab would silently drop unsaved edits.
  // Take any unsaved preview off the web pages when this tab goes away.
  window.addEventListener('pagehide', () => {
    try { browser.runtime.sendMessage({ type: 'preview-clear-all' }).catch(() => {}); } catch {}
  });

  window.addEventListener('beforeunload', e => {
    if (dirtyIds().length || globalDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  cards.addEventListener('input', e => { if (e.target.closest?.('.cm-editor')) return; const id = idOf(e.target); if (id != null && !e.target.matches('[data-toggle]')) readDraft(id); });
  cards.addEventListener('change', async e => {
    const id = idOf(e.target);
    if (id == null) return;
    if (e.target.matches('[data-toggle]')) {
      const on = e.target.checked;
      await commitStyles(styles => styles.map(s => (s && String(s.id) === id ? { ...s, enabled: on } : s)));
      drawStyleList();
    } else {
      readDraft(id);
    }
  });
  cards.addEventListener('click', async e => {
    const addVariable = e.target.closest('[data-add-variable]');
    if (addVariable) {
      const id = idOf(addVariable);
      const style = styleById(id);
      if (!style) return;
      readDraft(id);
      const draft = drafts[id] || fieldsOf(style);
      draft.variables.push({ token: '', value: '' });
      drafts[id] = draft;
      editors.get(id)?.relint();
      renderVariables(cardEl(id), draft.variables);
      cardEl(id).classList.toggle('dirty', true);
      cardEl(id)?.querySelector('.variable-row:last-child [data-var-token]')?.focus();
      return;
    }
    const removeVariable = e.target.closest('[data-remove-variable]');
    if (removeVariable) {
      const id = idOf(removeVariable);
      const style = styleById(id);
      if (!style) return;
      readDraft(id);
      const draft = drafts[id] || fieldsOf(style);
      const index = Number(removeVariable.dataset.removeVariable);
      if (Number.isInteger(index)) draft.variables.splice(index, 1);
      drafts[id] = draft;
      editors.get(id)?.relint();
      if (!draftDiffers(id)) clearDraft(id);
      renderVariables(cardEl(id), draft.variables);
      cardEl(id).classList.toggle('dirty', !!drafts[id]);
      cardEl(id)?.querySelector('[data-add-variable]')?.focus();
      return;
    }
    const save = e.target.closest('[data-save]');
    if (save) {
      const id = save.dataset.save;
      if (!saving) { saving = true; try { await saveStyleNow(id); } finally { saving = false; } }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del && (await askConfirm())) {
      const id = del.dataset.del;
      clearDraft(id);
      await commitStyles(styles => styles.filter(s => !s || String(s.id) !== id));
      if (selectedId === id) {
        selectedId = '';
        setView('global');
      }
      drawStyleList();
    }
  });

  // backup
  $('export').onclick = async () => {
    try {
      const fresh = await Store.get();
      const content = backupExportContent(fresh);
      download(content, 'stylo-backup.json', 'application/json');
    } catch (error) {
      alert('Could not export this backup: ' + (error.message || 'Invalid saved data.'));
    }
  };
  $('import').onclick = async () => {
    if (!(await guardLeave())) return;
    $('file').value = '';
    $('file').click();
  };
  $('file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size > BACKUP_LIMITS.fileBytes) throw new Error('The backup is too large.');
      const parsed = JSON.parse(await file.text());
      const skipped = [];
      const replacement = normalizeBackup(parsed, skipped);
      // Any accepted import must also fit Stylo's standard export format.
      backupExportContent(replacement);
      let note = 'Styles will be replaced. Settings included in the backup will also be replaced.';
      if (skipped.length) {
        const shown = skipped.slice(0, 5).map(x => `“${x.target}”`).join(', ');
        note += ` ${skipped.length} ${skipped.length === 1 ? 'style has' : 'styles have'} an invalid target and will be skipped: ${shown}${skipped.length > 5 ? ', …' : ''}.`;
      }
      $('import-confirm-text').textContent = note;
      if ((await openDialog($('import-confirm-dialog'))) !== 'yes') return;

      // Validate everything before this single, serialized storage operation.
      // Never write a partially imported set of keys.
      await Store.setMany(replacement);
      data = { ...data, ...replacement };
      globalEd.set(data.globalCss || '');
      $('global-error').textContent = '';
      syncGlobalDirty();
      showGlobalEnabled(data.globalEnabled !== false);
      $('theme').value = data.theme || 'auto';
      applyTheme(data.theme || 'auto');
      Object.keys(drafts).forEach(clearDraft);
      selectedId = '';
      setView('global');
      drawStyleList();
    } catch (error) {
      alert('Could not import this backup: ' + (error.message || 'Invalid JSON.'));
    } finally {
      $('file').value = '';
    }
  };

  // Stay in sync with changes made elsewhere (popup, other windows).
  browser.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.theme) {
      data.theme = ch.theme.newValue || 'auto';
      $('theme').value = data.theme;
      applyTheme(data.theme);
    }
    if (ch.globalEnabled) {
      data.globalEnabled = ch.globalEnabled.newValue !== false;
      showGlobalEnabled(data.globalEnabled);
    }
    if (ch.globalCss) {
      const keep = globalDirty();
      data.globalCss = ch.globalCss.newValue || '';
      if (!keep) {
        globalEd.set(data.globalCss);
        $('global-error').textContent = '';
      }
      syncGlobalDirty();
    }
    if (ch.styles) {
      const next = Array.isArray(ch.styles.newValue) ? ch.styles.newValue : [];
      if (JSON.stringify(next) !== JSON.stringify(data.styles)) {
        data.styles = next;
        if (view === 'cards' && selectedId && !styleById(selectedId)) {
          selectedId = ''; // the open style was deleted elsewhere
          setView('global');
        }
        drawStyleList();
        if (view === 'cards') syncCards();
      }
    }
  });

  // Requests from the popup / background, e.g. "add a style for this site".
  let queue = Promise.resolve();
  browser.runtime.onMessage.addListener(msg => {
    if (!msg || msg.type !== 'manager-request' || msg.tabId !== myTabId) return;
    queue = queue.then(() => handleRequest(msg)).catch(() => {});
  });

  // Signal only after state, controls, and the request listener are ready. The
  // background holds requests until this handshake instead of racing page load.
  try { await browser.runtime.sendMessage({ type: 'manager-ready' }); } catch {}
  if (hash.get('add')) {
    queue = queue.then(() => handleRequest({ add: hash.get('add') })).catch(() => {});
    await queue;
  } else if (hash.get('styleId')) {
    queue = queue.then(() => selectStyleById(hash.get('styleId'), hash.get('domain') || '')).catch(() => {});
    await queue;
  } else if (hash.get('domain')) {
    queue = queue.then(() => selectFirstForSite(hash.get('domain'))).catch(() => {});
    await queue;
  }
  // The request is done; drop it from the address so a reload cannot repeat it.
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

async function handleRequest(msg) {
  while (document.querySelector('dialog[open]')) await new Promise(r => setTimeout(r, 150));
  if (!(await guardLeave())) return; // user chose Cancel: keep editing the current style
  if (msg.add) await addStyleFor(msg.add);
  else if (msg.styleId) await selectStyleById(msg.styleId, msg.domain || '');
  else if (msg.domain) await selectFirstForSite(msg.domain);
  else if (msg.view === 'global') await showGlobal();
}

init();
