'use strict';
/* Headless Chrome with its graphics card on, driven over the DevTools protocol.
   No dependencies: Node 22 or later has WebSocket built in. Chrome runs with a throwaway profile, so the
   browser you use every day is not touched. Set CHROME to use another Chromium-based browser. */
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function launch(opts) {
  opts = opts || {};
  if (!fs.existsSync(CHROME)) throw new Error('Chrome was not found at ' + CHROME + '. Set the CHROME variable to the browser to use.');
  if (typeof WebSocket !== 'function') throw new Error('This needs Node 22 or later (it uses the built-in WebSocket).');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tba-sky-chrome-'));
  const args = ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--window-size=' + (opts.width || 1280) + ',' + (opts.height || 800)];
  if (opts.noGpu) args.push('--disable-gpu');
  args.push('about:blank');
  const child = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start in 30 seconds.')), 30000);
    child.stderr.on('data', d => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) { clearTimeout(timer); resolve(m[1]); } });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('Chrome stopped before it was ready (code ' + code + ').')); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('Could not connect to Chrome.')), { once: true });
  });
  let id = 0;
  const waiting = new Map(), listeners = new Set();
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id); waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message)); else w.resolve(msg.result);
    } else if (msg.method) listeners.forEach(fn => fn(msg));
  });
  function send(method, params, sessionId) {
    return new Promise((resolve, reject) => { const n = ++id; waiting.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params: params || {}, sessionId })); });
  }

  /* size: { width, height, scale, mobile } in CSS pixels */
  async function page(url, size) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const log = [], s = (m, p) => send(m, p, sessionId);
    listeners.add(msg => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails; log.push('exception: ' + ((d.exception && d.exception.description) || d.text)); }
      if (msg.method === 'Runtime.consoleAPICalled' && /error|warning/.test(msg.params.type)) log.push(msg.params.type + ': ' + msg.params.args.map(a => a.value || a.description).join(' '));
      if (msg.method === 'Log.entryAdded' && /error|warning/.test(msg.params.entry.level)) log.push(msg.params.entry.level + ': ' + msg.params.entry.text + (msg.params.entry.url ? ' (' + msg.params.entry.url + ')' : ''));
    });
    await s('Runtime.enable'); await s('Log.enable'); await s('Page.enable');
    if (size) await s('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale || 1, mobile: !!size.mobile });
    const loaded = new Promise(resolve => { const fn = msg => { if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') { listeners.delete(fn); resolve(); } }; listeners.add(fn); });
    await s('Page.navigate', { url });
    await loaded;
    return {
      log, send: s,
      async evaluate(expression) {
        const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
        return r.result.value;
      },
      async screenshot(file) { const r = await s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); },
      close: () => send('Target.closeTarget', { targetId })
    };
  }
  async function close() {
    try { ws.close(); } catch (e) { /* already closed */ }
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 400));
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome may still be letting go of it */ }
  }
  return { page, close, send };
}

module.exports = { launch, CHROME };
