// MangaLens build: Chrome/Edge (MV3), Firefox (MV3 event page) and a userscript, from one source tree.
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const root = dirname(new URL(import.meta.url).pathname);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const dev = process.argv.includes('--dev');
const watch = process.argv.includes('--watch');
const dist = join(root, 'dist');

const common = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome110', 'firefox115', 'safari16'],
  jsx: 'automatic',
  jsxImportSource: 'react',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'warning',
  define: {
    'process.env.NODE_ENV': dev ? '"development"' : '"production"',
    __VERSION__: JSON.stringify(VERSION),
  },
};

const MANIFEST_BASE = {
  manifest_version: 3,
  name: 'MangaLens — Live Manga Translator',
  short_name: 'MangaLens',
  version: VERSION,
  description:
    'Translate manga, manhwa and webtoons live as you read: scanlation-quality cleaning, redrawn SFX and lettering, powered by your own Gemini API key.',
  icons: { 16: 'icons/icon16.png', 32: 'icons/icon32.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' },
  action: {
    default_popup: 'popup/popup.html',
    default_title: 'MangaLens',
    default_icon: { 16: 'icons/icon16.png', 32: 'icons/icon32.png', 48: 'icons/icon48.png' },
  },
  permissions: ['storage', 'unlimitedStorage', 'contextMenus', 'declarativeNetRequestWithHostAccess', 'downloads', 'scripting'],
  host_permissions: ['<all_urls>'],
  content_scripts: [
    { matches: ['<all_urls>'], js: ['content.js'], run_at: 'document_idle', all_frames: false },
    // tiny loader for readers embedded in iframes; starts the full script only where pages are found
    { matches: ['<all_urls>'], js: ['frame.js'], run_at: 'document_idle', all_frames: true, match_about_blank: true },
  ],
  web_accessible_resources: [{ resources: ['fonts/*', 'worker.js'], matches: ['<all_urls>'] }],
  commands: {
    'toggle-live': { suggested_key: { default: 'Alt+Shift+T' }, description: 'Turn live translation on or off for this site' },
    'toggle-original': { suggested_key: { default: 'Alt+Shift+O' }, description: 'Switch between original and translated pages' },
    'toggle-panel': { suggested_key: { default: 'Alt+Shift+M' }, description: 'Open or close the MangaLens panel' },
    'translate-all': { description: 'Translate all images on this page' },
  },
};

function chromeManifest() {
  return {
    ...MANIFEST_BASE,
    content_scripts: [MANIFEST_BASE.content_scripts[0], { ...MANIFEST_BASE.content_scripts[1], match_origin_as_fallback: true }],
    background: { service_worker: 'background.js' },
    minimum_chrome_version: '116',
    web_accessible_resources: [{ resources: ['fonts/*', 'worker.js'], matches: ['<all_urls>'], use_dynamic_url: true }],
  };
}

function firefoxManifest() {
  return {
    ...MANIFEST_BASE,
    background: { scripts: ['background.js'] },
    browser_specific_settings: {
      gecko: { id: 'mangalens@mangalens.app', strict_min_version: '121.0' },
      gecko_android: { strict_min_version: '121.0' },
    },
  };
}

function userscriptHeader() {
  return `// ==UserScript==
// @name         MangaLens — Live Manga Translator
// @namespace    https://mangalens.app
// @version      ${VERSION}
// @description  Translate manga, manhwa and webtoons live as you read, with your own Gemini API key.
// @author       MangaLens
// @match        *://*/*
// @exclude      *://*.google.com/*
// @exclude      *://mail.*/*
// @noframes
// @run-at       document-idle
// @inject-into  content
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM.registerMenuCommand
// @grant        GM_registerMenuCommand
// @connect      *
// ==/UserScript==
`;
}

