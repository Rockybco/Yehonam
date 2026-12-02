const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'admin', 'dist', 'index.html');
const destination = path.join(root, 'admin', 'index.html');

if (!fs.existsSync(source)) {
  console.error(`[copy-admin-entry] Missing build output: ${source}`);
  process.exit(1);
}

const html = fs.readFileSync(source, 'utf8');
if (html.includes('/src/main.tsx')) {
  console.error('[copy-admin-entry] Refusing to copy source/dev admin index.');
  process.exit(1);
}
if (!html.includes('/admin/dist/assets/')) {
  console.error('[copy-admin-entry] Built admin index does not reference /admin/dist/assets/.');
  process.exit(1);
}

fs.copyFileSync(source, destination);
console.log(`[copy-admin-entry] Copied ${path.relative(root, source)} -> ${path.relative(root, destination)}`);
