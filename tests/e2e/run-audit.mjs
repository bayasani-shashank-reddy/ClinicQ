import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const apiDir = path.join(rootDir, 'apps/api');
const webDir = path.join(rootDir, 'apps/web');
const otpLogPath = path.join(rootDir, 'tests/e2e/.e2e-api.log');
const screenshotDir =
  process.env.E2E_SCREENSHOT_DIR || path.join(rootDir, 'tests/e2e/.screenshots');
const lighthouseOutPath = path.join(rootDir, 'tests/e2e/.lighthouse-mobile.json');

fs.mkdirSync(screenshotDir, { recursive: true });
if (fs.existsSync(otpLogPath)) fs.unlinkSync(otpLogPath);

async function runAsync(cmd, args, options) {
  return await new Promise((resolve, reject) => {
    const child = spawn(cmd, args, options);
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function waitForUrl(url, label) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

async function main() {
  const dbUrl =
    process.env.DATABASE_URL ||
    'postgresql://clinicq:clinicq_dev_password@localhost:5432/clinicq?schema=public';

  // Ensure clean seed data and clear stale Redis rate-limit counters from previous runs
  spawnSync(
    'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
    ['exec', 'clinicq-redis', 'redis-cli', 'FLUSHDB'],
    { stdio: 'ignore' },
  );
  const seedRes = spawnSync('pnpm', ['--filter', '@clinicq/api', 'exec', 'tsx', 'prisma/seed.ts'], {
    cwd: rootDir,
    shell: true,
    env: { ...process.env, DATABASE_URL: dbUrl, SEED_RESET: '1' },
    stdio: 'inherit',
  });
  if (seedRes.status !== 0) process.exit(seedRes.status ?? 1);

  // Start API server writing directly to otpLogPath via file descriptor (never blocked by child runs)
  const otpLogFd = fs.openSync(otpLogPath, 'a');
  const apiProc = spawn('node', ['--import', 'tsx', 'src/server.ts'], {
    cwd: apiDir,
    env: {
      ...process.env,
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:4173,http://127.0.0.1:4173,http://localhost:5173',
      DATABASE_URL: dbUrl,
      MESSAGING_PROVIDER: 'mock',
      CLINICQ_E2E_MOCK_OTP: '1',
    },
    stdio: ['ignore', otpLogFd, otpLogFd],
  });

  // Start BullMQ notification worker piping logs alongside API logs to capture mock OTP/notifications
  const workerProc = spawn('node', ['--import', 'tsx', 'src/worker.ts'], {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      MESSAGING_PROVIDER: 'mock',
      CLINICQ_E2E_MOCK_OTP: '1',
    },
    stdio: ['ignore', otpLogFd, otpLogFd],
  });

  // Start Vite preview server on 4173 (serving built production PWA bundle)
  const webProc = spawn(
    'node',
    [
      path.join(webDir, 'node_modules/vite/bin/vite.js'),
      'preview',
      '--host',
      'localhost',
      '--port',
      '4173',
      '--strictPort',
    ],
    {
      cwd: webDir,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  webProc.stderr.on('data', (chunk) => process.stderr.write(`[web] ${chunk}`));

  try {
    await waitForUrl('http://localhost:4000/health', 'API');
    await waitForUrl('http://localhost:4173/book', 'Web Preview');

    // If running late in the evening (>= 19:30 IST), add a temporary extended shift exception for today
    // so Dr. Rajeshwar Rao still has open slots on today's queue board for the two-window E2E check.
    const istNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    if (istNow.getHours() >= 19) {
      const loginRes = await fetch('http://localhost:4000/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@deccancare.in', password: 'ClinicQ@123' }),
      });
      const loginJson = await loginRes.json();
      const clinicsRes = await fetch('http://localhost:4000/clinics');
      const clinicsJson = await clinicsRes.json();
      const clinic = clinicsJson.clinics?.[0];
      if (loginJson?.accessToken && clinic?.id) {
        const docsRes = await fetch(`http://localhost:4000/clinics/${clinic.id}/doctors`);
        const docsJson = await docsRes.json();
        const raj = docsJson.doctors?.find((d) => d.name.includes('Rajeshwar'));
        if (raj) {
          const yyyy = istNow.getFullYear();
          const mm = String(istNow.getMonth() + 1).padStart(2, '0');
          const dd = String(istNow.getDate()).padStart(2, '0');
          const futureMin = Math.min(
            23 * 60 + 38,
            istNow.getHours() * 60 + istNow.getMinutes() + 3,
          );
          const startHh = String(Math.floor(futureMin / 60)).padStart(2, '0');
          const startMm = String(futureMin % 60).padStart(2, '0');
          const exRes = await fetch(`http://localhost:4000/doctors/${raj.id}/exceptions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${loginJson.accessToken}`,
            },
            body: JSON.stringify({
              date: `${yyyy}-${mm}-${dd}`,
              kind: 'custom_hours',
              startTime: `${startHh}:${startMm}`,
              endTime: '23:59',
              note: 'Extended evening E2E hours',
            }),
          });
          if (!exRes.ok) {
            throw new Error(`Extended E2E exception failed: ${await exRes.text()}`);
          }
        }
      }
    }

    // Run two-window Playwright E2E + screenshot capture
    const pwStatus = await runAsync(
      'node',
      [
        path.join(rootDir, 'node_modules/@playwright/test/cli.js'),
        'test',
        '--config',
        path.join(rootDir, 'tests/e2e/playwright.config.ts'),
      ],
      {
        cwd: rootDir,
        env: {
          ...process.env,
          E2E_WEB_URL: 'http://localhost:4173',
          E2E_API_URL: 'http://localhost:4000',
          E2E_OTP_LOG: otpLogPath,
          E2E_SCREENSHOT_DIR: screenshotDir,
        },
        stdio: 'inherit',
      },
    );
    if (pwStatus !== 0) {
      throw new Error(`Playwright E2E failed with status ${pwStatus}`);
    }

    // Run Lighthouse mobile audit on /book (public clinic list)
    const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const lhStatus = await runAsync(
      'node',
      [
        path.join(rootDir, 'node_modules/lighthouse/cli/index.js'),
        'http://localhost:4173/book',
        '--output=json',
        `--output-path=${lighthouseOutPath}`,
        '--only-categories=performance,accessibility,best-practices,seo',
        '--form-factor=mobile',
        '--chrome-flags=--headless --no-sandbox --disable-gpu',
      ],
      {
        cwd: rootDir,
        env: { ...process.env, CHROME_PATH: chromePath },
        stdio: 'inherit',
      },
    );

    if (lhStatus === 0 && fs.existsSync(lighthouseOutPath)) {
      const report = JSON.parse(fs.readFileSync(lighthouseOutPath, 'utf8'));
      const cats = report.categories || {};
      console.info('=== LIGHTHOUSE MOBILE SCORES (/book) ===');
      for (const key of ['performance', 'accessibility', 'best-practices', 'seo']) {
        const score = Math.round((cats[key]?.score ?? 0) * 100);
        console.info(`${key}: ${score}`);
      }
    } else {
      console.warn('Lighthouse exited with status', lhStatus);
    }
  } finally {
    for (const proc of [apiProc, workerProc, webProc]) {
      if (proc.pid) {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
    fs.closeSync(otpLogFd);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
