// One-click launcher: start the local server if needed, wait for it, then open the page.
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const url = 'http://localhost:3000';
async function ready() {
  try { const response = await fetch(`${url}/_local/discover`, { signal: AbortSignal.timeout(600) }); return response.ok; }
  catch { return false; }
}
if (!(await ready())) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./server.js', import.meta.url))], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  let up = false;
  for (let i = 0; i < 40; i++) {
    await delay(250);
    if (await ready()) { up = true; break; }
  }
  if (!up) {
    console.error('AI Hold’em could not start its local server at http://localhost:3000. Check that Node.js 20 or newer is installed and that port 3000 is free.');
    process.exitCode = 1;
  }
}
if (!process.exitCode) {
  console.log('Opening AI Hold’em at http://localhost:3000');
  const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const browser = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true });
  browser.on('error', () => console.log(`Open this address in your browser: ${url}`));
  browser.unref();
}
