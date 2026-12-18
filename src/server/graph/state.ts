import type { AirportCode, AgentExecutionStatus, ResolutionPlanOutput } from '../../shared/types.ts';

export interface AgentStepTelemetry {
  agent_name: string;
  step_order: number;
  status: AgentExecutionStatus;
  duration_ms: number;
  started_at: string;
  completed_at: string | null;
  error_message: string | null;
}

export interface AgentState {
  workflow_run_id: string;
  disruption_id: number;
  disruption_code: string;
  airport_code: AirportCode;
  flight_id: number;
  disruption_type: string;
  delay_minutes: number;
  severity: string;
  cause: string;

  // Digital twin context loaded at workflow start
  flight_record: Record<string, unknown> | null;
  airport_record: Record<string, unknown> | null;
  passenger_records: Array<Record<string, unknown>>;
  gate_records: Array<Record<string, unknown>>;
  baggage_records: Array<Record<string, unknown>>;
  crew_records: Array<Record<string, unknown>>;

  // Six Agent Outputs
  flight_delay_output: Record<string, unknown> | null;
  passenger_output: Record<string, unknown> | null;
  gate_output: Record<string, unknown> | null;
  baggage_output: Record<string, unknown> | null;
  crew_output: Record<string, unknown> | null;
  resolution_output: ResolutionPlanOutput | null;

  // Workflow metadata & governance tracking
  agent_statuses: Record<string, AgentStepTelemetry>;
  errors: string[];
  model_info: {
    model_used: string;
    fallback_activated: boolean;
    fallback_reason: string | null;
  } | null;
  recovery_plan_id: number | null;
  started_at: string;
  completed_at: string | null;
}
