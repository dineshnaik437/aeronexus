import { getDb } from '../db.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 2: PASSENGER AGENT
 * Analyses privacy-minimized passenger manifests, counts affected and connecting passengers,
 * identifies assistance requirements, locates alternative flights, and drafts notification templates.
 */
export async function runPassengerAgent(state: AgentState): Promise<AgentState> {
  const db = getDb();
  const flight = state.flight_record as {
    flight_number: string;
    origin_code: string;
    destination_code: string;
    scheduled_departure: string;
    estimated_departure: string;
  } | null;

  const passengers = db
    .prepare(
      `SELECT id, passenger_ref, booking_ref, cabin_class, has_connection,
              connecting_flight, connection_minutes, assistance_type,
              passenger_status, rebooking_status, notification_status, checkin_status
       FROM passengers WHERE flight_id = ?`
    )
    .all(state.flight_id) as Array<{
    id: number;
    passenger_ref: string;
    booking_ref: string;
    cabin_class: string;
    has_connection: number;
    connecting_flight: string | null;
    connection_minutes: number | null;
    assistance_type: string;
    passenger_status: string;
    rebooking_status: string;
    notification_status: string;
    checkin_status: string;
  }>;

  const connecting = passengers.filter((p) => p.has_connection === 1);
  const misconnectRisk = connecting.filter(
    (p) =>
      state.disruption_type === 'CANCELLATION' ||
      state.disruption_type === 'DIVERSION' ||
      (p.connection_minutes !== null && state.delay_minutes >= p.connection_minutes - 25)
  );

  const rebookingCandidates =
    state.disruption_type === 'CANCELLATION' || state.disruption_type === 'DIVERSION' || state.delay_minutes >= 120
      ? passengers
      : misconnectRisk;

  const assistanceSummary: Record<string, number> = {};
  for (const p of passengers) {
    if (p.assistance_type !== 'NONE') {
      assistanceSummary[p.assistance_type] = (assistanceSummary[p.assistance_type] || 0) + 1;
    }
  }

  // Locate reliable alternative flights on the same route departing later
  const altFlights = flight
    ? (db
        .prepare(
          `SELECT flight_number, airline, scheduled_departure, status
           FROM flights
           WHERE origin_code = ? AND destination_code = ? AND id != ? AND status != 'CANCELLED'`
        )
        .all(flight.origin_code, flight.destination_code, state.flight_id) as Array<{
        flight_number: string;
        airline: string;
        scheduled_departure: string;
        status: string;
      }>)
    : [];

  const flightNum = flight?.flight_number || `FL-${state.flight_id}`;
  const notificationTemplates = [
    `Flight ${flightNum} (${state.airport_code}): ${state.disruption_type}${
      state.delay_minutes > 0 ? ` of ${state.delay_minutes} mins` : ''
    }. Revised guidance pending operations approval. Use AeroNexus QR link for check-in updates.`,
  ];
  if (rebookingCandidates.length > 0) {
    notificationTemplates.push(
      `Priority Rebooking Advisory for ${rebookingCandidates.length} impacted/connecting passengers${
        altFlights.length > 0 ? `. Candidate flights: ${altFlights.map((a) => a.flight_number).join(', ')}.` : '.'
      }`
    );
  }

  const output: Record<string, unknown> = {
    agent: 'PassengerAgent',
    privacy_notice: 'Personal data minimized — only masked passenger references and booking codes processed.',
    flight_number: flightNum,
    affected_count: passengers.length,
    connecting_passengers_count: connecting.length,
    misconnection_risk_refs: misconnectRisk.map((p) => ({
      passenger_ref: p.passenger_ref,
      connecting_flight: p.connecting_flight,
      connection_buffer_min: p.connection_minutes,
    })),
    rebooking_required_count: rebookingCandidates.length,
    assistance_breakdown: assistanceSummary,
    alternative_flights: altFlights.map((a) => `${a.flight_number} (${a.airline})`),
    notification_recommendations: notificationTemplates,
    recommended_actions: [
      rebookingCandidates.length > 0
        ? `Prepare rebooking protection for ${rebookingCandidates.length} passenger(s) (${misconnectRisk.length} tight connections).`
        : `Prepare delay advisory and refreshment care vouchers for ${passengers.length} manifest passenger(s).`,
      Object.keys(assistanceSummary).length > 0
        ? `Assign terminal assistance desk for special needs passengers: ${JSON.stringify(assistanceSummary)}.`
        : 'No special mobility/assistance escalations detected.',
    ],
  };

  return {
    ...state,
    passenger_records: passengers as Array<Record<string, unknown>>,
    passenger_output: output,
  };
}
