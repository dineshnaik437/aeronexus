import React, { useEffect, useState } from 'react';
import { Play, CheckCircle2, XCircle, Clock, ArrowRight, ChevronDown, ChevronRight } from 'lucide-react';
import type { AgentExecutionRecord, DisruptionRecord } from '../shared/types';
import { apiFetch } from '../lib/api';

interface AgentPipelineViewProps {
  focusDisruptionId: number | null;
  onOpenRecovery: (planId: number) => void;
}

const SIX_AGENT_ORDER = [
  { step: 1, name: 'Flight Delay Agent', role: 'Schedule & Weather Severity Analysis' },
  { step: 2, name: 'Passenger Agent', role: 'Manifest, Connections & Rebooking' },
  { step: 3, name: 'Gate Agent', role: 'Overlap Conflicts & Aircraft Class Match' },
  { step: 4, name: 'Baggage Agent', role: 'Simulated Sortation & Transfer Risks' },
  { step: 5, name: 'Crew Agent', role: 'Academic Duty-Time & Standby Match' },
  { step: 6, name: 'Resolution Agent', role: 'Groq Synthesis + Deterministic Guardrails' },
];

export const AgentPipelineView: React.FC<AgentPipelineViewProps> = ({
  focusDisruptionId,
  onOpenRecovery,
}) => {
  const [disruptions, setDisruptions] = useState<DisruptionRecord[]>([]);
  const [selectedDisruptionId, setSelectedDisruptionId] = useState<number>(focusDisruptionId || 0);
  const [workflowRunId, setWorkflowRunId] = useState<string | null>(null);
  const [steps, setSteps] = useState<AgentExecutionRecord[]>([]);
  const [expandedStep, setExpandedStep] = useState<number | null>(6);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ disruptions: DisruptionRecord[] }>('/api/disruptions')
      .then((res) => {
        setDisruptions(res.disruptions);
        if (focusDisruptionId) {
          setSelectedDisruptionId(focusDisruptionId);
        } else if (res.disruptions.length > 0 && selectedDisruptionId === 0) {
          setSelectedDisruptionId(res.disruptions[0].id);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load disruptions.'));
  }, [focusDisruptionId]);

  const loadStatus = async (disId: number) => {
    if (!disId) return;
    try {
      const res = await apiFetch<{ workflow_run_id: string | null; steps: AgentExecutionRecord[] }>(
        `/api/agents/status/${disId}`
      );
      setWorkflowRunId(res.workflow_run_id);
      setSteps(res.steps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pipeline status.');
    }
  };

  useEffect(() => {
    if (selectedDisruptionId) {
      loadStatus(selectedDisruptionId);
    }
  }, [selectedDisruptionId]);

  const handleRunPipeline = async () => {
    if (!selectedDisruptionId) return;
    setRunning(true);
    setError(null);
    try {
      await apiFetch('/api/agents/run', {
        method: 'POST',
        body: JSON.stringify({ disruption_id: selectedDisruptionId }),
      });
      await loadStatus(selectedDisruptionId);
      setExpandedStep(6);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pipeline run failed.');
    } finally {
      setRunning(false);
    }
  };

  const selectedDisruption = disruptions.find((d) => d.id === selectedDisruptionId);
  const step6Output = steps.find((s) => s.step_order === 6)?.output_json as
    | { recovery_plan_id?: number; model_info?: { model_used: string; fallback_activated: boolean; fallback_reason: string | null } }
    | undefined;

  return (
    <div className="space-y-6">
      {/* Control Strip */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <label className="text-xs font-medium text-slate-400 whitespace-nowrap">Disruption Context</label>
          <select
            value={selectedDisruptionId}
            onChange={(e) => setSelectedDisruptionId(Number(e.target.value))}
            className="px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
          >
            {disruptions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.disruption_code} · {d.flight_number} ({d.airport_code}) — {d.severity}
              </option>
            ))}
          </select>
          {workflowRunId && (
            <span className="text-xs font-mono-tabular text-slate-400">Run {workflowRunId}</span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {step6Output?.recovery_plan_id && (
            <button
              onClick={() => onOpenRecovery(step6Output.recovery_plan_id!)}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              Inspect Recovery Plan <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={handleRunPipeline}
            disabled={running || !selectedDisruptionId}
            className="px-4 py-2 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? 'Executing 6-Agent Graph...' : 'Run Six-Agent Workflow'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-md bg-red-950/50 border border-red-800/70 text-xs text-red-200">{error}</div>
      )}

      {/* Sequential 6-Stage Graph Visual */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-3">
        {SIX_AGENT_ORDER.map((meta) => {
          const rec = steps.find((s) => s.step_order === meta.step);
          const status = running ? 'RUNNING' : rec?.status || 'PENDING';
          const isSelected = expandedStep === meta.step;
          return (
            <button
              key={meta.step}
              type="button"
              onClick={() => setExpandedStep(isSelected ? null : meta.step)}
              className={`text-left p-4 rounded-lg border transition-colors ${
                isSelected
                  ? 'bg-[#172236] border-sky-500'
                  : 'bg-[#111827] border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-tabular text-slate-400">0{meta.step}</span>
                {status === 'COMPLETED' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : status === 'FAILED' ? (
                  <XCircle className="w-4 h-4 text-red-400" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-400" />
                )}
              </div>
              <div className="mt-2 font-display font-semibold text-sm text-white">{meta.name}</div>
              <div className="mt-1 text-[11px] text-slate-400 leading-snug">{meta.role}</div>
              <div className="mt-3 pt-2.5 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono-tabular">
                <span
                  className={
                    status === 'COMPLETED'
                      ? 'text-emerald-400'
                      : status === 'FAILED'
                        ? 'text-red-400'
                        : 'text-amber-400'
                  }
                >
                  {status}
                </span>
                <span className="text-slate-400">{rec ? `${rec.duration_ms} ms` : '—'}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Model Provenance Bar */}
      {step6Output?.model_info && (
        <div className="bg-[#111827] border border-slate-800 rounded-lg px-5 py-3.5 text-xs flex flex-wrap items-center gap-3 text-slate-300">
          <span className="font-medium text-white">Resolution Engine:</span>
          <span className="font-mono-tabular text-sky-400">{step6Output.model_info.model_used}</span>
          <span aria-hidden="true">·</span>
          <span>
            Fallback Activated:{' '}
            <strong className={step6Output.model_info.fallback_activated ? 'text-amber-400' : 'text-emerald-400'}>
              {step6Output.model_info.fallback_activated ? 'Yes' : 'No'}
            </strong>
          </span>
          {step6Output.model_info.fallback_reason && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-slate-400">{step6Output.model_info.fallback_reason}</span>
            </>
          )}
        </div>
      )}

      {/* Structured Agent Outputs Accordion */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg divide-y divide-slate-800">
        <div className="px-5 py-4 flex items-center justify-between">
          <h3 className="text-sm font-display font-semibold text-white">
            Shared AgentState & Structured Outputs
            {selectedDisruption ? ` — ${selectedDisruption.disruption_code}` : ''}
          </h3>
          <span className="text-xs text-slate-400">START → Flight → Passenger → Gate → Baggage → Crew → Resolution → END</span>
        </div>

        {steps.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No workflow execution recorded for this disruption yet. Click &ldquo;Run Six-Agent Workflow&rdquo; above.
          </div>
        ) : (
          steps.map((step) => {
            const isOpen = expandedStep === step.step_order;
            return (
              <div key={step.id}>
                <button
                  type="button"
                  onClick={() => setExpandedStep(isOpen ? null : step.step_order)}
                  className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400" />
                    )}
                    <span className="font-mono-tabular text-xs text-slate-400">0{step.step_order}</span>
                    <span className="text-sm font-medium text-white">{step.agent_name}</span>
                  </div>
                  <div className="flex items-center gap-4 text-xs font-mono-tabular">
                    <span className={step.status === 'COMPLETED' ? 'text-emerald-400' : 'text-red-400'}>
                      {step.status}
                    </span>
                    <span className="text-slate-400">{step.duration_ms} ms</span>
                  </div>
                </button>
                {isOpen && (
                  <div className="px-5 pb-5">
                    {step.error_message && (
                      <div className="mb-3 p-3 rounded bg-red-950/50 border border-red-800 text-xs text-red-200">
                        {step.error_message}
                      </div>
                    )}
                    <pre className="p-4 rounded-md bg-[#0B1120] border border-slate-800 text-xs font-mono-tabular text-slate-300 overflow-x-auto max-h-96">
                      {JSON.stringify(step.output_json, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
