import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../node_modules/@playwright/test/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const apiDir = path.join(rootDir, 'apps/api');
const webDir = path.join(rootDir, 'apps/web');
const otpLogPath = path.join(rootDir, 'tests/e2e/.e2e-laptop-capture.log');
const outDir = path.join(rootDir, 'docs/academic/screenshots');
const WEB_URL = 'http://localhost:4173';
const API_URL = 'http://localhost:4000';

fs.mkdirSync(outDir, { recursive: true });
if (fs.existsSync(otpLogPath)) fs.unlinkSync(otpLogPath);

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

async function waitForOtpInLog(phone) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(otpLogPath)) {
      const content = fs.readFileSync(otpLogPath, 'utf8');
      const lines = content.split('\n').reverse();
      for (const line of lines) {
        if (line.includes(phone) && line.includes('template=otp')) {
          const match = line.match(/"otp":"(\d{6})"/);
          if (match?.[1]) return match[1];
        }
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for OTP in ${otpLogPath}`);
}

async function shot(page, figName, { fullPage = false } = {}) {
  // Dismiss only toast notifications; never click dialog close buttons
  await page.evaluate(() => {
    document.querySelectorAll('[role="status"] button').forEach((btn) => {
      if (btn instanceof HTMLButtonElement && !btn.closest('[role="dialog"]')) {
        btn.click();
      }
    });
  });

  // Wait briefly for any skeletons/animations to settle
  await page
    .waitForFunction(() => !document.querySelector('.animate-pulse'), { timeout: 4000 })
    .catch(() => undefined);

  if (fullPage) {
    // Unfix bottom bars during full-page stitches so they render at page bottom instead of over content
    await page.evaluate(() => {
      document.querySelectorAll('nav.fixed, div.fixed.bottom-0').forEach((el) => {
        if (el instanceof HTMLElement) {
          el.dataset.origPos = el.style.position;
          el.style.position = 'static';
        }
      });
    });
  }

  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, `${figName}.png`), fullPage });

  if (fullPage) {
    await page.evaluate(() => {
      document.querySelectorAll('[data-orig-pos]').forEach((el) => {
        if (el instanceof HTMLElement) {
          el.style.position = el.dataset.origPos || '';
          delete el.dataset.origPos;
        }
      });
    });
  }
  console.log(`Captured ${figName}.png`);
}

async function main() {
  const dbUrl =
    process.env.DATABASE_URL ||
    'postgresql://clinicq:clinicq_dev_password@localhost:5432/clinicq?schema=public';

  spawnSync('docker', ['exec', 'clinicq-redis', 'redis-cli', 'FLUSHDB'], { stdio: 'ignore' });
  const seedRes = spawnSync('pnpm', ['--filter', '@clinicq/api', 'exec', 'tsx', 'prisma/seed.ts'], {
    cwd: rootDir,
    shell: true,
    env: { ...process.env, DATABASE_URL: dbUrl, SEED_RESET: '1' },
    stdio: 'inherit',
  });
  if (seedRes.status !== 0) process.exit(seedRes.status ?? 1);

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
    { cwd: webDir, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let browser;
  try {
    await waitForUrl(`${API_URL}/health`, 'API');
    await waitForUrl(`${WEB_URL}/book`, 'Web Preview');

    const istNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    if (istNow.getHours() >= 19) {
      const loginRes = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@deccancare.in', password: 'ClinicQ@123' }),
      });
      const loginJson = await loginRes.json();
      const clinicsJson = await (await fetch(`${API_URL}/clinics`)).json();
      const clinic = clinicsJson.clinics?.[0];
      if (loginJson?.accessToken && clinic?.id) {
        const docsJson = await (await fetch(`${API_URL}/clinics/${clinic.id}/doctors`)).json();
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
          await fetch(`${API_URL}/doctors/${raj.id}/exceptions`, {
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
        }
      }
    }

    browser = await chromium.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: true,
    });
    const viewport = { width: 1280, height: 800 };

    // 6.1 Design System
    const designCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const designPage = await designCtx.newPage();
    await designPage.goto(`${WEB_URL}/design`, { waitUntil: 'domcontentloaded' });
    await designPage.getByRole('heading', { name: 'ClinicQ Design System' }).waitFor();
    await shot(designPage, 'Figure_6.1', { fullPage: true });
    await designCtx.close();

    // 6.2 - 6.13 Patient Laptop Flow
    const patientCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const patientPage = await patientCtx.newPage();
    const tsSuffix = String(Date.now()).slice(-7);
    const phoneDigits = `984${tsSuffix}`;
    const fullPhone = `+91${phoneDigits}`;

    await patientPage.goto(`${WEB_URL}/login`, { waitUntil: 'domcontentloaded' });
    await shot(patientPage, 'Figure_6.2');

    await patientPage.getByLabel(/Mobile number/i).fill(phoneDigits);
    await patientPage.getByRole('button', { name: /Send OTP/i }).click();
    await patientPage.getByLabel(/6-digit OTP/i).waitFor();
    const otp = await waitForOtpInLog(fullPhone);
    await patientPage.getByLabel(/6-digit OTP/i).fill(otp);
    await shot(patientPage, 'Figure_6.3');

    await patientPage.getByRole('button', { name: /Verify & Continue/i }).click();
    await patientPage.getByLabel(/Full name/i).waitFor();
    await patientPage.getByLabel(/Full name/i).fill('Anitha Rao');
    await patientPage.getByRole('checkbox').check();
    await shot(patientPage, 'Figure_6.4');

    await patientPage.getByRole('button', { name: /Verify & Continue/i }).click();
    await patientPage.getByText('Deccan Care Clinic').waitFor();
    await shot(patientPage, 'Figure_6.5');
    await patientPage.getByText('Deccan Care Clinic').click();

    await patientPage.getByText('Dr. Rajeshwar Rao').waitFor();
    await shot(patientPage, 'Figure_6.6');
    await patientPage.getByText('Dr. Rajeshwar Rao').click();

    const firstOpenSlot = patientPage
      .locator('button:not([disabled])')
      .filter({ hasText: /Available/i })
      .first();
    await firstOpenSlot.waitFor();
    await shot(patientPage, 'Figure_6.7', { fullPage: true });

    await firstOpenSlot.click();
    await patientPage.getByRole('dialog').waitFor();
    await shot(patientPage, 'Figure_6.8');

    await patientPage.getByRole('button', { name: /Confirm Booking/i }).click();
    await patientPage.getByText('Appointment Confirmed').waitFor();
    const p1Ref = (await patientPage.locator('span.font-mono').first().textContent())?.trim();
    await shot(patientPage, 'Figure_6.9', { fullPage: true });

    await patientPage.getByRole('link', { name: /Watch Live Token/i }).click();
    await patientPage.getByText('Live Queue Tracker').waitFor();
    await shot(patientPage, 'Figure_6.10');

    // Receptionist Window (6.15 - 6.17)
    const recCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const recPage = await recCtx.newPage();
    await recPage.goto(`${WEB_URL}/staff/login`, { waitUntil: 'domcontentloaded' });
    await shot(recPage, 'Figure_6.15');
    await recPage.getByLabel(/Work email/i).fill('reception@deccancare.in');
    await recPage.getByLabel(/Password/i).fill('ClinicQ@123');
    await recPage.getByRole('button', { name: /Sign In/i }).click();
    await recPage.getByText('Clinic Queue Board').waitFor();
    await recPage.getByRole('tab', { name: 'Dr. Rajeshwar Rao' }).click();

    await recPage.getByRole('button', { name: /QR Check-In/i }).click();
    const qrModal = recPage.getByRole('dialog');
    await qrModal.waitFor();
    if (p1Ref) {
      await qrModal.getByPlaceholder('CQ-XXXXXX or v2....').fill(p1Ref);
      await qrModal.getByRole('button', { name: /Lookup appointment/i }).click();
      await qrModal.getByText('Anitha Rao').waitFor();
    }
    await shot(recPage, 'Figure_6.17');
    await qrModal.getByRole('button', { name: /Check In/i }).click();
    await qrModal.waitFor({ state: 'hidden' });
    await shot(recPage, 'Figure_6.16', { fullPage: true });

    // Doctor Window (6.18)
    const docCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const docPage = await docCtx.newPage();
    await docPage.goto(`${WEB_URL}/staff/login`, { waitUntil: 'domcontentloaded' });
    await docPage.getByLabel(/Work email/i).fill('rajeshwar@deccancare.in');
    await docPage.getByLabel(/Password/i).fill('ClinicQ@123');
    await docPage.getByRole('button', { name: /Sign In/i }).click();
    await docPage.getByText('Anitha Rao').first().waitFor();
    await docPage.getByRole('button', { name: /Call Next/i }).click();
    await docPage.getByRole('button', { name: /Complete/i }).waitFor();
    await shot(docPage, 'Figure_6.18', { fullPage: true });

    // Live Token In Consultation (6.11) + Waiting Room Board (6.14)
    await patientPage.getByText('In Consultation').first().waitFor();
    await shot(patientPage, 'Figure_6.11');

    const boardCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const boardPage = await boardCtx.newPage();
    await boardPage.goto(`${WEB_URL}/board/deccan-care-banjara-hills`, {
      waitUntil: 'domcontentloaded',
    });
    await boardPage.getByText('Dr. Rajeshwar Rao').first().waitFor();
    await shot(boardPage, 'Figure_6.14');
    await boardCtx.close();

    // Complete -> My Visits (6.12) -> Notifications (6.13)
    await docPage.getByRole('button', { name: /Complete/i }).click();
    await patientPage.getByRole('link', { name: /My Visits/i }).click();
    await patientPage.getByText('Dr. Rajeshwar Rao').first().waitFor();
    await shot(patientPage, 'Figure_6.12', { fullPage: true });

    await patientPage.goto(`${WEB_URL}/notifications`, { waitUntil: 'domcontentloaded' });
    await patientPage.waitForTimeout(500);
    await shot(patientPage, 'Figure_6.13', { fullPage: true });

    await Promise.all([patientCtx.close(), recCtx.close(), docCtx.close()]);

    // 6.19 - 6.24 Clinic Admin screens
    const adminCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const adminPage = await adminCtx.newPage();
    await adminPage.goto(`${WEB_URL}/staff/login`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByLabel(/Work email/i).fill('admin@deccancare.in');
    await adminPage.getByLabel(/Password/i).fill('ClinicQ@123');
    await adminPage.getByRole('button', { name: /Sign In/i }).click();
    await adminPage.getByRole('link', { name: 'Analytics' }).waitFor();

    await adminPage.getByRole('link', { name: 'Analytics' }).click();
    await adminPage.waitForTimeout(600);
    await shot(adminPage, 'Figure_6.19', { fullPage: true });

    await adminPage.getByRole('link', { name: 'Doctors' }).click();
    await adminPage.getByText('Dr. Kavitha Reddy').first().waitFor();
    await shot(adminPage, 'Figure_6.20');

    await adminPage.getByRole('link', { name: 'Schedules' }).click();
    await adminPage.getByText('Monday').first().waitFor();
    await shot(adminPage, 'Figure_6.21', { fullPage: true });

    await adminPage.getByRole('link', { name: 'Leaves' }).click();
    await adminPage.waitForTimeout(600);
    await shot(adminPage, 'Figure_6.22', { fullPage: true });

    await adminPage.getByRole('link', { name: 'Clinic & Staff' }).click();
    await adminPage.getByText('reception@deccancare.in').waitFor();
    await shot(adminPage, 'Figure_6.23', { fullPage: true });

    await adminPage.getByRole('link', { name: 'System Health' }).click();
    await adminPage.waitForTimeout(600);
    await shot(adminPage, 'Figure_6.24', { fullPage: true });
    await adminCtx.close();

    // 6.25 System Admin
    const sysCtx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const sysPage = await sysCtx.newPage();
    await sysPage.goto(`${WEB_URL}/staff/login`, { waitUntil: 'domcontentloaded' });
    await sysPage.getByLabel(/Work email/i).fill('sysadmin@clinicq.in');
    await sysPage.getByLabel(/Password/i).fill('ClinicQ@123');
    await sysPage.getByRole('button', { name: /Sign In/i }).click();
    await sysPage.getByText('Platform Operations Control').waitFor();
    await shot(sysPage, 'Figure_6.25', { fullPage: true });
    await sysCtx.close();
  } finally {
    if (browser) await browser.close();
    apiProc.kill();
    workerProc.kill();
    webProc.kill();
    fs.closeSync(otpLogFd);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
