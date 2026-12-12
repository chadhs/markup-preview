import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessions, MAX_TABS, MAX_SESSION_BYTES } from '../electron/sessions.cjs';
import { readDocument, watchDocument } from '../electron/documents.cjs';
import { mkdtemp, writeFile, rm, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('a save between the first read and watch subscription is recovered', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'markup-preview-subscribe-'));
  const file = path.join(directory, 'race.md');
  await writeFile(file, '# Before subscribing');
  let changed;
  const update = new Promise((resolve) => { changed = resolve; });
  const sessions = createSessions({
    read: async (file) => {
      const original = await readDocument(file);
      await writeFile(file, '# Saved before subscribing');
      return original;
    },
    watch: (file, change, error) => watchDocument(file, change, error, 30),
    changed: (state) => { if (state.document?.source === '# Saved before subscribing') changed(); },
  });
  let timer;
  try {
    await sessions.openMany([file]);
    await Promise.race([update, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Missed save during open')), 3000); })]);
    assert.equal(sessions.active().source, '# Saved before subscribing');
    assert.equal(sessions.active().revision, 2);
  } finally { clearTimeout(timer); sessions.dispose(); await rm(directory, { recursive: true, force: true }); }
});

const document = (path, source = path, size = source.length) => ({ path, source, size, name: path.split('/').at(-1), modified: 1 });
function setup(options = {}) {
  const watchers = new Map(), events = [], stopped = [];
  const sessions = createSessions({
    read: async (path) => document(path), canonicalize: async (path) => path,
    watch: (path, change, error) => { watchers.set(path, { change, error }); return () => stopped.push(path); },
    changed: (state) => events.push(state), ...options,
  });
  return { sessions, watchers, events, stopped };
}

test('sessions preserve all watchers, canonical identity, order and background revisions', async () => {
  const { sessions, watchers, events, stopped } = setup({ canonicalize: async (path) => path.replace('/alias/', '/') });
  await sessions.openMany(['/a.org', '/b.org']);
  const [a, b] = sessions.snapshot().tabs;
  watchers.get('/a.org').change(document('/a.org', 'Updated A'));
  assert.equal(sessions.active().id, b.id);
  assert.equal(events.at(-1).document, undefined);
  assert.equal(sessions.snapshot().tabs[0].revision, 2);
  await sessions.openMany(['/alias/a.org']);
  assert.equal(sessions.snapshot().tabs.length, 2);
  assert.equal(sessions.active().id, a.id);
  assert.equal(sessions.active().source, 'Updated A');
  assert.deepEqual(stopped, []);
  sessions.close(a.id);
  assert.equal(sessions.active().id, b.id);
  watchers.get('/a.org').change(document('/a.org', 'Late update'));
  assert.equal(sessions.snapshot().tabs.length, 1);
  assert.deepEqual(stopped, ['/a.org']);
  sessions.close(b.id);
  assert.equal(sessions.snapshot().document, null);
});

test('tab reuse follows the current target of a watched symlink', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'markup-preview-retarget-'));
  const first = path.join(directory, 'first.md'), second = path.join(directory, 'second.md');
  const alias = path.join(directory, 'current.md'), replacement = path.join(directory, 'new.md');
  const { sessions, watchers } = setup({ read: readDocument, canonicalize: undefined });
  t.after(async () => { sessions.dispose(); await rm(directory, { recursive: true, force: true }); });
  await writeFile(first, 'First');
  await writeFile(second, 'Second');
  try { await symlink(first, alias); } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) return t.skip('File symlinks require Windows privileges');
    throw error;
  }
  await sessions.openMany([alias]);
  const original = sessions.active().id;
  await symlink(second, replacement);
  await rename(replacement, alias);
  watchers.get(alias).change(await readDocument(alias));
  assert.equal(sessions.active().source, 'Second');
  await sessions.openMany([first]);
  assert.notEqual(sessions.active().id, original);
  assert.equal(sessions.active().source, 'First');
  await sessions.openMany([second]);
  assert.equal(sessions.active().id, original);
  assert.equal(sessions.snapshot().tabs.length, 2);
});

test('missing aliases cannot claim their former targets, and only watched paths wait for recovery', async () => {
  let available = true;
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  const { sessions, watchers } = setup({ canonicalize: async (file) => {
    if (file !== 'alias') return file;
    if (!available) throw missing;
    return 'target';
  } });
  await sessions.openMany(['alias']);
  available = false;
  // Path resolution can fail before the polling watcher detects the removal.
  await sessions.openMany(['target']);
  assert.equal(sessions.active().path, 'target');
  assert.equal(sessions.snapshot().tabs.length, 2);
  watchers.get('alias').error(missing);
  const failed = await sessions.openMany(['alias']);
  assert.match(failed.openError, /File not found/);
  assert.doesNotMatch(failed.openError, /waiting/i);
  assert.match(failed.tabs[0].error, /Waiting for it to return/);
  assert.equal(failed.activeId, failed.tabs[1].id);
  available = true;
  watchers.get('alias').change(document('alias'));
  await sessions.openMany(['target']);
  assert.equal(sessions.active().path, 'target', 'exact path wins when two watched paths converge');
});

