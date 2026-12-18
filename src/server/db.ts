import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

let dbInstance: DatabaseSync | null = null;

function isPathWritable(targetFile: string): boolean {
  try {
    const dir = path.dirname(targetFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.existsSync(targetFile)) {
      fs.accessSync(targetFile, fs.constants.W_OK | fs.constants.R_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function getDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (configured === ':memory:') return ':memory:';

  const preferred = path.resolve(process.cwd(), configured || './instance/aeronexus.db');
  if (isPathWritable(preferred)) {
    return preferred;
  }

  // Fallback for read-only container layers (e.g. non-root Cloud Run runtimes)
  const fallback = path.join(os.tmpdir(), 'aeronexus', 'aeronexus.db');
  fs.mkdirSync(path.dirname(fallback), { recursive: true });
  console.warn(`Database path "${preferred}" is not writable; using "${fallback}".`);
  return fallback;
}

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const dbPath = customPath || getDatabasePath();
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA wal_autocheckpoint = 200;');

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function closeDb(): void {
  if (!dbInstance) return;
  try {
    dbInstance.close();
  } catch {
    // Ignore close errors during shutdown
  } finally {
    dbInstance = null;
  }
}

export function setDbForTesting(db: DatabaseSync): void {
  dbInstance = db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    -- 1. Airports
    CREATE TABLE IF NOT EXISTS airports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT 'India',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      terminals INTEGER NOT NULL DEFAULT 1,
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 2. Aircraft
    CREATE TABLE IF NOT EXISTS aircraft (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration TEXT NOT NULL UNIQUE,
      icao24 TEXT NOT NULL UNIQUE,
      model TEXT NOT NULL,
      aircraft_class TEXT NOT NULL,
      capacity INTEGER NOT NULL,
      airline TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 3. Gates
    CREATE TABLE IF NOT EXISTS gates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      airport_code TEXT NOT NULL REFERENCES airports(code) ON DELETE CASCADE,
      gate_number TEXT NOT NULL,
      terminal TEXT NOT NULL,
      compatible_classes TEXT NOT NULL,
      turnaround_minutes INTEGER NOT NULL DEFAULT 45,
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(airport_code, gate_number)
    );

    -- 4. Flights
    CREATE TABLE IF NOT EXISTS flights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flight_number TEXT NOT NULL UNIQUE,
      airline TEXT NOT NULL,
      origin_code TEXT NOT NULL,
      destination_code TEXT NOT NULL,
      airport_code TEXT NOT NULL REFERENCES airports(code) ON DELETE CASCADE,
      aircraft_id INTEGER NOT NULL REFERENCES aircraft(id),
      gate_id INTEGER REFERENCES gates(id),
      scheduled_departure TEXT NOT NULL,
      estimated_departure TEXT NOT NULL,
      actual_departure TEXT,
      status TEXT NOT NULL DEFAULT 'ON_TIME',
      delay_minutes INTEGER NOT NULL DEFAULT 0,
      data_source TEXT NOT NULL DEFAULT 'SIMULATED_DIGITAL_TWIN',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 5. Gate Assignments
    CREATE TABLE IF NOT EXISTS gate_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gate_id INTEGER NOT NULL REFERENCES gates(id) ON DELETE CASCADE,
      flight_id INTEGER NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ASSIGNED',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 6. Passengers (Privacy-minimized — no raw PII)
    CREATE TABLE IF NOT EXISTS passengers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      passenger_ref TEXT NOT NULL UNIQUE,
      booking_ref TEXT NOT NULL UNIQUE,
      flight_id INTEGER NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
      cabin_class TEXT NOT NULL DEFAULT 'ECONOMY',
      has_connection INTEGER NOT NULL DEFAULT 0,
      connecting_flight TEXT,
      connection_minutes INTEGER,
      assistance_type TEXT NOT NULL DEFAULT 'NONE',
      passenger_status TEXT NOT NULL DEFAULT 'CONFIRMED',
      rebooking_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
      notification_status TEXT NOT NULL DEFAULT 'NONE',
      checkin_status TEXT NOT NULL DEFAULT 'PENDING',
      checkin_token TEXT UNIQUE,
      checkin_token_expires_at TEXT,
      checkin_token_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 7. Baggage
    CREATE TABLE IF NOT EXISTS baggage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      baggage_ref TEXT NOT NULL UNIQUE,
      flight_id INTEGER NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
      passenger_id INTEGER NOT NULL REFERENCES passengers(id) ON DELETE CASCADE,
      handling_status TEXT NOT NULL DEFAULT 'CHECKED_IN',
      is_transfer INTEGER NOT NULL DEFAULT 0,
      transfer_flight TEXT,
      special_handling TEXT,
      disruption_status TEXT NOT NULL DEFAULT 'NORMAL',
      weight_kg REAL NOT NULL DEFAULT 15.0,
      data_source TEXT NOT NULL DEFAULT 'SIMULATED_BAGGAGE_SYSTEM',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 8. Crew
    CREATE TABLE IF NOT EXISTS crew (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      crew_code TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL,
      airport_code TEXT NOT NULL REFERENCES airports(code) ON DELETE CASCADE,
      availability_status TEXT NOT NULL DEFAULT 'ASSIGNED',
      duty_status TEXT NOT NULL DEFAULT 'ON_DUTY',
      current_duty_hours REAL NOT NULL DEFAULT 4.0,
      max_duty_hours REAL NOT NULL DEFAULT 10.0,
      rest_hours_completed REAL NOT NULL DEFAULT 12.0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 9. Crew Assignments
    CREATE TABLE IF NOT EXISTS crew_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      crew_id INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
      flight_id INTEGER NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
      role_on_flight TEXT NOT NULL,
      estimated_flight_hours REAL NOT NULL DEFAULT 2.0,
      status TEXT NOT NULL DEFAULT 'ASSIGNED',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 10. Disruptions
    CREATE TABLE IF NOT EXISTS disruptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      disruption_code TEXT NOT NULL UNIQUE,
      airport_code TEXT NOT NULL REFERENCES airports(code) ON DELETE CASCADE,
      flight_id INTEGER NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
      disruption_type TEXT NOT NULL,
      delay_minutes INTEGER NOT NULL DEFAULT 0,
      severity TEXT NOT NULL,
      cause TEXT NOT NULL,
      affected_passengers INTEGER NOT NULL DEFAULT 0,
      is_simulation INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 11. Recovery Plans
    CREATE TABLE IF NOT EXISTS recovery_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      disruption_id INTEGER NOT NULL REFERENCES disruptions(id) ON DELETE CASCADE,
      airport_code TEXT NOT NULL REFERENCES airports(code),
      severity TEXT NOT NULL,
      summary TEXT NOT NULL,
      structured_json TEXT NOT NULL,
      model_used TEXT NOT NULL,
      fallback_activated INTEGER NOT NULL DEFAULT 0,
      fallback_reason TEXT,
      confidence REAL NOT NULL DEFAULT 0.0,
      requires_human_approval INTEGER NOT NULL DEFAULT 1,
      approval_status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      approved_by TEXT,
      approval_comments TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 12. Recovery Actions
    CREATE TABLE IF NOT EXISTS recovery_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL REFERENCES recovery_plans(id) ON DELETE CASCADE,
      priority INTEGER NOT NULL,
      action TEXT NOT NULL,
      department TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 13. Notifications
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      disruption_id INTEGER REFERENCES disruptions(id) ON DELETE SET NULL,
      passenger_id INTEGER NOT NULL REFERENCES passengers(id) ON DELETE CASCADE,
      channel TEXT NOT NULL DEFAULT 'WHATSAPP_SANDBOX',
      template_type TEXT NOT NULL,
      message_body TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'QUEUED',
      external_sid TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 14. Agent Executions
    CREATE TABLE IF NOT EXISTS agent_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workflow_run_id TEXT NOT NULL,
      disruption_id INTEGER NOT NULL REFERENCES disruptions(id) ON DELETE CASCADE,
      agent_name TEXT NOT NULL,
      step_order INTEGER NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      output_json TEXT,
      error_message TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    -- 15. Audit Logs
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL,
      role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 16. Users
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'operations')),
      display_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 17. API Integration Logs
    CREATE TABLE IF NOT EXISTS api_integration_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_name TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_flights_airport ON flights(airport_code);
    CREATE INDEX IF NOT EXISTS idx_flights_status ON flights(status);
    CREATE INDEX IF NOT EXISTS idx_passengers_flight ON passengers(flight_id);
    CREATE INDEX IF NOT EXISTS idx_baggage_flight ON baggage(flight_id);
    CREATE INDEX IF NOT EXISTS idx_disruptions_airport ON disruptions(airport_code);
    CREATE INDEX IF NOT EXISTS idx_agent_exec_disruption ON agent_executions(disruption_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  `);
}

function makeTimeToday(hour: number, minute: number): string {
  const now = new Date();
  now.setHours(hour, minute, 0, 0);
  return now.toISOString();
}

function addMinutesIso(iso: string, mins: number): string {
  return new Date(new Date(iso).getTime() + mins * 60_000).toISOString();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function seedDatabase(db: DatabaseSync): void {
  const existingAirports = db.prepare('SELECT COUNT(*) as count FROM airports').get() as { count: number };
  if (existingAirports.count > 0) {
    // Sync env-configured admin if present and not yet created
    syncEnvAdmin(db);
    return;
  }

  // 1. Seed 3 Indian International Airports
  const insertAirport = db.prepare(`
    INSERT INTO airports (code, name, city, country, latitude, longitude, terminals, timezone)
    VALUES (?, ?, ?, 'India', ?, ?, ?, 'Asia/Kolkata')
  `);
  insertAirport.run('HYD', 'Rajiv Gandhi International Airport', 'Hyderabad', 17.2403, 78.4294, 2);
  insertAirport.run('BOM', 'Chhatrapati Shivaji Maharaj International Airport', 'Mumbai', 19.0896, 72.8656, 2);
  insertAirport.run('VTZ', 'Visakhapatnam International Airport', 'Visakhapatnam', 17.7212, 83.2245, 1);

  // 2. Seed Aircraft Fleet
  const insertAircraft = db.prepare(`
    INSERT INTO aircraft (registration, icao24, model, aircraft_class, capacity, airline, status)
    VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')
  `);
  const aircraftList = [
    ['VT-EXL', '800b11', 'Airbus A320neo', 'NARROWBODY', 180, 'Air India'],
    ['VT-IZD', '800c22', 'Airbus A321neo', 'NARROWBODY', 222, 'IndiGo'],
    ['VT-ANQ', '800d33', 'Boeing 787-8 Dreamliner', 'WIDEBODY', 256, 'Air India'],
    ['VT-TVA', '800e44', 'Airbus A320neo', 'NARROWBODY', 164, 'Air India Express'],
    ['VT-YAA', '800f55', 'Boeing 737 MAX 8', 'NARROWBODY', 189, 'Akasa Air'],
    ['VT-SQA', '801a66', 'Boeing 737-800', 'NARROWBODY', 189, 'SpiceJet'],
    ['VT-IYA', '801b77', 'ATR 72-600', 'REGIONAL', 74, 'IndiGo'],
    ['VT-TNZ', '801c88', 'Airbus A320neo', 'NARROWBODY', 180, 'Air India'],
    ['VT-BWA', '801d99', 'Boeing 777-300ER', 'WIDEBODY', 342, 'Air India'],
    ['VT-IFJ', '801e10', 'Airbus A320neo', 'NARROWBODY', 186, 'IndiGo'],
  ];
  for (const ac of aircraftList) {
    insertAircraft.run(...ac);
  }

  // 3. Seed Gates across HYD, BOM, VTZ
  const insertGate = db.prepare(`
    INSERT INTO gates (airport_code, gate_number, terminal, compatible_classes, turnaround_minutes, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const gatesData = [
    // HYD
    ['HYD', 'G12', 'T1', 'NARROWBODY,REGIONAL', 45, 'OCCUPIED'],
    ['HYD', 'G14', 'T1', 'NARROWBODY,WIDEBODY', 50, 'OCCUPIED'],
    ['HYD', 'G16', 'T1', 'NARROWBODY,REGIONAL', 40, 'AVAILABLE'],
    ['HYD', 'G18', 'T1', 'WIDEBODY,NARROWBODY', 60, 'AVAILABLE'],
    ['HYD', 'G21', 'T2', 'NARROWBODY,REGIONAL', 45, 'OCCUPIED'],
    ['HYD', 'G24', 'T2', 'NARROWBODY', 40, 'MAINTENANCE'],
    // BOM
    ['BOM', 'A04', 'T2', 'WIDEBODY,NARROWBODY', 60, 'OCCUPIED'],
    ['BOM', 'A08', 'T2', 'NARROWBODY,REGIONAL', 45, 'OCCUPIED'],
    ['BOM', 'B11', 'T2', 'WIDEBODY,NARROWBODY', 55, 'AVAILABLE'],
    ['BOM', 'B15', 'T2', 'NARROWBODY', 45, 'AVAILABLE'],
    ['BOM', 'C02', 'T1', 'NARROWBODY,REGIONAL', 40, 'OCCUPIED'],
    // VTZ
    ['VTZ', 'V01', 'T1', 'NARROWBODY,REGIONAL', 40, 'OCCUPIED'],
    ['VTZ', 'V02', 'T1', 'NARROWBODY,REGIONAL', 40, 'OCCUPIED'],
    ['VTZ', 'V03', 'T1', 'NARROWBODY,REGIONAL', 35, 'AVAILABLE'],
    ['VTZ', 'V04', 'T1', 'REGIONAL', 30, 'AVAILABLE'],
  ];
  for (const g of gatesData) {
    insertGate.run(...g);
  }

  const getGateId = (airport: string, gateNum: string) =>
    (db.prepare('SELECT id FROM gates WHERE airport_code = ? AND gate_number = ?').get(airport, gateNum) as { id: number }).id;
  const getAcId = (reg: string) =>
    (db.prepare('SELECT id FROM aircraft WHERE registration = ?').get(reg) as { id: number }).id;

  // 4. Seed Flights across HYD, BOM, VTZ (including flagship AI101 HYD 10:00 AM!)
  const insertFlight = db.prepare(`
    INSERT INTO flights (
      flight_number, airline, origin_code, destination_code, airport_code,
      aircraft_id, gate_id, scheduled_departure, estimated_departure, actual_departure,
      status, delay_minutes, data_source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED_DIGITAL_TWIN')
  `);

  const flightsSeed = [
    // HYD flights
    {
      num: 'AI101', airline: 'Air India', orig: 'HYD', dest: 'DEL', ap: 'HYD',
      ac: 'VT-EXL', gate: 'G12', h: 10, m: 0, delay: 0, status: 'ON_TIME',
    },
    {
      num: '6E204', airline: 'IndiGo', orig: 'HYD', dest: 'BOM', ap: 'HYD',
      ac: 'VT-IZD', gate: 'G12', h: 11, m: 25, delay: 0, status: 'ON_TIME', // Tight gate turn after AI101 — creates real gate conflict if AI101 delays 90m!
    },
    {
      num: 'UK821', airline: 'Air India Express', orig: 'HYD', dest: 'BLR', ap: 'HYD',
      ac: 'VT-TVA', gate: 'G14', h: 10, m: 45, delay: 45, status: 'DELAYED',
    },
    {
      num: 'QP1108', airline: 'Akasa Air', orig: 'HYD', dest: 'GOI', ap: 'HYD',
      ac: 'VT-YAA', gate: 'G21', h: 12, m: 15, delay: 0, status: 'ON_TIME',
    },
    {
      num: 'AI542', airline: 'Air India', orig: 'HYD', dest: 'DEL', ap: 'HYD',
      ac: 'VT-TNZ', gate: 'G16', h: 14, m: 10, delay: 0, status: 'ON_TIME', // Alternative flight for AI101 rebooking
    },
    // BOM flights
    {
      num: 'AI619', airline: 'Air India', orig: 'BOM', dest: 'LHR', ap: 'BOM',
      ac: 'VT-ANQ', gate: 'A04', h: 11, m: 0, delay: 75, status: 'DELAYED',
    },
    {
      num: '6E532', airline: 'IndiGo', orig: 'BOM', dest: 'HYD', ap: 'BOM',
      ac: 'VT-IFJ', gate: 'A08', h: 11, m: 40, delay: 20, status: 'DELAYED',
    },
    {
      num: 'SG412', airline: 'SpiceJet', orig: 'BOM', dest: 'MAA', ap: 'BOM',
      ac: 'VT-SQA', gate: 'C02', h: 13, m: 5, delay: 0, status: 'ON_TIME',
    },
    {
      num: 'AI191', airline: 'Air India', orig: 'BOM', dest: 'DXB', ap: 'BOM',
      ac: 'VT-BWA', gate: 'A04', h: 12, m: 15, delay: 0, status: 'ON_TIME', // Conflicts with delayed AI619 at A04!
    },
    // VTZ flights
    {
      num: '6E782', airline: 'IndiGo', orig: 'VTZ', dest: 'HYD', ap: 'VTZ',
      ac: 'VT-IYA', gate: 'V01', h: 10, m: 30, delay: 0, status: 'ON_TIME',
    },
    {
      num: 'AI451', airline: 'Air India', orig: 'VTZ', dest: 'DEL', ap: 'VTZ',
      ac: 'VT-TNZ', gate: 'V02', h: 12, m: 0, delay: 135, status: 'DELAYED',
    },
    {
      num: '6E918', airline: 'IndiGo', orig: 'VTZ', dest: 'BLR', ap: 'VTZ',
      ac: 'VT-IYA', gate: 'V03', h: 15, m: 20, delay: 0, status: 'ON_TIME',
    },
  ];

  const insertGateAssign = db.prepare(`
    INSERT INTO gate_assignments (gate_id, flight_id, window_start, window_end, status)
    VALUES (?, ?, ?, ?, 'ASSIGNED')
  `);

  const flightIdMap: Record<string, number> = {};
  for (const f of flightsSeed) {
    const sched = makeTimeToday(f.h, f.m);
    const est = addMinutesIso(sched, f.delay);
    const gId = getGateId(f.ap, f.gate);
    const res = insertFlight.run(
      f.num, f.airline, f.orig, f.dest, f.ap,
      getAcId(f.ac), gId, sched, est, null, f.status, f.delay
    );
    const fId = Number(res.lastInsertRowid);
    flightIdMap[f.num] = fId;
    // Gate occupied from 45m before estimated departure to +15m after estimated departure
    insertGateAssign.run(gId, fId, addMinutesIso(est, -45), addMinutesIso(est, 15));
  }

  // 5. Seed Privacy-Minimized Passenger Manifests & Simulated Baggage
  const insertPax = db.prepare(`
    INSERT INTO passengers (
      passenger_ref, booking_ref, flight_id, cabin_class, has_connection,
      connecting_flight, connection_minutes, assistance_type,
      passenger_status, rebooking_status, notification_status, checkin_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertBag = db.prepare(`
    INSERT INTO baggage (
      baggage_ref, flight_id, passenger_id, handling_status, is_transfer,
      transfer_flight, special_handling, disruption_status, weight_kg
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const paxTemplates: Array<{
    flight: string;
    count: number;
    connections: Array<{ conn: string; mins: number }>;
  }> = [
    { flight: 'AI101', count: 14, connections: [{ conn: 'AI111-JFK', mins: 75 }, { conn: 'AI302-SYD', mins: 65 }, { conn: 'LH761-FRA', mins: 85 }] },
    { flight: '6E204', count: 8, connections: [{ conn: 'EK505-DXB', mins: 90 }] },
    { flight: 'UK821', count: 10, connections: [{ conn: 'SQ509-SIN', mins: 55 }, { conn: '6E1402-COK', mins: 45 }] },
    { flight: 'QP1108', count: 6, connections: [] },
    { flight: 'AI619', count: 12, connections: [{ conn: 'BA175-JFK', mins: 70 }, { conn: 'AA101-ORD', mins: 60 }] },
    { flight: '6E532', count: 8, connections: [{ conn: '6E711-VTZ', mins: 50 }] },
    { flight: 'SG412', count: 6, connections: [] },
    { flight: '6E782', count: 7, connections: [{ conn: 'AI542-DEL', mins: 80 }] },
    { flight: 'AI451', count: 11, connections: [{ conn: 'AI105-EWR', mins: 50 }, { conn: 'AI187-YYZ', mins: 60 }] },
  ];

  let paxSeq = 1001;
  let bagSeq = 7001;
  const assistanceCycle = ['NONE', 'NONE', 'NONE', 'WHEELCHAIR', 'NONE', 'VIP_CONNECT', 'NONE', 'UNACCOMPANIED_MINOR'];
  const cabinCycle = ['ECONOMY', 'ECONOMY', 'ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS'];

  for (const group of paxTemplates) {
    const fId = flightIdMap[group.flight];
    for (let i = 0; i < group.count; i++) {
      const ref = `PAX-${paxSeq}`;
      const pnr = `AN${(paxSeq * 7).toString(36).toUpperCase().slice(-4)}${group.flight.slice(-2)}`;
      const conn = i < group.connections.length ? group.connections[i] : null;
      const assist = assistanceCycle[paxSeq % assistanceCycle.length];
      const cabin = cabinCycle[paxSeq % cabinCycle.length];
      const isDelayedFlight = group.flight === 'UK821' || group.flight === 'AI619' || group.flight === 'AI451';

      const paxRes = insertPax.run(
        ref,
        pnr,
        fId,
        cabin,
        conn ? 1 : 0,
        conn ? conn.conn : null,
        conn ? conn.mins : null,
        assist,
        isDelayedFlight ? 'AFFECTED' : 'CONFIRMED',
        isDelayedFlight && conn ? 'RECOMMENDED' : 'NOT_REQUIRED',
        isDelayedFlight ? 'PENDING' : 'NONE',
        i % 3 === 0 ? 'CHECKED_IN' : 'PENDING'
      );
      const pId = Number(paxRes.lastInsertRowid);

      // Seed 1 checked bag for ~75% of passengers
      if (i % 4 !== 3) {
        const bagRef = `BAG-${bagSeq++}`;
        const special = assist === 'WHEELCHAIR' ? 'MOBILITY_AID' : i % 7 === 0 ? 'FRAGILE_PRIORITY' : null;
        insertBag.run(
          bagRef,
          fId,
          pId,
          isDelayedFlight ? 'HOLD_AT_SORTATION' : 'LOADED_CONTAINER',
          conn ? 1 : 0,
          conn ? conn.conn : null,
          special,
          isDelayedFlight ? (conn ? 'TRANSFER_AT_RISK' : 'DELAYED_HOLD') : 'NORMAL',
          Number((12 + (paxSeq % 14) + 0.4).toFixed(1))
        );
      }
      paxSeq++;
    }
  }

  // 6. Seed Crew Roster & Assignments across HYD, BOM, VTZ
  const insertCrew = db.prepare(`
    INSERT INTO crew (crew_code, role, airport_code, availability_status, duty_status, current_duty_hours, max_duty_hours, rest_hours_completed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertCrewAssign = db.prepare(`
    INSERT INTO crew_assignments (crew_id, flight_id, role_on_flight, estimated_flight_hours, status)
    VALUES (?, ?, ?, ?, 'ASSIGNED')
  `);

  const crewSeed: Array<{
    code: string; role: string; ap: string; avail: string; duty: string;
    curHrs: number; maxHrs: number; rest: number; flight?: string; estHrs?: number;
  }> = [
    // HYD
    { code: 'CRW-HYD-01', role: 'CAPTAIN', ap: 'HYD', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 6.5, maxHrs: 10.0, rest: 12.0, flight: 'AI101', estHrs: 2.5 },
    { code: 'CRW-HYD-02', role: 'FIRST_OFFICER', ap: 'HYD', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 5.5, maxHrs: 10.0, rest: 14.0, flight: 'AI101', estHrs: 2.5 },
    { code: 'CRW-HYD-03', role: 'LEAD_CABIN_CREW', ap: 'HYD', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 7.8, maxHrs: 10.0, rest: 11.0, flight: 'AI101', estHrs: 2.5 },
    { code: 'CRW-HYD-04', role: 'CAPTAIN', ap: 'HYD', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 6.8, maxHrs: 10.0, rest: 12.0, flight: 'UK821', estHrs: 1.5 },
    { code: 'CRW-HYD-05', role: 'FIRST_OFFICER', ap: 'HYD', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 4.0, maxHrs: 10.0, rest: 16.0, flight: '6E204', estHrs: 1.8 },
    { code: 'CRW-HYD-06', role: 'CAPTAIN', ap: 'HYD', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 1.5, maxHrs: 10.0, rest: 18.0 },
    { code: 'CRW-HYD-07', role: 'LEAD_CABIN_CREW', ap: 'HYD', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 1.0, maxHrs: 10.0, rest: 16.0 },
    { code: 'CRW-HYD-08', role: 'FIRST_OFFICER', ap: 'HYD', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 0.5, maxHrs: 10.0, rest: 20.0 },
    // BOM
    { code: 'CRW-BOM-01', role: 'CAPTAIN', ap: 'BOM', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 4.5, maxHrs: 12.0, rest: 14.0, flight: 'AI619', estHrs: 8.5 },
    { code: 'CRW-BOM-02', role: 'FIRST_OFFICER', ap: 'BOM', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 3.5, maxHrs: 12.0, rest: 15.0, flight: 'AI619', estHrs: 8.5 },
    { code: 'CRW-BOM-03', role: 'LEAD_CABIN_CREW', ap: 'BOM', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 6.0, maxHrs: 10.0, rest: 12.0, flight: '6E532', estHrs: 1.5 },
    { code: 'CRW-BOM-04', role: 'CAPTAIN', ap: 'BOM', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 1.0, maxHrs: 12.0, rest: 22.0 },
    { code: 'CRW-BOM-05', role: 'FIRST_OFFICER', ap: 'BOM', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 1.5, maxHrs: 12.0, rest: 19.0 },
    // VTZ
    { code: 'CRW-VTZ-01', role: 'CAPTAIN', ap: 'VTZ', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 7.2, maxHrs: 10.0, rest: 11.5, flight: 'AI451', estHrs: 2.4 },
    { code: 'CRW-VTZ-02', role: 'FIRST_OFFICER', ap: 'VTZ', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 6.5, maxHrs: 10.0, rest: 12.0, flight: 'AI451', estHrs: 2.4 },
    { code: 'CRW-VTZ-03', role: 'CAPTAIN', ap: 'VTZ', avail: 'ASSIGNED', duty: 'ON_DUTY', curHrs: 3.0, maxHrs: 10.0, rest: 15.0, flight: '6E782', estHrs: 1.2 },
    { code: 'CRW-VTZ-04', role: 'CAPTAIN', ap: 'VTZ', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 1.0, maxHrs: 10.0, rest: 18.0 },
    { code: 'CRW-VTZ-05', role: 'FIRST_OFFICER', ap: 'VTZ', avail: 'STANDBY', duty: 'RESTED_STANDBY', curHrs: 0.5, maxHrs: 10.0, rest: 20.0 },
  ];

  for (const c of crewSeed) {
    const res = insertCrew.run(c.code, c.role, c.ap, c.avail, c.duty, c.curHrs, c.maxHrs, c.rest);
    if (c.flight && flightIdMap[c.flight]) {
      insertCrewAssign.run(Number(res.lastInsertRowid), flightIdMap[c.flight], c.role, c.estHrs || 2.0);
    }
  }

  // 7. Seed Initial Operational Disruptions across HYD, BOM, VTZ
  const insertDisruption = db.prepare(`
    INSERT INTO disruptions (
      disruption_code, airport_code, flight_id, disruption_type,
      delay_minutes, severity, cause, affected_passengers, is_simulation, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'OPEN')
  `);
  insertDisruption.run('DIS-001', 'BOM', flightIdMap['AI619'], 'DELAY', 75, 'MAJOR', 'Late inbound widebody rotation and ATC slot congestion at BOM', 12,);
  insertDisruption.run('DIS-002', 'VTZ', flightIdMap['AI451'], 'WEATHER', 135, 'CRITICAL', 'Coastal monsoon squall and low visibility advisory at VTZ', 11);
  insertDisruption.run('DIS-003', 'HYD', flightIdMap['UK821'], 'DELAY', 45, 'MODERATE', 'Ground handling turnaround delay at HYD Terminal 1', 10);

  // 8. Seed Initial API Integration Status Log
  const insertIntLog = db.prepare(`
    INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertIntLog.run('DIGITAL_TWIN_DB', 'SIMULATED', 'HEALTHY', 4, 'Initialized HYD, BOM, VTZ simulated academic demonstration datasets.');
  insertIntLog.run('GROQ_LLM', process.env.GROQ_API_KEY ? 'LIVE' : 'FALLBACK_READY', 'READY', 0, process.env.GROQ_API_KEY ? 'Groq API key configured.' : 'GROQ_API_KEY not set — deterministic recovery fallback active.');
  insertIntLog.run('OPENSKY_TELEMETRY', process.env.OPENSKY_CLIENT_ID ? 'LIVE' : 'SIMULATED_FALLBACK', 'READY', 0, 'OpenSky Network telemetry adapter initialized.');
  insertIntLog.run('TWILIO_WHATSAPP', process.env.TWILIO_ACCOUNT_SID ? 'LIVE' : 'SANDBOX_MODE', 'READY', 0, 'WhatsApp notification adapter running in safe sandbox mode.');

  // 9. Audit seed event
  db.prepare(`
    INSERT INTO audit_logs (username, role, action, resource_type, resource_id, details_json)
    VALUES ('system', 'admin', 'SEED_DATABASE', 'SYSTEM', 'INIT', ?)
  `).run(JSON.stringify({ airports: ['HYD', 'BOM', 'VTZ'], flights: flightsSeed.length, note: 'Academic demonstration dataset initialized' }));

  syncEnvAdmin(db);
}

export function syncEnvAdmin(db: DatabaseSync): void {
  const envUser = process.env.ADMIN_USERNAME?.trim();
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (!envUser || !envPass) return;

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(envUser) as { id: number } | undefined;
  const hashed = hashPassword(envPass);
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ?, role = ? WHERE id = ?').run(hashed, 'admin', existing.id);
  } else {
    db.prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)').run(
      envUser,
      hashed,
      'admin',
      'Chief Operations Administrator'
    );
  }
}
