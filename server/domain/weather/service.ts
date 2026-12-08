import { env } from '../../config/env';

/**
 * CUACA NYATA Jakarta — bahan cerita & mood (Tier 4).
 * Sumber: Open-Meteo (gratis, tanpa key). Cache 30 menit supaya tidak
 * spam API tiap turn. Dipakai untuk:
 * - konteks prompt ("lagi gerimis di sini...")
 * - penyesuai mood ringan (hujan deras → energi turun dikit)
 * - bahan cerita commute ("jalanan banjir dikit tadi")
 */
interface WeatherNow {
  tempC: number;
  apparentC: number;
  humidity: number;
  code: number;
  isRain: boolean;
  rainMm: number;
  maxToday: number;
  label: string;
}

const WMO: Record<number, string> = {
  0: 'langit cerah',
  1: 'cerah berawan tipis',
  2: 'berawan sebagian',
  3: 'berawan tebal',
  45: 'berkabut',
  48: 'kabut embun beku',
  51: 'gerimis tipis',
  53: 'gerimis',
  55: 'gerimis lebat',
  56: 'gerimis membeku',
  57: 'gerimis membeku lebat',
  61: 'hujan tipis',
  63: 'hujan',
  65: 'hujan lebat',
  66: 'hujan membeku',
  67: 'hujan membeku lebat',
  71: 'salju tipis',
  73: 'salju',
  75: 'salju lebat',
  77: 'butiran salju',
  80: 'hujan lokal tipis',
  81: 'hujan lokal',
  82: 'hujan lokal deras',
  85: 'salju lokal',
  86: 'salju lokal deras',
  95: 'badai petir',
  96: 'badai petir + hujan es',
  99: 'badai petir hebat',
};

export class WeatherService {
  private cache: { at: number; data: WeatherNow | null } = { at: 0, data: null };
  private fetching: Promise<WeatherNow | null> | null = null;

  async current(): Promise<WeatherNow | null> {
    const now = Date.now();
    if (this.cache.data && now - this.cache.at < 30 * 60_000) return this.cache.data;
    if (this.fetching) return this.fetching.catch(() => null);
    this.fetching = this.fetch().finally(() => {
      this.fetching = null;
    });
    const data = await this.fetching;
    if (data) this.cache = { at: now, data };
    return data;
  }

  private async fetch(): Promise<WeatherNow | null> {
    try {
      const url =
        'https://api.open-meteo.com/v1/forecast?latitude=-6.2146&longitude=106.8451' +
        '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,precipitation' +
        '&daily=temperature_2m_max&forecast_days=1&timezone=Asia%2FJakarta';
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const j: any = await res.json();
      const c = j?.current;
      if (!c) return null;
      const code = Number(c.weather_code ?? 0);
      const data: WeatherNow = {
        tempC: Math.round(Number(c.temperature_2m ?? 0)),
        apparentC: Math.round(Number(c.apparent_temperature ?? c.temperature_2m ?? 0)),
        humidity: Math.round(Number(c.relative_humidity_2m ?? 0)),
        code,
        isRain: code >= 51 || Number(c.precipitation ?? 0) > 0.1,
        rainMm: Number(c.precipitation ?? 0),
        maxToday: Math.round(Number(j?.daily?.temperature_2m_max?.[0] ?? 0)),
        label: WMO[code] || `kode cuaca ${code}`,
      };
      return data;
    } catch {
      return null; // offline / diblokir → fitur mati senyap
    }
  }

  /** Konteks untuk prompt: 1-2 kalimat natural (atau kosong). */
  async context(): Promise<string> {
    const w = await this.current();
    if (!w) return '';
    const rain =
      w.isRain && w.rainMm > 4
        ? 'hujannya lumayan deras — jalanan basah semua'
        : w.isRain
          ? 'gerimis tipis'
          : '';
    const hot = w.apparentC >= 34 ? 'panasnya nyeksin' : '';
    const parts = [`${w.label} ${Math.round(w.tempC)}°C`, rain, hot].filter(Boolean);
    return `KONTEKS CUACA JAKARTA sekarang: ${parts.join(', ')} (terasa ${w.apparentC}°C, maks hari ini ${w.maxToday}°C). Gunakan untuk bercerita natural (commute, jemuran, ngantuk kamar AC), bukan laporan cuaca.`;
  }

  /** Penyesuai mood ringan dari cuaca — dipakai deriveFromSchedule. */
  async moodEffect(): Promise<{ valence: number; energy: number; note: string } | null> {
    const w = await this.current();
    if (!w) return null;
    if (w.isRain && w.rainMm > 4) {
      return { valence: -0.04, energy: -0.05, note: 'hujan deras seharian' };
    }
    if (w.isRain) {
      return { valence: 0.02, energy: -0.02, note: 'gerimis sore' };
    }
    if (w.apparentC >= 34) {
      return { valence: -0.03, energy: -0.04, note: 'panas nyeksin' };
    }
    return null;
  }
}
