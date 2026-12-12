import DOMPurify from 'dompurify';
import { version as appVersion } from '../package.json';
import { resolveAnchor } from './anchors.js';
import { createDocumentRenderer } from './renderer.js';
import './style.css';
import { createSearch } from './search.js';
import { initializeAppearance } from './appearance.js';
import { loadImages } from './images.js';
import { loadDiagrams } from './diagrams.js';
import { tabLabel } from './tabs.js';
import { showMetadata } from './metadata.js';

document.documentElement.dataset.platform = window.markupPreview.platform;
initializeAppearance();

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const sanitize = (html) => DOMPurify.sanitize(html, {
  USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'img', 'video', 'audio', 'iframe', 'form'], FORBID_ATTR: ['style'],
});
const formats = {
  org: { label: 'Org mode', mode: 'ORG', icon: 'org' },
  markdown: { label: 'Markdown', mode: 'MARKDOWN', icon: 'md' },
  asciidoc: { label: 'AsciiDoc', mode: 'ASCIIDOC', icon: 'adoc' },
};
const api = window.markupPreview;
const renderer = createDocumentRenderer();
$('.version').textContent = appVersion;
let current;
let currentParsed;
let renderError = '';
let pendingNavigation;
let sourceMode = false;
const finder = createSearch(() => $(sourceMode ? '#source' : '#document'), $('#reader'), (text) => { $('#search-count').textContent = text; });
let observer;
let renderRevision = 0;
let diagramRevision = 0;
let activeDiagrams = [];
let interactionRevision = 0;
for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(event, () => { interactionRevision++; }, { capture: true, passive: true });
}
let scrollPositions = { preview: 0, source: 0 };
let previewMounted = false;
const error = (message) => { $('#error').textContent = message; $('#error').hidden = false; };
const run = (promise) => promise?.catch((reason) => error(reason.message));

