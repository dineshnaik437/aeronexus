import crypto from 'crypto';
import type { AirportCode } from '../../shared/types.ts';
import { getDb } from '../db.ts';
import { runFlightDelayAgent } from '../agents/flightDelayAgent.ts';
import { runPassengerAgent } from '../agents/passengerAgent.ts';
import { runGateAgent } from '../agents/gateAgent.ts';
import { runBaggageAgent } from '../agents/baggageAgent.ts';
import { runCrewAgent } from '../agents/crewAgent.ts';
import { runResolutionAgent } from '../agents/resolutionAgent.ts';
import type { AgentState } from './state.ts';

type GraphNodeFn = (state: AgentState) => Promise<AgentState>;

interface WorkflowNode {
  name: string;
  order: number;
  handler: GraphNodeFn;
}

/**
 * Explicit Sequential StateGraph Orchestrator (LangGraph architecture pattern):
 * START -> FlightDelayAgent -> PassengerAgent -> GateAgent -> BaggageAgent -> CrewAgent -> ResolutionAgent -> END
 */
const WORKFLOW_NODES: WorkflowNode[] = [
  { name: 'Flight Delay Agent', order: 1, handler: runFlightDelayAgent },
  { name: 'Passenger Agent', order: 2, handler: runPassengerAgent },
  { name: 'Gate Agent', order: 3, handler: runGateAgent },
  { name: 'Baggage Agent', order: 4, handler: runBaggageAgent },
  { name: 'Crew Agent', order: 5, handler: runCrewAgent },
  { name: 'Resolution Agent', order: 6, handler: runResolutionAgent },
];

export async function runSixAgentWorkflow(disruptionId: number): Promise<AgentState> {
  const db = getDb();
  const disruption = db
    .prepare('SELECT * FROM disruptions WHERE id = ?')
    .get(disruptionId) as
    | {
        id: number;
        disruption_code: string;
        airport_code: AirportCode;
        flight_id: number;
        disruption_type: string;
        delay_minutes: number;
        severity: string;
        cause: string;
      }
    | undefined;

  if (!disruption) {
    throw new Error(`Disruption ID ${disruptionId} not found.`);
  }

  const airport = db
    .prepare('SELECT * FROM airports WHERE code = ?')
    .get(disruption.airport_code) as Record<string, unknown> | undefined;

  const workflowRunId = `WF-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const workflowStartIso = new Date().toISOString();

  let state: AgentState = {
    workflow_run_id: workflowRunId,
    disruption_id: disruption.id,
    disruption_code: disruption.disruption_code,
    airport_code: disruption.airport_code,
    flight_id: disruption.flight_id,
    disruption_type: disruption.disruption_type,
    delay_minutes: disruption.delay_minutes,
    severity: disruption.severity,
    cause: disruption.cause,
    flight_record: null,
    airport_record: airport || null,
    passenger_records: [],
    gate_records: [],
    baggage_records: [],
    crew_records: [],
    flight_delay_output: null,
    passenger_output: null,
    gate_output: null,
    baggage_output: null,
    crew_output: null,
    resolution_output: null,
    agent_statuses: {},
    errors: [],
    model_info: null,
    recovery_plan_id: null,
    started_at: workflowStartIso,
    completed_at: null,
  };

  // Pre-seed PENDING rows for all 6 agents so real-time status tracking is immediately visible
  const insertExec = db.prepare(
    `INSERT INTO agent_executions (
      workflow_run_id, disruption_id, agent_name, step_order, status, duration_ms, started_at
    ) VALUES (?, ?, ?, ?, 'PENDING', 0, ?)`
  );
  const execIds = new Map<string, number>();

  for (const node of WORKFLOW_NODES) {
    const res = insertExec.run(workflowRunId, disruption.id, node.name, node.order, workflowStartIso);
    execIds.set(node.name, Number(res.lastInsertRowid));
    state.agent_statuses[node.name] = {
      agent_name: node.name,
      step_order: node.order,
      status: 'PENDING',
      duration_ms: 0,
      started_at: workflowStartIso,
      completed_at: null,
      error_message: null,
    };
  }

  // Execute sequential edges START -> Node 1 -> ... -> Node 6 -> END
  for (const node of WORKFLOW_NODES) {
    const execId = execIds.get(node.name)!;
    const stepStart = Date.now();
    const stepStartIso = new Date(stepStart).toISOString();

    db.prepare(`UPDATE agent_executions SET status = 'RUNNING', started_at = ? WHERE id = ?`).run(
      stepStartIso,
      execId
    );
    state.agent_statuses[node.name].status = 'RUNNING';
    state.agent_statuses[node.name].started_at = stepStartIso;

    try {
      state = await node.handler(state);
      const durationMs = Math.max(1, Date.now() - stepStart);
      const completedIso = new Date().toISOString();

      const outputMap: Record<number, unknown> = {
        1: state.flight_delay_output,
        2: state.passenger_output,
        3: state.gate_output,
        4: state.baggage_output,
        5: state.crew_output,
        6: {
          plan: state.resolution_output,
          model_info: state.model_info,
          recovery_plan_id: state.recovery_plan_id,
        },
      };

      db.prepare(
        `UPDATE agent_executions
         SET status = 'COMPLETED', duration_ms = ?, output_json = ?, completed_at = ?
         WHERE id = ?`
      ).run(durationMs, JSON.stringify(outputMap[node.order] ?? {}), completedIso, execId);

      state.agent_statuses[node.name] = {
        agent_name: node.name,
        step_order: node.order,
        status: 'COMPLETED',
        duration_ms: durationMs,
        started_at: stepStartIso,
        completed_at: completedIso,
        error_message: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const durationMs = Math.max(1, Date.now() - stepStart);
      const failedIso = new Date().toISOString();
      state.errors.push(`${node.name}: ${msg}`);

      db.prepare(
        `UPDATE agent_executions
         SET status = 'FAILED', duration_ms = ?, error_message = ?, completed_at = ?
         WHERE id = ?`
      ).run(durationMs, msg, failedIso, execId);

      state.agent_statuses[node.name] = {
        agent_name: node.name,
        step_order: node.order,
        status: 'FAILED',
        duration_ms: durationMs,
        started_at: stepStartIso,
        completed_at: failedIso,
        error_message: msg,
      };
      break;
    }
  }

  state.completed_at = new Date().toISOString();
  return state;
}
