import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { initSchema, seedDatabase, setDbForTesting, hashPassword, verifyPassword } from '../src/server/db.ts';
import { classifyDisruptionSeverity, createOrSimulateDisruption } from '../src/server/services/disruptionEngine.ts';
import { runFlightDelayAgent } from '../src/server/agents/flightDelayAgent.ts';
import { runPassengerAgent } from '../src/server/agents/passengerAgent.ts';
import { runGateAgent } from '../src/server/agents/gateAgent.ts';
import { runBaggageAgent } from '../src/server/agents/baggageAgent.ts';
import { runCrewAgent } from '../src/server/agents/crewAgent.ts';
import { runSixAgentWorkflow } from '../src/server/graph/workflow.ts';
import { synthesizeRecoveryPlan } from '../src/server/services/aiService.ts';
import { generatePassengerCheckinQR, inspectCheckinToken, redeemCheckinToken } from '../src/server/services/qrService.ts';
import { sendWhatsAppNotification } from '../src/server/services/whatsappService.ts';
import { verifyTwilioSignature, redactSecrets } from '../src/server/security.ts';
import type { AgentState } from '../src/server/graph/state.ts';

function setupTestDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  setDbForTesting(db);
  initSchema(db);
  seedDatabase(db);
  return db;
}

test('1. Database schema creates all 17 tables and seeds HYD, BOM, VTZ airports', () => {
  const db = setupTestDb();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  assert.ok(tables.length >= 17, `Expected >= 17 tables, found ${tables.length}`);

  const airports = db.prepare('SELECT code FROM airports ORDER BY code').all() as Array<{ code: string }>;
  assert.deepEqual(
    airports.map((a) => a.code),
    ['BOM', 'HYD', 'VTZ']
  );

  const ai101 = db.prepare("SELECT flight_number, airport_code FROM flights WHERE flight_number = 'AI101'").get() as
    | { flight_number: string; airport_code: string }
    | undefined;
  assert.equal(ai101?.airport_code, 'HYD');
});

test('2. Disruption engine classifies Normal, Minor, Moderate, Major, Critical, Cancellation, Diversion accurately', () => {
  assert.equal(classifyDisruptionSeverity('DELAY', 10), 'NORMAL');
  assert.equal(classifyDisruptionSeverity('DELAY', 20), 'MINOR');
  assert.equal(classifyDisruptionSeverity('DELAY', 45), 'MODERATE');
  assert.equal(classifyDisruptionSeverity('DELAY', 90), 'MAJOR');
  assert.equal(classifyDisruptionSeverity('DELAY', 135), 'CRITICAL');
  assert.equal(classifyDisruptionSeverity('CANCELLATION', 0), 'CANCELLATION');
  assert.equal(classifyDisruptionSeverity('DIVERSION', 80), 'DIVERSION');
  assert.equal(classifyDisruptionSeverity('WEATHER', 75), 'MAJOR');
});

test('3. Flagship HYD AI101 90-minute delay simulation runs all 6 sequential agents and detects Gate G12 conflict & crew risk', async () => {
  const db = setupTestDb();
  const ai101 = db.prepare("SELECT id FROM flights WHERE flight_number = 'AI101'").get() as { id: number };

  const sim = createOrSimulateDisruption({
    flightId: ai101.id,
    disruptionType: 'DELAY',
    delayMinutes: 90,
    cause: 'Automated test: 90-minute delay on HYD AI101',
    isSimulation: true,
  });

  assert.equal(sim.severity, 'MAJOR');
  assert.ok(sim.affectedPassengers > 0);

  const workflow = await runSixAgentWorkflow(sim.disruptionId);
  assert.equal(workflow.errors.length, 0);
  assert.ok(workflow.flight_delay_output);
  assert.ok(workflow.passenger_output);
  assert.ok(workflow.gate_output);
  assert.ok(workflow.baggage_output);
  assert.ok(workflow.crew_output);
  assert.ok(workflow.resolution_output);

  // Verify Gate Agent caught Gate G12 overlap with 6E204 and recommended a compatible alternative gate
  assert.ok(Number(workflow.gate_output!.conflicts_detected) >= 1);
  assert.ok(workflow.gate_output!.recommended_gate);

  // Verify Crew Agent flagged duty-time risk on CRW-HYD-03 (7.8h + 1.5h delay + 2.5h flight > 10h limit)
  const crewRisks = workflow.crew_output!.duty_time_risks as Array<{ crew_code: string }>;
  assert.ok(crewRisks.length >= 1);

  // Verify Resolution Plan enforces human approval and persisted in DB
  assert.equal(workflow.resolution_output!.requires_human_approval, true);
  assert.ok(workflow.recovery_plan_id);

  const execRows = db
    .prepare('SELECT step_order, status FROM agent_executions WHERE workflow_run_id = ? ORDER BY step_order')
    .all(workflow.workflow_run_id) as Array<{ step_order: number; status: string }>;
  assert.equal(execRows.length, 6);
  assert.ok(execRows.every((r) => r.status === 'COMPLETED'));
});

