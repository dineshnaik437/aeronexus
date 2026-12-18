import { getDb } from '../db.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 5: CREW AGENT
 * Evaluates assigned flight and cabin crew, projects duty duration after delay,
 * identifies potential academic duty-time limit breaches, and matches rested standby replacements.
 */
export async function runCrewAgent(state: AgentState): Promise<AgentState> {
  const db = getDb();
  const assignedCrew = db
    .prepare(
      `SELECT c.*, ca.role_on_flight, ca.estimated_flight_hours
       FROM crew_assignments ca
       JOIN crew c ON ca.crew_id = c.id
       WHERE ca.flight_id = ?`
    )
    .all(state.flight_id) as Array<{
    id: number;
    crew_code: string;
    role: string;
    airport_code: string;
    availability_status: string;
    duty_status: string;
    current_duty_hours: number;
    max_duty_hours: number;
    rest_hours_completed: number;
    role_on_flight: string;
    estimated_flight_hours: number;
  }>;

  const standbyCrew = db
    .prepare(
      `SELECT * FROM crew
       WHERE airport_code = ? AND availability_status = 'STANDBY'
       ORDER BY current_duty_hours ASC`
    )
    .all(state.airport_code) as Array<{
    id: number;
    crew_code: string;
    role: string;
    current_duty_hours: number;
    max_duty_hours: number;
    rest_hours_completed: number;
  }>;

  const delayHours = state.delay_minutes / 60;
  const dutyTimeRisks: Array<{
    crew_code: string;
    role: string;
    current_hours: number;
    projected_hours: number;
    academic_limit_hours: number;
    risk_level: 'EXCEEDED' | 'APPROACHING';
  }> = [];

  const recommendedReplacements: Array<{
    replaces_crew_code: string;
    crew_code: string;
    role: string;
    rest_hours_completed: number;
  }> = [];

  const usedStandbyIds = new Set<number>();

  for (const member of assignedCrew) {
    const projected = Math.round((member.current_duty_hours + delayHours + member.estimated_flight_hours) * 10) / 10;
    if (projected > member.max_duty_hours) {
      dutyTimeRisks.push({
        crew_code: member.crew_code,
        role: member.role,
        current_hours: member.current_duty_hours,
        projected_hours: projected,
        academic_limit_hours: member.max_duty_hours,
        risk_level: 'EXCEEDED',
      });

      const match = standbyCrew.find(
        (s) => s.role === member.role && !usedStandbyIds.has(s.id) && s.current_duty_hours + member.estimated_flight_hours <= s.max_duty_hours
      );
      if (match) {
        usedStandbyIds.add(match.id);
        recommendedReplacements.push({
          replaces_crew_code: member.crew_code,
          crew_code: match.crew_code,
          role: match.role,
          rest_hours_completed: match.rest_hours_completed,
        });
      }
    } else if (projected >= member.max_duty_hours - 0.75) {
      dutyTimeRisks.push({
        crew_code: member.crew_code,
        role: member.role,
        current_hours: member.current_duty_hours,
        projected_hours: projected,
        academic_limit_hours: member.max_duty_hours,
        risk_level: 'APPROACHING',
      });
    }
  }

  const output: Record<string, unknown> = {
    agent: 'CrewAgent',
    regulatory_disclaimer:
      'Simplified academic simulation duty-time rules (not certified DGCA/FAA/EASA FDTL compliance).',
    assigned_crew_count: assignedCrew.length,
    assigned_crew: assignedCrew.map((c) => ({
      crew_code: c.crew_code,
      role: c.role,
      current_duty_hours: c.current_duty_hours,
      projected_hours_with_delay: Math.round((c.current_duty_hours + delayHours + c.estimated_flight_hours) * 10) / 10,
      max_duty_hours: c.max_duty_hours,
    })),
    standby_available_count: standbyCrew.length,
    duty_time_risks: dutyTimeRisks,
    recommended_replacements: recommendedReplacements,
    recommendations:
      dutyTimeRisks.length > 0
        ? [
            `Flag ${dutyTimeRisks.length} crew member(s) for duty-time review before departure clearance.`,
            recommendedReplacements.length > 0
              ? `Assign rested standby replacement(s): ${recommendedReplacements.map((r) => `${r.crew_code} (${r.role})`).join(', ')}.`
              : 'Escalate to Network Crew Control for reserve positioning.',
          ]
        : ['All assigned flight & cabin crew remain within academic simulation duty limits.'],
  };

  return {
    ...state,
    crew_records: assignedCrew as Array<Record<string, unknown>>,
    crew_output: output,
  };
}
