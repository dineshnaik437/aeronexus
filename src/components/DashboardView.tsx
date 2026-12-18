import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { AlertTriangle, CloudRain, ArrowRight, RefreshCw } from 'lucide-react';
import type { WeatherCondition } from '../shared/types';

export interface DashboardPayload {
  kpis: {
    total_flights: number;
    on_time_flights: number;
    delayed_flights: number;
    cancelled_flights: number;
    diverted_flights: number;
    active_disruptions: number;
    affected_passengers: number;
    available_gates: number;
    total_gates: number;
    standby_crew: number;
    total_crew: number;
    active_recovery_plans: number;
  };
  flight_status_chart: Array<{ name: string; value: number; fill: string }>;
  severity_chart: Array<{ name: string; count: number }>;
  weather: WeatherCondition[];
  recent_disruptions: Array<{
    id: number;
    disruption_code: string;
    airport_code: string;
    flight_number: string;
    disruption_type: string;
    severity: string;
    delay_minutes: number;
    affected_passengers: number;
    status: string;
    recovery_plan_id: number | null;
  }>;
  recent_recovery_plans: Array<{
    id: number;
    disruption_code: string;
    flight_number: string;
    airport_code: string;
    severity: string;
    summary: string;
    model_used: string;
    fallback_activated: number;
    approval_status: string;
    created_at: string;
  }>;
  recent_agent_runs: Array<{
    workflow_run_id: string;
    disruption_code: string;
    flight_number: string;
    agent_name: string;
    step_order: number;
    status: string;
    duration_ms: number;
  }>;
  integration_warnings: string[];
  data_source: string;
  last_updated: string;
}

interface DashboardViewProps {
  data: DashboardPayload | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (tab: string, focusId?: number) => void;
}

function severityColor(sev: string): string {
  if (sev === 'CRITICAL' || sev === 'CANCELLATION') return 'text-red-400';
  if (sev === 'MAJOR' || sev === 'DIVERSION') return 'text-amber-400';
  if (sev === 'MODERATE') return 'text-sky-400';
  return 'text-emerald-400';
}

