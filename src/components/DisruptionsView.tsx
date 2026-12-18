import React, { useEffect, useState } from 'react';
import { Play, Zap, ArrowRight, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { AirportCode, DisruptionRecord, DisruptionType, FlightRecord } from '../shared/types';
import { apiFetch } from '../lib/api';

interface DisruptionsViewProps {
  selectedAirport: AirportCode | 'ALL';
  prefillFlight: FlightRecord | null;
  onClearPrefill: () => void;
  onWorkflowCompleted: (disruptionId: number, recoveryPlanId: number | null) => void;
  onOpenRecovery: (planId: number) => void;
  onOpenPipeline: (disruptionId: number) => void;
}

export const DisruptionsView: React.FC<DisruptionsViewProps> = ({
  selectedAirport,
  prefillFlight,
  onClearPrefill,
  onWorkflowCompleted,
  onOpenRecovery,
  onOpenPipeline,
}) => {
  const [disruptions, setDisruptions] = useState<DisruptionRecord[]>([]);
  const [flights, setFlights] = useState<FlightRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Simulator form state
  const [flightId, setFlightId] = useState<number>(0);
  const [disruptionType, setDisruptionType] = useState<DisruptionType>('DELAY');
  const [delayMinutes, setDelayMinutes] = useState<number>(90);
  const [cause, setCause] = useState<string>('Simulated inbound aircraft rotation delay & terminal gate turnaround congestion');
  const [runWorkflowNow, setRunWorkflowNow] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState(false);
  const [runningId, setRunningId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
      const [dRes, fRes] = await Promise.all([
        apiFetch<{ disruptions: DisruptionRecord[] }>(`/api/disruptions${qs}`),
        apiFetch<{ flights: FlightRecord[] }>('/api/flights'),
      ]);
      setDisruptions(dRes.disruptions);
      setFlights(fRes.flights);
      if (prefillFlight) {
        setFlightId(prefillFlight.id);
        onClearPrefill();
      } else if (flightId === 0 && fRes.flights.length > 0) {
        const ai101 = fRes.flights.find((f) => f.flight_number === 'AI101');
        setFlightId(ai101 ? ai101.id : fRes.flights[0].id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load disruptions.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedAirport]);

  useEffect(() => {
    if (prefillFlight) {
      setFlightId(prefillFlight.id);
      onClearPrefill();
    }
  }, [prefillFlight]);

  const applyPreset = (
    type: DisruptionType,
    mins: number,
    presetCause: string,
    preferAI101 = false
  ) => {
    setDisruptionType(type);
    setDelayMinutes(mins);
    setCause(presetCause);
    if (preferAI101) {
      const ai101 = flights.find((f) => f.flight_number === 'AI101');
      if (ai101) setFlightId(ai101.id);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flightId) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        disruption_id: number;
        disruption_code: string;
        severity: string;
        workflow: { recovery_plan_id: number | null } | null;
      }>('/api/disruptions/simulate', {
        method: 'POST',
        body: JSON.stringify({
          flight_id: flightId,
          disruption_type: disruptionType,
          delay_minutes:
            disruptionType === 'CANCELLATION'
              ? 0
              : Math.max(0, Math.min(1440, Math.round(Number.isFinite(delayMinutes) ? delayMinutes : 0))),
          cause,
          is_simulation: true,
          run_workflow: runWorkflowNow,
        }),
      });
      setFeedback({
        type: 'ok',
        text: `Recorded ${res.disruption_code} (${res.severity}).${
          res.workflow ? ' Six-agent workflow completed and recovery plan queued for human approval.' : ''
        }`,
      });
      await loadData();
      if (res.workflow) {
        onWorkflowCompleted(res.disruption_id, res.workflow.recovery_plan_id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Simulation failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRunWorkflow = async (disruptionId: number) => {
    setRunningId(disruptionId);
    setFeedback(null);
    try {
      const res = await apiFetch<{ disruption_code: string; recovery_plan_id: number | null }>(
        '/api/agents/run',
        {
          method: 'POST',
          body: JSON.stringify({ disruption_id: disruptionId }),
        }
      );
      setFeedback({
        type: 'ok',
        text: `Six-agent StateGraph completed for ${res.disruption_code}. Recovery plan generated.`,
      });
      await loadData();
      onWorkflowCompleted(disruptionId, res.recovery_plan_id);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to execute workflow.' });
    } finally {
      setRunningId(null);
    }
  };

  const severityTone = (sev: string) => {
    if (sev === 'CRITICAL' || sev === 'CANCELLATION') return 'text-red-400';
    if (sev === 'MAJOR' || sev === 'DIVERSION') return 'text-amber-400';
    if (sev === 'MODERATE') return 'text-sky-400';
    return 'text-emerald-400';
  };

  return (
    <div className="space-y-8">
      {/* What-If Disruption Simulator Panel */}
      <section className="bg-[#111827] border border-slate-800 rounded-lg p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-display font-semibold text-white">
              What-If Disruption Simulator
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Inject simulated flight delays, cancellations, diversions, or weather disruptions and persist to the digital twin.
            </p>
          </div>
          <span className="text-xs text-slate-400">
            Thresholds: Normal &lt;15m · Minor 15–29m · Moderate 30–59m · Major 60–119m · Critical ≥120m
          </span>
        </div>

        {/* Quick Scenario Presets */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              applyPreset(
                'DELAY',
                90,
                'Reference scenario: HYD AI101 90-minute inbound turnaround delay causing Gate G12 conflict and crew duty alert',
                true
              )
            }
            className="px-3 py-1.5 text-xs bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-300 rounded-md whitespace-nowrap"
          >
            AI101 HYD · 90m Major Delay
          </button>
          <button
            type="button"
            onClick={() => applyPreset('DELAY', 30, 'Moderate 30-minute boarding & pushback congestion')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            30m Delay
          </button>
          <button
            type="button"
            onClick={() => applyPreset('DELAY', 60, 'Major 60-minute technical maintenance check')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            60m Delay
          </button>
          <button
            type="button"
            onClick={() => applyPreset('DELAY', 120, 'Critical 120-minute aircraft swap & crew duty limit risk')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            120m Critical
          </button>
          <button
            type="button"
            onClick={() => applyPreset('CANCELLATION', 0, 'Unscheduled AOG technical cancellation requiring full reaccommodation')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            Cancellation
          </button>
          <button
            type="button"
            onClick={() => applyPreset('DIVERSION', 95, 'En-route weather diversion to alternate airport sector')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            Diversion
          </button>
          <button
            type="button"
            onClick={() => applyPreset('WEATHER', 75, 'Severe convective storm cell & runway crosswind spacing delay')}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            Weather Disruption
          </button>
        </div>

        <form onSubmit={handleSimulate} className="mt-5 grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1.5">Target Flight</label>
            <select
              value={flightId}
              onChange={(e) => setFlightId(Number(e.target.value))}
              className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
            >
              {flights.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.flight_number} ({f.airport_code}: {f.origin_code}→{f.destination_code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">Disruption Type</label>
            <select
              value={disruptionType}
              onChange={(e) => setDisruptionType(e.target.value as DisruptionType)}
              className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
            >
              <option value="DELAY">Flight Delay</option>
              <option value="CANCELLATION">Cancellation</option>
              <option value="DIVERSION">Diversion</option>
              <option value="WEATHER">Weather Disruption</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">Simulated Delay (Minutes)</label>
            <input
              type="number"
              min={0}
              max={1440}
              disabled={disruptionType === 'CANCELLATION'}
              value={disruptionType === 'CANCELLATION' ? 0 : delayMinutes}
              onChange={(e) => setDelayMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm font-mono-tabular text-white disabled:opacity-50 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting}
              className="w-full px-4 py-2 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Zap className="w-4 h-4" />
              {submitting ? 'Executing...' : 'Trigger Simulation'}
            </button>
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs text-slate-300 mb-1.5">Operational Cause / Notes</label>
            <input
              type="text"
              required
              minLength={3}
              value={cause}
              onChange={(e) => setCause(e.target.value)}
              className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-end pb-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={runWorkflowNow}
                onChange={(e) => setRunWorkflowNow(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B1120] text-sky-500"
              />
              Auto-run 6-Agent Workflow
            </label>
          </div>
        </form>

        {feedback && (
          <div
            className={`mt-4 p-3 rounded-md border text-xs flex items-center gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/50 border-emerald-800/70 text-emerald-200'
                : 'bg-red-950/50 border-red-800/70 text-red-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Disruptions Registry Table */}
      <section className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-display font-semibold text-white">Active & Simulated Disruptions</h3>
          <span className="text-xs font-mono-tabular text-slate-400">{disruptions.length} records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-3 px-4 font-medium">Disruption ID</th>
                <th className="py-3 px-4 font-medium">Airport</th>
                <th className="py-3 px-4 font-medium">Flight</th>
                <th className="py-3 px-4 font-medium">Type</th>
                <th className="py-3 px-4 font-medium">Severity</th>
                <th className="py-3 px-4 font-medium text-right">Delay</th>
                <th className="py-3 px-4 font-medium text-right">Passengers</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Workflow / Plan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    Loading disruptions...
                  </td>
                </tr>
              ) : (
                disruptions.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono-tabular font-semibold text-white">
                      {d.disruption_code}
                      {d.is_simulation === 1 && <span className="ml-1.5 text-[11px] font-normal text-slate-400">· Sim</span>}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-200">{d.airport_code}</td>
                    <td className="py-3 px-4 font-mono-tabular text-white">{d.flight_number}</td>
                    <td className="py-3 px-4 text-slate-300">{d.disruption_type}</td>
                    <td className={`py-3 px-4 font-medium ${severityTone(d.severity)}`}>{d.severity}</td>
                    <td className="py-3 px-4 font-mono-tabular text-right text-slate-200">
                      {d.delay_minutes > 0 ? `+${d.delay_minutes}m` : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-right text-slate-200">{d.affected_passengers}</td>
                    <td className="py-3 px-4 text-slate-300">{d.status.replace('_', ' ')}</td>
                    <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                      <button
                        onClick={() => handleRunWorkflow(d.id)}
                        disabled={runningId === d.id}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {runningId === d.id ? 'Running...' : 'Run 6 Agents'}
                      </button>
                      <button
                        onClick={() => onOpenPipeline(d.id)}
                        className="text-slate-300 hover:text-white"
                      >
                        Trace
                      </button>
                      {d.recovery_plan_id && (
                        <button
                          onClick={() => onOpenRecovery(d.recovery_plan_id!)}
                          className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                        >
                          Plan <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
