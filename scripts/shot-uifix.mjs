import { chromium } from 'playwright';
import path from 'path';

async function launch() {
  for (const ch of ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel: ch, headless: true }); } catch {}
  }
  return chromium.launch({ headless: true });
}
const browser = await launch();
const out = (n) => path.resolve(`screenshots/${n}.png`);

// ===== KALENDER RAMPING =====
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(3500);
await page.screenshot({ path: out('uifix-01-kalender-ramping') });

// Modal agenda terbuka
await page.locator('button[title="Tambah agenda"]').click();
await page.waitForTimeout(800);
await page.screenshot({ path: out('uifix-02-modal-agenda') });
await page.locator('button[aria-label="Tutup"]').click();
await page.waitForTimeout(400);

// ===== DENYUT & ARC (halaman baru) =====
await page.locator('button', { hasText: 'Denyut & Arc' }).first().click();
await page.waitForTimeout(2500);
await page.screenshot({ path: out('uifix-03-denyut-arc') });
// full page scroll view
await page.screenshot({ path: out('uifix-04-denyut-arc-full'), fullPage: true });

// ===== MOBILE =====
const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mob.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await mob.waitForTimeout(1500);
await mob.locator('button[aria-label="Menu"]').click();
await mob.locator('button:visible', { hasText: 'Denyut & Arc' }).first().click();
await mob.waitForTimeout(2000);
await mob.screenshot({ path: out('uifix-05-denyut-mobile') });

await browser.close();
console.log('done');
