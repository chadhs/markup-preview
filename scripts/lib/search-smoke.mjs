import { expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function checkSearch(window, directory) {
  const file = path.join(directory, 'search.md');
  await writeFile(file, [
    '# Search boundaries',
    'abc', 'def', 'alpha**beta**gamma', 'hard  \nbreak',
    '| Left | Right |\n| --- | --- |\n| north | south |',
    'start![Marker](search-missing.png)finish',
    '~~~mermaid\nflowchart LR\n A[RevealToken] --> B[Result]\n~~~',
    'needle '.repeat(1001),
  ].join('\n\n'));
  const original = await window.evaluate(() => window.markupPreview.initial());
  const opened = await window.evaluate((file) => window.markupPreview.openPath(file), file);
  await expect(window.locator('#document-title')).toHaveText('Search boundaries');
  await expect(window.locator('.diagram')).toHaveAttribute('data-rendered', 'true', { timeout: 15000 });
  await expect(window.locator('.image-preview')).toHaveAttribute('data-loaded', 'false');
  await window.locator('#find-button').click();
  const field = window.locator('#search'), count = window.locator('#search-count');
  for (const value of ['cde', 'northsouth', 'hardbreak', 'search-missing.png', 'startfinish', 'RevealToken']) {
    await field.fill(value);
    await expect(count).toHaveText('0 matches');
  }
  await window.locator('.diagram summary').click();
  await expect(count).toHaveText('1 / 1');
  await window.locator('.diagram summary').click();
  await expect(count).toHaveText('0 matches');
  await field.fill('haBETAgam');
  await expect(count).toHaveText('1 / 1');
  expect(await window.evaluate(() => [...CSS.highlights.get('search-active')][0].toString())).toBe('habetagam');
  await field.fill('needle');
  await expect(count).toHaveText('1 / 1000+');
  await field.press('Shift+Enter');
  await expect(count).toHaveText('1000 / 1000+');
  await field.press('Enter');
  await expect(count).toHaveText('1 / 1000+');
  await window.locator('#close-search').click();
  await window.evaluate(async ({ id, previous }) => {
    const state = await window.markupPreview.close(id);
    if (state.activeId !== previous) await window.markupPreview.activate(previous);
  }, { id: opened.activeId, previous: original.activeId });
  await expect(window.locator('#breadcrumb')).toHaveText(original.document.path);
  await expect(window.locator('#preview-tab')).toBeEnabled();
  console.log('Search smoke passed for inline formatting, block boundaries, disclosure visibility and the match cap.');
}
