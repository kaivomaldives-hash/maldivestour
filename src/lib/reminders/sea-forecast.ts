import "server-only";

/**
 * Sea forecast for the Malé area (Open-Meteo, free, no key) for one day, used
 * in the day-before reminders. "rough" means waves of 1.0 m or more, or wind
 * of 30 km/h or more (the owner's thresholds can be changed here).
 */
export interface SeaForecast {
  waveM: number;
  windKmh: number;
  gustKmh: number;
  rainPct: number;
  level: "calm" | "choppy" | "rough";
  summary: string;
}

const LAT = 4.18;
const LON = 73.51;
const cache = new Map<string, { at: number; value: SeaForecast | null }>();

export async function seaForecast(date: string): Promise<SeaForecast | null> {
  const hit = cache.get(date);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
  let value: SeaForecast | null = null;
  try {
    const q = `latitude=${LAT}&longitude=${LON}&timezone=Indian%2FMaldives&start_date=${date}&end_date=${date}`;
    const [marine, air] = await Promise.all([
      fetch(`https://marine-api.open-meteo.com/v1/marine?${q}&daily=wave_height_max`, { cache: "no-store" }).then((r) => r.json()),
      fetch(`https://api.open-meteo.com/v1/forecast?${q}&daily=wind_speed_10m_max,wind_gusts_10m_max,precipitation_probability_max`, { cache: "no-store" }).then((r) => r.json()),
    ]);
    const wave = Number(marine?.daily?.wave_height_max?.[0]);
    const wind = Number(air?.daily?.wind_speed_10m_max?.[0]);
    const gust = Number(air?.daily?.wind_gusts_10m_max?.[0]);
    const rain = Number(air?.daily?.precipitation_probability_max?.[0]);
    if (Number.isFinite(wave) && Number.isFinite(wind)) {
      const level: SeaForecast["level"] = wave >= 1 || wind >= 30 ? "rough" : wave >= 0.7 || wind >= 22 ? "choppy" : "calm";
      value = {
        waveM: wave,
        windKmh: Math.round(wind),
        gustKmh: Number.isFinite(gust) ? Math.round(gust) : Math.round(wind),
        rainPct: Number.isFinite(rain) ? Math.round(rain) : 0,
        level,
        summary: `waves up to ${wave.toFixed(1)} m, wind up to ${Math.round(wind)} km/h${Number.isFinite(rain) && rain >= 50 ? `, ${Math.round(rain)}% chance of rain` : ""}`,
      };
    }
  } catch {
    value = null;
  }
  cache.set(date, { at: Date.now(), value });
  return value;
}
