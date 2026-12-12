const { realpath } = require('node:fs/promises');
const { readDocument, watchDocument } = require('./documents.cjs');
const { createImageReader } = require('./images.cjs');

const MAX_TABS = 20;
const MAX_SESSION_BYTES = 64 * 1024 * 1024;

function createSessions({ read = readDocument, watch = watchDocument, canonicalize = realpath,
  imageReader = createImageReader, changed = () => {}, recent = () => {} } = {}) {
  const documents = new Map();
  let activeId = null, sequence = 0, nextId = 0, generation = 0, queue = Promise.resolve();
  const size = () => [...documents.values()].reduce((total, entry) => total + entry.doc.size, 0);
  const active = () => documents.get(activeId);
  function cancelImages(entry) {
    entry?.reader?.cancel?.();
    if (entry) entry.reader = undefined;
  }
  function snapshot(includeDocument = true) {
    return { sequence, activeId, tabs: [...documents.values()].map(({ doc, error }) => ({
      id: doc.id, path: doc.path, name: doc.name, revision: doc.revision, error,
    })), ...(includeDocument ? { document: active()?.doc ?? null } : {}) };
  }
  function publish(includeDocument = true, openError = '', navigation = null) {
    sequence++;
    const state = { ...snapshot(includeDocument), openError, navigation };
    changed(state);
    return state;
  }
  function activate(id, fragment = null) {
    if (!documents.has(id)) throw new Error('This document is no longer open.');
    const switching = activeId !== id;
    if (switching) cancelImages(active());
    activeId = id;
    return publish(switching, '', fragment ? { documentId: id, fragment } : null);
  }
  async function matchingTab(file) {
    // A watched path (or any parent directory) may have been retargeted since
    // it was opened. Resolve the current paths only when deciding tab reuse.
    const identity = await canonicalize(file);
    const entries = [...documents.values()];
    const exact = entries.find((entry) => entry.doc.path === file);
    if (exact) return exact;
    // An unavailable alias keeps its watcher but cannot claim its old target.
    const targets = await Promise.allSettled(entries.map((entry) => canonicalize(entry.doc.path)));
    return entries.find((entry, i) => documents.has(entry.doc.id)
      && targets[i].status === 'fulfilled' && targets[i].value === identity);
  }
  function openMany(paths, { fragment = null, isCurrent = () => true } = {}) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 100 || paths.some((p) => typeof p !== 'string')) {
      return Promise.reject(new Error('Choose between 1 and 100 Org, Markdown or AsciiDoc files.'));
    }
    const epoch = generation;
    const work = async () => {
      const errors = [];
      if (!isCurrent()) return snapshot();
      for (const file of paths) {
        if (epoch !== generation) break;
        try {
          // Validate extension and contents before canonicalizing the identity.
          const doc = await read(file);
          const existing = await matchingTab(doc.path);
          if (epoch !== generation || !isCurrent()) break;
          if (existing && documents.has(existing.doc.id)) { activate(existing.doc.id, fragment); continue; }
          if (documents.size >= MAX_TABS) throw new Error(`Up to ${MAX_TABS} documents can be open. Close a tab first.`);
          if (size() + doc.size > MAX_SESSION_BYTES) throw new Error('Open documents are limited to 64 MiB in total. Close a tab first.');
          const id = `document-${++nextId}`;
          const entry = { doc: { ...doc, id, revision: 1 }, error: '', stop: () => {} };
          documents.set(id, entry);
          entry.stop = watch(doc.path, (next) => {
            if (documents.get(id) !== entry) return;
            // Metadata-only notifications must not replace the rendered document.
            // A real save still refreshes resources even when its text is unchanged.
            if (!entry.error && next.source === entry.doc.source && next.modified === entry.doc.modified && next.size === entry.doc.size) return;
            if (size() - entry.doc.size + next.size > MAX_SESSION_BYTES) {
              entry.error = 'This update exceeds the 64 MiB open-document limit. Close another tab and save again.';
              publish(false);
              return;
            }
            cancelImages(entry);
            entry.doc = { ...next, id, revision: entry.doc.revision + 1 };
            entry.error = '';
            publish(id === activeId);
          }, (error) => {
            if (documents.get(id) !== entry) return;
            entry.error = error.code === 'ENOENT'
              ? 'File unavailable. Waiting for it to return, or open another file.' : error.message;
            publish(false);
          });
          recent(doc.path);
          activate(id, fragment);
        } catch (error) { errors.push(`${file}: ${error.code === 'ENOENT' ? 'File not found.' : error.message}`); }
      }
      if (epoch !== generation) return snapshot();
      return errors.length ? publish(!activeId, errors.join('\n')) : snapshot();
    };
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  function close(id) {
    const entry = documents.get(id);
    if (!entry) return snapshot();
    const ids = [...documents.keys()];
    const index = ids.indexOf(id);
    const wasActive = id === activeId;
    cancelImages(entry);
    entry.stop();
    documents.delete(id);
    if (wasActive) activeId = ids[index + 1] ?? ids[index - 1] ?? null;
    return publish(wasActive);
  }
  function dispose() {
    generation++;
    for (const entry of documents.values()) { cancelImages(entry); entry.stop(); }
    documents.clear();
    activeId = null;
    sequence++;
  }
  async function image(documentPath, reference, revision) {
    const entry = active();
    if (!entry || entry.doc.path !== documentPath || (revision !== undefined && revision !== entry.doc.revision)) {
      return { error: 'The document changed.' };
    }
    const doc = entry.doc;
    const reader = entry.reader ??= imageReader(doc);
    const result = await reader(reference);
    return active() === entry && entry.doc === doc && entry.reader === reader ? result : { error: 'The document changed.' };
  }
  return { openMany, activate, close, dispose, image, snapshot, active: () => active()?.doc };
}
module.exports = { createSessions, MAX_TABS, MAX_SESSION_BYTES };
