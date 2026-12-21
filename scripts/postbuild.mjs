// Copy index.html to 404.html so GitHub Pages serves deep links for the SPA.
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const dist = resolve(process.cwd(), 'dist');
const index = resolve(dist, 'index.html');
if (!existsSync(index)) {
  console.error('dist/index.html not found. Run vite build first.');
  process.exit(1);
}
copyFileSync(index, resolve(dist, '404.html'));
console.log('postbuild: copied index.html to 404.html');
