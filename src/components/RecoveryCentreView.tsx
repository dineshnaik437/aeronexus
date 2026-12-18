import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, ShieldAlert, Download, MessageSquare, AlertTriangle } from 'lucide-react';
import type { AirportCode, AuthUser, RecoveryPlanRecord } from '../shared/types';
import { apiFetch } from '../lib/api';

interface RecoveryCentreViewProps {
  selectedAirport: AirportCode | 'ALL';
  focusPlanId: number | null;
  currentUser: AuthUser;
}

export const RecoveryCentreView: React.FC<RecoveryCentreViewProps> = ({
  selectedAirport,
  focusPlanId,
  currentUser,
}) => {
  const [plans, setPlans] = useState<RecoveryPlanRecord[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(focusPlanId);
  const [comments, setComments] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const loadPlans = async () => {
    setLoading(true);
    try {
      const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
      const res = await apiFetch<{ plans: RecoveryPlanRecord[] }>(`/api/recovery${qs}`);
      setPlans(res.plans);
      if (focusPlanId && res.plans.some((p) => p.id === focusPlanId)) {
        setSelectedPlanId(focusPlanId);
      } else if (res.plans.length > 0 && (!selectedPlanId || !res.plans.some((p) => p.id === selectedPlanId))) {
        setSelectedPlanId(res.plans[0].id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load recovery plans.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPlans();
  }, [selectedAirport, focusPlanId]);

  const activePlan = plans.find((p) => p.id === selectedPlanId) || plans[0] || null;

  const handleDecision = async (decision: 'approve' | 'reject') => {
    if (!activePlan) return;
    if (comments.trim().length < 3) {
      setFeedback({ type: 'err', text: 'Please enter human authorization comments before submitting.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/recovery/${activePlan.id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({ comments: comments.trim() }),
      });
      setComments('');
      setFeedback({
        type: 'ok',
        text: `Recovery Plan #${activePlan.id} marked ${decision === 'approve' ? 'APPROVED' : 'REJECTED'} and logged to Audit Trail.`,
      });
      await loadPlans();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Decision failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportJson = () => {
    if (!activePlan) return;
    const blob = new Blob([JSON.stringify(activePlan.structured_json, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aeronexus_recovery_${activePlan.disruption_code}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (loading && plans.length === 0) {
    return <div className="p-8 text-sm text-slate-400">Loading recovery recommendations...</div>;
  }

  if (!activePlan) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800 rounded-lg text-center text-sm text-slate-400">
        No recovery plans available for this airport filter. Trigger the six-agent workflow from Disruptions.
      </div>
    );
  }

  const sj = activePlan.structured_json;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left Queue List */}
      <div className="xl:col-span-4 bg-[#111827] border border-slate-800 rounded-lg overflow-hidden h-fit">
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-display font-semibold text-white">Recovery Queue</h3>
          <span className="text-xs font-mono-tabular text-slate-400">{plans.length} plans</span>
        </div>
        <div className="divide-y divide-slate-800/70 max-h-[640px] overflow-y-auto">
          {plans.map((p) => {
            const selected = p.id === activePlan.id;
            return (
              <button
                key={p.id}
                onClick={() => {
                  setSelectedPlanId(p.id);
                  setFeedback(null);
                }}
                className={`w-full text-left p-4 transition-colors ${
                  selected ? 'bg-slate-800/60' : 'hover:bg-slate-800/25'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono-tabular font-semibold text-white">
                    {p.disruption_code} · {p.flight_number}
                  </span>
                  <span
                    className={`font-medium ${
                      p.approval_status === 'APPROVED'
                        ? 'text-emerald-400'
                        : p.approval_status === 'REJECTED'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {p.approval_status.replace('_', ' ')}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  {p.airport_code} · {p.severity} · {p.model_used}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Governance & Plan Workbench */}
      <div className="xl:col-span-8 space-y-6">
        <div className="bg-[#111827] border border-slate-800 rounded-lg p-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-slate-800">
            <div>
              <div className="text-xs text-slate-400 font-mono-tabular">
                Plan #{activePlan.id} · {activePlan.disruption_code} · {activePlan.airport_code} · {activePlan.severity}
              </div>
              <h2 className="mt-1 text-xl font-display font-semibold text-white">
                Recovery Plan for {activePlan.flight_number}
              </h2>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span>
                  Model: <strong className="text-sky-400 font-mono-tabular">{activePlan.model_used}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">Confidence: {Math.round(activePlan.confidence * 100)}%</span>
                <span aria-hidden="true">·</span>
                <span>
                  Approval:{' '}
                  <strong
                    className={
                      activePlan.approval_status === 'APPROVED'
                        ? 'text-emerald-400'
                        : activePlan.approval_status === 'REJECTED'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }
                  >
                    {activePlan.approval_status.replace('_', ' ')}
                  </strong>
                </span>
              </div>
            </div>

            <button
              onClick={handleExportJson}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Export JSON
            </button>
          </div>

          <p className="mt-4 text-sm text-slate-200 leading-relaxed">{activePlan.summary}</p>

          {activePlan.fallback_reason && (
            <div className="mt-4 p-3 rounded-md bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
              Fallback Note: {activePlan.fallback_reason}
            </div>
          )}

          {/* Department Action Breakdown */}
          <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 pt-5 border-t border-slate-800 text-xs">
            <div>
              <div className="font-semibold text-white mb-2">Gate Actions</div>
              <ul className="space-y-1.5 text-slate-300">
                {sj.gate_actions.map((g, i) => (
                  <li key={i}>• {g}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-semibold text-white mb-2">Baggage Actions</div>
              <ul className="space-y-1.5 text-slate-300">
                {sj.baggage_actions.map((b, i) => (
                  <li key={i}>• {b}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-semibold text-white mb-2">Crew Actions</div>
              <ul className="space-y-1.5 text-slate-300">
                {sj.crew_actions.map((c, i) => (
                  <li key={i}>• {c}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Prioritised Recovery Actions Table */}
        <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-display font-semibold text-white">Prioritised Recovery Actions</h3>
            <span className="text-xs text-slate-400">No automatic real-world execution without human sign-off</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 px-4 font-medium">P#</th>
                  <th className="py-2.5 px-4 font-medium">Department</th>
                  <th className="py-2.5 px-4 font-medium">Recommended Action</th>
                  <th className="py-2.5 px-4 font-medium">Rationale</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {activePlan.actions.map((act) => (
                  <tr key={act.id || act.priority}>
                    <td className="py-3 px-4 font-mono-tabular font-semibold text-sky-400">P{act.priority}</td>
                    <td className="py-3 px-4 text-slate-200 whitespace-nowrap">{act.department}</td>
                    <td className="py-3 px-4 text-white font-medium">{act.action}</td>
                    <td className="py-3 px-4 text-slate-400">{act.reason}</td>
                    <td
                      className={`py-3 px-4 font-medium whitespace-nowrap ${
                        act.status === 'APPROVED'
                          ? 'text-emerald-400'
                          : act.status === 'REJECTED'
                            ? 'text-red-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {act.status.replace('_', ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Operational Risks & Passenger Comms */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-[#111827] border border-slate-800 rounded-lg p-5">
            <div className="flex items-center gap-2 text-sm font-display font-semibold text-white mb-3">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              Operational Risks
            </div>
            <ul className="space-y-2 text-xs text-slate-300">
              {sj.risks.map((r, i) => (
                <li key={i}>• {r}</li>
              ))}
            </ul>
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-lg p-5">
            <div className="flex items-center gap-2 text-sm font-display font-semibold text-white mb-3">
              <MessageSquare className="w-4 h-4 text-sky-400" />
              Suggested Passenger Communications
            </div>
            <ul className="space-y-2 text-xs text-slate-300">
              {sj.passenger_notifications.map((n, i) => (
                <li key={i} className="p-2.5 rounded bg-[#0B1120] border border-slate-800">
                  {n}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Human Approval Governance Box */}
        <div className="bg-[#111827] border border-slate-800 rounded-lg p-6">
          <div className="flex items-center gap-2 text-sm font-display font-semibold text-white">
            <ShieldAlert className="w-4 h-4 text-sky-400" />
            Human-in-the-Loop Authorization
          </div>

          {activePlan.approval_status !== 'PENDING_APPROVAL' ? (
            <div className="mt-4 text-xs text-slate-300 space-y-1.5">
              <div>
                Decision:{' '}
                <strong
                  className={
                    activePlan.approval_status === 'APPROVED' ? 'text-emerald-400' : 'text-red-400'
                  }
                >
                  {activePlan.approval_status}
                </strong>{' '}
                by <span className="font-mono-tabular text-white">{activePlan.approved_by}</span> on{' '}
                <span className="font-mono-tabular">
                  {activePlan.approved_at ? new Date(activePlan.approved_at).toLocaleString() : '—'}
                </span>
              </div>
              <div className="text-slate-400">Comments: &ldquo;{activePlan.approval_comments}&rdquo;</div>
            </div>
          ) : currentUser.role !== 'admin' ? (
            <div className="mt-4 p-3.5 rounded-md bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
              Signed in as Operations Officer ({currentUser.username}). Administrator role is required to approve or reject recovery plans.
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-xs text-slate-300 mb-1.5">
                  Operations Supervisor Comments (Required for Audit Trail)
                </label>
                <textarea
                  rows={2}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Verified gate compatibility, standby crew availability, and passenger notification text..."
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>

              {feedback && (
                <div
                  className={`p-3 rounded-md border text-xs ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
                      : 'bg-red-950/50 border-red-800 text-red-200'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={() => handleDecision('approve')}
                  disabled={submitting}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Approve Recovery Plan
                </button>
                <button
                  onClick={() => handleDecision('reject')}
                  disabled={submitting}
                  className="px-4 py-2 bg-red-600/80 hover:bg-red-600 disabled:opacity-60 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <XCircle className="w-4 h-4" />
                  Reject & Return to Ops
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