const views = new Map();
let tabs = [];
let activeTabId = null;
let sessionSequence = -1;
let sessionOpenError = '';
const newView = () => ({ sourceMode: false, scroll: { preview: 0, source: 0 }, search: { query: '', active: -1 }, searchOpen: false });
function rememberScroll() {
  // A pending tab has a short placeholder. Its scrollTop is not a reading position.
  if (sourceMode || previewMounted) scrollPositions[sourceMode ? 'source' : 'preview'] = $('#reader').scrollTop;
}
function saveView() {
  if (!current) return;
  rememberScroll();
  const search = finder.snapshot(), previous = views.get(current.id)?.search;
  if (!sourceMode && !previewMounted && previous?.query === $('#search').value) search.active = previous.active;
  search.query = $('#search').value;
  views.set(current.id, { sourceMode, scroll: { ...scrollPositions }, search, searchOpen: !$('#search-bar').hidden });
}
function selectTab(id) { run(api.activate(id)); }
function cycleTab(direction) {
  if (!tabs.length) return;
  const index = tabs.findIndex((tab) => tab.id === activeTabId);
  selectTab(tabs[(index + direction + tabs.length) % tabs.length].id);
}
function renderTabs(activeId) {
  const focused = document.activeElement?.dataset.tabFocus;
  const fragment = document.createDocumentFragment();
  for (const tab of tabs) {
    const group = document.createElement('div');
    group.className = 'document-tab';
    group.dataset.active = String(tab.id === activeId);
    const button = document.createElement('button');
    button.id = `tab-${tab.id}`;
    button.dataset.tabFocus = tab.id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', 'reader');
    button.setAttribute('aria-selected', String(tab.id === activeId));
    button.tabIndex = tab.id === activeId ? 0 : -1;
    button.textContent = `${tab.error ? '⚠ ' : ''}${tabLabel(tab, tabs)}`;
    button.title = tab.path + (tab.error ? `\n${tab.error}` : '');
    button.addEventListener('click', () => selectTab(tab.id));
    button.addEventListener('keydown', (event) => {
      const index = tabs.indexOf(tab);
      const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      selectTab(tabs[next].id);
      queueMicrotask(() => document.getElementById(`tab-${tabs[next].id}`)?.focus());
    });
    const close = document.createElement('button');
    close.className = 'close-tab';
    close.dataset.tabFocus = `close-${tab.id}`;
    close.setAttribute('aria-label', `Close ${tab.name}`);
    close.title = `Close ${tab.name}`;
    close.textContent = '×';
    close.addEventListener('click', () => run(api.close(tab.id)));
    group.append(button, close);
    fragment.append(group);
  }
  $('#document-tabs').replaceChildren(fragment);
  if (focused) {
    const target = [...$('#document-tabs').querySelectorAll('button')].find((button) => button.dataset.tabFocus === focused);
    (target ?? document.getElementById(`tab-${activeId}`))?.focus();
  }
  document.getElementById(`tab-${activeId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
async function acceptSession(state) {
  if (!state || state.sequence <= sessionSequence) return;
  sessionSequence = state.sequence;
  tabs = state.tabs;
  activeTabId = state.activeId;
  renderTabs(state.activeId);
  for (const selector of ['#source-tab', '#find-button', '#toggle-outline', '#file-info']) $(selector).disabled = !activeTabId;
  sessionOpenError = state.openError;
  if (state.navigation) pendingNavigation = state.navigation;
  else if (pendingNavigation?.documentId !== state.activeId) pendingNavigation = null;
  let navigationError = '';
  if (Object.hasOwn(state, 'document')) {
    if (state.document) navigationError = await acceptDocument(state.document);
    else {
      saveView(); renderer.cancel(); current = undefined; currentParsed = undefined; renderError = ''; renderRevision++; observer?.disconnect(); finder.clear();
      activeDiagrams = []; previewMounted = false;
      $('#document-title').replaceChildren();
      $('#content').replaceChildren(); $('#source').textContent = '';
      $('#empty-state').hidden = false; $('#document').hidden = true; $('#source').hidden = true;
      $('#sidebar').hidden = true; $('.page-top').hidden = true;
      $('#search-bar').hidden = true; $('#stats').textContent = '';
      $('#status').textContent = 'Open a document to begin.';
      $('#reader').removeAttribute('aria-labelledby');
    }
  }
  if (state.sequence !== sessionSequence) {
    if (navigationError && current?.id === activeTabId) error(navigationError);
    return;
  }
  navigationError ||= applyNavigation();
  const activeError = tabs.find((tab) => tab.id === activeTabId)?.error;
  for (const id of views.keys()) if (!tabs.some((tab) => tab.id === id)) views.delete(id);
  $('#toggle-content-width').disabled = !activeTabId || sourceMode;
  $('#preview-tab').disabled = !currentParsed;
  $('#error').hidden = !(activeError || sessionOpenError || navigationError || renderError);
  if (activeError || renderError) $('#status').textContent = 'Preview paused';
  if (activeError || sessionOpenError || navigationError || renderError) error(sessionOpenError || activeError || navigationError || renderError);
}

function applyNavigation() {
  if (!currentParsed || !pendingNavigation || current?.id !== pendingNavigation.documentId) return '';
  const { fragment } = pendingNavigation;
  pendingNavigation = null;
  const id = fragment.value ? resolveAnchor(currentParsed, fragment) : 'document-title';
  if (sourceMode) setView(false);
  if (!id) return `Heading not found: ${fragment.value}`;
  interactionRevision++;
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
  scrollPositions.preview = $('#reader').scrollTop;
  return '';
}

function setView(source) {
  if (!current) return;
  rememberScroll();
  source = source || !currentParsed;
  sourceMode = source;
  $('#document').hidden = source;
  $('#source').hidden = !source;
  $('#preview-tab').setAttribute('aria-pressed', String(!source));
  $('#source-tab').setAttribute('aria-pressed', String(source));
  $('#toggle-content-width').disabled = source;
  $('#mode-label').textContent = `${formats[current.format].mode} ${source ? 'SOURCE · READ ONLY' : 'DOCUMENT'}`;
  $('#reader').scrollTop = scrollPositions[source ? 'source' : 'preview'];
  if ($('#search').value) finder.search($('#search').value, true, true, false);
}
function goTo(id) {
  if (sourceMode) setView(false);
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function acceptDocument(doc) {
  if (!doc) return;
  saveView();
  const view = views.get(doc.id) ?? newView();
  const changedFile = current?.id !== doc.id;
  const revision = ++renderRevision;
  renderer.cancel();
  const top = view.scroll[view.sourceMode ? 'source' : 'preview'];
  const interaction = interactionRevision;
  // Source and identity must survive even when preview generation fails.
  currentParsed = undefined; renderError = ''; activeDiagrams = [];
  observer?.disconnect();
  // Keep this file's preview and geometry while a save is processing. A tab
  // switch must clear it immediately so another file's content is never shown.
  if (changedFile) {
    previewMounted = false;
    finder.clear();
    $('#content').replaceChildren(); $('#outline').replaceChildren();
    $('#metadata').replaceChildren(); $('#subtitle').textContent = '';
    $('#subtitle').hidden = true; $('#heading-count').textContent = '0';
    $('#stats').textContent = '';
    $('#document-title').textContent = doc.name;
    $('#document-title').removeAttribute('aria-label');
  }
  for (const button of $$('#outline button')) button.disabled = true;
  current = doc;
  sourceMode = view.sourceMode;
  scrollPositions = { ...view.scroll };
  $('#empty-state').hidden = true; $('.page-top').hidden = false;
  if (changedFile) $('#sidebar').hidden = false;
  $('#reader').setAttribute('aria-labelledby', `tab-${doc.id}`);
  $('#document').hidden = sourceMode; $('#source').hidden = !sourceMode;
  $('#preview-tab').setAttribute('aria-pressed', String(!sourceMode));
  $('#source-tab').setAttribute('aria-pressed', String(sourceMode));
  $('#toggle-content-width').disabled = sourceMode;
  const format = formats[doc.format];
  $('#mode-label').textContent = `${format.mode} ${sourceMode ? 'SOURCE · READ ONLY' : 'DOCUMENT'}`;
  $('#search-bar').hidden = !view.searchOpen;
  $('#search').value = view.search.query;
  $('#error').hidden = true;
  $('#filename').textContent = doc.name;
  $('.file-icon').textContent = format.icon;
  $('#format-label').textContent = format.label;
  $('#breadcrumb').textContent = doc.path;
  $('#file-info').title = `Reveal ${doc.path}`;
  $('#source').textContent = doc.source;
  if (sourceMode) {
    $('#reader').scrollTop = scrollPositions.source;
    finder.restore(view.search);
  }
  $('#preview-tab').disabled = true;
  $('#status').textContent = 'Rendering…';
  // Let the status paint before parsing a larger document.
  await new Promise(requestAnimationFrame);
  if (revision !== renderRevision) return;
  try {
    const parsed = await renderer.render(doc);
    if (revision !== renderRevision) return;
    const visibleTop = sourceMode || previewMounted ? $('#reader').scrollTop : scrollPositions.preview;
    currentParsed = parsed;
    $('#preview-tab').disabled = false;
    const title = $('#document-title');
    if (parsed.titleHtml) title.innerHTML = sanitize(parsed.titleHtml);
    else title.textContent = parsed.title;
    if (parsed.titleLabel) title.setAttribute('aria-label', parsed.titleLabel);
    else title.removeAttribute('aria-label');
    $('#subtitle').textContent = parsed.subtitle;
    $('#subtitle').hidden = !parsed.subtitle;
    showMetadata($('#metadata'), parsed);
    $('#content').innerHTML = sanitize(parsed.html);
    for (const box of $$('#content input[data-mixed]')) box.indeterminate = true;
    previewMounted = true;
    activeDiagrams = parsed.diagrams;
    $('#heading-count').textContent = parsed.outline.length;
    const outline = document.createDocumentFragment();
    for (const heading of parsed.outline) {
      const button = document.createElement('button');
      button.className = 'outline-item';
      button.style.paddingLeft = `${16 + Math.min(heading.level - 1, 5) * 14}px`;
      button.dataset.target = heading.id;
      const marker = document.createElement('span');
      marker.className = 'outline-marker';
      marker.textContent = heading.level === 1 ? '○' : '·';
      const label = document.createElement('span');
      label.textContent = heading.label || 'Untitled heading';
      button.append(marker, label);
      button.addEventListener('click', () => goTo(heading.id));
      outline.append(button);
    }
    $('#outline').replaceChildren(outline);
    if (!parsed.outline.length) $('#outline').textContent = 'No headings in this file.';
    $('#stats').textContent = `${parsed.words.toLocaleString()} words  ·  ${parsed.lines.toLocaleString()} lines`;
    if (tabs.find((tab) => tab.id === doc.id)?.error) $('#status').textContent = 'Preview paused';
    else {
      const dot = document.createElement('span');
      dot.className = 'live-dot';
      $('#status').replaceChildren(dot, `Live · updated ${new Date(doc.modified).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
    }
    if (sourceMode) {
      $('#reader').scrollTop = visibleTop;
    } else if (interaction === interactionRevision) {
      $('#reader').scrollTop = top;
      finder.restore(view.search);
    } else {
      $('#reader').scrollTop = visibleTop;
      if ($('#search').value) finder.search($('#search').value, true, true, false);
    }
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      const heading = entries.find((entry) => entry.isIntersecting);
      if (!heading) return;
      $$('.outline-item').forEach((item) => {
        const active = item.dataset.target === heading.target.id;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'location'); else item.removeAttribute('aria-current');
      });
    }, { root: $('#reader'), rootMargin: '-5% 0px -65% 0px' });
    $$('#content [data-level]').forEach((heading) => observer.observe(heading));
    const layoutChanged = () => {
      if (!sourceMode && interaction === interactionRevision && revision === renderRevision) $('#reader').scrollTop = top;
    };
    refreshDiagrams(layoutChanged);
    void loadImages($('#document'), parsed.images, doc.path, (file, reference) => api.image(file, reference, doc.revision), () => revision === renderRevision, layoutChanged);
    return applyNavigation();
  } catch (reason) {
    if (revision !== renderRevision) return;
    currentParsed = undefined; activeDiagrams = []; previewMounted = false;
    $('#content').replaceChildren(); $('#outline').replaceChildren();
    $('#preview-tab').disabled = true;
    renderError = `Could not render this file: ${reason.message}. Showing the original source.`;
    setView(true);
    $('#status').textContent = 'Preview paused';
    error(renderError);
  }
}
function refreshDiagrams(onChange) {
  const top = $('#reader').scrollTop;
  const interaction = interactionRevision;
  const layoutChanged = typeof onChange === 'function' ? onChange : () => {
    if (!sourceMode && interaction === interactionRevision) $('#reader').scrollTop = top;
  };
  const generation = ++diagramRevision;
  const revision = renderRevision;
  if (!current || !activeDiagrams.length) return;
  void loadDiagrams($('#content'), activeDiagrams, current, api.diagram,
    () => generation === diagramRevision && revision === renderRevision,
    layoutChanged);
}
new MutationObserver(refreshDiagrams).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
$('#content').addEventListener('toggle', () => {
  if (!sourceMode && $('#search').value) finder.search($('#search').value, true, true, false);
}, true);
$('#open').addEventListener('click', () => run(api.open()));
$('#empty-open').addEventListener('click', () => run(api.open()));
$('#file-info').addEventListener('click', () => run(api.reveal()));
$('#preview-tab').addEventListener('click', () => setView(false));
$('#source-tab').addEventListener('click', () => setView(true));
$('#toggle-outline').addEventListener('click', () => { $('#sidebar').hidden = !$('#sidebar').hidden; });
$('#document').addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link) return;
  event.preventDefault();
  if (!currentParsed) return;
  if (link.dataset.documentLink !== undefined) {
    const reference = currentParsed.links[Number(link.dataset.documentLink)];
    if (reference) run(api.openLink(current.id, current.revision, reference));
    return;
  }
  const href = link.getAttribute('href');
  if (href?.startsWith('#')) goTo(href.slice(1));
  else if (href) run(api.external(href));
});
function showSearch(show = true) {
  if (!current) return;
  $('#search-bar').hidden = !show;
  if (show) { $('#search').focus(); $('#search').select(); }
  else { $('#search').value = ''; $('#search-count').textContent = ''; finder.clear(); $('#reader').focus(); }
}
$('#find-button').addEventListener('click', () => showSearch());
$('#close-search').addEventListener('click', () => showSearch(false));
$('#search').addEventListener('input', () => { $('#search-count').textContent = ''; finder.search($('#search').value); });
$('#search').addEventListener('keydown', (event) => { if (event.key === 'Enter') finder.search($('#search').value, !event.shiftKey); });
$('#find-next').addEventListener('click', () => finder.search($('#search').value, true));
$('#find-prev').addEventListener('click', () => finder.search($('#search').value, false));
api.onCommand((command) => { if (command === 'find') showSearch(); if (command === 'source') setView(!sourceMode); if (command === 'next-tab') cycleTab(1); if (command === 'previous-tab') cycleTab(-1); });
document.addEventListener('keydown', (event) => {
  // Also handle renderer-dispatched keys, including accessibility automation.
  if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
    event.preventDefault(); cycleTab(event.shiftKey ? -1 : 1); return;
  }
  if ((navigator.platform.includes('Mac') ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'w') {
    event.preventDefault(); if (activeTabId) run(api.close(activeTabId)); return;
  }
  if (event.key === 'Escape') { showSearch(false); $('#drop-overlay').hidden = true; } });
if (!navigator.platform.includes('Mac')) $('#open-shortcut').textContent = 'Ctrl O';
let dragDepth = 0;
document.addEventListener('dragenter', (event) => { event.preventDefault(); if (event.dataTransfer.types.includes('Files')) { dragDepth++; $('#drop-overlay').hidden = false; } });
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('dragleave', (event) => { event.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('#drop-overlay').hidden = true; } });
document.addEventListener('drop', (event) => {
  event.preventDefault(); dragDepth = 0; $('#drop-overlay').hidden = true;
  const files = [...event.dataTransfer.files].map((file) => api.droppedPath(file));
  if (files.length) run(api.openPaths(files));
});
api.onDocument(acceptSession);
api.onError(error);
run(api.initial().then(acceptSession));
