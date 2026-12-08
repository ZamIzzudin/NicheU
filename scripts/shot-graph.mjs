import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path';
const OUT = path.resolve(process.cwd(), 'screenshots');
async function launch() {
  for (const ch of ['msedge','chrome']) { try { return await chromium.launch({channel: ch, headless: true}); } catch {} }
  return chromium.launch({ headless: true });
}
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1200);
await page.locator('button', { hasText: 'Memori' }).first().click();
await page.waitForTimeout(2000);
await page.locator('button', { hasText: 'Graf 3D' }).first().click();
await page.waitForTimeout(9000);
await page.screenshot({ path: path.join(OUT, '07-memori-graf3d.png'), fullPage: true });
await browser.close();
console.log('✓ screenshot graf 3D di-update');
