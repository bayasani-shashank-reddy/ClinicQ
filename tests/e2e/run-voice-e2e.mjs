import { spawn } from 'node:child_process';

const API_PORT = '4017';
const WEB_PORT = '5177';
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

async function waitForUrl(url, timeoutMs = 40_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const api = spawn(process.execPath, ['apps/api/dist/server.js'], {
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: API_PORT,
    CORS_ORIGIN: `${WEB_URL},http://localhost:${WEB_PORT}`,
    MESSAGING_PROVIDER: 'mock',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const web = spawn(
  process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
  ['--filter', '@clinicq/web', 'exec', 'vite', '--port', WEB_PORT, '--strictPort', '--host', '127.0.0.1'],
  {
    env: { ...process.env, VITE_API_URL: API_URL },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  },
);

let exitCode = 1;
try {
  await Promise.all([
    waitForUrl(`${API_URL}/ready`, 30_000),
    waitForUrl(`${WEB_URL}/book`, 30_000),
  ]);

  const pw = spawn(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts', 'tests/e2e/voice-assistant.spec.ts'],
    {
      env: { ...process.env, E2E_API_URL: API_URL, E2E_WEB_URL: WEB_URL },
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );
  exitCode = await new Promise((resolve) => pw.on('exit', (code) => resolve(code ?? 1)));
} finally {
  api.kill('SIGTERM');
  web.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 800));
}

process.exit(exitCode);
