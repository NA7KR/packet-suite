// Copies the renderer's static files (HTML, CSS, icons) into dist/renderer.
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'src', 'renderer');
// The renderer (ES modules) builds to dist/web, apart from the main process's CommonJS in dist/.
const dst = path.join(__dirname, '..', 'dist', 'web', 'renderer');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) {
  if (/\.(html|css|svg|png|ico)$/i.test(f) || /\.worklet\.js$/i.test(f)) {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
}
