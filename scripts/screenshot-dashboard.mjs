/**
 * Screenshot semua tab dashboard Niche-Daily (untuk redesign layout).
 * Pakai: node scripts/screenshot-dashboard.mjs [baseURL]
 * Butuh server API (3000) + web (3001) jalan. Browser: Edge/Chrome sistem.
 */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const BASE = process.argv[2] || 'http://localhost:3001';
const OUT = path.resolve(process.cwd(), 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

const TABS = [
  { label: 'WhatsApp', file: '01-whatsapp.png' },
  { label: 'Persona', file: '02-persona.png' },
  { label: 'Mood', file: '03-mood.png' },
  { label: 'Kalender', file: '04-kalender.png' },
  { label: 'Memori', file: '05-memori.png' },
  { label: 'Tools', file: '06-tools.png' },
];

async function launch() {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (e) {
      console.log(`channel ${channel} gagal: ${e.message.split('\n')[0]}`);
    }
  }
  return chromium.launch({ headless: true });
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

console.log(`Buka ${BASE} ...`);
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1500);

for (const t of TABS) {
  const btn = page.locator('button', { hasText: t.label }).first();
  await btn.click();
  console.log(`📸 ${t.label} ...`);
  await page.waitForTimeout(2500); // tunggu fetch data
  await page.screenshot({ path: path.join(OUT, t.file), fullPage: true });
}

// Memori → graf 3D (render force-graph butuh waktu)
await page.locator('button', { hasText: 'Graf 3D' }).first().click();
console.log('📸 Memori → Graf 3D ...');
await page.waitForTimeout(8000);
await page.screenshot({ path: path.join(OUT, '07-memori-graf3d.png'), fullPage: true });

// Kalender → pilih hari dgn jadwal (klik sel hari ini)
await page.locator('button', { hasText: 'Kalender' }).first().click();
await page.waitForTimeout(2000);
const todayCell = page.locator('button.ring-2').first();
if (await todayCell.count()) {
  await todayCell.click();
  await page.waitForTimeout(1200);
  console.log('📸 Kalender → detail hari ini ...');
  await page.screenshot({ path: path.join(OUT, '08-kalender-detail.png'), fullPage: true });
}

// Persona → form edit (scroll)
await page.locator('button', { hasText: 'Persona' }).first().click();
await page.waitForTimeout(1500);
console.log('📸 Persona → full ...');
await page.screenshot({ path: path.join(OUT, '02-persona.png'), fullPage: true });

await browser.close();
console.log(`\n✓ Selesai — ${fs.readdirSync(OUT).length} file di ${OUT}`);