test('4. Individual agents execute independently on shared AgentState', async () => {
  const db = setupTestDb();
  const dis = db.prepare('SELECT * FROM disruptions LIMIT 1').get() as {
    id: number;
    disruption_code: string;
    airport_code: 'HYD' | 'BOM' | 'VTZ';
    flight_id: number;
    disruption_type: string;
    delay_minutes: number;
    severity: string;
    cause: string;
  };

  let state: AgentState = {
    workflow_run_id: 'WF-UNIT',
    disruption_id: dis.id,
    disruption_code: dis.disruption_code,
    airport_code: dis.airport_code,
    flight_id: dis.flight_id,
    disruption_type: dis.disruption_type,
    delay_minutes: dis.delay_minutes,
    severity: dis.severity,
    cause: dis.cause,
    flight_record: null,
    airport_record: null,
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
    started_at: new Date().toISOString(),
    completed_at: null,
  };

  state = await runFlightDelayAgent(state);
  assert.equal(state.flight_delay_output?.agent, 'FlightDelayAgent');
  state = await runPassengerAgent(state);
  assert.equal(state.passenger_output?.agent, 'PassengerAgent');
  state = await runGateAgent(state);
  assert.equal(state.gate_output?.agent, 'GateAgent');
  state = await runBaggageAgent(state);
  assert.equal(state.baggage_output?.agent, 'BaggageAgent');
  state = await runCrewAgent(state);
  assert.equal(state.crew_output?.agent, 'CrewAgent');
});

test('5. AI synthesis handles primary failure -> fallback model success, invalid JSON, and deterministic fallback', async () => {
  setupTestDb();
  const baseInput = {
    disruptionCode: 'DIS-TEST',
    airportCode: 'HYD',
    severity: 'MAJOR',
    flightDelayOutput: { flight_number: 'AI101', delay_minutes: 90, disruption_type: 'DELAY', cause: 'Test' },
    passengerOutput: { affected_count: 14, rebooking_required_count: 3, connecting_passengers_count: 3, alternative_flights: ['AI542'] },
    gateOutput: { current_gate: 'G12', conflicts: [{ conflicting_flight: '6E204', gate_number: 'G12' }], recommended_gate: 'G16' },
    baggageOutput: { affected_baggage_count: 10, transfer_baggage_count: 3, special_handling_count: 1 },
    crewOutput: { duty_time_risks: [{ crew_code: 'CRW-HYD-03', role: 'LEAD_CABIN_CREW', projected_hours: 11.8 }], recommended_replacements: [{ crew_code: 'CRW-HYD-07', role: 'LEAD_CABIN_CREW' }] },
  };

  // Case A: Primary fails, fallback model returns valid JSON
  const resFallbackLlm = await synthesizeRecoveryPlan(baseInput, {
    primaryModelOverride: 'primary-test',
    fallbackModelOverride: 'fallback-test',
    customCaller: async (model) => {
      if (model === 'primary-test') throw new Error('Simulated 429 rate limit');
      return JSON.stringify({
        disruption_id: 'DIS-TEST',
        airport: 'HYD',
        severity: 'MAJOR',
        summary: 'Fallback LLM synthesized plan',
        affected_flights: ['AI101', '6E204'],
        passenger_impact: { affected: 14 },
        gate_actions: ['Move AI101 to G16'],
        baggage_actions: ['Expedite 3 transfer bags'],
        crew_actions: ['Swap CRW-HYD-03 with CRW-HYD-07'],
        recovery_actions: [{ priority: 1, action: 'Move gate', department: 'Gate Ops', reason: 'Conflict', status: 'PENDING_APPROVAL' }],
        risks: ['Tight connection'],
        passenger_notifications: ['Advisory text'],
        requires_human_approval: true,
        confidence: 0.91,
      });
    },
  });
  assert.equal(resFallbackLlm.model_used, 'fallback-test');
  assert.equal(resFallbackLlm.fallback_activated, true);

  // Case B: Primary returns malformed JSON, fallback throws timeout -> deterministic recovery template
  const resDeterministic = await synthesizeRecoveryPlan(baseInput, {
    primaryModelOverride: 'primary-test',
    fallbackModelOverride: 'fallback-test',
    customCaller: async (model) => {
      if (model === 'primary-test') return 'NOT VALID JSON {{{';
      throw new Error('Timeout');
    },
  });
  assert.equal(resDeterministic.model_used, 'deterministic-rule-engine-v1');
  assert.equal(resDeterministic.fallback_activated, true);
  assert.equal(resDeterministic.plan.requires_human_approval, true);
  assert.ok(resDeterministic.plan.recovery_actions.length >= 3);
});

