import crypto from 'crypto';
import QRCode from 'qrcode';
import { getDb } from '../db.ts';

const DEFAULT_TOKEN_TTL_MINUTES = 120;

export interface GeneratedQRResult {
  passenger_ref: string;
  booking_ref: string;
  flight_number: string;
  token: string;
  expires_at: string;
  checkin_path: string;
  qr_data_url: string;
}

export async function generatePassengerCheckinQR(
  passengerId: number,
  baseUrl: string,
  ttlMinutes = DEFAULT_TOKEN_TTL_MINUTES
): Promise<GeneratedQRResult> {
  const db = getDb();
  const pax = db
    .prepare(
      `SELECT p.id, p.passenger_ref, p.booking_ref, f.flight_number
       FROM passengers p JOIN flights f ON p.flight_id = f.id
       WHERE p.id = ?`
    )
    .get(passengerId) as { id: number; passenger_ref: string; booking_ref: string; flight_number: string } | undefined;

  if (!pax) {
    throw new Error('Passenger not found.');
  }

  const token = `CHK_${crypto.randomBytes(18).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();

  db.prepare(
    `UPDATE passengers
     SET checkin_token = ?, checkin_token_expires_at = ?, checkin_token_used = 0
     WHERE id = ?`
  ).run(token, expiresAt, passengerId);

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const checkinPath = `/checkin/${token}`;
  const fullLink = `${cleanBase}${checkinPath}`;

  const qrDataUrl = await QRCode.toDataURL(fullLink, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });

  return {
    passenger_ref: pax.passenger_ref,
    booking_ref: pax.booking_ref,
    flight_number: pax.flight_number,
    token,
    expires_at: expiresAt,
    checkin_path: checkinPath,
    qr_data_url: qrDataUrl,
  };
}

export function inspectCheckinToken(token: string): {
  valid: boolean;
  reason?: string;
  passenger?: {
    passenger_ref: string;
    booking_ref: string;
    flight_number: string;
    origin_code: string;
    destination_code: string;
    estimated_departure: string;
    gate_number: string | null;
    checkin_status: string;
    expires_at: string;
    already_used: boolean;
  };
} {
  if (!token || !token.startsWith('CHK_')) {
    return { valid: false, reason: 'Invalid check-in token format.' };
  }
  const db = getDb();
  const row = db
    .prepare(
      `SELECT p.passenger_ref, p.booking_ref, p.checkin_status, p.checkin_token_expires_at, p.checkin_token_used,
              f.flight_number, f.origin_code, f.destination_code, f.estimated_departure, g.gate_number
       FROM passengers p
       JOIN flights f ON p.flight_id = f.id
       LEFT JOIN gates g ON f.gate_id = g.id
       WHERE p.checkin_token = ?`
    )
    .get(token) as
    | {
        passenger_ref: string;
        booking_ref: string;
        checkin_status: string;
        checkin_token_expires_at: string;
        checkin_token_used: number;
        flight_number: string;
        origin_code: string;
        destination_code: string;
        estimated_departure: string;
        gate_number: string | null;
      }
    | undefined;

  if (!row) {
    return { valid: false, reason: 'Check-in token not found.' };
  }

  if (Date.now() > new Date(row.checkin_token_expires_at).getTime()) {
    return { valid: false, reason: 'This check-in QR token has expired. Please request a fresh token.' };
  }

  return {
    valid: row.checkin_token_used === 0,
    reason: row.checkin_token_used === 1 ? 'This check-in token has already been redeemed.' : undefined,
    passenger: {
      passenger_ref: row.passenger_ref,
      booking_ref: row.booking_ref,
      flight_number: row.flight_number,
      origin_code: row.origin_code,
      destination_code: row.destination_code,
      estimated_departure: row.estimated_departure,
      gate_number: row.gate_number,
      checkin_status: row.checkin_status,
      expires_at: row.checkin_token_expires_at,
      already_used: row.checkin_token_used === 1,
    },
  };
}

export function redeemCheckinToken(token: string): { success: boolean; message: string } {
  const inspection = inspectCheckinToken(token);
  if (!inspection.valid || !inspection.passenger) {
    return { success: false, message: inspection.reason || 'Token cannot be redeemed.' };
  }
  const db = getDb();
  const res = db
    .prepare(
      `UPDATE passengers
       SET checkin_status = 'CHECKED_IN', checkin_token_used = 1
       WHERE checkin_token = ? AND checkin_token_used = 0`
    )
    .run(token);

  if (res.changes === 0) {
    return { success: false, message: 'Token was already used.' };
  }
  return {
    success: true,
    message: `Demo check-in confirmed for ${inspection.passenger.passenger_ref} (${inspection.passenger.booking_ref}) on ${inspection.passenger.flight_number}.`,
  };
}
