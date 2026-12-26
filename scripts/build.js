/* Turns client/ into dist/: one small starting script, a separate file for each
   screen, names based on content so phones can cache them forever, and each
   file compressed ahead of time. Takes a fraction of a second. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ASSETS = path.join(DIST, 'assets');

function build() {
  fs.rmSync(DIST, { recursive: true, force: true });
  const { metafile } = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'client/main.js'), path.join(ROOT, 'client/styles.css')],
    absWorkingDir: ROOT, outdir: ASSETS,
    bundle: true, splitting: true, format: 'esm', minify: true, metafile: true,
    entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]',
    external: ['/vendor/*'],
    target: ['es2021', 'safari15', 'chrome100'],
    legalComments: 'none',
  });

  const outputs = Object.entries(metafile.outputs);
  const entry = (src) => outputs.find(([, o]) => o.entryPoint === src);
  const url = (file) => `/${path.relative('dist', file)}`;
  const [mainFile, main] = entry('client/main.js');
  const [cssFile] = entry('client/styles.css');
  // What the first screen needs, so the browser fetches it all in parallel.
  const first = main.imports.filter((i) => i.kind === 'import-statement' && i.path.startsWith('dist/')).map((i) => url(i.path));

  const html = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8')
    .replace('<!--styles-->', `<link rel="stylesheet" href="${url(cssFile)}">`)
    .replace('<!--scripts-->', [
      ...first.map((f) => `<link rel="modulepreload" href="${f}">`),
      `<script type="module" src="${url(mainFile)}"></script>`,
    ].join('\n  '));
  fs.writeFileSync(path.join(DIST, 'index.html'), html);

  // Every screen is saved for offline use after the app has opened.
  const files = outputs.map(([file]) => url(file)).sort();
  const version = crypto.createHash('sha256').update(html + files.join()).digest('hex').slice(0, 12);
  fs.writeFileSync(path.join(DIST, 'sw.js'), fs.readFileSync(path.join(ROOT, 'client/sw.js'), 'utf8')
    .replace("'__VERSION__'", JSON.stringify(version)).replace("['__ASSETS__']", JSON.stringify(files)));

  for (const name of fs.readdirSync(ASSETS)) {
    const file = path.join(ASSETS, name);
    const data = fs.readFileSync(file);
    fs.writeFileSync(`${file}.gz`, zlib.gzipSync(data, { level: 9 }));
    fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(data));
  }
  return { first: [url(mainFile), url(cssFile), ...first], files };
}

module.exports = { build };
if (require.main === module) {
  const { first, files } = build();
  const size = (list) => (list.reduce((n, f) => n + fs.statSync(path.join(DIST, `${f}.br`)).size, 0) / 1024).toFixed(1);
  console.log(`Built ${files.length} files — first load ${size(first)} KB, everything ${size(files)} KB (compressed)`);
}