test('6. QR Check-In token generation, validation, single-use redemption, and WhatsApp sandbox deduplication', async () => {
  const db = setupTestDb();
  const pax = db.prepare('SELECT id FROM passengers LIMIT 1').get() as { id: number };

  const qr = await generatePassengerCheckinQR(pax.id, 'http://localhost:3000', 60);
  assert.ok(qr.qr_data_url.startsWith('data:image/png;base64,'));

  const inspected = inspectCheckinToken(qr.token);
  assert.equal(inspected.valid, true);

  const redeemed = redeemCheckinToken(qr.token);
  assert.equal(redeemed.success, true);

  // Prevent token reuse
  const secondRedeem = redeemCheckinToken(qr.token);
  assert.equal(secondRedeem.success, false);

  // WhatsApp Sandbox & Duplicate prevention
  const firstSend = await sendWhatsAppNotification({
    passengerId: pax.id,
    templateType: 'DELAY',
    messageBody: 'Flight delayed 90 minutes. Check AeroNexus.',
  });
  assert.equal(firstSend.channel, 'WHATSAPP_SANDBOX');
  assert.equal(firstSend.duplicateSkipped, false);

  const dupSend = await sendWhatsAppNotification({
    passengerId: pax.id,
    templateType: 'DELAY',
    messageBody: 'Flight delayed 90 minutes. Check AeroNexus.',
  });
  assert.equal(dupSend.duplicateSkipped, true);
});

test('7. Security utilities: scrypt password hashing, Twilio HMAC validation, and secret redaction', () => {
  const hashed = hashPassword('AeroSecurePass!2026');
  assert.equal(verifyPassword('AeroSecurePass!2026', hashed), true);
  assert.equal(verifyPassword('WrongPassword', hashed), false);

  const authToken = 'test_twilio_secret_token';
  const url = 'https://example.ngrok.app/webhooks/twilio';
  const params = { MessageSid: 'SM12345', MessageStatus: 'delivered' };
  const expectedSig = crypto
    .createHmac('sha1', authToken)
    .update(`${url}MessageSidSM12345MessageStatusdelivered`, 'utf8')
    .digest('base64');

  assert.equal(verifyTwilioSignature(authToken, expectedSig, url, params), true);
  assert.equal(verifyTwilioSignature(authToken, 'invalid_sig', url, params), false);

  const redacted = redactSecrets('Failed with key gsk_1234567890abcdef and Bearer tok.en123');
  assert.equal(redacted.includes('gsk_1234567890abcdef'), false);
  assert.equal(redacted.includes('tok.en123'), false);
});
