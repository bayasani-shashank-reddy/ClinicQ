import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const localChromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const useLocalChrome = !process.env.CI && fs.existsSync(localChromePath);

export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  use: {
    baseURL: process.env.E2E_WEB_URL || 'http://localhost:5173',
    headless: true,
    launchOptions: useLocalChrome ? { executablePath: localChromePath } : undefined,
  },
  retries: 0,
  workers: 1,
});
