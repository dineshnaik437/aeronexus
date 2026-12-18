import type { AirportCode, TelemetryAircraft } from '../../shared/types.ts';
import { getDb } from '../db.ts';

const AIRPORT_BOXES: Record<AirportCode, { lamin: number; lomin: number; lamax: number; lomax: number; lat: number; lon: number }> = {
  HYD: { lamin: 16.5, lomin: 77.5, lamax: 18.0, lomax: 79.3, lat: 17.2403, lon: 78.4294 },
  BOM: { lamin: 18.3, lomin: 72.0, lamax: 19.9, lomax: 73.7, lat: 19.0896, lon: 72.8656 },
  VTZ: { lamin: 17.0, lomin: 82.4, lamax: 18.5, lomax: 84.0, lat: 17.7212, lon: 83.2245 },
};

let telemetryCache: { data: TelemetryAircraft[]; source: 'LIVE_OPENSKY' | 'SIMULATED_FALLBACK'; fetchedAt: number } | null = null;
const TELEMETRY_CACHE_MS = 30_000;

export async function fetchAircraftTelemetry(airportFilter?: AirportCode): Promise<{
  aircraft: TelemetryAircraft[];
  data_source: 'LIVE_OPENSKY' | 'SIMULATED_FALLBACK';
  last_updated: string;
  warning: string | null;
}> {
  if (telemetryCache && Date.now() - telemetryCache.fetchedAt < TELEMETRY_CACHE_MS) {
    const filtered = airportFilter
      ? telemetryCache.data.filter((a) => a.airport_code === airportFilter)
      : telemetryCache.data;
    return {
      aircraft: filtered,
      data_source: telemetryCache.source,
      last_updated: new Date(telemetryCache.fetchedAt).toISOString(),
      warning:
        telemetryCache.source === 'SIMULATED_FALLBACK'
          ? 'OpenSky live feed unavailable or unconfigured — displaying clearly labelled simulated academic telemetry.'
          : null,
    };
  }

  const db = getDb();
  const started = Date.now();
  const flights = db
    .prepare(
      `SELECT f.flight_number, f.airport_code, f.status, a.icao24
       FROM flights f JOIN aircraft a ON f.aircraft_id = a.id`
    )
    .all() as Array<{ flight_number: string; airport_code: AirportCode; status: string; icao24: string }>;

  const icaoToFlight = new Map<string, string>();
  for (const f of flights) {
    icaoToFlight.set(f.icao24.toLowerCase(), f.flight_number);
  }

  // Attempt live OpenSky Network query only if explicitly configured to avoid container rate-limit stalls
  const clientId = process.env.OPENSKY_CLIENT_ID?.trim();
  const clientSecret = process.env.OPENSKY_CLIENT_SECRET?.trim();

  if (clientId && clientSecret) {
    try {
      const headers: Record<string, string> = {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      };
      const results: TelemetryAircraft[] = [];
      const airports: AirportCode[] = ['HYD', 'BOM', 'VTZ'];
      for (const ap of airports) {
        const b = AIRPORT_BOXES[ap];
        const url = `https://opensky-network.org/api/states/all?lamin=${b.lamin}&lomin=${b.lomin}&lamax=${b.lamax}&lomax=${b.lomax}`;
        const resp = await fetch(url, { headers, signal: AbortSignal.timeout(4500) });
        if (!resp.ok) throw new Error(`OpenSky HTTP ${resp.status}`);
        const payload = (await resp.json()) as { states?: Array<Array<string | number | boolean | null>> };
        const states = (payload.states || []).slice(0, 8);
        for (const s of states) {
          const icao24 = String(s[0] || '').toLowerCase();
          const callsign = String(s[1] || 'UNKNOWN').trim();
          const lon = Number(s[5]);
          const lat = Number(s[6]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          results.push({
            icao24,
            callsign: callsign || icao24.toUpperCase(),
            matched_flight_number: icaoToFlight.get(icao24) || null,
            airport_code: ap,
            latitude: lat,
            longitude: lon,
            altitude_m: Math.round(Number(s[7] || s[13] || 0)),
            velocity_ms: Math.round(Number(s[9] || 0)),
            heading_deg: Math.round(Number(s[10] || 0)),
            on_ground: Boolean(s[8]),
            data_source: 'LIVE_OPENSKY',
            last_updated: new Date().toISOString(),
          });
        }
      }
      if (results.length > 0) {
        telemetryCache = { data: results, source: 'LIVE_OPENSKY', fetchedAt: Date.now() };
        db.prepare(
          'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
        ).run('OPENSKY_TELEMETRY', 'LIVE', 'OK', Date.now() - started, `Fetched ${results.length} live state vectors.`);
        return {
          aircraft: airportFilter ? results.filter((r) => r.airport_code === airportFilter) : results,
          data_source: 'LIVE_OPENSKY',
          last_updated: new Date().toISOString(),
          warning: null,
        };
      }
    } catch {
      db.prepare(
        'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
      ).run('OPENSKY_TELEMETRY', 'SIMULATED_FALLBACK', 'DEGRADED', Date.now() - started, 'OpenSky live request failed; switched to labelled simulated telemetry.');
    }
  }

  // Deterministic simulated telemetry positioned around HYD, BOM, VTZ (clearly labelled SIMULATED_FALLBACK)
  const nowIso = new Date().toISOString();
  const phase = (Date.now() / 60_000) % 360;
  const simulated: TelemetryAircraft[] = flights.map((f, idx) => {
    const center = AIRPORT_BOXES[f.airport_code];
    const angle = ((idx * 53 + phase * 3) * Math.PI) / 180;
    const radius = f.status === 'DELAYED' || f.status === 'CANCELLED' ? 0.015 : 0.22 + (idx % 3) * 0.14;
    const onGround = f.status === 'CANCELLED' || idx % 3 === 0;
    return {
      icao24: f.icao24,
      callsign: `${f.flight_number} (SIM)`,
      matched_flight_number: f.flight_number,
      airport_code: f.airport_code,
      latitude: Number((center.lat + Math.sin(angle) * radius).toFixed(4)),
      longitude: Number((center.lon + Math.cos(angle) * radius).toFixed(4)),
      altitude_m: onGround ? 0 : 3200 + (idx % 5) * 1450,
      velocity_ms: onGround ? 0 : 185 + (idx % 4) * 28,
      heading_deg: Math.round((idx * 47 + 90) % 360),
      on_ground: onGround,
      data_source: 'SIMULATED_FALLBACK',
      last_updated: nowIso,
    };
  });

  telemetryCache = { data: simulated, source: 'SIMULATED_FALLBACK', fetchedAt: Date.now() };
  return {
    aircraft: airportFilter ? simulated.filter((r) => r.airport_code === airportFilter) : simulated,
    data_source: 'SIMULATED_FALLBACK',
    last_updated: nowIso,
    warning:
      'OpenSky credentials not configured — showing clearly labelled simulated academic aircraft telemetry around HYD, BOM, and VTZ.',
  };
}
