import { expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createImageFixture, fixturePng } from './image-fixture.mjs';

export async function checkProcessing(window, directory, previousFile) {
  const file = path.join(directory, 'worker.md');
  const source = '# Worker document\n\nSearch while processing.\n\n' + 'A paragraph for scrolling.\n\n'.repeat(200);
  await writeFile(file, source);
  // Reopen from the empty state. Hold each real worker until the requested
  // interaction has finished instead of racing a fixed timer.
  await expect(window.locator('#document-tabs [role=tab]')).toHaveCount(1);
  await window.evaluate(async () => window.markupPreview.close((await window.markupPreview.initial()).activeId));
  await expect(window.locator('#empty-state')).toBeVisible();
  await expect(window.locator('#source-tab')).toBeDisabled();
  await expect(window.locator('#find-button')).toBeDisabled();
  await window.evaluate(() => {
    window.originalWorker = window.Worker;
    window.cancelledWorkers = 0;
    window.Worker = class extends window.originalWorker {
      postMessage(...args) { this.args = args; window.pendingWorker = this; }
      release() { delete window.pendingWorker; super.postMessage(...this.args); }
      terminate() {
        if (window.pendingWorker === this) { window.cancelledWorkers++; delete window.pendingWorker; }
        return super.terminate();
      }
    };
  });
  async function pending() {
    await expect.poll(() => window.evaluate(() => Boolean(window.pendingWorker))).toBe(true);
    await expect(window.locator('#preview-tab')).toBeDisabled();
  }
  async function open(target) {
    await window.evaluate((file) => window.markupPreview.openPath(file), target);
    await expect(window.locator('#breadcrumb')).toHaveText(target);
    await pending();
  }
  async function finish() {
    await window.evaluate(() => window.pendingWorker.release());
    await expect(window.locator('#preview-tab')).toBeEnabled();
  }
  try {
    await open(file);
    await expect(window.locator('#source-tab')).toBeEnabled();
    await expect(window.locator('#find-button')).toBeEnabled();
    await window.locator('#source-tab').click();
    await window.locator('#find-button').click();
    await window.locator('#search').fill('Search');
    await expect(window.locator('#search-count')).toHaveText('1 / 1');
    await finish();
    await expect(window.locator('#source')).toBeVisible();
    await expect(window.locator('#search')).toHaveValue('Search');
    await expect(window.locator('#search-count')).toHaveText('1 / 1');
    await window.locator('#close-search').click();
    await window.locator('#preview-tab').click();
    await window.locator('#reader').evaluate((reader) => { reader.scrollTop = 1000; });
    await writeFile(file, source + 'Saved while reading.');
    await pending();
    await expect(window.locator('#content')).toContainText('Search while processing.');
    expect(await window.locator('#reader').evaluate((reader) => reader.scrollTop)).toBe(1000);
    // Scrolling during the pending save must also survive the new HTML mount.
    await window.locator('#reader').evaluate((reader) => {
      reader.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      reader.scrollTop = 1500;
    });
    await finish();
    await expect(window.locator('#content')).toContainText('Saved while reading.');
    expect(await window.locator('#reader').evaluate((reader) => reader.scrollTop)).toBe(1500);

    // Leaving a tab while it only has a placeholder must not remember zero.
    await open(previousFile); await finish();
    await open(file);
    await expect(window.locator('#content')).toBeEmpty();
    await open(previousFile); await finish();
    await open(file); await finish();
    expect(await window.locator('#reader').evaluate((reader) => reader.scrollTop)).toBe(1500);

    // Switching to Source during the same pending state must preserve Preview.
    await open(previousFile); await finish();
    await open(file);
    await window.locator('#source-tab').click();
    await finish();
    await expect(window.locator('#source')).toBeVisible();
    await window.locator('#preview-tab').click();
    expect(await window.locator('#reader').evaluate((reader) => reader.scrollTop)).toBe(1500);

    await writeFile(file, '# Replacement pending\n\nUpdated source.');
    await pending();
    await open(previousFile); await finish();
    await expect(window.locator('#error')).toBeHidden();
    expect(await window.evaluate(() => window.cancelledWorkers)).toBe(2);
    await window.evaluate(async (file) => {
      const state = await window.markupPreview.initial();
      await window.markupPreview.close(state.tabs.find((tab) => tab.path === file).id);
    }, file);
  } finally {
    await window.evaluate(() => {
      window.Worker = window.originalWorker;
      delete window.originalWorker; delete window.cancelledWorkers; delete window.pendingWorker;
    });
  }

  const fixture = await createImageFixture((_request, response) => { response.writeHead(200); response.write(fixturePng.subarray(0, 8)); });
  const images = path.join(directory, 'independent-images.md');
  try {
    await writeFile(path.join(directory, 'offline.png'), fixturePng);
    await writeFile(images, `# Independent images\n\n![Slow](${fixture.origin}/slow)\n\n![Local](./offline.png)`);
    await window.evaluate((file) => window.markupPreview.openPath(file), images);
    await expect(window.locator('[data-image-id="1"]')).toHaveAttribute('data-loaded', 'true', { timeout: 3000 });
    expect(await window.locator('[data-image-id="0"]').getAttribute('data-loaded')).toBeNull();
    await window.evaluate(async () => {
      const state = await window.markupPreview.initial(); await window.markupPreview.close(state.activeId);
    });
    await expect(window.locator('#breadcrumb')).toHaveText(previousFile);
  } finally { await fixture.close(); }
  console.log('Processing smoke passed: worker cancellation, responsive source/search, and local images during stalled downloads.');
}
