const MAX_MATCHES = 1000;
const inline = 'a, b, code, del, em, i, ins, kbd, mark, s, small, span, strong, sub, sup, u, var';
const excluded = '[hidden], .eyebrow, #metadata, .document-end, .image-preview, .image-placeholder, .diagram-output';

// Search one run of inline text at a time. Block boundaries, line breaks and
// transient resource placeholders must not join unrelated words into a match.
function findRanges(root, value) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(escaped, 'giu');
  const ranges = [], nodes = [];
  let text = '';
  function flush() {
    if (!text) return;
    // Matches arrive in order, so each text node is visited at most once.
    let cursor = 0;
    function locate(offset) {
      while (cursor + 1 < nodes.length && nodes[cursor + 1].start <= offset) cursor++;
      return nodes[cursor];
    }
    pattern.lastIndex = 0;
    let match;
    while (ranges.length < MAX_MATCHES && (match = pattern.exec(text))) {
      const start = locate(match.index), end = locate(pattern.lastIndex - 1);
      const range = new Range();
      range.setStart(start.node, match.index - start.start);
      range.setEnd(end.node, pattern.lastIndex - end.start);
      ranges.push(range);
    }
    text = '';
    nodes.length = 0;
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.length) {
        nodes.push({ node, start: text.length });
        text += node.data;
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches(excluded)) { flush(); return; }
    const boundary = !node.matches(inline);
    if (boundary) flush();
    if (node.tagName === 'DETAILS' && !node.open) {
      const summary = node.querySelector(':scope > summary');
      if (summary) visit(summary);
    } else {
      for (let child = node.firstChild; child && ranges.length < MAX_MATCHES; child = child.nextSibling) visit(child);
    }
    if (boundary) flush();
  }
  visit(root);
  return ranges;
}

export function createSearch(root, scroller, report) {
  let ranges = [];
  let query = '';
  let active = -1;
  function clear() {
    CSS.highlights.delete('search-results');
    CSS.highlights.delete('search-active');
    ranges = []; active = -1; query = '';
    report('');
  }
  function select(index, scroll) {
    if (!ranges.length) { report('0 matches'); return; }
    active = Math.min(index, ranges.length - 1);
    CSS.highlights.set('search-active', new Highlight(ranges[active]));
    if (scroll) {
      const rect = ranges[active].getBoundingClientRect();
      scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
    }
    report(`${active + 1} / ${ranges.length}${ranges.length === MAX_MATCHES ? '+' : ''}`);
  }
  function rebuildRanges(value, index, scroll) {
    clear();
    if (!value) return;
    query = value;
    ranges = findRanges(root(), value);
    CSS.highlights.set('search-results', new Highlight(...ranges));
    select(index, scroll);
  }
  function search(value, forward = true, rebuild = false, scroll = true) {
    if (!value) { clear(); return; }
    if (value !== query || rebuild) {
      const index = value === query && active >= 0 ? active : forward ? 0 : MAX_MATCHES - 1;
      rebuildRanges(value, index, scroll);
    } else if (ranges.length) {
      select((active + (forward ? 1 : -1) + ranges.length) % ranges.length, scroll);
    } else report('0 matches');
  }
  return { search, clear, snapshot: () => ({ query, active }), restore(state) {
    rebuildRanges(state?.query, Math.max(0, state?.active ?? 0), false);
  } };
}
