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

// WebView 83 retains detached frame documents containing even a single <a>.
// These Android actions already use JS handlers. Keep the shared web files intact.
async function replaceInPackage(file, pattern, replacement, expected) {
  const source = await readFile(file, 'utf8');
  if (Array.from(source.matchAll(pattern)).length !== expected) {
    throw new Error('Review Android reader navigation markup in ' + file);
  }
  await writeFile(file, source.replace(pattern, replacement));
}

for (const name of ['index.html', 'index.en.html']) {
  await replaceInPackage('dist/inpx-reader/' + name,
    /<a (class="[^"]+" id="finish-(?:next|to-book)-link") href="#">([^<]+)<\/a>/g,
    (_, attrs, label) => {
      // Android closes to the previous screen, which may be Home or Downloads.
      const close = name === 'index.en.html' ? 'Close book' : 'Закрыть книгу';
      const text = attrs.includes('finish-to-book-link') ? close : label;
      return `<button type="button" ${attrs}>${text}</button>`;
    }, 2);
}
const tree = 'dist/foliate/ui/tree.js';
await replaceInPackage(tree, /href \? 'a' : 'span'/g, "href ? 'button' : 'span'", 1);
await replaceInPackage(tree, /a\.href = href/g, "a.type = 'button'", 1);
await replaceInPackage('dist/inpx-reader/reader.css', /\.toc-tree a\b/g, '.toc-tree button', 2);
await writeFile('dist/inpx-reader/reader.css',
  '\n.toc-tree button{width:100%;text-align:start;background:none;border:0;font-family:inherit;cursor:pointer}\n',
  { flag: 'a' });