function approvalColor(status: string): string {
  if (status === 'APPROVED') return 'text-emerald-400';
  if (status === 'REJECTED') return 'text-red-400';
  return 'text-amber-400';
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  data,
  loading,
  onRefresh,
  onNavigate,
}) => {
  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 bg-[#111827] border border-slate-800 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-[#111827] border border-slate-800 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800 rounded-lg text-center">
        <p className="text-sm text-slate-400">No operational telemetry loaded.</p>
        <button
          onClick={onRefresh}
          className="mt-4 px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white text-sm rounded-md"
        >
          Retry Sync
        </button>
      </div>
    );
  }

  const k = data.kpis;
  const kpiCards = [
    { label: 'Total Flights', value: k.total_flights, sub: `${k.on_time_flights} on time`, tone: 'text-white' },
    { label: 'Delayed Flights', value: k.delayed_flights, sub: `${k.cancelled_flights} cancelled · ${k.diverted_flights} diverted`, tone: k.delayed_flights > 0 ? 'text-amber-400' : 'text-emerald-400' },
    { label: 'Active Disruptions', value: k.active_disruptions, sub: `${k.affected_passengers} passengers impacted`, tone: k.active_disruptions > 0 ? 'text-red-400' : 'text-emerald-400' },
    { label: 'Available Gates', value: `${k.available_gates}/${k.total_gates}`, sub: 'Compatible bays ready', tone: 'text-sky-400' },
    { label: 'Standby Crew / Plans', value: `${k.standby_crew}/${k.total_crew}`, sub: `${k.active_recovery_plans} pending approval`, tone: 'text-emerald-400' },
  ];

  return (
    <div className="space-y-8">
      {/* Data provenance & integration warnings */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-800">
        <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
          <span className="text-slate-200 font-medium">Digital Twin Source: Simulated Academic Dataset</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono-tabular">Updated {new Date(data.last_updated).toLocaleTimeString()}</span>
          <span aria-hidden="true">·</span>
          <span>Human approval enforced on all recovery actions</span>
        </div>
        <button
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Telemetry
        </button>
      </div>

      {/* 5-Column KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {kpiCards.map((item) => (
          <div key={item.label} className="bg-[#111827] border border-slate-800 rounded-lg p-5">
            <div className="text-xs text-slate-400">{item.label}</div>
            <div className={`mt-2 text-3xl font-display font-bold font-mono-tabular ${item.tone}`}>
              {item.value}
            </div>
            <div className="mt-1.5 text-xs text-slate-400">{item.sub}</div>
          </div>
        ))}
      </div>

      {/* Weather Conditions Strip for HYD / BOM / VTZ */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-display font-semibold text-white">Airport Weather Inputs</h2>
          <span className="text-xs text-slate-400">Disruption input only · Not a flight-safety clearance</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {data.weather.map((w) => (
            <div key={w.airport_code} className="bg-[#111827] border border-slate-800 rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="font-display font-semibold text-white">
                  {w.airport_code} <span className="text-xs font-normal text-slate-400">· {w.condition}</span>
                </div>
                <span
                  className={`text-xs font-medium ${
                    w.disruption_risk === 'HIGH'
                      ? 'text-red-400'
                      : w.disruption_risk === 'MODERATE'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                  }`}
                >
                  {w.disruption_risk} Risk
                </span>
              </div>
              <div className="mt-3 flex items-center gap-4 text-xs font-mono-tabular text-slate-300">
                <span>{w.temperature_c}°C</span>
                <span aria-hidden="true" className="text-slate-600">/</span>
                <span>Wind {w.wind_speed_kmh} km/h</span>
                <span aria-hidden="true" className="text-slate-600">/</span>
                <span>Vis {w.visibility_km} km</span>
              </div>
              {w.advisory && (
                <div className="mt-2.5 text-xs text-amber-300/90 flex items-start gap-1.5">
                  <CloudRain className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>{w.advisory}</span>
                </div>
              )}
              <div className="mt-2 text-[11px] text-slate-500">
                Source: {w.data_source === 'LIVE_OPENWEATHER' ? 'Live OpenWeatherMap' : 'Simulated Meteorological Fallback'}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Analytics Row: Flight Status & Severity Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#111827] border border-slate-800 rounded-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-display font-semibold text-white">Flight Operational Status</h2>
            <button
              onClick={() => onNavigate('flights')}
              className="text-xs text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
            >
              All Flights <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="h-56 flex items-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data.flight_status_chart.filter((d) => d.value > 0)}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={82}
                  paddingAngle={2}
                >
                  {data.flight_status_chart
                    .filter((d) => d.value > 0)
                    .map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0F172A',
                    borderColor: '#334155',
                    fontSize: '12px',
                    color: '#F1F5F9',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="w-40 space-y-2.5 text-xs shrink-0">
              {data.flight_status_chart.map((item) => (
                <div key={item.name} className="flex items-center justify-between">
                  <span className="text-slate-300">{item.name}</span>
                  <span className="font-mono-tabular font-semibold text-white">{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-display font-semibold text-white">Disruptions by Severity Tier</h2>
            <button
              onClick={() => onNavigate('disruptions')}
              className="text-xs text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
            >
              Simulate Disruption <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.severity_chart} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <XAxis dataKey="name" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                  contentStyle={{
                    backgroundColor: '#0F172A',
                    borderColor: '#334155',
                    fontSize: '12px',
                    color: '#F1F5F9',
                  }}
                />
                <Bar dataKey="count" fill="#38BDF8" radius={[3, 3, 0, 0]} maxBarSize={36} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Recent Disruptions & Recovery Recommendations */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-[#111827] border border-slate-800 rounded-lg">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-display font-semibold text-white">Recent Disruption Activity</h2>
            <button
              onClick={() => onNavigate('disruptions')}
              className="text-xs text-sky-400 hover:text-sky-300"
            >
              Manage All
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 px-4 font-medium">ID</th>
                  <th className="py-2.5 px-4 font-medium">Flight</th>
                  <th className="py-2.5 px-4 font-medium">Severity</th>
                  <th className="py-2.5 px-4 font-medium text-right">Delay</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {data.recent_disruptions.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-200">{d.disruption_code}</td>
                    <td className="py-2.5 px-4 text-white font-medium">
                      <span className="font-mono-tabular">{d.flight_number}</span>{' '}
                      <span className="text-slate-400">· {d.airport_code}</span>
                    </td>
                    <td className={`py-2.5 px-4 font-medium ${severityColor(d.severity)}`}>{d.severity}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-300">
                      {d.delay_minutes > 0 ? `+${d.delay_minutes}m` : d.disruption_type}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        onClick={() =>
                          d.recovery_plan_id
                            ? onNavigate('recovery', d.recovery_plan_id)
                            : onNavigate('agents', d.id)
                        }
                        className="text-sky-400 hover:text-sky-300 whitespace-nowrap"
                      >
                        {d.recovery_plan_id ? 'Review Plan' : 'Run Agents'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-lg">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-display font-semibold text-white">Recent Recovery Recommendations</h2>
            <button
              onClick={() => onNavigate('recovery')}
              className="text-xs text-sky-400 hover:text-sky-300"
            >
              Recovery Centre
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {data.recent_recovery_plans.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No recovery plans generated yet. Run the six-agent workflow on any disruption.
              </div>
            ) : (
              data.recent_recovery_plans.map((p) => (
                <div
                  key={p.id}
                  onClick={() => onNavigate('recovery', p.id)}
                  className="p-4 hover:bg-slate-800/30 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="font-medium text-white">
                      <span className="font-mono-tabular">{p.disruption_code}</span> ·{' '}
                      <span className="font-mono-tabular">{p.flight_number}</span> ({p.airport_code})
                    </div>
                    <span className={`font-medium ${approvalColor(p.approval_status)}`}>
                      {p.approval_status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400 line-clamp-2">{p.summary}</p>
                  <div className="mt-2 text-[11px] text-slate-500 font-mono-tabular">
                    Model: {p.model_used} {p.fallback_activated ? '· Fallback Active' : '· Primary LLM'}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Integration Status Notice (Only when optional credentials are absent) */}
      {data.integration_warnings.length > 0 && (
        <div className="bg-[#111827] border border-slate-800 rounded-lg p-5">
          <div className="flex items-center gap-2 text-xs font-medium text-amber-400 mb-2">
            <AlertTriangle className="w-4 h-4" />
            Optional External Integration Mode Notice
          </div>
          <ul className="space-y-1 text-xs text-slate-400">
            {data.integration_warnings.map((w, idx) => (
              <li key={idx}>• {w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