test('a background error does not replace the active document and clears on recovery', async () => {
  const { sessions, watchers } = setup();
  await sessions.openMany(['/a.org', '/b.org']);
  watchers.get('/a.org').error(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  assert.match(sessions.snapshot().tabs[0].error, /File unavailable/);
  assert.equal(sessions.active().path, '/b.org');
  watchers.get('/a.org').change(document('/a.org', 'Recovered'));
  assert.equal(sessions.snapshot().tabs[0].error, '');
});

test('unchanged watch notifications preserve the document, while saves and recovery still refresh it', async () => {
  const { sessions, watchers, events } = setup();
  await sessions.openMany(['/a.org']);
  const first = sessions.active(), eventCount = events.length;
  watchers.get('/a.org').change(document('/a.org'));
  assert.equal(sessions.active(), first);
  assert.equal(events.length, eventCount);
  watchers.get('/a.org').change({ ...document('/a.org'), modified: 2 });
  assert.equal(sessions.active().revision, 2);
  watchers.get('/a.org').error(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  watchers.get('/a.org').change({ ...document('/a.org'), modified: 2 });
  assert.equal(sessions.active().revision, 3);
  assert.equal(sessions.snapshot().tabs[0].error, '');
});

test('a failed initial open exposes the empty state and duplicate opens do not rerender', async () => {
  const { sessions, events } = setup({ read: async (path) => {
    if (path === 'bad') throw new Error('Bad file');
    return document(path);
  } });
  const failed = await sessions.openMany(['bad']);
  assert.equal(failed.document, null);
  assert.equal(failed.tabs.length, 0);
  assert.match(failed.openError, /Bad file/);
  await sessions.openMany(['a', 'b']);
  await sessions.openMany(['b']);
  assert.equal(events.at(-1).document, undefined);
  sessions.close(sessions.snapshot().tabs[0].id);
  assert.equal(events.at(-1).document, undefined);
});

test('batch failures preserve valid files and concurrent batches retain request order', async () => {
  const { sessions } = setup({ read: async (path) => {
    if (path === 'bad') throw new Error('Bad file');
    await new Promise((resolve) => setTimeout(resolve, path === 'a' ? 10 : 0));
    return document(path);
  } });
  const first = sessions.openMany(['a', 'bad', 'b']);
  const second = sessions.openMany(['c']);
  assert.match((await first).openError, /Bad file/);
  await second;
  assert.deepEqual(sessions.snapshot().tabs.map((tab) => tab.path), ['a', 'b', 'c']);
  assert.equal(sessions.active().path, 'c');
});

test('disposing a session invalidates queued reads and all watchers', async () => {
  let finish;
  const { sessions, stopped } = setup({ read: (path) => path === 'slow'
    ? new Promise((resolve) => { finish = () => resolve(document(path)); }) : Promise.resolve(document(path)) });
  await sessions.openMany(['a']);
  const opening = sessions.openMany(['slow', 'later']);
  await new Promise(setImmediate);
  sessions.dispose();
  finish();
  await opening;
  assert.equal(sessions.snapshot().tabs.length, 0);
  assert.deepEqual(stopped, ['a']);
  await sessions.openMany(['new']);
  assert.equal(sessions.active().path, 'new');
});

test('tab and byte limits retain existing tabs and reject oversized background updates', async () => {
  const { sessions, watchers } = setup({ read: async (path) => document(path, '', path === 'large' ? MAX_SESSION_BYTES : 1) });
  await sessions.openMany(['a', 'large', 'b']);
  assert.deepEqual(sessions.snapshot().tabs.map((tab) => tab.path), ['a', 'b']);
  watchers.get('a').change(document('a', '', MAX_SESSION_BYTES));
  assert.match(sessions.snapshot().tabs[0].error, /64 MiB/);
  assert.equal(sessions.snapshot().tabs[0].revision, 1);
  await sessions.openMany(Array.from({ length: MAX_TABS }, (_, i) => String(i)));
  assert.equal(sessions.snapshot().tabs.length, MAX_TABS);
});

test('image completions are rejected after switching, closing or saving a document', async () => {
  let finish;
  const { sessions, watchers } = setup({ imageReader: () => () => new Promise((resolve) => { finish = resolve; }) });
  await sessions.openMany(['a', 'b']);
  const [a, b] = sessions.snapshot().tabs;
  for (const change of [() => sessions.activate(a.id), () => watchers.get('b').change(document('b', 'save')), () => sessions.close(b.id)]) {
    sessions.activate(b.id);
    const reading = sessions.image('b', {}, sessions.active().revision);
    change();
    finish({ dataUrl: 'data:image/png;base64,abc' });
    assert.match((await reading).error, /changed/);
  }
});

test('image readers are cancelled on tab switches, saves, closes and session disposal', async () => {
  for (const action of ['switch', 'save', 'close', 'dispose']) {
    let cancellations = 0;
    const { sessions, watchers } = setup({ imageReader: () => Object.assign(async () => ({ dataUrl: 'data:image/png;base64,abc' }), { cancel: () => cancellations++ }) });
    await sessions.openMany(['a', 'b']);
    const [a, b] = sessions.snapshot().tabs;
    await sessions.image('b', {}, sessions.active().revision);
    if (action === 'switch') sessions.activate(a.id);
    if (action === 'save') watchers.get('b').change(document('b', 'save'));
    if (action === 'close') sessions.close(b.id);
    if (action === 'dispose') sessions.dispose();
    assert.equal(cancellations, 1, action);
    sessions.dispose();
    assert.equal(cancellations, 1, 'discarded readers are not retained');
  }
});
