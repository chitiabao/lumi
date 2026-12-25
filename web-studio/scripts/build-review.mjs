import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import tailwind from '@tailwindcss/vite';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '../..');
const studio = join(root, 'web-studio');
const out = join(root, 'release/web');
const temp = await mkdtemp(join(tmpdir(), 'lumi-review-'));
try {
  const data = join(temp, 'review.json');
  execFileSync('uv', ['run', '--frozen', '--no-dev', '--python', '3.11', 'python', '-B', 'web-studio/scripts/export_review.py', data], {
    cwd: root, env: { ...process.env, UV_PROJECT_ENVIRONMENT: join(temp, 'env') }, stdio: 'inherit',
  });
  const offline = join(studio, 'review/offline.tsx').replaceAll('\\', '/');
  const result = await build({
    root: studio, configFile: false, publicDir: false, plugins: [tailwind(), {
      name: 'offline-studio', enforce: 'pre',
      resolveId(id, importer) {
        if (['next/link', 'next/navigation', '@/lib/api/live', '@/features/templates/wizard'].includes(id) ||
            (id === './live' && importer?.replaceAll('\\', '/').includes('/lib/api/'))) return offline;
      },
    }],
    resolve: { tsconfigPaths: true }, define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    build: { write: false, cssCodeSplit: false, minify: true,
      rolldownOptions: { onwarn(warning, warn) {
        if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' || !warning.message.includes('use client')) warn(warning);
      } },
      lib: { entry: join(studio, 'review/main.tsx'), formats: ['iife'], name: 'Lumi' } },
  });
  const files = [result].flat().flatMap(r => r.output);
  const js = files.find(f => f.type === 'chunk');
  const css = files.find(f => f.fileName.endsWith('.css'));
  if (files.length !== 2 || !js || !css || js.imports.length || js.dynamicImports.length || /url\((?!['"]?data:)/i.test(css.source)) throw Error('静态构建存在外部资源或缺失入口');
  const inline = s => s.replace(/<\/(script|style)/gi, '<\\/$1');
  const help = join(studio, 'public/help');
  const images = Object.fromEntries(await Promise.all((await readdir(help)).filter(name => name.endsWith('.png')).map(async name =>
    [`/help/${name}`, `data:image/png;base64,${await readFile(join(help, name), 'base64')}`])));
  const packages = new Set(['tailwindcss']);
  for (const file of Object.keys(js.modules)) {
    const pkg = file.replaceAll('\\', '/').split('/node_modules/').at(-1);
    if (pkg && pkg !== file.replaceAll('\\', '/')) packages.add(pkg.split('/').slice(0, pkg.startsWith('@') ? 2 : 1).join('/'));
  }
  const licenses = await Promise.all([...packages].sort().map(async pkg => {
    const dir = join(studio, 'node_modules', pkg);
    const license = (await readdir(dir)).find(f => /^licen[cs]e(\.\w+)?$/i.test(f));
    return `${pkg}\n${license ? await readFile(join(dir, license), 'utf8') : JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).license}`;
  }));
  const html = `<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'"><link rel="icon" href="data:,"><title>lumi · 光子集成芯片设计与仿真</title><style>${inline(css.source)}</style></head><body><div id="root"></div><script id="help-images" type="application/json">${JSON.stringify(images)}</script><script id="measurements" type="application/json">${(await readFile(data,'utf8')).replaceAll('<','\\u003c')}</script><script>${inline(js.code)}</script><!--${licenses.join('\n').replaceAll('--','—')}--></body></html>`;
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).some(name => name !== 'index.html') || Buffer.byteLength(html) > 50 * 1024 ** 2) throw Error('静态目录非空或入口超过 50 MiB');
  await writeFile(join(out, 'index.html'), html);
  console.log(out, Buffer.byteLength(html), 'bytes');
} finally {
  await rm(temp, { recursive: true, force: true });
}
