import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const API_BASE = process.env.E2E_API_URL || 'http://127.0.0.1:4000';
const WEB_BASE = process.env.E2E_WEB_URL || 'http://127.0.0.1:5173';
const SHOT_DIR = path.resolve(process.cwd(), 'docs/voice-assistant/screenshots');

test.describe('ClinicQ Voice Assistant E2E (Real Backend, Typed & Fallback Modes)', () => {
  test('supports multilingual prompts, near-me/ambiguous clarifications, invalid dates, consent, and real API checks', async ({
    page,
  }) => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Remove SpeechRecognition to verify unsupported browser fallback cleanly
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).SpeechRecognition;
      delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    });

    await page.goto(`${WEB_BASE}/book`);
    await expect(page.getByTestId('voice-assistant-trigger')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, '01_book_page_trigger.png') });

    await page.getByTestId('voice-assistant-trigger').click();
    await expect(page.getByTestId('voice-assistant-panel')).toBeVisible();

    // Unsupported browser error + typed fallback still works
    await page.getByTestId('voice-mic-button').click();
    await expect(page.getByRole('alert')).toContainText(/not supported/i);

    // "near me" asks for area without fabricating coordinates
    await page.getByTestId('voice-transcript-input').fill('Find clinics near me');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/GPS coordinates/i);

    // Ambiguous doctor name ("Dr. Rajesh") MUST ask for clarification
    await page.getByTestId('voice-transcript-input').fill('Book Dr. Rajesh tomorrow morning');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/Did you mean/i);
    await expect(page.getByTestId('voice-confirmation-card')).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOT_DIR, '02_desktop_nearme_ambiguity.png') });

    // Invalid date rejected cleanly
    await page
      .getByTestId('voice-transcript-input')
      .fill('Find slots for Dr. Rajeshwar Rao on 2026-02-30');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/valid calendar date/i);

    // Private intent unauthenticated prompts for sign-in
    await page.getByTestId('voice-transcript-input').fill('What is my live token?');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/sign in/i);

    // Switch language to Telugu and Hindi via panel selector
    await page.getByRole('button', { name: 'తె', exact: true }).click();
    await page.getByTestId('voice-transcript-input').fill('రేపు ఉదయం ఖాళీ స్లాట్‌లు చూపించు');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/వైద్యుడు|స్లాట్/);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(SHOT_DIR, '03_mobile_telugu_panel.png') });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'हि', exact: true }).click();
    await page.getByTestId('voice-transcript-input').fill('कल सुबह खाली स्लॉट दिखाओ');
    await page.getByTestId('voice-send-button').click();
    await expect(page.getByTestId('voice-assistant-panel')).toContainText(/डॉक्टर|स्लॉट/);

    // Verify API health endpoint directly
    const health = await page.request.get(`${API_BASE}/ready`);
    expect(health.ok()).toBeTruthy();
  });

  test('shows explicit mic consent dialog before starting mocked speech recognition', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).SpeechRecognition;
      class MockSpeechRecognition {
        lang = 'en-IN';
        continuous = false;
        interimResults = true;
        maxAlternatives = 1;
        onstart: (() => void) | null = null;
        onend: (() => void) | null = null;
        onresult: ((e: unknown) => void) | null = null;
        onerror: ((e: { error: string }) => void) | null = null;
        start() {
          this.onstart?.();
        }
        stop() {
          this.onend?.();
        }
        abort() {
          this.onend?.();
        }
      }
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
        MockSpeechRecognition;
    });

    await page.goto(`${WEB_BASE}/book`);
    await page.getByTestId('voice-assistant-trigger').click();
    await page.getByTestId('voice-mic-button').click();
    await expect(page.getByText(/Voice Microphone Consent/i)).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, '04_mic_consent_dialog.png') });
    await page.getByRole('button', { name: /Allow & Start Mic/i }).click();
    await expect(page.getByRole('status')).toContainText(/Listening/i);
  });
});
