// Vite copies public/ verbatim. Lower private methods and logical assignment
// only in the packaged reader, preserving the shared sources and module URLs.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { transform } from 'esbuild';

for (const dir of ['dist/foliate', 'dist/inpx-reader', 'dist/inpx-reader/reader-shared']) {
  for (const name of await readdir(dir)) {
    // The optional PDF.js engine depends on a modern WebView (top-level await).
    if (!name.endsWith('.js') || name === 'pdf.js') continue;
    const file = dir + '/' + name;
    const { code } = await transform(await readFile(file, 'utf8'), {
      target: 'chrome83', sourcefile: file, legalComments: 'inline',
    });
    await writeFile(file, code);
  }
}
