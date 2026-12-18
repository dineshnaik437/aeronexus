import { getDb } from '../db.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 3: GATE AGENT
 * Inspects current gate assignments, detects overlapping time windows (conflicts),
 * checks aircraft class compatibility & turnaround buffers, and recommends safe alternative gates.
 */
export async function runGateAgent(state: AgentState): Promise<AgentState> {
  const db = getDb();
  const flight = state.flight_record as {
    id: number;
    flight_number: string;
    airport_code: string;
    gate_id: number | null;
    gate_number: string | null;
    aircraft_class: string;
    estimated_departure: string;
  } | null;

  const airportGates = db
    .prepare('SELECT * FROM gates WHERE airport_code = ? ORDER BY gate_number ASC')
    .all(state.airport_code) as Array<{
    id: number;
    gate_number: string;
    terminal: string;
    compatible_classes: string;
    turnaround_minutes: number;
    status: string;
  }>;

  const currentAssignment = db
    .prepare(
      `SELECT ga.*, g.gate_number, g.terminal, g.compatible_classes, g.turnaround_minutes
       FROM gate_assignments ga
       JOIN gates g ON ga.gate_id = g.id
       WHERE ga.flight_id = ?`
    )
    .get(state.flight_id) as
    | {
        id: number;
        gate_id: number;
        window_start: string;
        window_end: string;
        gate_number: string;
        terminal: string;
        compatible_classes: string;
        turnaround_minutes: number;
      }
    | undefined;

  const conflicts: Array<{
    gate_number: string;
    conflicting_flight: string;
    overlap_window: string;
    reason: string;
  }> = [];

  if (currentAssignment) {
    const startMs = new Date(currentAssignment.window_start).getTime();
    const endMs = new Date(currentAssignment.window_end).getTime();

    const sameGateOthers = db
      .prepare(
        `SELECT ga.window_start, ga.window_end, f.flight_number, f.status
         FROM gate_assignments ga
         JOIN flights f ON ga.flight_id = f.id
         WHERE ga.gate_id = ? AND ga.flight_id != ? AND f.status != 'CANCELLED'`
      )
      .all(currentAssignment.gate_id, state.flight_id) as Array<{
      window_start: string;
      window_end: string;
      flight_number: string;
      status: string;
    }>;

    for (const other of sameGateOthers) {
      const oStart = new Date(other.window_start).getTime();
      const oEnd = new Date(other.window_end).getTime();
      // Overlap or insufficient turnaround buffer (< 20 min separation)
      if (startMs < oEnd + 20 * 60_000 && endMs + 20 * 60_000 > oStart) {
        conflicts.push({
          gate_number: currentAssignment.gate_number,
          conflicting_flight: other.flight_number,
          overlap_window: `${other.window_start.slice(11, 16)}–${other.window_end.slice(11, 16)} UTC`,
          reason: `Revised gate window overlaps turnaround buffer of ${other.flight_number} at Gate ${currentAssignment.gate_number}.`,
        });
      }
    }
  }

  const aircraftClass = flight?.aircraft_class || 'NARROWBODY';
  // Find compatible, non-maintenance, non-conflicting alternative gates
  const alternativeGates = airportGates.filter((g) => {
    if (g.id === currentAssignment?.gate_id) return false;
    if (g.status === 'MAINTENANCE') return false;
    const classes = g.compatible_classes.split(',').map((s) => s.trim());
    if (!classes.includes(aircraftClass)) return false;

    // Verify no overlapping assignments in the target window
    if (currentAssignment) {
      const startMs = new Date(currentAssignment.window_start).getTime();
      const endMs = new Date(currentAssignment.window_end).getTime();
      const busy = db
        .prepare(
          `SELECT ga.window_start, ga.window_end
           FROM gate_assignments ga JOIN flights f ON ga.flight_id = f.id
           WHERE ga.gate_id = ? AND f.status != 'CANCELLED'`
        )
        .all(g.id) as Array<{ window_start: string; window_end: string }>;
      for (const b of busy) {
        if (startMs < new Date(b.window_end).getTime() + 15 * 60_000 && endMs + 15 * 60_000 > new Date(b.window_start).getTime()) {
          return false;
        }
      }
    }
    return true;
  });

  const preferredAlt =
    alternativeGates.find((g) => g.status === 'AVAILABLE') || alternativeGates[0] || null;

  const output: Record<string, unknown> = {
    agent: 'GateAgent',
    airport_code: state.airport_code,
    aircraft_class: aircraftClass,
    current_gate: currentAssignment?.gate_number || flight?.gate_number || 'UNASSIGNED',
    current_terminal: currentAssignment?.terminal || 'T1',
    turnaround_requirement_min: currentAssignment?.turnaround_minutes || 45,
    conflicts_detected: conflicts.length,
    conflicts,
    compatible_alternative_gates: alternativeGates.map((g) => ({
      gate_number: g.gate_number,
      terminal: g.terminal,
      status: g.status,
      compatible_classes: g.compatible_classes,
    })),
    recommended_gate: conflicts.length > 0 && preferredAlt ? preferredAlt.gate_number : null,
    suggested_action:
      conflicts.length > 0
        ? preferredAlt
          ? `Reassign from Gate ${currentAssignment?.gate_number} to compatible Gate ${preferredAlt.gate_number} (${preferredAlt.terminal}).`
          : `No compatible contact gate free — request remote stand with airside bus transfer.`
        : `Retain current Gate ${currentAssignment?.gate_number || 'assignment'}; no schedule overlap detected.`,
  };

  return {
    ...state,
    gate_records: airportGates as Array<Record<string, unknown>>,
    gate_output: output,
  };
}
