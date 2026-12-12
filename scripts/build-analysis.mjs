import { build } from 'vite';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
await build({
  configFile: false,
  resolve: {
    // Use the same Asciidoctor build as the reader, without Node template engines.
    conditions: ['browser', 'node'], mainFields: ['module', 'main'],
    alias: { 'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) },
  },
  build: {
    target: 'node22', outDir: 'dist', emptyOutDir: false, minify: false,
    rolldownOptions: {
      external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
      output: { codeSplitting: false },
    },
    lib: { entry: 'src/document-analysis.js', formats: ['cjs'], fileName: () => 'document-analysis.cjs' },
  },
});
// Exercise the shipped file outside the repository, without DOM globals or dependencies.
const directory = await mkdtemp(path.join(tmpdir(), 'markup-preview-analysis-'));
try {
  const bundle = path.join(directory, 'analysis.cjs');
  await copyFile('dist/document-analysis.cjs', bundle);
  execFileSync(process.execPath, ['-e', String.raw`
    const assert = require('node:assert/strict');
    const { analyzeDocument } = require(process.argv[1]);
    analyzeDocument({ format: 'asciidoc', source: '= Title\n\nimage::chart.png[Chart]' })
      .then((analysis) => assert.equal(analysis.images[0].target, 'chart.png'))
      .catch((error) => { console.error(error); process.exitCode = 1; });
    for (const [format, source] of [['org', '[[file:chart.png]]'], ['markdown', '![Chart](chart.png)']]) {
      assert.equal(analyzeDocument({ source, format }).images[0].target.replace(/^file:/, ''), 'chart.png');
    }
    for (const [format, source, target] of [
      ['org', '[[https://example.invalid/chart.svg?size=2#view]]', 'https://example.invalid/chart.svg?size=2#view'],
      ['markdown', '![Chart][image]\n\n[image]: http://localhost:8080/image', 'http://localhost:8080/image'],
    ]) {
      assert.equal(analyzeDocument({ source, format }).images[0].target, target);
    }
    for (const [format, source] of [['org', '#+draft: true'], ['markdown', '---\ndraft: true\n---'], ['markdown', '+++\ndraft = true\n+++']]) {
      assert.equal(analyzeDocument({ source, format }).metadata.draft, true);
    }
  `, bundle], { stdio: 'inherit' });
} finally { await rm(directory, { recursive: true, force: true }); }
