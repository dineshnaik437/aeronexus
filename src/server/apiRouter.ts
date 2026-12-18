import express, { type Router } from 'express';
import { z } from 'zod';
import type { AirportCode, DisruptionType } from '../shared/types.ts';
import { getDb, hashPassword, verifyPassword } from './db.ts';
import {
  createSessionToken,
  rateLimit,
  requireAuth,
  requireRole,
  revokeSessionToken,
  verifyTwilioSignature,
  type AuthenticatedRequest,
} from './security.ts';
import { createOrSimulateDisruption } from './services/disruptionEngine.ts';
import { runSixAgentWorkflow } from './graph/workflow.ts';
import { fetchAircraftTelemetry } from './services/openskyService.ts';
import { getAllAirportsWeather } from './services/weatherService.ts';
import { sendWhatsAppNotification } from './services/whatsappService.ts';
import {
  generatePassengerCheckinQR,
  inspectCheckinToken,
  redeemCheckinToken,
} from './services/qrService.ts';

function recordAudit(
  user: { id?: number; username: string; role: string },
  action: string,
  resourceType: string,
  resourceId: string,
  details: Record<string, unknown> = {}
): void {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO audit_logs (user_id, username, role, action, resource_type, resource_id, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(user.id ?? null, user.username, user.role, action, resourceType, resourceId, JSON.stringify(details));
  } catch {
    // Non-fatal
  }
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Mitigate spreadsheet CSV formula injection
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return 'no_records\n';
  const headers = Object.keys(rows[0]);
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return lines.join('\n');
}

function isValidAirport(code: unknown): code is AirportCode {
  return code === 'HYD' || code === 'BOM' || code === 'VTZ';
}

const ALLOWED_REPORT_TYPES = new Set([
  'daily',
  'airport',
  'flight',
  'agents',
  'recovery',
  'notifications',
  'audit',
]);

function normalizeReportType(raw: unknown): string {
  return typeof raw === 'string' && ALLOWED_REPORT_TYPES.has(raw) ? raw : 'daily';
}

function resolvePublicBaseUrl(req: express.Request): string {
  const explicit = process.env.PUBLIC_BASE_URL?.trim() || process.env.APP_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = req.get('x-forwarded-host')?.split(',')[0]?.trim();
  return `${forwardedProto || req.protocol}://${forwardedHost || req.get('host') || 'localhost'}`.replace(/\/+$/, '');
}

