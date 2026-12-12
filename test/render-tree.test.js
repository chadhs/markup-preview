import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTree } from '../src/markdown.js';
import { resolveAnchor } from '../src/anchors.js';

const text = (value) => ({ type: 'text', value });
const paragraph = (...children) => ({ type: 'paragraph', children });
const heading = (anchor, label) => ({ type: 'heading', depth: 1, anchor, children: [text(label)] });
function render(children, metadata = {}) {
  return renderTree('', 'Filename', {
    tree: { type: 'root', children }, metadata,
    nodes: new WeakMap(), definitions: new Map(), links: [], diagrams: [], images: [],
  });
}

test('AsciiDoc sections keep their own targets and never become the document title', () => {
  const section = heading('_getting_started', 'Getting started');
  const untitled = render([section]);
  assert.equal(untitled.title, 'Filename');
  assert.equal(untitled.outline[0].id, 'adoc-heading-_getting_started');
  const parsed = render([
    section, heading('Part.A', 'First'), heading('PartA', 'Second'),
    paragraph({ type: 'link', url: '#Part.A', children: [text('See first')] }),
  ], { title: 'Getting started', author: 'Author', date: '2026-11-02', tags: ['docs'] });
  assert.equal(parsed.title, 'Getting started');
  assert.equal(parsed.author, 'Author');
  assert.equal(parsed.date, '2026-11-02');
  assert.deepEqual(parsed.tags, ['docs']);
  assert.match(parsed.html, /<h2 id="adoc-heading-_getting_started" data-level="1">Getting started<\/h2>/);
  assert.match(parsed.html, /href="#adoc-heading-parta">See first/);
  assert.equal(resolveAnchor(parsed, { kind: 'anchor', value: 'PartA' }), 'adoc-heading-parta-1');
});

test('AsciiDoc notes, description lists and headerless rows render their children safely', () => {
  const row = (value) => ({ type: 'tableRow', children: [{ type: 'tableCell', children: [text(value)] }] });
  const { html } = render([
    { type: 'admonition', kind: 'NOTE', children: [paragraph(text('Read <this>'))] },
    { type: 'descriptionList', children: [
      { type: 'descriptionTerm', children: [{ type: 'inlineCode', value: 'mode' }] },
      { type: 'descriptionDetails', children: [paragraph(text('Name & value'))] },
    ] },
    { type: 'table', hasHeader: false, children: [row('one'), row('two')] },
  ]);
  assert.match(html, /role="note" data-kind="NOTE">.*<p>Read &lt;this&gt;<\/p>/);
  assert.ok(html.includes('<dl><dt><code>mode</code></dt><dd><p>Name &amp; value</p></dd></dl>'));
  assert.ok(html.includes('<table><tbody><tr><td>one</td></tr><tr><td>two</td></tr></tbody></table>'));
});
