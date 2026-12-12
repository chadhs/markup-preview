import { expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function checkAsciiDoc(window, directory) {
  const file = path.join(directory, 'notebook.ADOC');
  const target = path.join(directory, 'adoc-links.md');
  const extra = path.join(directory, 'second.AsciiDoc');
  const source = `= AsciiDoc notebook
Ada Example

Read the *original* _text_ and \`inline code\`. Jump to <<details,the details>>.

NOTE: This page updates when you save.

* One
* Two

|===
|Left |Right
|One |Two
|===

image::adoc-chart.svg[Local chart]

[source,mermaid]
----
flowchart LR
  Draft --> Publish
----

include::adoc-private.adoc[]

++++
<div data-passthrough="true"><script>window.asciiDocExecuted = true</script></div>
++++

${'Another paragraph for scrolling.\n\n'.repeat(30)}[#details]
== Details

xref:adoc-links.md#section[Open Markdown]
`;
  await writeFile(file, source);
  await writeFile(target, '# Linked Markdown\n\n## Section\n\n[Back to AsciiDoc](notebook.ADOC#details)');
  await writeFile(extra, '= Second AsciiDoc file\n\nDifferent extension.');
  await writeFile(path.join(directory, 'adoc-private.adoc'), 'INCLUDE_SENTINEL');
  await writeFile(path.join(directory, 'adoc-chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="32"><rect width="80" height="32" fill="#268bd2"/></svg>');
  const original = await window.evaluate(() => window.markupPreview.initial());
  try {
    await window.evaluate((file) => window.markupPreview.openPath(file), file);
    await expect(window.locator('#document-title')).toHaveText('AsciiDoc notebook', { timeout: 15000 });
    await expect(window.locator('#mode-label')).toHaveText('ASCIIDOC DOCUMENT');
    await expect(window.locator('#format-label')).toHaveText('AsciiDoc');
    await expect(window.locator('#metadata')).toContainText('Ada Example');
    await expect(window.locator('#content p strong')).toHaveText('original');
    await expect(window.locator('#content em')).toHaveText('text');
    await expect(window.locator('#content p code')).toHaveText('inline code');
    await expect(window.locator('#content .admonition')).toContainText('This page updates');
    await expect(window.locator('#content ul li')).toHaveCount(2);
    await expect(window.locator('#content table tr')).toHaveCount(2);
    await expect(window.locator('#content')).not.toContainText('INCLUDE_SENTINEL');
    await expect(window.locator('#content script, #content [data-passthrough]')).toHaveCount(0);
    expect(await window.evaluate(() => window.asciiDocExecuted)).toBeUndefined();
    await expect(window.locator('.image-preview img')).toHaveAttribute('alt', 'Local chart');
    await expect(window.locator('.diagram')).toHaveAttribute('data-rendered', 'true', { timeout: 15000 });
    await window.locator('#source-tab').click();
    await expect(window.locator('#mode-label')).toHaveText('ASCIIDOC SOURCE · READ ONLY');
    expect(await window.locator('#source').textContent()).toBe(source);
    await window.locator('#preview-tab').click();
    await window.getByRole('link', { name: 'the details' }).click();
    await expect(window.locator('#adoc-heading-details')).toBeInViewport();
    await writeFile(file, source.replace('*original*', '*updated*'));
    await expect(window.locator('#content p strong')).toHaveText('updated');
    await window.getByRole('link', { name: 'Open Markdown' }).click();
    await expect(window.locator('#document-title')).toHaveText('Linked Markdown');
    await expect(window.locator('#error')).toBeHidden();
    await window.getByRole('link', { name: 'Back to AsciiDoc' }).click();
    await expect(window.locator('#adoc-heading-details')).toBeInViewport();
    await expect(window.locator('#error')).toBeHidden();
    await expect(window.locator('#document-tabs [role=tab]')).toHaveCount(original.tabs.length + 2);
    await window.evaluate((file) => window.markupPreview.openPath(file), extra);
    await expect(window.locator('#document-title')).toHaveText('Second AsciiDoc file');
  } finally {
    await window.evaluate(async ({ activeId, tabs }) => {
      const api = window.markupPreview;
      if (activeId) await api.activate(activeId);
      for (const tab of (await api.initial()).tabs) {
        if (!tabs.some((prior) => prior.id === tab.id)) await api.close(tab.id);
      }
    }, original);
  }
  await expect(window.locator('#breadcrumb')).toHaveText(original.document.path);
  await expect(window.locator('#preview-tab')).toBeEnabled();
  console.log('AsciiDoc smoke passed for both extensions, live saves, source, images, diagrams, cross-references, and inert includes and HTML.');
}
