import { getDb } from '../db.ts';
import type { AgentState } from '../graph/state.ts';

/**
 * AGENT 4: BAGGAGE AGENT
 * Retrieves simulated baggage records linked to the disrupted flight, flags transfer bags
 * and special-handling mobility/fragile items, and recommends sortation/reconciliation actions.
 */
export async function runBaggageAgent(state: AgentState): Promise<AgentState> {
  const db = getDb();
  const bags = db
    .prepare(
      `SELECT b.id, b.baggage_ref, b.handling_status, b.is_transfer, b.transfer_flight,
              b.special_handling, b.disruption_status, b.weight_kg, b.data_source,
              p.passenger_ref
       FROM baggage b
       JOIN passengers p ON b.passenger_id = p.id
       WHERE b.flight_id = ?`
    )
    .all(state.flight_id) as Array<{
    id: number;
    baggage_ref: string;
    handling_status: string;
    is_transfer: number;
    transfer_flight: string | null;
    special_handling: string | null;
    disruption_status: string;
    weight_kg: number;
    data_source: string;
    passenger_ref: string;
  }>;

  const transferBags = bags.filter((b) => b.is_transfer === 1);
  const specialBags = bags.filter((b) => Boolean(b.special_handling));
  const totalWeightKg = Math.round(bags.reduce((acc, b) => acc + b.weight_kg, 0) * 10) / 10;

  const handlingConflicts: string[] = [];
  if (state.disruption_type === 'CANCELLATION') {
    handlingConflicts.push(`All ${bags.length} checked bags require offload and baggage-passenger reconciliation.`);
  } else if (transferBags.length > 0 && state.delay_minutes >= 30) {
    handlingConflicts.push(
      `${transferBags.length} transfer bag(s) risk missing onward flights (${[...new Set(transferBags.map((b) => b.transfer_flight))].join(', ')}).`
    );
  }
  if (specialBags.length > 0) {
    handlingConflicts.push(`${specialBags.length} special-handling item(s) require dedicated ramp supervisor tracking.`);
  }

  const recommendations: string[] = [];
  if (state.disruption_type === 'CANCELLATION') {
    recommendations.push(`Retrieve ${bags.length} bags to Terminal reclaim belt or re-tag for confirmed rebooked flights.`);
  } else {
    recommendations.push(`Hold ${bags.length} checked bags (${totalWeightKg} kg) in sortation staging until gate & ETD lock.`);
    if (transferBags.length > 0) {
      recommendations.push(`Dispatch tail-to-tail expedite tug for ${transferBags.length} connecting transfer bag(s).`);
    }
  }
  if (specialBags.length > 0) {
    recommendations.push(`Prioritize ${specialBags.map((s) => `${s.baggage_ref} (${s.special_handling})`).join(', ')}.`);
  }

  const output: Record<string, unknown> = {
    agent: 'BaggageAgent',
    data_source_label: 'SIMULATED_BAGGAGE_SYSTEM (Academic demonstration data — not connected to live BHS)',
    affected_baggage_count: bags.length,
    total_weight_kg: totalWeightKg,
    transfer_baggage_count: transferBags.length,
    transfer_baggage_refs: transferBags.map((b) => ({
      baggage_ref: b.baggage_ref,
      passenger_ref: b.passenger_ref,
      transfer_flight: b.transfer_flight,
    })),
    special_handling_count: specialBags.length,
    special_handling_refs: specialBags.map((b) => ({
      baggage_ref: b.baggage_ref,
      type: b.special_handling,
    })),
    handling_conflicts: handlingConflicts,
    recommendations,
  };

  return {
    ...state,
    baggage_records: bags as Array<Record<string, unknown>>,
    baggage_output: output,
  };
}
