import { renderDocument } from './documents.js';
import { MAX_PREVIEW_CHARACTERS } from './processing-limits.js';

self.onmessage = async ({ data: doc }) => {
  try {
    const preview = await renderDocument(doc);
    if (preview.html.length + (preview.titleHtml?.length ?? 0) > MAX_PREVIEW_CHARACTERS) throw new Error('Preview exceeds 32 Mi characters');
    self.postMessage({ preview });
  } catch (error) {
    self.postMessage({ error: String(error.message || 'Document processing failed').slice(0, 500) });
  }
};
