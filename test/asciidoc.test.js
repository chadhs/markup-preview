import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderDocument, resolveAnchor } from '../src/documents.js';
import { documentResource } from '../electron/resource-index.cjs';
import { analyzeDocument } from '../src/document-analysis.js';

const read = (source) => renderDocument({ source, name: 'Field guide.ADOC' });

test('AsciiDoc uses the document header, explicit and generated section IDs, inline styles and metadata', async () => {
  const doc = await read('= My *tips* & tricks\nAda Example\nv1.0, 2026-06-01\n:keywords: notes, plain text\n:project: Here & there\n\n[#Intro]\n== First\n\n*Bold* _italic_ `code` {project}. <<Intro,jump>>\n\n=== More ideas\n\nxref:_more_ideas[More]');
  assert.equal(doc.title, 'My tips & tricks');
  assert.equal(doc.author, 'Ada Example');
  assert.equal(doc.date, '2026-06-01');
  assert.deepEqual(doc.tags, ['notes', 'plain text']);
  assert.deepEqual(doc.outline.map(({ label, level }) => [label, level]), [['First', 1], ['More ideas', 2]]);
  assert.match(doc.html, /<strong>Bold<\/strong> <em>italic<\/em> <code>code<\/code> Here &amp; there/);
  assert.equal(resolveAnchor(doc, { kind: 'anchor', value: 'Intro' }), doc.outline[0].id);
  assert.match(doc.html, /href="#adoc-heading-intro">jump/);
  assert.match(doc.html, /href="#adoc-heading-_more_ideas">More/);
  assert.equal((await read('== First section')).title, 'Field guide');
  assert.equal((await read('')).html, '');
});

test('AsciiDoc preserves checklist state, multiple paragraphs, descriptions, notes, quotes and table cells', async () => {
  const doc = await read('* [x] Done\n* [ ] Next\n+\nSecond paragraph.\n\n. First\n. Last\n\nTerm:: This means *bold*.\n\nNOTE: Check it.\n\n[quote]\n____\nA quote.\n____\n\n|===\n|Item |Count\n\n|*Bold* |1 & 2\n|xref:other.md[Other] |3\n|===');
  assert.match(doc.html, /disabled checked aria-label="Complete"/);
  assert.match(doc.html, /aria-label="Incomplete"> Next<\/p><p>Second paragraph/);
  assert.match(doc.html, /<ol start="1"><li>First<\/li><li>Last/);
  assert.match(doc.html, /<dl><dt>Term<\/dt><dd><p>This means <strong>bold<\/strong>/);
  assert.match(doc.html, /role="note" data-kind="NOTE"/);
  assert.match(doc.html, /<blockquote><p>A quote\.<\/p>/);
  assert.match(doc.html, /<thead>.*<td><strong>Bold<\/strong><\/td><td>1 &amp; 2<\/td>/);
  assert.equal(doc.links[0].target, 'other.md');
});

test('AsciiDoc retains CRLF and Unicode positions for images, links, diagrams and independent worker checks', async () => {
  const source = '= 日本語\n:imagesdir: media\n\nLogo.\n// ignored\nimage:sample.png[Local] image:https://example.invalid/view[Online]\n\nimage::chart.svg[Chart]\n\nxref:other.adoc#part[Another] link:../a.org::#id[Org]\n\n[source,js]\n----\nconst x = 1;\n----\n\n[source,mermaid]\n----\nflowchart LR\n A-->B\n----'.replaceAll('\n', '\r\n');
  const doc = { source, name: 'notes.asciidoc', path: '/docs/notes.asciidoc' };
  const result = await renderDocument(doc);
  assert.deepEqual(result.images.map((image) => [image.target, image.alt]), [
    ['media/sample.png', 'Local'], ['https://example.invalid/view', 'Online'], ['media/chart.svg', 'Chart'],
  ]);
  assert.deepEqual(result.links.map(({ target }) => target), ['other.adoc#part', '../a.org::#id']);
  assert.match(result.html, /class="hljs-keyword">const/);
  assert.equal(result.diagrams.length, 1);
  assert.equal(result.diagrams[0].source, 'flowchart LR\n A-->B');
  for (const kind of ['images', 'links', 'diagrams']) {
    for (const resource of result[kind]) {
      assert.equal(resource.reference, source.slice(resource.start, resource.end));
      assert.deepEqual(await documentResource(doc, kind, resource), resource);
    }
  }
  await assert.rejects(documentResource(doc, 'images', { ...result.images[0], start: 0 }), /Invalid/);
});

test('AsciiDoc leaves includes, comments, raw HTML and code inert', async () => {
  const doc = await read('= Plain\n:allow-uri-read:\n\ninclude::other.adoc[]\n\n// image::comment.png[]\n\n++++\n<img src="https://example.invalid">\nimage::hidden.png[]\n++++\n\n----\nimage::literal.png[]\nxref:target.md[Ignore]\n----\n\n`image:inline.png[Literal]` pass:[<script>alert(1)</script>]\n\nlink:custom:launch[Unsupported] https://example.com[Web] (https://example.com/path).');
  assert.match(doc.html, /include::other.adoc/);
  assert.match(doc.html, /&lt;img/);
  assert.doesNotMatch(doc.html, /<script|<img|href="custom:|comment\.png/);
  assert.match(doc.html, /href="https:\/\/example\.com\/path" rel="noreferrer">https:\/\/example\.com\/path<\/a>\)\./);
  assert.deepEqual(doc.images, []);
  assert.deepEqual(doc.links, []);
  assert.deepEqual(doc.diagrams, []);
});

test('AsciiDoc shares resource limits and links across all three formats', async () => {
  const result = await read('image::icon.png[Icon]\n\n'.repeat(101) + '[mermaid]\n----\nflowchart LR\n A-->B\n----\n\n'.repeat(21));
  assert.equal(result.images.length, 100);
  assert.equal(result.diagrams.length, 20);
  assert.match(result.html, /Diagram limit reached/);
  for (const [format, source] of [['org', '[[guide.adoc#first][First]]'], ['markdown', '[Second](guide.asciidoc#second)']]) {
    const { links } = await analyzeDocument({ source, format });
    assert.match(links[0].target, /^guide\.a/);
  }
  const example = await read(await readFile(new URL('../examples/welcome.adoc', import.meta.url), 'utf8'));
  assert.equal(example.diagrams.length, 1);
  assert.equal(example.links.length, 2);
});
