import { chromium } from 'playwright';
import path from 'path';
async function launch() {
  for (const ch of ['msedge','chrome']) { try { return await chromium.launch({channel: ch, headless: true}); } catch {} }
  return chromium.launch({ headless: true });
}
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
await page.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1500);
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(3500);
await page.screenshot({ path: path.resolve('screenshots/11-kalender-denyut.png') });
console.log('✓ 11-kalender-denyut.png');
await browser.close();
