import type { AirportCode, DisruptionType } from '../../shared/types.ts';
import { getDb } from '../db.ts';
import { classifyDisruptionSeverity, DEFAULT_SEVERITY_THRESHOLDS } from '../services/disruptionEngine.ts';
import { getAirportWeather } from '../services/weatherService.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 1: FLIGHT DELAY AGENT
 * Analyses flight schedules, actual/estimated departures, delay duration, severity classification,
 * weather correlation, and affected downstream aircraft rotations.
 */
export async function runFlightDelayAgent(state: AgentState): Promise<AgentState> {
  const db = getDb();
  const flight = db
    .prepare(
      `SELECT f.*, a.registration as aircraft_registration, a.model as aircraft_model, a.aircraft_class,
              g.gate_number, g.terminal
       FROM flights f
       JOIN aircraft a ON f.aircraft_id = a.id
       LEFT JOIN gates g ON f.gate_id = g.id
       WHERE f.id = ?`
    )
    .get(state.flight_id) as Record<string, unknown> | undefined;

  if (!flight) {
    throw new Error(`Flight ID ${state.flight_id} not found.`);
  }

  const airportCode = String(flight.airport_code) as AirportCode;
  const weather = await getAirportWeather(airportCode);
  const severity = classifyDisruptionSeverity(
    state.disruption_type as DisruptionType,
    state.delay_minutes,
    DEFAULT_SEVERITY_THRESHOLDS
  );

  // Check if same aircraft operates any subsequent scheduled flights (knock-on rotation risk)
  const downstreamFlights = db
    .prepare(
      `SELECT flight_number, origin_code, destination_code, scheduled_departure
       FROM flights
       WHERE aircraft_id = ? AND id != ?`
    )
    .all(Number(flight.aircraft_id), state.flight_id) as Array<{
    flight_number: string;
    origin_code: string;
    destination_code: string;
    scheduled_departure: string;
  }>;

  const recommendedActions: string[] = [];
  if (state.disruption_type === 'CANCELLATION') {
    recommendedActions.push('Publish cancellation notice to AODB and initiate full passenger reaccommodation.');
  } else if (state.disruption_type === 'DIVERSION') {
    recommendedActions.push('Coordinate alternate airport landing slot, fuel planning, and ground handling alert.');
  } else if (state.delay_minutes >= 60) {
    recommendedActions.push('Issue revised ETD to ATC slot coordinator and alert downstream station.');
  } else {
    recommendedActions.push('Monitor turnaround milestones for schedule recovery opportunity.');
  }

  if (weather.disruption_risk !== 'LOW') {
    recommendedActions.push(
      `Factor ${weather.condition} (${weather.wind_speed_kmh} km/h wind, ${weather.visibility_km} km vis) as weather disruption input (non-safety advisory).`
    );
  }

  const output: Record<string, unknown> = {
    agent: 'FlightDelayAgent',
    flight_number: flight.flight_number,
    airline: flight.airline,
    route: `${flight.origin_code} -> ${flight.destination_code}`,
    airport_code: airportCode,
    aircraft: `${flight.aircraft_registration} (${flight.aircraft_model}, ${flight.aircraft_class})`,
    scheduled_departure: flight.scheduled_departure,
    estimated_departure: flight.estimated_departure,
    flight_status: flight.status,
    disruption_type: state.disruption_type,
    delay_minutes: state.delay_minutes,
    severity,
    severity_thresholds_note: 'Academic project defaults (Normal <15m, Minor 15-29m, Moderate 30-59m, Major 60-119m, Critical >=120m).',
    weather_context: {
      condition: weather.condition,
      temperature_c: weather.temperature_c,
      wind_speed_kmh: weather.wind_speed_kmh,
      visibility_km: weather.visibility_km,
      disruption_risk: weather.disruption_risk,
      data_source: weather.data_source,
    },
    cause: state.cause,
    downstream_rotation_flights: downstreamFlights.map((d) => d.flight_number),
    affected_flights: [String(flight.flight_number), ...downstreamFlights.map((d) => d.flight_number)],
    recommended_actions: recommendedActions,
  };

  return {
    ...state,
    severity,
    flight_record: flight,
    flight_delay_output: output,
  };
}
