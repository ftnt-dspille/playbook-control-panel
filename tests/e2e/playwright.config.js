'use strict';
// Hermetic browser tests: the widget runs in the FortiSOAR widget harness and every platform call is
// page.route-fulfilled by the specs. Run them with tests/e2e/run.sh (it needs the harness checked out).
const path = require('path');
const { defineConfig, devices } = require('@playwright/test');

const PORT = Number(process.env.E2E_BASE_PORT) || 14401;
const HARNESS_DIR = process.env.HARNESS_DIR || path.resolve(__dirname, '../../../fortisoar-widget-harness');

module.exports = defineConfig({
  testDir: __dirname,
  timeout: 60000,
  retries: 0,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure', viewport: { width: 1400, height: 1000 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 1000 } } }],
  webServer: {
    command: 'node server.js',
    cwd: HARNESS_DIR,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    env: {
      FORTISOAR_HOST: 'https://soar.test.invalid', FORTISOAR_USERNAME: 'admin', FORTISOAR_PASSWORD: 'test',
      WIDGETS_SRC: process.env.E2E_WIDGETS_SRC || '', PORT: String(PORT)
    }
  }
});
