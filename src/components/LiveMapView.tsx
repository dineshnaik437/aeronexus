import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { RefreshCw, Radio } from 'lucide-react';
import type { AirportCode, AirportRecord, TelemetryAircraft } from '../shared/types';
import { apiFetch } from '../lib/api';

interface TelemetryPayload {
  aircraft: TelemetryAircraft[];
  airports: AirportRecord[];
  data_source: 'LIVE_OPENSKY' | 'SIMULATED_FALLBACK';
  last_updated: string;
  warning: string | null;
}

interface LiveMapViewProps {
  selectedAirport: AirportCode | 'ALL';
}

export const LiveMapView: React.FC<LiveMapViewProps> = ({ selectedAirport }) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const fetchTelemetry = async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
      const res = await apiFetch<TelemetryPayload>(`/api/telemetry${qs}`);
      setTelemetry(res);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Unable to fetch telemetry.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTelemetry();
  }, [selectedAirport]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(fetchTelemetry, 30_000);
    return () => clearInterval(timer);
  }, [autoRefresh, selectedAirport]);

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [18.1, 78.2],
      zoom: 6,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
      maxZoom: 18,
    }).addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Render airport & aircraft markers whenever telemetry updates
  useEffect(() => {
    if (!mapRef.current || !layerGroupRef.current || !telemetry) return;
    const group = layerGroupRef.current;
    group.clearLayers();

    const esc = (v: unknown) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    for (const ap of telemetry.airports) {
      const marker = L.circleMarker([ap.latitude, ap.longitude], {
        radius: 9,
        color: '#38BDF8',
        fillColor: '#0284C7',
        fillOpacity: 0.9,
        weight: 2,
      });
      marker.bindPopup(
        `<div style="font-size:12px;line-height:1.5">
          <strong>${esc(ap.code)} — ${esc(ap.name)}</strong><br/>
          City: ${esc(ap.city)} · Terminals: ${esc(ap.terminals)}<br/>
          Coords: ${ap.latitude.toFixed(4)}, ${ap.longitude.toFixed(4)}
        </div>`
      );
      marker.addTo(group);
    }

    for (const ac of telemetry.aircraft) {
      const color = ac.on_ground ? '#D97706' : '#16A34A';
      const marker = L.circleMarker([ac.latitude, ac.longitude], {
        radius: 6,
        color,
        fillColor: color,
        fillOpacity: 0.85,
        weight: 1.5,
      });
      marker.bindPopup(
        `<div style="font-size:12px;line-height:1.5">
          <strong>${esc(ac.callsign)}</strong> (${esc(ac.icao24.toUpperCase())})<br/>
          Matched Flight: ${esc(ac.matched_flight_number || 'Unmatched')}<br/>
          Airport Sector: ${esc(ac.airport_code)}<br/>
          Alt: ${esc(ac.altitude_m)} m · Speed: ${esc(ac.velocity_ms)} m/s · Hdg: ${esc(ac.heading_deg)}°<br/>
          Source: <em>${esc(ac.data_source)}</em>
        </div>`
      );
      marker.addTo(group);
    }

    if (selectedAirport !== 'ALL') {
      const target = telemetry.airports.find((a) => a.code === selectedAirport);
      if (target) {
        mapRef.current.setView([target.latitude, target.longitude], 9, { animate: true });
      }
    } else {
      mapRef.current.setView([18.1, 78.2], 6, { animate: true });
    }
  }, [telemetry, selectedAirport]);

  return (
    <div className="space-y-6">
      {/* Explicit Data Source Header */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Radio className="w-4 h-4 text-sky-400" />
            <span>
              Telemetry Feed:{' '}
              {telemetry?.data_source === 'LIVE_OPENSKY'
                ? 'Live OpenSky Network'
                : 'Simulated Academic Telemetry Fallback'}
            </span>
          </div>
          {telemetry?.warning && <p className="text-xs text-amber-300/90">{telemetry.warning}</p>}
          {fetchError && <p className="text-xs text-red-400">{fetchError}</p>}
        </div>

        <div className="flex items-center gap-4 text-xs shrink-0">
          {telemetry && (
            <span className="font-mono-tabular text-slate-400">
              Updated {new Date(telemetry.last_updated).toLocaleTimeString()}
            </span>
          )}
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded border-slate-600 bg-[#0B1120] text-sky-500"
            />
            30s Poll
          </label>
          <button
            onClick={fetchTelemetry}
            disabled={loading}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Leaflet Interactive Map */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div ref={mapContainerRef} className="w-full h-[460px]" />
      </div>

      {/* Aircraft Telemetry Table */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-display font-semibold text-white">Tracked Aircraft State Vectors</h3>
          <span className="text-xs font-mono-tabular text-slate-400">
            {telemetry?.aircraft.length ?? 0} aircraft
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2.5 px-4 font-medium">Callsign</th>
                <th className="py-2.5 px-4 font-medium">ICAO24</th>
                <th className="py-2.5 px-4 font-medium">Matched Flight</th>
                <th className="py-2.5 px-4 font-medium">Sector</th>
                <th className="py-2.5 px-4 font-medium text-right">Lat / Lon</th>
                <th className="py-2.5 px-4 font-medium text-right">Altitude</th>
                <th className="py-2.5 px-4 font-medium text-right">Velocity</th>
                <th className="py-2.5 px-4 font-medium">State</th>
                <th className="py-2.5 px-4 font-medium">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(telemetry?.aircraft || []).map((ac) => (
                <tr key={`${ac.icao24}-${ac.callsign}`} className="hover:bg-slate-800/30">
                  <td className="py-2.5 px-4 font-mono-tabular font-medium text-white">{ac.callsign}</td>
                  <td className="py-2.5 px-4 font-mono-tabular text-slate-400">{ac.icao24.toUpperCase()}</td>
                  <td className="py-2.5 px-4 font-mono-tabular text-sky-400">{ac.matched_flight_number || '—'}</td>
                  <td className="py-2.5 px-4 font-mono-tabular text-slate-200">{ac.airport_code}</td>
                  <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-300">
                    {ac.latitude.toFixed(3)}, {ac.longitude.toFixed(3)}
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-300">{ac.altitude_m} m</td>
                  <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-300">{ac.velocity_ms} m/s</td>
                  <td className={`py-2.5 px-4 font-medium ${ac.on_ground ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {ac.on_ground ? 'On Ground' : 'Airborne'}
                  </td>
                  <td className="py-2.5 px-4 text-slate-400">
                    {ac.data_source === 'LIVE_OPENSKY' ? 'Live OpenSky' : 'Simulated'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
