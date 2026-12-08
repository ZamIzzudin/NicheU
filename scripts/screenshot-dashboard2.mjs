/** Lanjutan screenshot: graf 3D + kalender detail + persona full. */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const BASE = 'http://localhost:3001';
const OUT = path.resolve(process.cwd(), 'screenshots');

async function launch() {
  for (const channel of ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel, headless: true }); }
    catch (e) { console.log(`channel ${channel} gagal`); }
  }
  return chromium.launch({ headless: true });
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1200);

// ---- Memori → graf 3D ----
await page.locator('button', { hasText: 'Memori' }).first().click();
await page.waitForTimeout(2000);
await page.locator('button', { hasText: 'Graf 3D' }).first().click();
console.log('📸 Memori → Graf 3D');
await page.waitForTimeout(9000); // force-graph render + auto-rotate
await page.screenshot({ path: path.join(OUT, '07-memori-graf3d.png'), fullPage: true });

// ---- Kalender → detail hari ini ----
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(2500);
const todayCell = page.locator('button.ring-2').first();
if (await todayCell.count()) {
  await todayCell.click();
  await page.waitForTimeout(1500);
  console.log('📸 Kalender → detail hari ini');
  await page.screenshot({ path: path.join(OUT, '08-kalender-detail.png'), fullPage: true });
} else {
  console.log('! sel hari ini tidak ketemu');
}

// ---- Persona full ----
await page.locator('button', { hasText: 'Persona' }).first().click();
await page.waitForTimeout(1800);
console.log('📸 Persona full');
await page.screenshot({ path: path.join(OUT, '02-persona.png'), fullPage: true });

// ---- WhatsApp tab re-check (status panel) ----
await page.locator('button', { hasText: 'WhatsApp' }).first().click();
await page.waitForTimeout(2500);
console.log('📸 WhatsApp full');
await page.screenshot({ path: path.join(OUT, '01-whatsapp.png'), fullPage: true });

await browser.close();
console.log(`✓ ${fs.readdirSync(OUT).length} file di ${OUT}`);
