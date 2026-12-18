import React, { useEffect, useState } from 'react';
import { Search, Zap } from 'lucide-react';
import type { AirportCode, FlightRecord } from '../shared/types';
import { apiFetch } from '../lib/api';

interface FlightsViewProps {
  selectedAirport: AirportCode | 'ALL';
  onQuickSimulate: (flight: FlightRecord) => void;
}

export const FlightsView: React.FC<FlightsViewProps> = ({ selectedAirport, onQuickSimulate }) => {
  const [flights, setFlights] = useState<FlightRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [dataSource, setDataSource] = useState('SIMULATED_DIGITAL_TWIN');
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [loading, setLoading] = useState(true);

  const loadFlights = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedAirport !== 'ALL') params.set('airport', selectedAirport);
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      const res = await apiFetch<{ flights: FlightRecord[]; data_source: string; last_updated: string }>(
        `/api/flights?${params.toString()}`
      );
      setFlights(res.flights);
      setDataSource(res.data_source);
      setLastUpdated(res.last_updated);
    } catch {
      // Unauthorized responses redirect via api.ts handler
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadFlights();
  }, [selectedAirport, statusFilter]);

  const filtered = search.trim()
    ? flights.filter(
        (f) =>
          f.flight_number.toLowerCase().includes(search.toLowerCase()) ||
          f.airline.toLowerCase().includes(search.toLowerCase()) ||
          f.origin_code.toLowerCase().includes(search.toLowerCase()) ||
          f.destination_code.toLowerCase().includes(search.toLowerCase())
      )
    : flights;

  const statusTone = (status: string) => {
    if (status === 'ON_TIME') return 'text-emerald-400';
    if (status === 'DELAYED') return 'text-amber-400';
    if (status === 'CANCELLED') return 'text-red-400';
    return 'text-sky-400';
  };

  return (
    <div className="space-y-6">
      {/* Filter Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search flight, airline, or route..."
            className="w-full pl-9 pr-3 py-2 bg-[#111827] border border-slate-800 rounded-md text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#111827] border border-slate-800 rounded-md">
          {['ALL', 'ON_TIME', 'DELAYED', 'CANCELLED', 'DIVERTED'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {st === 'ALL' ? 'All' : st.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {/* Data Source Provenance Line */}
      <div className="text-xs text-slate-400 flex items-center gap-2">
        <span>Schedule Provider: {dataSource === 'SIMULATED_DIGITAL_TWIN' ? 'Simulated Digital Twin' : dataSource}</span>
        {lastUpdated && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">Synced {new Date(lastUpdated).toLocaleTimeString()}</span>
          </>
        )}
      </div>

      {/* High-Density Flight Table */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-3 px-4 font-medium">Flight</th>
                <th className="py-3 px-4 font-medium">Airline</th>
                <th className="py-3 px-4 font-medium">Route</th>
                <th className="py-3 px-4 font-medium">Airport</th>
                <th className="py-3 px-4 font-medium">Gate</th>
                <th className="py-3 px-4 font-medium">Scheduled</th>
                <th className="py-3 px-4 font-medium">Estimated</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Delay</th>
                <th className="py-3 px-4 font-medium">Aircraft</th>
                <th className="py-3 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-slate-400">
                    Loading flight schedules...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-slate-400">
                    No flights match the selected filters.
                  </td>
                </tr>
              ) : (
                filtered.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-mono-tabular font-semibold text-white">{f.flight_number}</td>
                    <td className="py-3 px-4 text-slate-300">{f.airline}</td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-200">
                      {f.origin_code} → {f.destination_code}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-300">{f.airport_code}</td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-300">
                      {f.gate_number ? `${f.gate_number} (${f.terminal})` : 'TBD'}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-400">
                      {new Date(f.scheduled_departure).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-white">
                      {new Date(f.estimated_departure).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className={`py-3 px-4 font-medium ${statusTone(f.status)}`}>
                      {f.status.replace('_', ' ')}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-right text-slate-200">
                      {f.delay_minutes > 0 ? `+${f.delay_minutes}m` : '0m'}
                    </td>
                    <td className="py-3 px-4 text-slate-400">
                      {f.aircraft_registration} · {f.aircraft_model}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        onClick={() => onQuickSimulate(f)}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 whitespace-nowrap"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        Simulate
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