function copyStatic(outDir) {
  mkdirSync(outDir, { recursive: true });
  cpSync(join(root, 'static', 'icons'), join(outDir, 'icons'), { recursive: true });
  cpSync(join(root, 'static', 'fonts'), join(outDir, 'fonts'), { recursive: true });
  cpSync(join(root, 'static', 'popup'), join(outDir, 'popup'), { recursive: true });
  for (const f of ['LICENSE.txt', 'THIRD_PARTY_NOTICES.txt']) if (existsSync(join(root, f))) cpSync(join(root, f), join(outDir, f));
}

// ---------------------------------------------------------------- minimal zip (deflate)
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out.sort();
}
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}
function zipDir(dir, outFile) {
  const files = walk(dir);
  const { time, date } = dosDateTime();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(relative(dir, f).split('\\').join('/'));
    const data = readFileSync(f);
    const comp = deflateRawSync(data, { level: 9 });
    const useDeflate = comp.length < data.length;
    const body = useDeflate ? comp : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + body.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(outFile, Buffer.concat([...chunks, cenBuf, end]));
}

// ---------------------------------------------------------------- build
async function build() {
  const t0 = Date.now();
  rmSync(dist, { recursive: true, force: true });
  const chromeDir = join(dist, 'chrome');
  const ffDir = join(dist, 'firefox');
  const usDir = join(dist, 'userscript');

  // worker first: the userscript embeds it
  const worker = await esbuild.build({ ...common, entryPoints: [join(root, 'src/engine/worker.ts')], write: false });
  const workerCode = worker.outputFiles[0].text;

  const extDefine = { ...common.define, __PLATFORM__: '"extension"', __WORKER_SOURCE__: '""' };
  const out = (dir) =>
    Promise.all([
      esbuild.build({ ...common, define: extDefine, entryPoints: [join(root, 'src/background/index.ts')], outfile: join(dir, 'background.js') }),
      esbuild.build({ ...common, define: extDefine, entryPoints: [join(root, 'src/content/index.ts')], outfile: join(dir, 'content.js') }),
      esbuild.build({ ...common, define: extDefine, entryPoints: [join(root, 'src/content/frame.ts')], outfile: join(dir, 'frame.js') }),
      esbuild.build({ ...common, define: extDefine, entryPoints: [join(root, 'src/popup/popup.ts')], outfile: join(dir, 'popup', 'popup.js') }),
    ]);
  for (const dir of [chromeDir, ffDir]) {
    copyStatic(dir);
    await out(dir);
    writeFileSync(join(dir, 'worker.js'), workerCode);
  }
  writeFileSync(join(chromeDir, 'manifest.json'), JSON.stringify(chromeManifest(), null, 2));
  writeFileSync(join(ffDir, 'manifest.json'), JSON.stringify(firefoxManifest(), null, 2));

  mkdirSync(usDir, { recursive: true });
  const us = await esbuild.build({
    ...common,
    define: { ...common.define, __PLATFORM__: '"userscript"', __WORKER_SOURCE__: JSON.stringify(workerCode) },
    entryPoints: [join(root, 'src/userscript/index.ts')],
    write: false,
  });
  writeFileSync(join(usDir, 'mangalens.user.js'), userscriptHeader() + '\n' + us.outputFiles[0].text);

  if (!watch) {
    zipDir(chromeDir, join(dist, `mangalens-chrome-${VERSION}.zip`));
    zipDir(ffDir, join(dist, `mangalens-firefox-${VERSION}.zip`));
  }
  const size = (p) => (statSync(p).size / 1024).toFixed(0) + ' KB';
  console.log(
    `built in ${Date.now() - t0}ms — content ${size(join(chromeDir, 'content.js'))}, background ${size(join(chromeDir, 'background.js'))}, worker ${size(join(chromeDir, 'worker.js'))}, userscript ${size(join(usDir, 'mangalens.user.js'))}`,
  );
}

await build();
if (watch) {
  const { watch: fsWatch } = await import('node:fs');
  let timer = null;
  fsWatch(join(root, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => build().catch((e) => console.error(e.message)), 200);
  });
  console.log('watching src/ …');
}
