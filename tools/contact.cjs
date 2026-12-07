#!/usr/bin/env node
'use strict';
/* A contact sheet of pictures already on disk, to look at many at once.
   node tools/contact.cjs --out out/checks/stills.png [--columns 7] [--width 180] [--match 1080x1350] folder-or-files...
   Each picture is shown at --width CSS pixels, at 2x, with its file name under it. */
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const { launch } = require('./chrome.cjs');
const argv = process.argv.slice(2), opt = { columns: 7, width: 180, out: 'out/checks/contact.png', match: '' }, files = [];
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i]; else files.push(argv[i]); }
const list = [];
for (const f of files) {
  if (fs.statSync(f).isDirectory()) fs.readdirSync(f).sort().forEach(n => { if (/\.png$/i.test(n)) list.push(path.join(f, n)); });
  else list.push(f);
}
const shown = list.filter(f => !opt.match || path.basename(f).includes(opt.match));
if (!shown.length) { console.error('No pictures to show.'); process.exit(1); }
const cols = +opt.columns, w = +opt.width, rows = Math.ceil(shown.length / cols);
const html = '<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;background:#1A1E23;color:#C9CED4;font:10px/1.3 -apple-system,sans-serif}' +
  '.g{display:grid;grid-template-columns:repeat(' + cols + ',' + w + 'px);gap:10px;padding:10px}img{width:' + w + 'px;display:block}p{margin:4px 0 0;word-break:break-all}</style><div class="g">' +
  shown.map(f => '<div><img src="' + pathToFileURL(path.resolve(f)).href + '"><p>' + path.basename(f).replace(/^tba-sky_/, '').replace(/\.png$/, '') + '</p></div>').join('') + '</div>';
(async () => {
  const tmp = path.join(require('os').tmpdir(), 'tba-sky-contact-' + process.pid + '.html');
  fs.writeFileSync(tmp, html);
  const chrome = await launch();
  try {
    const p = await chrome.page(pathToFileURL(tmp).href, { width: cols * (w + 10) + 10, height: 100, scale: 2 });
    const h = await p.evaluate('new Promise(r => { const done = () => r(document.documentElement.scrollHeight); Promise.all([...document.images].map(i => i.decode().catch(() => 0))).then(done); })');
    await p.send('Emulation.setDeviceMetricsOverride', { width: cols * (w + 10) + 10, height: h, deviceScaleFactor: 2, mobile: false });
    fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
    await p.screenshot(path.resolve(opt.out));
    console.log('  ' + opt.out + '  ' + shown.length + ' pictures, ' + rows + ' rows');
  } finally { await chrome.close(); fs.unlinkSync(tmp); }
})().catch(e => { console.error(e.message); process.exit(1); });
