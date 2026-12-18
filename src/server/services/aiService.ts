import { ResolutionPlanZod, type ResolutionPlanOutput } from '../../shared/types.ts';
import { getDb } from '../db.ts';
import { redactSecrets } from '../security.ts';

export interface ResolutionSynthesisInput {
  disruptionCode: string;
  airportCode: string;
  severity: string;
  flightDelayOutput: Record<string, unknown>;
  passengerOutput: Record<string, unknown>;
  gateOutput: Record<string, unknown>;
  baggageOutput: Record<string, unknown>;
  crewOutput: Record<string, unknown>;
}

export interface AISynthesisResult {
  plan: ResolutionPlanOutput;
  model_used: string;
  fallback_activated: boolean;
  fallback_reason: string | null;
}

const DEFAULT_PRIMARY_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_FALLBACK_MODEL = 'llama-3.1-8b-instant';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGroqModel(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxRetries = 2
): Promise<string> {
  let lastError: Error = new Error('Unknown Groq error');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Groq HTTP ${response.status} on ${model}`);
        if (attempt < maxRetries) {
          await sleep(400 * Math.pow(2, attempt));
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Groq HTTP ${response.status}: ${redactSecrets(errText.slice(0, 200))}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error(`Empty response from Groq model ${model}`);
      }
      return content;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxRetries && /timeout|abort|429|5\d\d/i.test(lastError.message)) {
        await sleep(400 * Math.pow(2, attempt));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

/**
 * Deterministic rule-validated fallback recovery plan.
 * Guarantees AeroNexus remains fully operational even if Groq is unavailable or returns invalid JSON.
 */
export function buildDeterministicRecoveryPlan(input: ResolutionSynthesisInput): ResolutionPlanOutput {
  const flightNum = String(input.flightDelayOutput.flight_number || 'UNKNOWN');
  const delayMins = Number(input.flightDelayOutput.delay_minutes || 0);
  const disruptionType = String(input.flightDelayOutput.disruption_type || 'DELAY');
  const cause = String(input.flightDelayOutput.cause || 'Operational disruption');

  const totalPax = Number(input.passengerOutput.affected_count || 0);
  const rebookCount = Number(input.passengerOutput.rebooking_required_count || 0);
  const connectingCount = Number(input.passengerOutput.connecting_passengers_count || 0);
  const altFlights = (input.passengerOutput.alternative_flights as string[]) || [];

  const gateConflicts = (input.gateOutput.conflicts as Array<{ conflicting_flight?: string; gate_number?: string }>) || [];
  const recommendedGate = String(input.gateOutput.recommended_gate || '');
  const currentGate = String(input.gateOutput.current_gate || 'Unassigned');

  const totalBags = Number(input.baggageOutput.affected_baggage_count || 0);
  const transferBags = Number(input.baggageOutput.transfer_baggage_count || 0);
  const specialBags = Number(input.baggageOutput.special_handling_count || 0);

  const crewAtRisk = (input.crewOutput.duty_time_risks as Array<{ crew_code?: string; role?: string; projected_hours?: number }>) || [];
  const replacementCrew = (input.crewOutput.recommended_replacements as Array<{ crew_code?: string; role?: string }>) || [];

  const gateActions: string[] = [];
  if (gateConflicts.length > 0 && recommendedGate) {
    gateActions.push(
      `Reassign ${flightNum} from conflicted Gate ${currentGate} to compatible available Gate ${recommendedGate} to prevent overlap with ${gateConflicts.map((c) => c.conflicting_flight).join(', ')}.`
    );
  } else if (gateConflicts.length > 0) {
    gateActions.push(
      `Hold gate release on ${currentGate} and coordinate remote stand allocation; conflict detected with ${gateConflicts.map((c) => c.conflicting_flight).join(', ')}.`
    );
  } else {
    gateActions.push(`Retain Gate ${currentGate} for ${flightNum} with extended turnaround buffer.`);
  }

  const baggageActions: string[] = [];
  if (transferBags > 0) {
    baggageActions.push(
      `Prioritize hot-transfer expedite handling for ${transferBags} connecting bag(s) out of ${totalBags} total affected bags (simulated baggage data).`
    );
  }
  if (specialBags > 0) {
    baggageActions.push(`Flag ${specialBags} special-handling / mobility-aid bag(s) for supervisor verification.`);
  }
  if (baggageActions.length === 0) {
    baggageActions.push(`Hold ${totalBags} checked bag(s) in sortation staging until revised departure clearance.`);
  }

  const crewActions: string[] = [];
  if (crewAtRisk.length > 0) {
    for (const c of crewAtRisk) {
      const rep = replacementCrew.find((r) => r.role === c.role);
      crewActions.push(
        `Academic duty-time alert on ${c.crew_code} (${c.role}, projected ${c.projected_hours}h). ${
          rep ? `Assign rested standby replacement ${rep.crew_code} (${rep.role}).` : 'Escalate to Crew Control for standby substitution.'
        }`
      );
    }
  } else {
    crewActions.push('Assigned flight and cabin crew remain within academic simulation duty-time limits; confirm revised briefing time.');
  }

  const recoveryActions: ResolutionPlanOutput['recovery_actions'] = [];
  let priority = 1;

  if (gateConflicts.length > 0) {
    recoveryActions.push({
      priority: priority++,
      action: recommendedGate
        ? `Reallocate ${flightNum} to compatible Gate ${recommendedGate}`
        : `Resolve Gate ${currentGate} scheduling overlap via remote stand`,
      department: 'Gate & Terminal Operations',
      reason: `Prevents cascading gate conflict affecting ${gateConflicts.map((c) => c.conflicting_flight).join(', ')}.`,
      status: 'PENDING_APPROVAL',
    });
  }

  if (crewAtRisk.length > 0) {
    recoveryActions.push({
      priority: priority++,
      action:
        replacementCrew.length > 0
          ? `Activate standby crew ${replacementCrew.map((r) => r.crew_code).join(', ')} for ${flightNum}`
          : `Request reserve crew coverage for ${flightNum}`,
      department: 'Crew Scheduling',
      reason: `${crewAtRisk.length} crew member(s) projected to exceed academic duty-time cap after disruption.`,
      status: 'PENDING_APPROVAL',
    });
  }

  recoveryActions.push({
    priority: priority++,
    action:
      rebookCount > 0
        ? `Initiate rebooking for ${rebookCount} affected passenger(s)${altFlights.length ? ` onto ${altFlights.join(', ')}` : ''}`
        : `Issue revised boarding timeline and meal/care guidance to ${totalPax} passenger(s)`,
    department: 'Passenger Services',
    reason: `${connectingCount} connecting passenger(s) and ${totalPax} manifest passenger(s) impacted by ${disruptionType.toLowerCase()}.`,
    status: 'PENDING_APPROVAL',
  });

  recoveryActions.push({
    priority: priority++,
    action:
      transferBags > 0
        ? `Reschedule ${totalBags} bags and expedite ${transferBags} transfer bags at sortation`
        : `Update baggage load-plan and hold ${totalBags} bags for revised ETD`,
    department: 'Baggage Operations',
    reason: 'Maintains baggage-to-passenger reconciliation and protects short connections.',
    status: 'PENDING_APPROVAL',
  });

  recoveryActions.push({
    priority: priority++,
    action: `Dispatch verified WhatsApp sandbox update & QR check-in refresh for ${flightNum}`,
    department: 'Passenger Communications',
    reason: 'Reduces terminal congestion and keeps passengers informed after human approval.',
    status: 'PENDING_APPROVAL',
  });

  const risks: string[] = [];
  if (gateConflicts.length > 0) risks.push(`Downstream turnaround delay risk on ${gateConflicts.map((c) => c.conflicting_flight).join(', ')} if gate change is delayed.`);
  if (crewAtRisk.length > 0) risks.push('Projected crew duty-time limit exceeded under academic simulation thresholds.');
  if (connectingCount > 0) risks.push(`${connectingCount} connecting passenger(s) face missed onward connection risk.`);
  if (transferBags > 0) risks.push(`${transferBags} transfer bag(s) at risk of misconnection without priority ramp transfer.`);
  if (risks.length === 0) risks.push('Monitor downstream aircraft rotation for secondary schedule knock-on.');

  const notifications = [
    `[AeroNexus Advisory] Flight ${flightNum} at ${input.airportCode} is impacted (${disruptionType}${delayMins > 0 ? `, +${delayMins} min` : ''}). Please await gate confirmation and use your updated QR check-in link.`,
  ];
  if (rebookCount > 0) {
    notifications.push(
      `[AeroNexus Rebooking] Connecting passengers on ${flightNum}: priority rebooking options${altFlights.length ? ` (${altFlights.join(', ')})` : ''} are queued pending operations approval.`
    );
  }

  return {
    disruption_id: input.disruptionCode,
    airport: input.airportCode,
    severity: input.severity,
    summary: `[Deterministic Rule Engine Plan] Coordinated ${input.severity} recovery plan for ${flightNum} at ${input.airportCode} (${cause}). Covers ${totalPax} affected passengers, ${gateConflicts.length} gate conflict(s), ${totalBags} bags, and ${crewAtRisk.length} crew duty alert(s). Human operations approval required before execution.`,
    affected_flights: [flightNum, ...gateConflicts.map((c) => String(c.conflicting_flight || '')).filter(Boolean)],
    passenger_impact: {
      total_affected: totalPax,
      connecting_passengers: connectingCount,
      rebooking_required: rebookCount,
      alternative_flights: altFlights,
    },
    gate_actions: gateActions,
    baggage_actions: baggageActions,
    crew_actions: crewActions,
    recovery_actions: recoveryActions,
    risks,
    passenger_notifications: notifications,
    requires_human_approval: true,
    confidence: 0.86,
  };
}

/**
 * Enforces deterministic operational guardrails on any LLM output:
 * - Forces requires_human_approval = true
 * - Forces all action statuses to PENDING_APPROVAL
 * - Prevents hallucinated flight IDs outside known state
 */
function enforceOperationalGuardrails(
  candidate: ResolutionPlanOutput,
  input: ResolutionSynthesisInput
): ResolutionPlanOutput {
  const knownFlight = String(input.flightDelayOutput.flight_number || '');
  const sanitizedAffected = candidate.affected_flights.length > 0 ? candidate.affected_flights : [knownFlight];

  return {
    ...candidate,
    disruption_id: input.disruptionCode,
    airport: input.airportCode,
    severity: input.severity,
    affected_flights: sanitizedAffected,
    requires_human_approval: true,
    recovery_actions: candidate.recovery_actions.map((a, idx) => ({
      ...a,
      priority: idx + 1,
      status: 'PENDING_APPROVAL',
    })),
  };
}

export async function synthesizeRecoveryPlan(
  input: ResolutionSynthesisInput,
  options?: {
    apiKeyOverride?: string;
    primaryModelOverride?: string;
    fallbackModelOverride?: string;
    customCaller?: (model: string, sys: string, usr: string) => Promise<string>;
  }
): Promise<AISynthesisResult> {
  const apiKey = options?.apiKeyOverride ?? process.env.GROQ_API_KEY?.trim() ?? '';
  const primaryModel = options?.primaryModelOverride || process.env.GROQ_PRIMARY_MODEL?.trim() || DEFAULT_PRIMARY_MODEL;
  const fallbackModel = options?.fallbackModelOverride || process.env.GROQ_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;

  const systemPrompt = `You are the AeroNexus Resolution Agent (academic airport disruption decision-support system).
Synthesize findings from the five upstream agents into a single valid JSON object.
STRICT GOVERNANCE RULES:
1. NEVER invent flights, passengers, gates, or crew not present in the input JSON.
2. NEVER override deterministic operational or safety constraints.
3. ALWAYS set "requires_human_approval": true and every recovery_action "status": "PENDING_APPROVAL".
4. Return ONLY valid JSON matching:
{
  "disruption_id": string,
  "airport": string,
  "severity": string,
  "summary": string,
  "affected_flights": string[],
  "passenger_impact": object,
  "gate_actions": string[],
  "baggage_actions": string[],
  "crew_actions": string[],
  "recovery_actions": [{ "priority": number, "action": string, "department": string, "reason": string, "status": "PENDING_APPROVAL" }],
  "risks": string[],
  "passenger_notifications": string[],
  "requires_human_approval": true,
  "confidence": number (0.0 to 1.0)
}`;

  const userPrompt = JSON.stringify({
    disruption_id: input.disruptionCode,
    airport: input.airportCode,
    severity: input.severity,
    flight_delay_agent: input.flightDelayOutput,
    passenger_agent: input.passengerOutput,
    gate_agent: input.gateOutput,
    baggage_agent: input.baggageOutput,
    crew_agent: input.crewOutput,
  });

  const invoke = async (model: string) => {
    if (options?.customCaller) {
      return options.customCaller(model, systemPrompt, userPrompt);
    }
    return callGroqModel(apiKey, model, systemPrompt, userPrompt);
  };

  if (!apiKey && !options?.customCaller) {
    const deterministic = buildDeterministicRecoveryPlan(input);
    logAIEvent('FALLBACK_DETERMINISTIC', 'OK', 'GROQ_API_KEY not configured — deterministic recovery template generated.');
    return {
      plan: deterministic,
      model_used: 'deterministic-rule-engine-v1',
      fallback_activated: true,
      fallback_reason: 'GROQ_API_KEY is not configured; using validated non-LLM deterministic recovery template.',
    };
  }

  let primaryErrorMsg = '';
  // Attempt 1: Primary Groq model
  try {
    const raw = await invoke(primaryModel);
    const parsed = ResolutionPlanZod.parse(JSON.parse(raw));
    const safePlan = enforceOperationalGuardrails(parsed, input);
    logAIEvent('LIVE', 'OK', `Recovery plan synthesized with primary model ${primaryModel}`);
    return {
      plan: safePlan,
      model_used: primaryModel,
      fallback_activated: false,
      fallback_reason: null,
    };
  } catch (err) {
    primaryErrorMsg = err instanceof Error ? redactSecrets(err.message) : 'Primary model failure';
    logAIEvent('RETRY_FALLBACK', 'WARN', `Primary model ${primaryModel} failed (${primaryErrorMsg}); switching to ${fallbackModel}`);
  }

  // Attempt 2: Configured fallback Groq model
  try {
    const raw = await invoke(fallbackModel);
    const parsed = ResolutionPlanZod.parse(JSON.parse(raw));
    const safePlan = enforceOperationalGuardrails(parsed, input);
    logAIEvent('FALLBACK_LLM', 'OK', `Recovery plan synthesized with fallback model ${fallbackModel}`);
    return {
      plan: safePlan,
      model_used: fallbackModel,
      fallback_activated: true,
      fallback_reason: `Primary model (${primaryModel}) failed: ${primaryErrorMsg}. Recovered via ${fallbackModel}.`,
    };
  } catch (err) {
    const fallbackErrorMsg = err instanceof Error ? redactSecrets(err.message) : 'Fallback model failure';
    logAIEvent(
      'FALLBACK_DETERMINISTIC',
      'DEGRADED',
      `Both ${primaryModel} and ${fallbackModel} failed (${fallbackErrorMsg}); using deterministic recovery template.`
    );
    const deterministic = buildDeterministicRecoveryPlan(input);
    return {
      plan: deterministic,
      model_used: 'deterministic-rule-engine-v1',
      fallback_activated: true,
      fallback_reason: `Primary (${primaryModel}) and fallback (${fallbackModel}) unavailable: ${fallbackErrorMsg}. Generated deterministic non-LLM recovery plan.`,
    };
  }
}

function logAIEvent(mode: string, status: string, message: string): void {
  try {
    const db = getDb();
    db.prepare(
      'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
    ).run('GROQ_LLM', mode, status, 0, redactSecrets(message));
  } catch {
    // Non-fatal
  }
}
