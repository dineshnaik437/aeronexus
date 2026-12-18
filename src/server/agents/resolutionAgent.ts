import { getDb } from '../db.ts';
import { synthesizeRecoveryPlan } from '../services/aiService.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 6: RESOLUTION AGENT
 * Central decision-support agent receiving findings from all five preceding agents.
 * Uses Groq LLM with primary/fallback models and deterministic rule-validated fallback,
 * stores the RecoveryPlan and RecoveryActions in SQLite with PENDING_APPROVAL status.
 */
export async function runResolutionAgent(state: AgentState): Promise<AgentState> {
  if (
    !state.flight_delay_output ||
    !state.passenger_output ||
    !state.gate_output ||
    !state.baggage_output ||
    !state.crew_output
  ) {
    throw new Error('Resolution Agent requires completed outputs from all five preceding agents.');
  }

  const synthesis = await synthesizeRecoveryPlan({
    disruptionCode: state.disruption_code,
    airportCode: state.airport_code,
    severity: state.severity,
    flightDelayOutput: state.flight_delay_output,
    passengerOutput: state.passenger_output,
    gateOutput: state.gate_output,
    baggageOutput: state.baggage_output,
    crewOutput: state.crew_output,
  });

  const db = getDb();
  const planRes = db
    .prepare(
      `INSERT INTO recovery_plans (
        disruption_id, airport_code, severity, summary, structured_json,
        model_used, fallback_activated, fallback_reason, confidence,
        requires_human_approval, approval_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'PENDING_APPROVAL')`
    )
    .run(
      state.disruption_id,
      state.airport_code,
      synthesis.plan.severity,
      synthesis.plan.summary,
      JSON.stringify(synthesis.plan),
      synthesis.model_used,
      synthesis.fallback_activated ? 1 : 0,
      synthesis.fallback_reason,
      synthesis.plan.confidence
    );

  const planId = Number(planRes.lastInsertRowid);

  const insertAction = db.prepare(
    `INSERT INTO recovery_actions (plan_id, priority, action, department, reason, status)
     VALUES (?, ?, ?, ?, ?, 'PENDING_APPROVAL')`
  );
  for (const act of synthesis.plan.recovery_actions) {
    insertAction.run(planId, act.priority, act.action, act.department, act.reason);
  }

  db.prepare(`UPDATE disruptions SET status = 'RECOVERY_PROPOSED' WHERE id = ?`).run(state.disruption_id);

  return {
    ...state,
    resolution_output: synthesis.plan,
    recovery_plan_id: planId,
    model_info: {
      model_used: synthesis.model_used,
      fallback_activated: synthesis.fallback_activated,
      fallback_reason: synthesis.fallback_reason,
    },
  };
}
