import { readFile, writeFile, mkdir, readdir, unlink, copyFile } from 'node:fs/promises';
import { watch as fsWatch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build as esbuild } from 'esbuild';

const root = fileURLToPath(new URL('./', import.meta.url));
const templatePath = path.join(root, 'index.template.html');
const outDir = path.join(root, 'dist');
const outFile = path.join(root, 'dist', 'index.html');
const bundleFile = path.join(root, 'dist', 'app.js');
const entry = path.join(root, 'src', 'main.ts');
const wasmSource = path.join(root, 'node_modules', 'opencascade.js', 'dist', 'opencascade.wasm.wasm');

const watchMode = process.argv.includes('--watch');
const singleFile = !process.argv.includes('--external');

async function build() {
  await mkdir(outDir, { recursive: true });
  for (const name of await readdir(outDir)) {
    if (/^opencascade\.wasm-.*\.wasm$/.test(name) || name === 'opencascade.wasm') {
      await unlink(path.join(outDir, name)).catch(() => {});
    }
  }
  try {
    // esbuild のJS APIを使い、Windows/Linux/macOSのどの実行環境でもビルドできるようにする
    await esbuild({
      entryPoints: [entry],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      minify: true,
      target: 'chrome110',
      external: ['fs', 'path'],
      outfile: bundleFile,
      logLevel: 'warning',
    });
  } catch (err) {
    console.error('[build] esbuild failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
  const js = await readFile(bundleFile, 'utf8');
  const safeJs = js.replace(/<\/script>/gi, '<\\/script>');
  const template = await readFile(templatePath, 'utf8');
  const licenseText = (await readFile(path.join(root, 'LICENSE'), 'utf8')).trim();
  const licenseComment =
    `<!--\nHTML 3D CAD — MIT License\n\n${licenseText}\n\n` +
    'Third-party components: three.js (MIT), dxf-parser (MIT), opencascade.js / Open CASCADE Technology (LGPL-2.1 with Open CASCADE exception).\n' +
    'See THIRD_PARTY_NOTICES.md and THIRD_PARTY_NOTICES-opencascade.js.txt in the project repository:\n' +
    'https://github.com/onz321/html3dcad\n-->';
  let html;
  if (singleFile) {
    const wasmBase64 = (await readFile(wasmSource)).toString('base64');
    const payload = `window.__OCCT_WASM_BASE64__=${JSON.stringify(wasmBase64)};\n${safeJs}`;
    html = template.replace('/*__INLINE_JS__*/', () => payload);
    await unlink(path.join(outDir, 'opencascade.wasm')).catch(() => {});
  } else {
    html = template.replace('/*__INLINE_JS__*/', () => safeJs);
    await copyFile(wasmSource, path.join(outDir, 'opencascade.wasm'));
  }
  html = html.replace('<!DOCTYPE html>', () => `<!DOCTYPE html>\n${licenseComment}`);
  await writeFile(outFile, html, 'utf8');
  if (singleFile) await unlink(bundleFile).catch(() => {});
  const sizeMb = (Buffer.byteLength(html, 'utf8') / (1024 * 1024)).toFixed(1);
  console.log(`built dist/index.html (${singleFile ? 'single HTML with inlined OCCT WASM' : 'external OCCT WASM'}, ${sizeMb} MB)`);
  return true;
}

if (watchMode) {
  await build();
  let timer = null;
  fsWatch(path.join(root, 'src'), { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => build(), 200);
  });
  console.log('[watch] watching src/');
} else {
  const ok = await build();
  if (!ok) process.exit(1);
}
