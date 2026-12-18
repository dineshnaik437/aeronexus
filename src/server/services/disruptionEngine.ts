import type { DisruptionType, SeverityLevel } from '../../shared/types.ts';
import { getDb } from '../db.ts';

export interface SeverityThresholds {
  minorMin: number;
  moderateMin: number;
  majorMin: number;
  criticalMin: number;
}

export const DEFAULT_SEVERITY_THRESHOLDS: SeverityThresholds = {
  minorMin: 15,
  moderateMin: 30,
  majorMin: 60,
  criticalMin: 120,
};

/**
 * Configurable academic severity classification rules.
 * Note: Project defaults, not official aviation regulatory standards.
 */
export function classifyDisruptionSeverity(
  disruptionType: DisruptionType,
  delayMinutes: number,
  thresholds: SeverityThresholds = DEFAULT_SEVERITY_THRESHOLDS
): SeverityLevel {
  if (disruptionType === 'CANCELLATION') return 'CANCELLATION';
  if (disruptionType === 'DIVERSION') return 'DIVERSION';

  const mins = Math.max(0, Math.round(delayMinutes));
  if (mins >= thresholds.criticalMin) return 'CRITICAL';
  if (mins >= thresholds.majorMin) return 'MAJOR';
  if (mins >= thresholds.moderateMin) return 'MODERATE';
  if (mins >= thresholds.minorMin) return 'MINOR';
  return 'NORMAL';
}

export interface CreateDisruptionInput {
  flightId: number;
  disruptionType: DisruptionType;
  delayMinutes: number;
  cause: string;
  isSimulation: boolean;
}

export function createOrSimulateDisruption(input: CreateDisruptionInput): {
  disruptionId: number;
  disruptionCode: string;
  severity: SeverityLevel;
  affectedPassengers: number;
} {
  const db = getDb();
  const flight = db
    .prepare('SELECT id, flight_number, airport_code, scheduled_departure, gate_id FROM flights WHERE id = ?')
    .get(input.flightId) as
    | { id: number; flight_number: string; airport_code: string; scheduled_departure: string; gate_id: number | null }
    | undefined;

  if (!flight) {
    throw new Error('Selected flight not found in airport digital twin.');
  }

  const delayMins = input.disruptionType === 'CANCELLATION' ? 0 : Math.max(0, Math.round(input.delayMinutes));
  const severity = classifyDisruptionSeverity(input.disruptionType, delayMins);

  // Update flight digital twin status & estimated departure
  const schedMs = new Date(flight.scheduled_departure).getTime();
  const newEstIso = new Date(schedMs + delayMins * 60_000).toISOString();
  const newFlightStatus =
    input.disruptionType === 'CANCELLATION'
      ? 'CANCELLED'
      : input.disruptionType === 'DIVERSION'
        ? 'DIVERTED'
        : delayMins >= 15
          ? 'DELAYED'
          : 'ON_TIME';

  db.prepare(
    `UPDATE flights SET status = ?, delay_minutes = ?, estimated_departure = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(newFlightStatus, delayMins, newEstIso, flight.id);

  // Update gate assignment window so Gate Agent detects realistic cascading overlaps
  if (flight.gate_id) {
    const winStart = new Date(new Date(newEstIso).getTime() - 45 * 60_000).toISOString();
    const winEnd = new Date(new Date(newEstIso).getTime() + 15 * 60_000).toISOString();
    db.prepare('UPDATE gate_assignments SET window_start = ?, window_end = ? WHERE flight_id = ?').run(
      winStart,
      winEnd,
      flight.id
    );
  }

  // Count affected passengers and update statuses
  const paxCountRow = db.prepare('SELECT COUNT(*) as c FROM passengers WHERE flight_id = ?').get(flight.id) as { c: number };
  const affectedPassengers = paxCountRow.c;

  if (severity !== 'NORMAL') {
    db.prepare(
      `UPDATE passengers
       SET passenger_status = 'AFFECTED',
           rebooking_status = CASE WHEN ? IN ('CANCELLATION','DIVERSION','CRITICAL','MAJOR') OR has_connection = 1 THEN 'RECOMMENDED' ELSE rebooking_status END,
           notification_status = CASE WHEN notification_status = 'NONE' THEN 'PENDING' ELSE notification_status END
       WHERE flight_id = ?`
    ).run(severity, flight.id);

    db.prepare(
      `UPDATE baggage
       SET disruption_status = CASE WHEN is_transfer = 1 THEN 'TRANSFER_AT_RISK' ELSE 'DELAYED_HOLD' END,
           handling_status = 'HOLD_AT_SORTATION',
           updated_at = datetime('now')
       WHERE flight_id = ?`
    ).run(flight.id);
  }

  // Generate unique disruption code DIS-XXX
  const countRow = db.prepare('SELECT COUNT(*) as c FROM disruptions').get() as { c: number };
  const disruptionCode = `DIS-${String(countRow.c + 1).padStart(3, '0')}`;

  const res = db
    .prepare(
      `INSERT INTO disruptions (
        disruption_code, airport_code, flight_id, disruption_type,
        delay_minutes, severity, cause, affected_passengers, is_simulation, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
    )
    .run(
      disruptionCode,
      flight.airport_code,
      flight.id,
      input.disruptionType,
      delayMins,
      severity,
      input.cause,
      affectedPassengers,
      input.isSimulation ? 1 : 0
    );

  return {
    disruptionId: Number(res.lastInsertRowid),
    disruptionCode,
    severity,
    affectedPassengers,
  };
}
