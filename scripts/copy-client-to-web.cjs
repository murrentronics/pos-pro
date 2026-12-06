/**
 * copy-client-to-web.cjs
 *
 * Reuses the already-built dist/client output as dist/web, avoiding a full
 * third Vite compile during cap:sync.
 *
 * The capacitor build (dist/client) and the web build (dist/web) are
 * identical except:
 *   - dist/client has index.capacitor.html  → becomes dist/web/index.html
 *   - dist/client may have index.html pointing at capacitor entry after
 *     cap-sync.cjs restored it — we always use index.capacitor.html as source
 */

const fs   = require('fs');
const path = require('path');

const ROOT       = path.join(__dirname, '..');
const CLIENT_DIR = path.join(ROOT, 'dist', 'client');
const WEB_DIR    = path.join(ROOT, 'dist', 'web');

if (!fs.existsSync(CLIENT_DIR)) {
  console.error('✗  dist/client not found — run build:android first');
  process.exit(1);
}

// Wipe and recreate dist/web
if (fs.existsSync(WEB_DIR)) {
  fs.rmSync(WEB_DIR, { recursive: true, force: true });
}
fs.mkdirSync(WEB_DIR, { recursive: true });

// Recursive copy helper
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath  = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

copyDir(CLIENT_DIR, WEB_DIR);
console.log(`✓  Copied dist/client → dist/web`);

// Use index.capacitor.html as the web entry point, rename to index.html
const capHtml   = path.join(WEB_DIR, 'index.capacitor.html');
const indexHtml = path.join(WEB_DIR, 'index.html');

if (fs.existsSync(capHtml)) {
  fs.copyFileSync(capHtml, indexHtml);
  console.log('✓  index.capacitor.html → index.html');
} else if (!fs.existsSync(indexHtml)) {
  console.error('✗  Neither index.capacitor.html nor index.html found in dist/web');
  process.exit(1);
}

console.log('✓  dist/web ready for Cloudflare deploy');
