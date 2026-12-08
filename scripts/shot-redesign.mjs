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

// ===== DESKTOP (default: dark) =====
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: out('redesign-01-dark-whatsapp') });

// Kalender tab (panel terkaya)
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(3500);
await page.screenshot({ path: out('redesign-02-dark-kalender') });

// Memori (daftar)
await page.locator('button', { hasText: 'Memori' }).first().click();
await page.waitForTimeout(2500);
await page.screenshot({ path: out('redesign-03-dark-memori') });

// Lipat sidebar
await page.locator('button', { hasText: 'Lipat sidebar' }).first().click();
await page.waitForTimeout(400);
await page.screenshot({ path: out('redesign-04-dark-folded') });
await page.locator('button[title="Bentangkan"]').first().click();
await page.waitForTimeout(400);

// ===== LIGHT MODE =====
await page.locator('button[aria-label="Mode terang"]').first().click();
await page.waitForTimeout(600);
await page.screenshot({ path: out('redesign-05-light-memori') });
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(3000);
await page.screenshot({ path: out('redesign-06-light-kalender') });
// kembali ke dark utk konsistensi state
await page.locator('button[aria-label="Mode gelap"]').first().click();
await page.waitForTimeout(300);

// ===== MOBILE =====
const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mob.goto('http://localhost:3001', { waitUntil: 'networkidle', timeout: 30000 });
await mob.waitForTimeout(1500);
await mob.screenshot({ path: out('redesign-07-mobile-dark') });
// buka drawer
await mob.locator('button[aria-label="Menu"]').first().click();
await mob.waitForTimeout(500);
await mob.screenshot({ path: out('redesign-08-mobile-drawer') });
// pilih mood dari drawer
await mob.locator('aside button', { hasText: 'Mood' }).first().click();
await mob.waitForTimeout(2000);
await mob.screenshot({ path: out('redesign-09-mobile-mood') });

await browser.close();
console.log('✓ 9 screenshot redesign');
