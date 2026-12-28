import fs from 'node:fs';
import { expect, test } from '@playwright/test';

const WEB_URL = process.env.E2E_WEB_URL || 'http://localhost:4173';
const OTP_LOG_PATH = process.env.E2E_OTP_LOG || '';
const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

async function maybeShot(page: import('@playwright/test').Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png`, fullPage: true });
}

async function waitForOtpInLog(phone: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (OTP_LOG_PATH && fs.existsSync(OTP_LOG_PATH)) {
      const content = fs.readFileSync(OTP_LOG_PATH, 'utf8');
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
  throw new Error(`Timed out waiting for mock OTP in ${OTP_LOG_PATH}`);
}

async function signInAndOpenRajeshwarSlots(
  page: import('@playwright/test').Page,
  phoneDigits: string,
  fullName: string,
  options?: { captureScreenshots?: boolean },
): Promise<string> {
  const fullPhone = `+91${phoneDigits}`;
  await page.goto(`${WEB_URL}/login`);
  if (options?.captureScreenshots) {
    await maybeShot(page, 'patient-login-375');
  }

  await page.getByLabel(/Mobile number/i).fill(phoneDigits);
  await page.getByRole('button', { name: /Send OTP/i }).click();
  await expect(page.getByLabel(/6-digit OTP/i)).toBeVisible();

  const otp = await waitForOtpInLog(fullPhone);
  await page.getByLabel(/6-digit OTP/i).fill(otp);
  await page.getByRole('button', { name: /Verify & Continue/i }).click();

  // First-time onboarding requires name + DPDP consent
  await expect(page.getByLabel(/Full name/i)).toBeVisible();
  await page.getByLabel(/Full name/i).fill(fullName);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /Verify & Continue/i }).click();

  // Clinic list -> Doctor list -> Slot grid
  await expect(page.getByText('Deccan Care Clinic')).toBeVisible();
  if (options?.captureScreenshots) {
    await maybeShot(page, 'clinic-list-375');
  }
  await page.getByText('Deccan Care Clinic').click();

  await expect(page.getByText('Dr. Rajeshwar Rao')).toBeVisible();
  if (options?.captureScreenshots) {
    await maybeShot(page, 'doctor-list-375');
  }
  await page.getByText('Dr. Rajeshwar Rao').click();

  return fullPhone;
}

test('full ClinicQ two-window flow + screenshots across 375px and 1280px', async ({ browser }) => {
  // 1. Design system screenshots (1280px & 375px)
  const designCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const designPage = await designCtx.newPage();
  await designPage.goto(`${WEB_URL}/design`);
  await expect(designPage.getByRole('heading', { name: 'ClinicQ Design System' })).toBeVisible();
  await maybeShot(designPage, 'design-1280');
  await designPage.setViewportSize({ width: 375, height: 812 });
  await maybeShot(designPage, 'design-375');
  await designCtx.close();

  // 2. Window 1 & Contention Window: two Mobile Patients (375x812) open the same slot picker before booking
  const patientCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const patientPage = await patientCtx.newPage();
  const patient2Ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const patient2Page = await patient2Ctx.newPage();

  const tsSuffix = String(Date.now()).slice(-7);
  const patientPhone = await signInAndOpenRajeshwarSlots(
    patientPage,
    `984${tsSuffix}`,
    'Anitha Rao',
    { captureScreenshots: true },
  );
  await signInAndOpenRajeshwarSlots(patient2Page, `985${tsSuffix}`, 'Vikram Desai');

  // Both patients inspect Dr. Rajeshwar Rao's first open slot for the same date before Patient 1 books
  const firstOpenSlot = patientPage
    .locator('button:not([disabled])')
    .filter({ hasText: /Available/i })
    .first();
  await expect(firstOpenSlot).toBeVisible();
  await expect(patientPage.getByText('Best').first()).toBeVisible();
  await maybeShot(patientPage, 'slot-picker-375');

  const slotText = await firstOpenSlot.textContent();
  const tokenTagMatch = slotText?.match(/#\d+/);
  expect(tokenTagMatch?.[0]).toBeTruthy();
  const contestedTokenTag = tokenTagMatch![0];

  const p2ContestedSlot = patient2Page
    .locator('button')
    .filter({ hasText: new RegExp(`${contestedTokenTag}(?!\\d)`) })
    .first();
  await expect(p2ContestedSlot).toBeVisible();
  await expect(p2ContestedSlot).toBeEnabled();
  await expect(p2ContestedSlot).toContainText(/Available/i);

  // Patient 1 books the slot
  await firstOpenSlot.click();

  await expect(patientPage.getByRole('dialog')).toBeVisible();
  await patientPage.getByRole('button', { name: /Confirm Booking/i }).click();

  await expect(patientPage.getByText('Appointment Confirmed')).toBeVisible();
  await maybeShot(patientPage, 'token-card-375');

  const tokenText = await patientPage.locator('p.text-5xl').textContent();
  const bookedTokenNum = Number((tokenText ?? '').replace(/\D/g, ''));
  expect(bookedTokenNum).toBeGreaterThan(0);

  // Patient 2 (still showing the unrefreshed UI with that slot available) attempts to book the same slot -> HTTP 409
  await expect(p2ContestedSlot).toBeEnabled();
  await p2ContestedSlot.click();
  await expect(patient2Page.getByRole('dialog')).toBeVisible();

  const [conflictRes] = await Promise.all([
    patient2Page.waitForResponse(
      (res) => res.url().includes('/appointments') && res.request().method() === 'POST',
    ),
    patient2Page.getByRole('button', { name: /Confirm Booking/i }).click(),
  ]);
  expect(conflictRes.status()).toBe(409);

  await expect(patient2Page.getByRole('dialog')).toBeHidden();
  await expect(patient2Page).toHaveURL(/\/book\/.+\/doctor\/.+/);
  await expect(patient2Page.getByRole('alert')).toContainText(/That slot was just taken/i);
  await expect(p2ContestedSlot).toBeDisabled();
  await expect(p2ContestedSlot).toContainText(/Booked/i);

  // Patient 2 now books the NEXT open slot, opens real QR Pass, and checks in via Receptionist QR dialog!
  const p2NextSlot = patient2Page
    .locator('button:not([disabled])')
    .filter({ hasText: /Available/i })
    .first();
  await expect(p2NextSlot).toBeVisible();
  await p2NextSlot.click();
  await expect(patient2Page.getByRole('dialog')).toBeVisible();
  await patient2Page.getByRole('button', { name: /Confirm Booking/i }).click();
  await expect(patient2Page.getByText('Appointment Confirmed')).toBeVisible();
  // Real QR pass SVG/PNG renders with Download QR button & ref code CQ-...
  await expect(patient2Page.getByRole('button', { name: /Download QR/i })).toBeVisible();
  const p2RefCodeMatch = (
    await patient2Page.locator('span.font-mono').first().textContent()
  )?.trim();
  expect(p2RefCodeMatch).toMatch(/^CQ-/);

  // Navigate to Live Token screen for Patient 1
  await patientPage.getByRole('link', { name: /Watch Live Token/i }).click();
  await expect(patientPage.getByText('Live Queue Tracker')).toBeVisible();
  await expect(patientPage.getByText('Booked')).toBeVisible();
  await maybeShot(patientPage, 'live-token-before-375');

  // 3. Window 2: Reception (1280x800) checks in Anitha Rao
  const receptionCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const receptionPage = await receptionCtx.newPage();
  await receptionPage.goto(`${WEB_URL}/staff/login`);
  await receptionPage.getByLabel(/Work email/i).fill('reception@deccancare.in');
  await receptionPage.getByLabel(/Password/i).fill('ClinicQ@123');
  await receptionPage.getByRole('button', { name: /Sign In/i }).click();

  await expect(receptionPage.getByText('Clinic Queue Board')).toBeVisible();
  await receptionPage.getByRole('tab', { name: 'Dr. Rajeshwar Rao' }).click();
  const anithaRow = receptionPage.locator('div.divide-y > div').filter({ hasText: patientPhone });
  await expect(anithaRow).toBeVisible();
  await anithaRow.getByRole('button', { name: /Check In/i }).click();

  // Wait for Patient live token page to reflect Checked In without reload
  await expect(patientPage.getByText('Checked In')).toBeVisible();
  await maybeShot(receptionPage, 'staff-queue-1280');

  // 4. Window 3: Doctor (1280x800) calls next patient (Anitha Rao is checked in)
  const doctorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const doctorPage = await doctorCtx.newPage();
  await doctorPage.goto(`${WEB_URL}/staff/login`);
  await doctorPage.getByLabel(/Work email/i).fill('rajeshwar@deccancare.in');
  await doctorPage.getByLabel(/Password/i).fill('ClinicQ@123');
  await doctorPage.getByRole('button', { name: /Sign In/i }).click();

  await expect(doctorPage.getByText('Anitha Rao').first()).toBeVisible();
  const callNextBtn = doctorPage.getByRole('button', { name: /Call Next/i });
  await expect(callNextBtn).toBeEnabled();
  await callNextBtn.click();

  // Patient's LiveToken updates LIVE without refreshing browser!
  await expect(patientPage.getByText('In Consultation').first()).toBeVisible();
  await maybeShot(patientPage, 'live-token-after-375');

  // 5. Public Waiting Room Screen (1280x800) — tokens & rooms only, zero patient names
  const boardCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const boardPage = await boardCtx.newPage();
  await boardPage.goto(`${WEB_URL}/board/deccan-care-banjara-hills`);
  await expect(boardPage.getByText(`#${bookedTokenNum}`).first()).toBeVisible();
  await expect(boardPage.getByText(/Room 102/i).first()).toBeVisible();
  const boardText = await boardPage.locator('main').textContent();
  expect(boardText).not.toContain('Anitha Rao');
  await maybeShot(boardPage, 'waiting-room-1280');

  // Workflow 5: Patient Waitlist Join -> My Visits section verification
  await patient2Page
    .getByRole('button', { name: /Book Another/i })
    .click()
    .catch(() => undefined);
  await patient2Page.goto(`${WEB_URL}/book`);
  await patient2Page.getByText('Deccan Care Clinic').click();
  await patient2Page.getByText('Dr. Kavitha Reddy').click();
  await patient2Page.getByRole('button', { name: /Join Waitlist/i }).click();
  await expect(patient2Page.getByText(/Added to waitlist/i)).toBeVisible();
  await patient2Page.getByRole('link', { name: /My Visits/i }).click();
  await expect(patient2Page.getByText('Active Waitlist Requests')).toBeVisible();

  // Doctor completes Patient 1's consultation -> Patient 1 rates the completed visit
  const completeBtn = doctorPage.getByRole('button', { name: /Complete/i });
  await expect(completeBtn).toBeEnabled();
  await completeBtn.click();
  await expect(patientPage.getByText('Completed').first()).toBeVisible();

  await patientPage.getByRole('link', { name: /My Visits/i }).click();
  await expect(patientPage.getByText('Dr. Rajeshwar Rao').first()).toBeVisible();
  await maybeShot(patientPage, 'appointments-375');

  const rateBtn = patientPage.getByRole('button', { name: /Rate Visit/i }).first();
  await expect(rateBtn).toBeVisible();
  await rateBtn.click();
  await patientPage.getByRole('button', { name: /Submit Feedback/i }).click();
  await expect(patientPage.getByText(/Rated 5\/5/i).first()).toBeVisible();

  // Reception uses QR Check-In modal with Patient 2's reference code lookup -> Check In!
  await receptionPage.getByRole('button', { name: /QR Check-In/i }).click();
  const qrModal = receptionPage.getByRole('dialog');
  await expect(qrModal).toBeVisible();
  await qrModal.getByPlaceholder('CQ-XXXXXX or v2....').fill(p2RefCodeMatch!);
  await qrModal.getByRole('button', { name: /Lookup appointment/i }).click();
  await expect(qrModal.getByText('Vikram Desai')).toBeVisible();
  await qrModal.getByRole('button', { name: /Check In/i }).click();
  await expect(qrModal).toBeHidden();

  // Receptionist Shift Handover UI check (FR-56)
  await receptionPage.getByRole('button', { name: /Shift Handover/i }).click();
  const handoverModal = receptionPage.getByRole('dialog');
  await expect(handoverModal).toBeVisible();
  await handoverModal
    .getByPlaceholder(/Summary of queue status/i)
    .fill('Morning OPD checked in smoothly; Vikram Desai next up.');
  await handoverModal.getByRole('button', { name: /Save Handover Note/i }).click();
  await expect(handoverModal.getByText(/Morning OPD checked in smoothly/i)).toBeVisible();
  await handoverModal
    .getByRole('button', { name: /Close/i })
    .first()
    .click()
    .catch(async () => {
      await receptionPage.keyboard.press('Escape');
    });

  // 6. Admin screens screenshots
  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const adminPage = await adminCtx.newPage();
  await adminPage.goto(`${WEB_URL}/staff/login`);
  await adminPage.getByLabel(/Work email/i).fill('admin@deccancare.in');
  await adminPage.getByLabel(/Password/i).fill('ClinicQ@123');
  await adminPage.getByRole('button', { name: /Sign In/i }).click();
  await adminPage.getByRole('link', { name: 'Doctors' }).click();
  await expect(adminPage.getByText('Dr. Kavitha Reddy').first()).toBeVisible();
  await maybeShot(adminPage, 'admin-doctors-1280');
  await adminPage.getByRole('link', { name: 'Schedules' }).click();
  await expect(adminPage.getByText('Monday').first()).toBeVisible();
  await maybeShot(adminPage, 'admin-schedules-1280');
  await adminPage.getByRole('link', { name: 'Clinic & Staff' }).click();
  await expect(adminPage.getByLabel(/Clinic name/i)).toHaveValue('Deccan Care Clinic');
  await expect(adminPage.getByText('reception@deccancare.in')).toBeVisible();

  // 7. System Admin Platform Governance Portal (FR-83)
  const sysAdminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const sysAdminPage = await sysAdminCtx.newPage();
  await sysAdminPage.goto(`${WEB_URL}/staff/login`);
  await sysAdminPage.getByLabel(/Work email/i).fill('sysadmin@clinicq.in');
  await sysAdminPage.getByLabel(/Password/i).fill('ClinicQ@123');
  await sysAdminPage.getByRole('button', { name: /Sign In/i }).click();
  await expect(sysAdminPage).toHaveURL(/\/system-admin/);
  await expect(sysAdminPage.getByText('Platform Operations Control')).toBeVisible();
  await expect(sysAdminPage.getByText('Deccan Care Clinic').first()).toBeVisible();

  await Promise.all([
    patientCtx.close(),
    patient2Ctx.close(),
    receptionCtx.close(),
    doctorCtx.close(),
    boardCtx.close(),
    adminCtx.close(),
    sysAdminCtx.close(),
  ]);
});
