import { load } from '@asciidoctor/core';
import { MAX_PREVIEW_CHARACTERS, MAX_TREE_DEPTH, MAX_TREE_NODES } from './processing-limits.js';
import { normalizeMetadata } from './metadata.js';
import formats from '../electron/formats.cjs';
import pathSyntax from '../electron/path-syntax.cjs';

const text = (value) => ({ type: 'text', value });
const span = (start, end) => ({ start: { offset: start }, end: { offset: end } });
const container = (type, children) => ({ type, children });
const label = (node) => node.value ?? node.alt ?? (node.children || []).map(label).join('');
const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
const attributeText = (value) => String(value ?? '').replace(/&(?:amp|lt|gt);/g, (entity) => entities[entity]);

// Only explicit macros in inline content can become resources. Never import
// converted HTML, document attributes or passthroughs as markup.
const inlineTokens = new RegExp([
  /\\(?:image:|link:|xref:|[*_`\\])/,    // escaped markup
  /\+\+\+.*?\+\+\+|pass:[\w,]*\[[^\]]*\]/,
  /<<[^<>]+>>|<\/?[a-zA-Z][^<>]*>/,
  /(?:image:|link:|xref:|mailto:|https?:\/\/)[^\s[]+\[[^\]]*\]/,
  /https?:\/\/[^\s<>\[\]]+/,
  /`[^`]+`/,
  /(?<![\p{L}\p{N}])(\*{1,2}|_{1,2})(\S(?:.*?\S)?)\1(?![\p{L}\p{N}])/u,
  /\{[\w-]+\}/,
].map((pattern) => pattern.source).join('|'), 'gu');

export async function parseAsciiDoc(source) {
  // SECURE disables includes. The converter still permits passthrough HTML,
  // so consume the block tree directly and use the reader's escaped renderer.
  const doc = await load(source, { safe: 'secure', sourcemap: true, logger: null,
    attributes: { 'allow-uri-read!': '', 'data-uri!': '', 'source-highlighter!': '' } });
  const starts = [0];
  for (const newline of source.matchAll(/\r\n?|\n/g)) starts.push(newline.index + newline[0].length);
  const lineAt = (line) => starts[line] === undefined ? '' : source.slice(starts[line], starts[line + 1]).replace(/[\r\n]+$/, '');
  const lineNumber = (node) => (node.getLineNumber?.() ?? 1) - 1;
  const imageUrl = (target, dir = doc.getAttribute('imagesdir')) => {
    if (!dir || pathSyntax.hasScheme(target) || /^[\\/~]/.test(target)) return target;
    return String(dir).replace(/\/$/, '') + '/' + target;
  };
  let count = 0, attributeBudget = MAX_PREVIEW_CHARACTERS;
  function checkSize(depth) {
    if (++count > MAX_TREE_NODES) throw new Error('Document exceeds the 250,000-node preview limit');
    if (depth > MAX_TREE_DEPTH) throw new Error('Document exceeds the 128-level nesting limit');
  }

  function inline(value, offset, depth = 0) {
    const children = [];
    let cursor = 0;
    for (const match of value.matchAll(inlineTokens)) {
      checkSize(depth);
      const [token, delimiter, styled] = match;
      if (match.index > cursor) children.push(text(value.slice(cursor, match.index)));
      cursor = match.index + token.length;
      const start = offset == null ? null : offset + match.index;
      const position = start == null ? undefined : span(start, start + token.length);
      if (token.startsWith('\\')) children.push(text(token.slice(1)));
      else if (token.startsWith('`')) children.push({ type: 'inlineCode', value: token.slice(1, -1) });
      else if (token.startsWith('+++') || token.startsWith('pass:') || /^<[^<]/.test(token)) children.push(text(token));
      else if (token.startsWith('{')) {
        const attr = doc.getAttribute(token.slice(1, -1));
        const replacement = typeof attr === 'string' && attr.length <= 8192 ? attr : token;
        attributeBudget -= replacement.length;
        if (attributeBudget < 0) throw new Error('Preview exceeds 32 Mi characters');
        children.push(text(attributeText(replacement)));
      } else if (delimiter) {
        children.push(container(delimiter[0] === '*' ? 'strong' : 'emphasis', inline(styled, start == null ? null : start + delimiter.length, depth + 1)));
      } else if (token.startsWith('image:')) {
        const bracket = token.indexOf('[');
        const url = imageUrl(token.slice(6, bracket));
        const alt = token.slice(bracket + 1, -1).split(',')[0].replace(/^"|"$/g, '');
        children.push({ type: 'image', url, alt, position });
      } else {
        const shorthand = token.startsWith('<<');
        const cross = shorthand || token.startsWith('xref:');
        const body = shorthand ? token.slice(2, -2) : token.replace(/^(?:link|xref):/, '');
        const split = body.indexOf(shorthand ? ',' : '[');
        let url = split < 0 ? body : body.slice(0, split);
        if (split < 0 && !shorthand) {
          const originalLength = url.length;
          url = url.replace(/[.,;:!?]+$/, '');
          if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
          cursor -= originalLength - url.length;
        }
        const caption = split < 0 ? '' : body.slice(split + 1, shorthand ? undefined : -1);
        if (cross && !url.startsWith('#') && !formats.documentFormat(url.split(/#|::/)[0])) url = '#' + url;
        children.push({ type: 'link', url, children: [text(caption || url.replace(/^#/, ''))], position });
      }
    }
    if (cursor < value.length) children.push(text(value.slice(cursor)));
    return children;
  }

  // Offsets are in the original source, even with CRLF, list markers or
  // table delimiters. Never authorize a macro synthesized by substitutions.
  function lines(value, block) {
    const children = [];
    let location = lineNumber(block);
    for (const [index, line] of value.split('\n').entries()) {
      if (index) { children.push(text('\n')); location++; }
      while (lineAt(location).startsWith('//') && !lineAt(location).includes(line)) location++;
      const raw = lineAt(location);
      const column = raw.indexOf(line);
      // Asciidoctor represents disabled includes as synthetic links.
      if (raw.startsWith('include::')) children.push(text(raw));
      else children.push(...inline(line, column < 0 ? null : starts[location] + column));
    }
    return children;
  }

  function blocks(parent, depth = 0) {
    const out = [];
    for (const block of parent.getBlocks()) {
      checkSize(depth);
      const children = () => blocks(block, depth + 1);
      const line = lineNumber(block);
      const contents = block.getSource?.() ?? '';
      const paragraph = () => container('paragraph', lines(contents, block));
      const body = () => block.getBlocks().length ? children() : [paragraph()];
      const attrs = block.attributes;
      if (block.rawTitle && block.context !== 'section') {
        out.push(container('paragraph', [container('strong', inline(block.rawTitle))]));
      }
      switch (block.context) {
        case 'section':
          out.push({ type: 'heading', depth: Math.max(1, block.level), anchor: block.id ?? block.rawTitle,
            children: lines(block.rawTitle ?? '', block) });
          for (const child of children()) out.push(child);
          break;
        case 'paragraph': out.push(paragraph()); break;
        case 'admonition': out.push({ type: 'admonition', kind: block.style, children: body() }); break;
        case 'quote': case 'verse': out.push(container('blockquote', body())); break;
        case 'thematic_break': case 'page_break': out.push({ type: 'thematicBreak' }); break;
        case 'ulist': case 'olist':
          out.push({ type: 'list', ordered: block.context === 'olist', start: Number(attrs.start) || 1, children: children() });
          break;
        case 'list_item': {
          // getText() contains converter HTML. _text is the original list text.
          const items = [container('paragraph', lines(block._text ?? '', block)), ...children()];
          out.push({ type: 'listItem', children: items, spread: items.slice(1).some((node) => node.type === 'paragraph'),
            checked: Object.hasOwn(attrs, 'checkbox') ? Object.hasOwn(attrs, 'checked') : null });
          break;
        }
        case 'dlist': {
          const items = [];
          for (const [terms, detail] of block.getBlocks()) {
            for (const term of terms) items.push(container('descriptionTerm', lines(term._text ?? '', term)));
            if (detail) items.push(container('descriptionDetails', [
              container('paragraph', lines(detail._text ?? '', detail)), ...blocks(detail, depth + 1),
            ]));
          }
          out.push(container('descriptionList', items));
          break;
        }
        case 'table': {
          const { head, body, foot } = block.rows;
          const rows = [...head, ...body, ...foot].map((cells) => container('tableRow',
            cells.map((cell) => container('tableCell', lines(cell._text ?? '', cell)))));
          out.push({ type: 'table', hasHeader: head.length > 0, children: rows });
          break;
        }
        case 'image': {
          const raw = lineAt(line);
          const image = { type: 'image', url: imageUrl(attrs.target, attrs.imagesdir), alt: attrs.alt || '',
            position: span(starts[line], starts[line] + raw.length) };
          out.push(container('paragraph', [image]));
          break;
        }
        case 'listing': case 'literal': {
          const lang = attrs.language || (block.style === 'mermaid' ? 'mermaid' : '');
          const fence = lineAt(line).match(/^(?:-{4,}|\.{4,}|`{3,})/)?.[0];
          let last = line;
          if (fence && lang.toLowerCase() === 'mermaid') {
            while (last + 1 < starts.length) {
              last++;
              if (lineAt(last).trimEnd() === fence) break;
            }
          }
          out.push({ type: 'code', lang, value: contents, position: span(starts[line], starts[last] + lineAt(last).length) });
          break;
        }
        case 'pass': case 'stem': out.push({ type: 'code', value: contents }); break;
        default:
          if (block.getBlocks().length) {
            for (const child of children()) out.push(child);
          } else if (contents) out.push({ type: 'code', value: contents });
          else out.push(text(lineAt(line)));
      }
    }
    return out;
  }
  const tree = container('root', blocks(doc));
  const metadata = normalizeMetadata({
    title: inline(doc.getHeader()?.rawTitle ?? '').map(label).join(''),
    author: attributeText(doc.getAttribute('author')), date: attributeText(doc.getAttribute('revdate')),
    tags: attributeText(doc.getAttribute('keywords')).split(','),
  });
  return { tree, metadata };
}
