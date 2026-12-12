const MAX_IMAGE_LINKS = 100;
const extensions = new Map([
  ['org', 'org'], ['md', 'markdown'], ['markdown', 'markdown'],
  ['adoc', 'asciidoc'], ['asciidoc', 'asciidoc'],
]);
const DOCUMENT_EXTENSIONS = [...extensions.keys()];
function documentFormat(file) {
  if (typeof file !== 'string') return null;
  const extension = /\.([^./\\]+)$/.exec(file)?.[1].toLowerCase();
  return extensions.get(extension) ?? null;
}
const documentTitle = (name) => documentFormat(name) ? name.slice(0, name.lastIndexOf('.')) : name;
module.exports = { MAX_IMAGE_LINKS, DOCUMENT_EXTENSIONS, documentFormat, documentTitle };
