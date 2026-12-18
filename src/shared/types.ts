import { z } from 'zod';

export type AirportCode = 'HYD' | 'BOM' | 'VTZ';
export type UserRole = 'admin' | 'operations';

export type DisruptionType = 'DELAY' | 'CANCELLATION' | 'DIVERSION' | 'WEATHER';
export type SeverityLevel =
  | 'NORMAL'
  | 'MINOR'
  | 'MODERATE'
  | 'MAJOR'
  | 'CRITICAL'
  | 'CANCELLATION'
  | 'DIVERSION';

export type ApprovalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
export type AgentExecutionStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
}

export interface AirportRecord {
  id: number;
  code: AirportCode;
  name: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  terminals: number;
  timezone: string;
}

export interface FlightRecord {
  id: number;
  flight_number: string;
  airline: string;
  origin_code: string;
  destination_code: string;
  airport_code: AirportCode;
  aircraft_id: number;
  aircraft_registration?: string;
  aircraft_model?: string;
  aircraft_class?: string;
  gate_id: number | null;
  gate_number?: string | null;
  terminal?: string | null;
  scheduled_departure: string;
  estimated_departure: string;
  actual_departure: string | null;
  status: string;
  delay_minutes: number;
  data_source: string;
  updated_at: string;
}

export interface PassengerRecord {
  id: number;
  passenger_ref: string;
  booking_ref: string;
  flight_id: number;
  flight_number?: string;
  airport_code?: string;
  cabin_class: string;
  has_connection: number;
  connecting_flight: string | null;
  connection_minutes: number | null;
  assistance_type: string;
  passenger_status: string;
  rebooking_status: string;
  notification_status: string;
  checkin_status: string;
  checkin_token: string | null;
  checkin_token_expires_at: string | null;
  checkin_token_used: number;
}

export interface GateRecord {
  id: number;
  airport_code: AirportCode;
  gate_number: string;
  terminal: string;
  compatible_classes: string;
  turnaround_minutes: number;
  status: string;
  current_flight_number?: string | null;
  current_flight_status?: string | null;
  has_conflict?: boolean;
  conflict_detail?: string | null;
}

export interface BaggageRecord {
  id: number;
  baggage_ref: string;
  flight_id: number;
  flight_number?: string;
  airport_code?: string;
  passenger_id: number;
  passenger_ref?: string;
  handling_status: string;
  is_transfer: number;
  transfer_flight: string | null;
  special_handling: string | null;
  disruption_status: string;
  weight_kg: number;
  data_source: string;
}

export interface CrewRecord {
  id: number;
  crew_code: string;
  role: string;
  airport_code: AirportCode;
  availability_status: string;
  duty_status: string;
  current_duty_hours: number;
  max_duty_hours: number;
  rest_hours_completed: number;
  assigned_flight_number?: string | null;
  duty_risk_level?: string;
}

export interface DisruptionRecord {
  id: number;
  disruption_code: string;
  airport_code: AirportCode;
  flight_id: number;
  flight_number?: string;
  airline?: string;
  disruption_type: DisruptionType;
  delay_minutes: number;
  severity: SeverityLevel;
  cause: string;
  affected_passengers: number;
  is_simulation: number;
  status: string;
  created_at: string;
  recovery_plan_id?: number | null;
  approval_status?: ApprovalStatus | null;
}

export interface RecoveryActionSchema {
  id?: number;
  priority: number;
  action: string;
  department: string;
  reason: string;
  status: ApprovalStatus;
}

// Strict Zod schema matching the Resolution Agent JSON contract
export const RecoveryActionZod = z.object({
  priority: z.number().int().min(1).max(20),
  action: z.string().min(3),
  department: z.string().min(2),
  reason: z.string().min(3),
  status: z.enum(['PENDING_APPROVAL', 'APPROVED', 'REJECTED']).default('PENDING_APPROVAL'),
});

export const ResolutionPlanZod = z.object({
  disruption_id: z.string().min(1),
  airport: z.string().min(3).max(4),
  severity: z.string().min(1),
  summary: z.string().min(5),
  affected_flights: z.array(z.string()),
  passenger_impact: z.record(z.string(), z.unknown()),
  gate_actions: z.array(z.string()),
  baggage_actions: z.array(z.string()),
  crew_actions: z.array(z.string()),
  recovery_actions: z.array(RecoveryActionZod).min(1),
  risks: z.array(z.string()),
  passenger_notifications: z.array(z.string()),
  requires_human_approval: z.literal(true),
  confidence: z.number().min(0).max(1),
});

export type ResolutionPlanOutput = z.infer<typeof ResolutionPlanZod>;

export interface RecoveryPlanRecord {
  id: number;
  disruption_id: number;
  disruption_code?: string;
  flight_number?: string;
  airport_code: AirportCode;
  severity: string;
  summary: string;
  structured_json: ResolutionPlanOutput;
  model_used: string;
  fallback_activated: number;
  fallback_reason: string | null;
  confidence: number;
  requires_human_approval: number;
  approval_status: ApprovalStatus;
  approved_by: string | null;
  approval_comments: string | null;
  approved_at: string | null;
  created_at: string;
  actions: RecoveryActionSchema[];
}

export interface AgentExecutionRecord {
  id: number;
  workflow_run_id: string;
  disruption_id: number;
  disruption_code?: string;
  flight_number?: string;
  agent_name: string;
  step_order: number;
  status: AgentExecutionStatus;
  duration_ms: number;
  output_json: Record<string, unknown> | null;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface NotificationRecord {
  id: number;
  disruption_id: number | null;
  passenger_id: number;
  passenger_ref?: string;
  booking_ref?: string;
  channel: string;
  template_type: string;
  message_body: string;
  delivery_status: string;
  external_sid: string | null;
  created_at: string;
}

export interface AuditLogRecord {
  id: number;
  username: string;
  role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  details_json: string;
  created_at: string;
}

export interface TelemetryAircraft {
  icao24: string;
  callsign: string;
  matched_flight_number: string | null;
  airport_code: AirportCode;
  latitude: number;
  longitude: number;
  altitude_m: number;
  velocity_ms: number;
  heading_deg: number;
  on_ground: boolean;
  data_source: 'LIVE_OPENSKY' | 'SIMULATED_FALLBACK';
  last_updated: string;
}

export interface WeatherCondition {
  airport_code: AirportCode;
  airport_name: string;
  temperature_c: number;
  condition: string;
  wind_speed_kmh: number;
  visibility_km: number;
  rain_mm: number;
  advisory: string | null;
  disruption_risk: 'LOW' | 'MODERATE' | 'HIGH';
  data_source: 'LIVE_OPENWEATHER' | 'SIMULATED_FALLBACK';
  last_updated: string;
}