export function createApiRouter(): Router {
  const router = express.Router();

  // ---------------- HEALTH CHECK ----------------

  router.get('/health', (_req, res) => {
    try {
      const db = getDb();
      db.prepare('SELECT 1 as ok').get();
      res.json({ status: 'ok', timestamp: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  // ---------------- AUTHENTICATION ROUTES ----------------

  router.get('/auth/status', (_req, res) => {
    const db = getDb();
    const adminCount = db
      .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`)
      .get() as { c: number };
    const envAdminConfigured = Boolean(process.env.ADMIN_USERNAME?.trim() && process.env.ADMIN_PASSWORD?.trim());
    res.json({
      initialized: adminCount.c > 0 || envAdminConfigured,
      envAdminConfigured,
    });
  });

  const SetupSchema = z.object({
    username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/),
    password: z.string().min(8).max(128),
    display_name: z.string().trim().min(2).max(80).default('Chief Operations Administrator'),
    create_ops_account: z.boolean().optional(),
    ops_username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
    ops_password: z.string().min(8).max(128).optional(),
  });

  router.post('/auth/setup', rateLimit('auth_setup', 10, 60_000), (req, res) => {
    const db = getDb();
    const envAdminConfigured = Boolean(process.env.ADMIN_USERNAME?.trim() && process.env.ADMIN_PASSWORD?.trim());
    const adminCount = db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number };

    if (adminCount.c > 0 || envAdminConfigured) {
      res.status(409).json({ error: 'Administrator account is already initialized. Please sign in.' });
      return;
    }

    const parsed = SetupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid setup credentials. Username (3+ chars) and password (8+ chars) required.' });
      return;
    }

    const { username, password, display_name, create_ops_account, ops_username, ops_password } = parsed.data;
    try {
      const hashed = hashPassword(password);
      const result = db
        .prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)')
        .run(username, hashed, 'admin', display_name);
      const userId = Number(result.lastInsertRowid);

      if (create_ops_account && ops_username && ops_password && ops_username !== username) {
        db.prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)').run(
          ops_username,
          hashPassword(ops_password),
          'operations',
          'Airport Operations Officer'
        );
      }

      const authUser = { id: userId, username, display_name, role: 'admin' as const };
      const token = createSessionToken(authUser);
      recordAudit(authUser, 'CLAIM_ADMIN_SETUP', 'USER', String(userId), { username });
      res.status(201).json({ token, user: authUser });
    } catch {
      res.status(409).json({ error: 'Setup already completed or username conflict.' });
    }
  });

  const LoginSchema = z.object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(128),
  });

  router.post('/auth/login', rateLimit('auth_login', 25, 60_000), (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const db = getDb();
    const row = db
      .prepare('SELECT id, username, password_hash, role, display_name FROM users WHERE username = ?')
      .get(parsed.data.username) as
      | { id: number; username: string; password_hash: string; role: 'admin' | 'operations'; display_name: string }
      | undefined;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const user = { id: row.id, username: row.username, display_name: row.display_name, role: row.role };
    const token = createSessionToken(user);
    recordAudit(user, 'LOGIN', 'SESSION', String(user.id));
    res.json({ token, user });
  });

  router.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authToken) revokeSessionToken(req.authToken);
    if (req.user) recordAudit(req.user, 'LOGOUT', 'SESSION', String(req.user.id));
    res.json({ success: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  const CreateUserSchema = z.object({
    username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/),
    password: z.string().min(8).max(128),
    role: z.enum(['admin', 'operations']),
    display_name: z.string().trim().min(2).max(80),
  });

  router.post('/auth/users', requireAuth, requireRole(['admin']), (req: AuthenticatedRequest, res) => {
    const parsed = CreateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid user parameters.' });
      return;
    }
    const db = getDb();
    try {
      const r = db
        .prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)')
        .run(parsed.data.username, hashPassword(parsed.data.password), parsed.data.role, parsed.data.display_name);
      recordAudit(req.user!, 'CREATE_USER', 'USER', String(r.lastInsertRowid), {
        username: parsed.data.username,
        role: parsed.data.role,
      });
      res.status(201).json({
        id: Number(r.lastInsertRowid),
        username: parsed.data.username,
        role: parsed.data.role,
        display_name: parsed.data.display_name,
      });
    } catch {
      res.status(409).json({ error: 'Username already exists.' });
    }
  });

  router.get('/auth/users', requireAuth, requireRole(['admin']), (_req, res) => {
    const db = getDb();
    const users = db.prepare('SELECT id, username, role, display_name, created_at FROM users ORDER BY id ASC').all();
    res.json({ users });
  });

  // ---------------- PUBLIC DEMO QR CHECK-IN ROUTES ----------------

  router.get('/checkin/:token', (req, res) => {
    const result = inspectCheckinToken(req.params.token);
    res.status(result.passenger ? 200 : 404).json(result);
  });

  router.post('/checkin/:token/confirm', rateLimit('checkin_confirm', 30, 60_000), (req, res) => {
    const result = redeemCheckinToken(req.params.token);
    res.status(result.success ? 200 : 400).json(result);
  });

  // ---------------- TWILIO WEBHOOK (HMAC SIGNATURE VERIFIED) ----------------

  router.post('/webhooks/twilio', express.urlencoded({ extended: false }), (req, res) => {
    const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() || '';
    const sigHeader = req.header('X-Twilio-Signature');
    const baseUrl = resolvePublicBaseUrl(req);
    const fullUrl = `${baseUrl}${req.originalUrl}`;
    const params = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;

    if (!authToken || !verifyTwilioSignature(authToken, sigHeader, fullUrl, params)) {
      res.status(403).json({ error: 'Invalid or unconfigured Twilio webhook signature.' });
      return;
    }

    const messageSid = params.MessageSid || params.SmsSid;
    const messageStatus = (params.MessageStatus || params.SmsStatus || 'RECEIVED').toUpperCase();
    if (messageSid) {
      const db = getDb();
      db.prepare('UPDATE notifications SET delivery_status = ? WHERE external_sid = ?').run(messageStatus, messageSid);
    }
    res.status(200).json({ status: 'acknowledged' });
  });

  // ---------------- PROTECTED OPERATIONS ROUTES ----------------

  router.get('/dashboard', requireAuth, async (req, res) => {
    const db = getDb();
    const airportParam = req.query.airport;
    const airportFilter = isValidAirport(airportParam) ? airportParam : null;

    const flights = (
      airportFilter
        ? db.prepare('SELECT * FROM flights WHERE airport_code = ?').all(airportFilter)
        : db.prepare('SELECT * FROM flights').all()
    ) as Array<{ id: number; status: string; delay_minutes: number }>;

    const disruptions = (
      airportFilter
        ? db
            .prepare(
              `SELECT d.*, f.flight_number, f.airline,
                      (SELECT id FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as recovery_plan_id,
                      (SELECT approval_status FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as approval_status
               FROM disruptions d JOIN flights f ON d.flight_id = f.id
               WHERE d.airport_code = ? ORDER BY d.id DESC`
            )
            .all(airportFilter)
        : db
            .prepare(
              `SELECT d.*, f.flight_number, f.airline,
                      (SELECT id FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as recovery_plan_id,
                      (SELECT approval_status FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as approval_status
               FROM disruptions d JOIN flights f ON d.flight_id = f.id
               ORDER BY d.id DESC`
            )
            .all()
    ) as Array<{ severity: string; status: string; affected_passengers: number }>;

    const gates = (
      airportFilter
        ? db.prepare('SELECT status FROM gates WHERE airport_code = ?').all(airportFilter)
        : db.prepare('SELECT status FROM gates').all()
    ) as Array<{ status: string }>;

    const crew = (
      airportFilter
        ? db.prepare('SELECT availability_status FROM crew WHERE airport_code = ?').all(airportFilter)
        : db.prepare('SELECT availability_status FROM crew').all()
    ) as Array<{ availability_status: string }>;

    const affectedPaxRow = (
      airportFilter
        ? db
            .prepare(
              `SELECT COUNT(*) as c FROM passengers p JOIN flights f ON p.flight_id = f.id
               WHERE f.airport_code = ? AND p.passenger_status = 'AFFECTED'`
            )
            .get(airportFilter)
        : db.prepare(`SELECT COUNT(*) as c FROM passengers WHERE passenger_status = 'AFFECTED'`).get()
    ) as { c: number };

    const activeRecoveryRow = (
      airportFilter
        ? db
            .prepare(`SELECT COUNT(*) as c FROM recovery_plans WHERE airport_code = ? AND approval_status = 'PENDING_APPROVAL'`)
            .get(airportFilter)
        : db.prepare(`SELECT COUNT(*) as c FROM recovery_plans WHERE approval_status = 'PENDING_APPROVAL'`).get()
    ) as { c: number };

    const recentRecoveryPlans = (
      airportFilter
        ? db
            .prepare(
              `SELECT rp.id, rp.disruption_id, d.disruption_code, f.flight_number, rp.airport_code, rp.severity,
                      rp.summary, rp.model_used, rp.fallback_activated, rp.confidence, rp.approval_status, rp.created_at
               FROM recovery_plans rp
               JOIN disruptions d ON rp.disruption_id = d.id
               JOIN flights f ON d.flight_id = f.id
               WHERE rp.airport_code = ?
               ORDER BY rp.id DESC LIMIT 5`
            )
            .all(airportFilter)
        : db
            .prepare(
              `SELECT rp.id, rp.disruption_id, d.disruption_code, f.flight_number, rp.airport_code, rp.severity,
                      rp.summary, rp.model_used, rp.fallback_activated, rp.confidence, rp.approval_status, rp.created_at
               FROM recovery_plans rp
               JOIN disruptions d ON rp.disruption_id = d.id
               JOIN flights f ON d.flight_id = f.id
               ORDER BY rp.id DESC LIMIT 5`
            )
            .all()
    );

    const recentAgentRuns = airportFilter
      ? db
          .prepare(
            `SELECT ae.workflow_run_id, ae.disruption_id, d.disruption_code, f.flight_number,
                    ae.agent_name, ae.step_order, ae.status, ae.duration_ms, ae.completed_at
             FROM agent_executions ae
             JOIN disruptions d ON ae.disruption_id = d.id
             JOIN flights f ON d.flight_id = f.id
             WHERE d.airport_code = ?
             ORDER BY ae.id DESC LIMIT 12`
          )
          .all(airportFilter)
      : db
          .prepare(
            `SELECT ae.workflow_run_id, ae.disruption_id, d.disruption_code, f.flight_number,
                    ae.agent_name, ae.step_order, ae.status, ae.duration_ms, ae.completed_at
             FROM agent_executions ae
             JOIN disruptions d ON ae.disruption_id = d.id
             JOIN flights f ON d.flight_id = f.id
             ORDER BY ae.id DESC LIMIT 12`
          )
          .all();

    const weather = await getAllAirportsWeather();
    const airports = db.prepare('SELECT * FROM airports ORDER BY code ASC').all();

    const statusCounts = {
      ON_TIME: flights.filter((f) => f.status === 'ON_TIME').length,
      DELAYED: flights.filter((f) => f.status === 'DELAYED').length,
      CANCELLED: flights.filter((f) => f.status === 'CANCELLED').length,
      DIVERTED: flights.filter((f) => f.status === 'DIVERTED').length,
    };

    const severityMap: Record<string, number> = {
      MINOR: 0,
      MODERATE: 0,
      MAJOR: 0,
      CRITICAL: 0,
      CANCELLATION: 0,
      DIVERSION: 0,
    };
    for (const d of disruptions) {
      if (d.severity in severityMap) {
        severityMap[d.severity]++;
      }
    }

    const integrationWarnings: string[] = [];
    if (!process.env.GROQ_API_KEY?.trim()) {
      integrationWarnings.push('Groq API key unconfigured — Resolution Agent operating on validated deterministic fallback engine.');
    }
    if (!process.env.OPENSKY_CLIENT_ID?.trim()) {
      integrationWarnings.push('OpenSky credentials unconfigured — Live Map using clearly labelled simulated aircraft telemetry.');
    }
    if (!process.env.WEATHER_API_KEY?.trim()) {
      integrationWarnings.push('Weather API key unconfigured — Using simulated meteorological inputs for HYD, BOM, and VTZ.');
    }
    if (!process.env.TWILIO_ACCOUNT_SID?.trim()) {
      integrationWarnings.push('Twilio WhatsApp running in safe Academic Sandbox Mode.');
    }

    res.json({
      kpis: {
        total_flights: flights.length,
        on_time_flights: statusCounts.ON_TIME,
        delayed_flights: statusCounts.DELAYED,
        cancelled_flights: statusCounts.CANCELLED,
        diverted_flights: statusCounts.DIVERTED,
        active_disruptions: disruptions.filter((d) => d.status !== 'RESOLVED').length,
        affected_passengers: affectedPaxRow.c,
        available_gates: gates.filter((g) => g.status === 'AVAILABLE').length,
        total_gates: gates.length,
        standby_crew: crew.filter((c) => c.availability_status === 'STANDBY').length,
        total_crew: crew.length,
        active_recovery_plans: activeRecoveryRow.c,
      },
      flight_status_chart: [
        { name: 'On Time', value: statusCounts.ON_TIME, fill: '#16A34A' },
        { name: 'Delayed', value: statusCounts.DELAYED, fill: '#D97706' },
        { name: 'Cancelled', value: statusCounts.CANCELLED, fill: '#DC2626' },
        { name: 'Diverted', value: statusCounts.DIVERTED, fill: '#38BDF8' },
      ],
      severity_chart: Object.entries(severityMap).map(([name, count]) => ({ name, count })),
      airports,
      weather: airportFilter ? weather.filter((w) => w.airport_code === airportFilter) : weather,
      recent_disruptions: disruptions.slice(0, 6),
      recent_recovery_plans: recentRecoveryPlans,
      recent_agent_runs: recentAgentRuns,
      integration_warnings: integrationWarnings,
      data_source: 'SIMULATED_DIGITAL_TWIN',
      last_updated: new Date().toISOString(),
    });
  });

  // ---------------- FLIGHTS ----------------

  router.get('/flights', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const status = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let sql = `
      SELECT f.*, a.registration as aircraft_registration, a.model as aircraft_model, a.aircraft_class,
             g.gate_number, g.terminal
      FROM flights f
      JOIN aircraft a ON f.aircraft_id = a.id
      LEFT JOIN gates g ON f.gate_id = g.id
      WHERE 1=1
    `;
    const params: Array<string> = [];
    if (airport) {
      sql += ' AND f.airport_code = ?';
      params.push(airport);
    }
    if (status) {
      sql += ' AND f.status = ?';
      params.push(status);
    }
    sql += ' ORDER BY f.scheduled_departure ASC';

    let rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    if (search) {
      rows = rows.filter(
        (r) =>
          String(r.flight_number).toLowerCase().includes(search) ||
          String(r.airline).toLowerCase().includes(search) ||
          String(r.origin_code).toLowerCase().includes(search) ||
          String(r.destination_code).toLowerCase().includes(search)
      );
    }

    res.json({
      flights: rows,
      data_source: process.env.FLIGHT_API_KEY?.trim() ? 'CONFIGURED_PROVIDER' : 'SIMULATED_DIGITAL_TWIN',
      last_updated: new Date().toISOString(),
    });
  });

  router.get('/flights/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid flight ID.' });
      return;
    }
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
      .get(id);
    if (!flight) {
      res.status(404).json({ error: 'Flight not found.' });
      return;
    }
    res.json({ flight });
  });

  // ---------------- DISRUPTIONS & SIMULATION ----------------

  router.get('/disruptions', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const sql = `
      SELECT d.*, f.flight_number, f.airline, f.origin_code, f.destination_code,
             (SELECT id FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as recovery_plan_id,
             (SELECT approval_status FROM recovery_plans rp WHERE rp.disruption_id = d.id ORDER BY rp.id DESC LIMIT 1) as approval_status
      FROM disruptions d
      JOIN flights f ON d.flight_id = f.id
      ${airport ? 'WHERE d.airport_code = ?' : ''}
      ORDER BY d.id DESC
    `;
    const rows = airport ? db.prepare(sql).all(airport) : db.prepare(sql).all();
    res.json({ disruptions: rows });
  });

  router.get('/disruptions/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid disruption ID.' });
      return;
    }
    const db = getDb();
    const disruption = db
      .prepare(
        `SELECT d.*, f.flight_number, f.airline
         FROM disruptions d JOIN flights f ON d.flight_id = f.id
         WHERE d.id = ?`
      )
      .get(id);
    if (!disruption) {
      res.status(404).json({ error: 'Disruption not found.' });
      return;
    }
    res.json({ disruption });
  });

  const SimulateDisruptionSchema = z.object({
    flight_id: z.number().int().positive(),
    disruption_type: z.enum(['DELAY', 'CANCELLATION', 'DIVERSION', 'WEATHER']),
    delay_minutes: z.number().int().min(0).max(1440).default(0),
    cause: z.string().trim().min(3).max(300),
    is_simulation: z.boolean().default(true),
    run_workflow: z.boolean().default(false),
  });

  router.post(
    '/disruptions/simulate',
    requireAuth,
    rateLimit('disruption_sim', 30, 60_000),
    async (req: AuthenticatedRequest, res) => {
      const parsed = SimulateDisruptionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid disruption simulation input.', details: parsed.error.flatten() });
        return;
      }

      try {
        const created = createOrSimulateDisruption({
          flightId: parsed.data.flight_id,
          disruptionType: parsed.data.disruption_type as DisruptionType,
          delayMinutes: parsed.data.delay_minutes,
          cause: parsed.data.cause,
          isSimulation: parsed.data.is_simulation,
        });

        recordAudit(req.user!, 'SIMULATE_DISRUPTION', 'DISRUPTION', created.disruptionCode, {
          flight_id: parsed.data.flight_id,
          type: parsed.data.disruption_type,
          delay_minutes: parsed.data.delay_minutes,
          severity: created.severity,
        });

        let workflowResult = null;
        if (parsed.data.run_workflow) {
          workflowResult = await runSixAgentWorkflow(created.disruptionId);
          recordAudit(req.user!, 'RUN_AGENT_WORKFLOW', 'DISRUPTION', created.disruptionCode, {
            workflow_run_id: workflowResult.workflow_run_id,
            recovery_plan_id: workflowResult.recovery_plan_id,
          });
        }

        res.status(201).json({
          disruption_id: created.disruptionId,
          disruption_code: created.disruptionCode,
          severity: created.severity,
          affected_passengers: created.affectedPassengers,
          workflow: workflowResult
            ? {
                workflow_run_id: workflowResult.workflow_run_id,
                recovery_plan_id: workflowResult.recovery_plan_id,
                model_info: workflowResult.model_info,
                agent_statuses: workflowResult.agent_statuses,
              }
            : null,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create disruption.' });
      }
    }
  );

  // ---------------- SIX-AGENT WORKFLOW ----------------

  const RunAgentsSchema = z.object({
    disruption_id: z.number().int().positive(),
  });

  router.post(
    '/agents/run',
    requireAuth,
    rateLimit('agents_run', 20, 60_000),
    async (req: AuthenticatedRequest, res) => {
      const parsed = RunAgentsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid disruption_id is required.' });
        return;
      }
      try {
        const result = await runSixAgentWorkflow(parsed.data.disruption_id);
        recordAudit(req.user!, 'RUN_SIX_AGENT_WORKFLOW', 'DISRUPTION', result.disruption_code, {
          workflow_run_id: result.workflow_run_id,
          recovery_plan_id: result.recovery_plan_id,
          model_used: result.model_info?.model_used,
          fallback_activated: result.model_info?.fallback_activated,
        });
        res.json({
          workflow_run_id: result.workflow_run_id,
          disruption_id: result.disruption_id,
          disruption_code: result.disruption_code,
          recovery_plan_id: result.recovery_plan_id,
          model_info: result.model_info,
          agent_statuses: result.agent_statuses,
          errors: result.errors,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Workflow execution failed.' });
      }
    }
  );

  router.get('/agents/status/:id', requireAuth, (req, res) => {
    const disruptionId = Number(req.params.id);
    if (!Number.isInteger(disruptionId) || disruptionId <= 0) {
      res.status(400).json({ error: 'Invalid disruption ID.' });
      return;
    }
    const db = getDb();
    const latestRun = db
      .prepare('SELECT workflow_run_id FROM agent_executions WHERE disruption_id = ? ORDER BY id DESC LIMIT 1')
      .get(disruptionId) as { workflow_run_id: string } | undefined;

    if (!latestRun) {
      res.json({ workflow_run_id: null, steps: [] });
      return;
    }

    const steps = (
      db
        .prepare(
          `SELECT ae.*, d.disruption_code, f.flight_number
           FROM agent_executions ae
           JOIN disruptions d ON ae.disruption_id = d.id
           JOIN flights f ON d.flight_id = f.id
           WHERE ae.workflow_run_id = ?
           ORDER BY ae.step_order ASC`
        )
        .all(latestRun.workflow_run_id) as Array<Record<string, unknown>>
    ).map((s) => ({
      ...s,
      output_json: s.output_json ? JSON.parse(String(s.output_json)) : null,
    }));

    res.json({ workflow_run_id: latestRun.workflow_run_id, steps });
  });

  router.get('/agents/runs', requireAuth, (_req, res) => {
    const db = getDb();
    const runs = db
      .prepare(
        `SELECT ae.workflow_run_id, ae.disruption_id, d.disruption_code, d.airport_code, f.flight_number,
                MIN(ae.started_at) as started_at, MAX(ae.completed_at) as completed_at,
                SUM(ae.duration_ms) as total_duration_ms,
                SUM(CASE WHEN ae.status = 'COMPLETED' THEN 1 ELSE 0 END) as completed_count,
                SUM(CASE WHEN ae.status = 'FAILED' THEN 1 ELSE 0 END) as failed_count
         FROM agent_executions ae
         JOIN disruptions d ON ae.disruption_id = d.id
         JOIN flights f ON d.flight_id = f.id
         GROUP BY ae.workflow_run_id
         ORDER BY MAX(ae.id) DESC
         LIMIT 20`
      )
      .all();
    res.json({ runs });
  });

  // ---------------- RECOVERY PLANS & HUMAN APPROVAL ----------------

  router.get('/recovery', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const rows = (
      airport
        ? db
            .prepare(
              `SELECT rp.*, d.disruption_code, f.flight_number
               FROM recovery_plans rp
               JOIN disruptions d ON rp.disruption_id = d.id
               JOIN flights f ON d.flight_id = f.id
               WHERE rp.airport_code = ?
               ORDER BY rp.id DESC`
            )
            .all(airport)
        : db
            .prepare(
              `SELECT rp.*, d.disruption_code, f.flight_number
               FROM recovery_plans rp
               JOIN disruptions d ON rp.disruption_id = d.id
               JOIN flights f ON d.flight_id = f.id
               ORDER BY rp.id DESC`
            )
            .all()
    ) as Array<Record<string, unknown>>;

    const plans = rows.map((row) => {
      const actions = db
        .prepare('SELECT * FROM recovery_actions WHERE plan_id = ? ORDER BY priority ASC')
        .all(Number(row.id));
      return {
        ...row,
        structured_json: JSON.parse(String(row.structured_json)),
        actions,
      };
    });

    res.json({ plans });
  });

  router.get('/recovery/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid recovery plan ID.' });
      return;
    }
    const db = getDb();
    const row = db
      .prepare(
        `SELECT rp.*, d.disruption_code, f.flight_number
         FROM recovery_plans rp
         JOIN disruptions d ON rp.disruption_id = d.id
         JOIN flights f ON d.flight_id = f.id
         WHERE rp.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Recovery plan not found.' });
      return;
    }

    const actions = db
      .prepare('SELECT * FROM recovery_actions WHERE plan_id = ? ORDER BY priority ASC')
      .all(id);

    res.json({
      plan: {
        ...row,
        structured_json: JSON.parse(String(row.structured_json)),
        actions,
      },
    });
  });

  const ApprovalDecisionSchema = z.object({
    comments: z.string().trim().min(3, 'Please provide approval/rejection comments (min 3 chars).').max(500),
  });

  router.post(
    '/recovery/:id/approve',
    requireAuth,
    requireRole(['admin']),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid recovery plan ID.' });
        return;
      }
      const parsed = ApprovalDecisionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Approval comments required.' });
        return;
      }

      const db = getDb();
      const plan = db
        .prepare('SELECT id, disruption_id, approval_status FROM recovery_plans WHERE id = ?')
        .get(id) as { id: number; disruption_id: number; approval_status: string } | undefined;

      if (!plan) {
        res.status(404).json({ error: 'Recovery plan not found.' });
        return;
      }
      if (plan.approval_status !== 'PENDING_APPROVAL') {
        res.status(409).json({ error: `Recovery plan is already ${plan.approval_status}.` });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE recovery_plans
         SET approval_status = 'APPROVED', approved_by = ?, approval_comments = ?, approved_at = ?
         WHERE id = ?`
      ).run(req.user!.username, parsed.data.comments, now, id);
      db.prepare(`UPDATE recovery_actions SET status = 'APPROVED' WHERE plan_id = ?`).run(id);
      db.prepare(`UPDATE disruptions SET status = 'RECOVERY_APPROVED' WHERE id = ?`).run(plan.disruption_id);

      recordAudit(req.user!, 'APPROVE_RECOVERY_PLAN', 'RECOVERY_PLAN', String(id), {
        comments: parsed.data.comments,
      });

      res.json({ id, approval_status: 'APPROVED', approved_by: req.user!.username, approved_at: now });
    }
  );

  router.post(
    '/recovery/:id/reject',
    requireAuth,
    requireRole(['admin']),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid recovery plan ID.' });
        return;
      }
      const parsed = ApprovalDecisionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Rejection reason required.' });
        return;
      }

      const db = getDb();
      const plan = db
        .prepare('SELECT id, disruption_id, approval_status FROM recovery_plans WHERE id = ?')
        .get(id) as { id: number; disruption_id: number; approval_status: string } | undefined;

      if (!plan) {
        res.status(404).json({ error: 'Recovery plan not found.' });
        return;
      }
      if (plan.approval_status !== 'PENDING_APPROVAL') {
        res.status(409).json({ error: `Recovery plan is already ${plan.approval_status}.` });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE recovery_plans
         SET approval_status = 'REJECTED', approved_by = ?, approval_comments = ?, approved_at = ?
         WHERE id = ?`
      ).run(req.user!.username, parsed.data.comments, now, id);
      db.prepare(`UPDATE recovery_actions SET status = 'REJECTED' WHERE plan_id = ?`).run(id);
      db.prepare(`UPDATE disruptions SET status = 'OPEN' WHERE id = ?`).run(plan.disruption_id);

      recordAudit(req.user!, 'REJECT_RECOVERY_PLAN', 'RECOVERY_PLAN', String(id), {
        comments: parsed.data.comments,
      });

      res.json({ id, approval_status: 'REJECTED', approved_by: req.user!.username, approved_at: now });
    }
  );

  // ---------------- PASSENGERS & QR CHECK-IN ----------------

  router.get('/passengers', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const sql = `
      SELECT p.id, p.passenger_ref, p.booking_ref, p.flight_id, f.flight_number, f.airport_code,
             p.cabin_class, p.has_connection, p.connecting_flight, p.connection_minutes,
             p.assistance_type, p.passenger_status, p.rebooking_status,
             p.notification_status, p.checkin_status, p.checkin_token,
             p.checkin_token_expires_at, p.checkin_token_used
      FROM passengers p
      JOIN flights f ON p.flight_id = f.id
      ${airport ? 'WHERE f.airport_code = ?' : ''}
      ORDER BY p.id ASC
    `;
    const rows = airport ? db.prepare(sql).all(airport) : db.prepare(sql).all();
    res.json({ passengers: rows });
  });

  router.post('/passengers/:id/qr', requireAuth, async (req: AuthenticatedRequest, res) => {
    const paxId = Number(req.params.id);
    if (!Number.isInteger(paxId) || paxId <= 0) {
      res.status(400).json({ error: 'Invalid passenger ID.' });
      return;
    }
    try {
      const baseUrl = resolvePublicBaseUrl(req);
      const qr = await generatePassengerCheckinQR(paxId, baseUrl);
      recordAudit(req.user!, 'GENERATE_QR_CHECKIN', 'PASSENGER', qr.passenger_ref, {
        booking_ref: qr.booking_ref,
        expires_at: qr.expires_at,
      });
      res.json(qr);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to generate QR.' });
    }
  });

  // ---------------- GATES, BAGGAGE, CREW ----------------

  router.get('/gates', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const gates = (
      airport
        ? db.prepare('SELECT * FROM gates WHERE airport_code = ? ORDER BY airport_code, gate_number').all(airport)
        : db.prepare('SELECT * FROM gates ORDER BY airport_code, gate_number').all()
    ) as Array<Record<string, unknown>>;

    const enriched = gates.map((g) => {
      const assignments = db
        .prepare(
          `SELECT ga.window_start, ga.window_end, f.flight_number, f.status
           FROM gate_assignments ga JOIN flights f ON ga.flight_id = f.id
           WHERE ga.gate_id = ? AND f.status != 'CANCELLED'
           ORDER BY ga.window_start ASC`
        )
        .all(Number(g.id)) as Array<{
        window_start: string;
        window_end: string;
        flight_number: string;
        status: string;
      }>;

      let hasConflict = false;
      let conflictDetail: string | null = null;
      for (let i = 0; i < assignments.length - 1; i++) {
        const aEnd = new Date(assignments[i].window_end).getTime();
        const bStart = new Date(assignments[i + 1].window_start).getTime();
        if (aEnd + 20 * 60_000 > bStart) {
          hasConflict = true;
          conflictDetail = `Overlap between ${assignments[i].flight_number} and ${assignments[i + 1].flight_number}`;
          break;
        }
      }

      return {
        ...g,
        current_flight_number: assignments[0]?.flight_number || null,
        current_flight_status: assignments[0]?.status || null,
        assignments_count: assignments.length,
        has_conflict: hasConflict,
        conflict_detail: conflictDetail,
      };
    });

    res.json({ gates: enriched });
  });

  router.get('/baggage', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const sql = `
      SELECT b.*, f.flight_number, f.airport_code, p.passenger_ref
      FROM baggage b
      JOIN flights f ON b.flight_id = f.id
      JOIN passengers p ON b.passenger_id = p.id
      ${airport ? 'WHERE f.airport_code = ?' : ''}
      ORDER BY b.id ASC
    `;
    const rows = airport ? db.prepare(sql).all(airport) : db.prepare(sql).all();
    res.json({ baggage: rows, data_source: 'SIMULATED_BAGGAGE_SYSTEM' });
  });

  router.get('/crew', requireAuth, (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : null;
    const rows = (
      airport
        ? db
            .prepare(
              `SELECT c.*, f.flight_number as assigned_flight_number, f.delay_minutes as assigned_delay_minutes,
                      ca.estimated_flight_hours
               FROM crew c
               LEFT JOIN crew_assignments ca ON c.id = ca.crew_id
               LEFT JOIN flights f ON ca.flight_id = f.id
               WHERE c.airport_code = ?
               ORDER BY c.airport_code, c.crew_code`
            )
            .all(airport)
        : db
            .prepare(
              `SELECT c.*, f.flight_number as assigned_flight_number, f.delay_minutes as assigned_delay_minutes,
                      ca.estimated_flight_hours
               FROM crew c
               LEFT JOIN crew_assignments ca ON c.id = ca.crew_id
               LEFT JOIN flights f ON ca.flight_id = f.id
               ORDER BY c.airport_code, c.crew_code`
            )
            .all()
    ) as Array<Record<string, unknown>>;

    const enriched = rows.map((c) => {
      const cur = Number(c.current_duty_hours || 0);
      const estFlight = Number(c.estimated_flight_hours || 0);
      const delayHrs = Number(c.assigned_delay_minutes || 0) / 60;
      const projected = Math.round((cur + estFlight + delayHrs) * 10) / 10;
      const max = Number(c.max_duty_hours || 10);
      const risk = projected > max ? 'EXCEEDED' : projected >= max - 0.75 ? 'APPROACHING' : 'NOMINAL';
      return {
        ...c,
        projected_duty_hours: projected,
        duty_risk_level: risk,
      };
    });

    res.json({
      crew: enriched,
      regulatory_disclaimer: 'Academic simulation duty-time rules (10–12h cap). Not certified FDTL compliance.',
    });
  });

  // ---------------- NOTIFICATIONS ----------------

  router.get('/notifications', requireAuth, (_req, res) => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT n.*, p.passenger_ref, p.booking_ref
         FROM notifications n
         JOIN passengers p ON n.passenger_id = p.id
         ORDER BY n.id DESC LIMIT 100`
      )
      .all();
    res.json({ notifications: rows });
  });

  const SendNotifSchema = z.object({
    passenger_id: z.number().int().positive(),
    disruption_id: z.number().int().positive().nullable().optional(),
    template_type: z.enum(['DELAY', 'CANCELLATION', 'DIVERSION', 'REBOOKING', 'RECOVERY_UPDATE']),
    message_body: z.string().trim().min(5).max(800),
    test_recipient_number: z.string().trim().optional(),
  });

  router.post(
    '/notifications/send',
    requireAuth,
    rateLimit('notif_send', 30, 60_000),
    async (req: AuthenticatedRequest, res) => {
      const parsed = SendNotifSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid notification payload.' });
        return;
      }
      try {
        const result = await sendWhatsAppNotification({
          passengerId: parsed.data.passenger_id,
          disruptionId: parsed.data.disruption_id ?? null,
          templateType: parsed.data.template_type,
          messageBody: parsed.data.message_body,
          testRecipientNumber: parsed.data.test_recipient_number,
        });
        recordAudit(req.user!, 'SEND_WHATSAPP_NOTIFICATION', 'NOTIFICATION', String(result.notificationId), {
          channel: result.channel,
          status: result.deliveryStatus,
          duplicateSkipped: result.duplicateSkipped,
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Notification dispatch failed.' });
      }
    }
  );

  // ---------------- TELEMETRY & WEATHER ----------------

  router.get('/telemetry', requireAuth, async (req, res) => {
    const db = getDb();
    const airport = isValidAirport(req.query.airport) ? req.query.airport : undefined;
    const telemetry = await fetchAircraftTelemetry(airport);
    const airports = db.prepare('SELECT * FROM airports ORDER BY code ASC').all();
    res.json({ ...telemetry, airports });
  });

  router.get('/weather', requireAuth, async (_req, res) => {
    const weather = await getAllAirportsWeather();
    res.json({ weather });
  });

  // ---------------- REPORTS & EXPORT ----------------

  function queryReportRows(reportType: string): Array<Record<string, unknown>> {
    const db = getDb();
    switch (reportType) {
      case 'airport':
        return db
          .prepare(
            `SELECT a.code as airport_code, a.name as airport_name,
                    (SELECT COUNT(*) FROM flights f WHERE f.airport_code = a.code) as total_flights,
                    (SELECT COUNT(*) FROM flights f WHERE f.airport_code = a.code AND f.status = 'DELAYED') as delayed_flights,
                    (SELECT COUNT(*) FROM disruptions d WHERE d.airport_code = a.code) as total_disruptions,
                    (SELECT COUNT(*) FROM gates g WHERE g.airport_code = a.code AND g.status = 'AVAILABLE') as available_gates
             FROM airports a ORDER BY a.code`
          )
          .all() as Array<Record<string, unknown>>;
      case 'flight':
        return db
          .prepare(
            `SELECT f.flight_number, f.airline, f.airport_code, f.origin_code, f.destination_code,
                    f.status, f.delay_minutes, f.scheduled_departure, f.estimated_departure, f.data_source
             FROM flights f ORDER BY f.delay_minutes DESC, f.flight_number ASC`
          )
          .all() as Array<Record<string, unknown>>;
      case 'agents':
        return db
          .prepare(
            `SELECT ae.workflow_run_id, d.disruption_code, ae.step_order, ae.agent_name,
                    ae.status, ae.duration_ms, ae.error_message, ae.completed_at
             FROM agent_executions ae JOIN disruptions d ON ae.disruption_id = d.id
             ORDER BY ae.id DESC LIMIT 120`
          )
          .all() as Array<Record<string, unknown>>;
      case 'recovery':
        return db
          .prepare(
            `SELECT rp.id as plan_id, d.disruption_code, rp.airport_code, rp.severity,
                    rp.model_used, rp.fallback_activated, rp.confidence, rp.approval_status,
                    rp.approved_by, rp.approved_at, rp.created_at
             FROM recovery_plans rp JOIN disruptions d ON rp.disruption_id = d.id
             ORDER BY rp.id DESC`
          )
          .all() as Array<Record<string, unknown>>;
      case 'notifications':
        return db
          .prepare(
            `SELECT n.id, p.passenger_ref, p.booking_ref, n.channel, n.template_type,
                    n.delivery_status, n.external_sid, n.created_at
             FROM notifications n JOIN passengers p ON n.passenger_id = p.id
             ORDER BY n.id DESC`
          )
          .all() as Array<Record<string, unknown>>;
      case 'audit':
        return db
          .prepare(
            `SELECT id, username, role, action, resource_type, resource_id, details_json, created_at
             FROM audit_logs ORDER BY id DESC LIMIT 150`
          )
          .all() as Array<Record<string, unknown>>;
      case 'daily':
      default:
        return db
          .prepare(
            `SELECT d.disruption_code, d.airport_code, f.flight_number, d.disruption_type,
                    d.delay_minutes, d.severity, d.affected_passengers, d.is_simulation,
                    d.status, d.cause, d.created_at
             FROM disruptions d JOIN flights f ON d.flight_id = f.id
             ORDER BY d.id DESC`
          )
          .all() as Array<Record<string, unknown>>;
    }
  }

  router.get('/reports', requireAuth, (req, res) => {
    const type = normalizeReportType(req.query.type);
    const rows = queryReportRows(type);
    res.json({ type, count: rows.length, generated_at: new Date().toISOString(), rows });
  });

  router.get('/reports/export', requireAuth, (req: AuthenticatedRequest, res) => {
    const type = normalizeReportType(req.query.type);
    const rows = queryReportRows(type);
    const csv = toCsv(rows);
    recordAudit(req.user!, 'EXPORT_REPORT_CSV', 'REPORT', type, { rows: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="aeronexus_${type}_report.csv"`);
    res.send(csv);
  });

  return router;
}
