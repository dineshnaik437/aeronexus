import type { AirportCode, WeatherCondition } from '../../shared/types.ts';
import { getDb } from '../db.ts';

const AIRPORT_COORDS: Record<AirportCode, { name: string; lat: number; lon: number }> = {
  HYD: { name: 'Rajiv Gandhi International Airport', lat: 17.2403, lon: 78.4294 },
  BOM: { name: 'Chhatrapati Shivaji Maharaj International Airport', lat: 19.0896, lon: 72.8656 },
  VTZ: { name: 'Visakhapatnam International Airport', lat: 17.7212, lon: 83.2245 },
};

const SIMULATED_WEATHER: Record<AirportCode, Omit<WeatherCondition, 'airport_code' | 'airport_name' | 'data_source' | 'last_updated'>> = {
  HYD: {
    temperature_c: 29.4,
    condition: 'Partly Cloudy · Light Crosswind',
    wind_speed_kmh: 18,
    visibility_km: 8.5,
    rain_mm: 0.0,
    advisory: null,
    disruption_risk: 'LOW',
  },
  BOM: {
    temperature_c: 27.8,
    condition: 'Heavy Monsoon Showers',
    wind_speed_kmh: 34,
    visibility_km: 2.8,
    rain_mm: 14.2,
    advisory: 'Reduced runway visibility and wet braking action advisory (Academic Simulation)',
    disruption_risk: 'MODERATE',
  },
  VTZ: {
    temperature_c: 26.5,
    condition: 'Coastal Thunderstorm & Squall',
    wind_speed_kmh: 48,
    visibility_km: 1.6,
    rain_mm: 24.5,
    advisory: 'Severe coastal squall advisory — potential holding pattern & arrival spacing (Academic Simulation)',
    disruption_risk: 'HIGH',
  },
};

const weatherCache = new Map<AirportCode, { data: WeatherCondition; cachedAt: number }>();
const CACHE_TTL_MS = 5 * 60_000;

export async function getAirportWeather(code: AirportCode): Promise<WeatherCondition> {
  const cached = weatherCache.get(code);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const info = AIRPORT_COORDS[code];
  const apiKey = process.env.WEATHER_API_KEY?.trim();
  const started = Date.now();

  if (apiKey) {
    try {
      const url = `https://api.openweathermap.org/data/2.5/weather?lat=${info.lat}&lon=${info.lon}&units=metric&appid=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (resp.ok) {
        const json = (await resp.json()) as {
          main?: { temp?: number };
          weather?: Array<{ description?: string; main?: string }>;
          wind?: { speed?: number };
          visibility?: number;
          rain?: { '1h'?: number };
        };
        const windKmh = Math.round(((json.wind?.speed ?? 0) * 3.6) * 10) / 10;
        const visKm = Math.round(((json.visibility ?? 10000) / 1000) * 10) / 10;
        const rainMm = json.rain?.['1h'] ?? 0;
        const desc = json.weather?.[0]?.description || 'Clear';
        let risk: 'LOW' | 'MODERATE' | 'HIGH' = 'LOW';
        if (visKm < 2 || windKmh > 45 || rainMm > 15) risk = 'HIGH';
        else if (visKm < 5 || windKmh > 28 || rainMm > 5) risk = 'MODERATE';

        const liveResult: WeatherCondition = {
          airport_code: code,
          airport_name: info.name,
          temperature_c: Math.round((json.main?.temp ?? 28) * 10) / 10,
          condition: desc.charAt(0).toUpperCase() + desc.slice(1),
          wind_speed_kmh: windKmh,
          visibility_km: visKm,
          rain_mm: rainMm,
          advisory: risk === 'LOW' ? null : `Weather disruption input: ${desc}, wind ${windKmh} km/h, visibility ${visKm} km.`,
          disruption_risk: risk,
          data_source: 'LIVE_OPENWEATHER',
          last_updated: new Date().toISOString(),
        };

        logIntegration('WEATHER_API', 'LIVE', 'OK', Date.now() - started, `Live weather fetched for ${code}`);
        weatherCache.set(code, { data: liveResult, cachedAt: Date.now() });
        return liveResult;
      }
    } catch {
      logIntegration('WEATHER_API', 'SIMULATED_FALLBACK', 'DEGRADED', Date.now() - started, `Weather API unavailable for ${code}; using labelled simulated fallback.`);
    }
  }

  const sim = SIMULATED_WEATHER[code];
  const fallbackResult: WeatherCondition = {
    airport_code: code,
    airport_name: info.name,
    ...sim,
    data_source: 'SIMULATED_FALLBACK',
    last_updated: new Date().toISOString(),
  };
  weatherCache.set(code, { data: fallbackResult, cachedAt: Date.now() });
  return fallbackResult;
}

export async function getAllAirportsWeather(): Promise<WeatherCondition[]> {
  return Promise.all(['HYD', 'BOM', 'VTZ'].map((c) => getAirportWeather(c as AirportCode)));
}

function logIntegration(service: string, mode: string, status: string, latencyMs: number, message: string): void {
  try {
    const db = getDb();
    db.prepare(
      'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
    ).run(service, mode, status, latencyMs, message);
  } catch {
    // Non-fatal logging failure
  }
}
