import crypto from 'crypto';
import { getDb } from '../db.ts';
import { redactSecrets } from '../security.ts';

export interface SendNotificationInput {
  passengerId: number;
  disruptionId?: number | null;
  templateType: 'DELAY' | 'CANCELLATION' | 'DIVERSION' | 'REBOOKING' | 'RECOVERY_UPDATE';
  messageBody: string;
  testRecipientNumber?: string;
}

export interface SendNotificationResult {
  notificationId: number;
  channel: string;
  deliveryStatus: string;
  externalSid: string;
  duplicateSkipped: boolean;
}

export async function sendWhatsAppNotification(input: SendNotificationInput): Promise<SendNotificationResult> {
  const db = getDb();
  const pax = db
    .prepare('SELECT id, passenger_ref, booking_ref FROM passengers WHERE id = ?')
    .get(input.passengerId) as { id: number; passenger_ref: string; booking_ref: string } | undefined;

  if (!pax) {
    throw new Error('Passenger record not found.');
  }

  // Idempotency key prevents duplicate notifications for same disruption + passenger + template
  const digest = crypto
    .createHash('sha256')
    .update(`${input.disruptionId ?? 'manual'}:${input.passengerId}:${input.templateType}:${input.messageBody.slice(0, 80)}`)
    .digest('hex')
    .slice(0, 24);
  const idempotencyKey = `wa_${digest}`;

  const existing = db
    .prepare('SELECT id, channel, delivery_status, external_sid FROM notifications WHERE idempotency_key = ?')
    .get(idempotencyKey) as
    | { id: number; channel: string; delivery_status: string; external_sid: string | null }
    | undefined;

  if (existing) {
    return {
      notificationId: existing.id,
      channel: existing.channel,
      deliveryStatus: existing.delivery_status,
      externalSid: existing.external_sid || 'DUPLICATE_SUPPRESSED',
      duplicateSkipped: true,
    };
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const fromNumber = process.env.TWILIO_WHATSAPP_NUMBER?.trim();

  // Safety rule: never auto-send live Twilio messages unless credentials AND explicit sandbox test recipient are provided
  let channel = 'WHATSAPP_SANDBOX';
  let deliveryStatus = 'DELIVERED_SANDBOX';
  let externalSid = `SM_SANDBOX_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

  if (accountSid && authToken && fromNumber && input.testRecipientNumber?.startsWith('whatsapp:+')) {
    channel = 'WHATSAPP_TWILIO';
    try {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
      const body = new URLSearchParams({
        From: fromNumber.startsWith('whatsapp:') ? fromNumber : `whatsapp:${fromNumber}`,
        To: input.testRecipientNumber,
        Body: input.messageBody,
      });

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
        signal: AbortSignal.timeout(8000),
      });

      if (resp.ok) {
        const data = (await resp.json()) as { sid?: string; status?: string };
        externalSid = data.sid || externalSid;
        deliveryStatus = (data.status || 'QUEUED').toUpperCase();
      } else {
        const errBody = await resp.text();
        deliveryStatus = 'FAILED_TWILIO';
        externalSid = `ERR_${resp.status}`;
        db.prepare(
          'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
        ).run('TWILIO_WHATSAPP', 'LIVE', 'ERROR', 0, redactSecrets(`Twilio HTTP ${resp.status}: ${errBody.slice(0, 140)}`));
      }
    } catch (err) {
      deliveryStatus = 'FAILED_TIMEOUT';
      externalSid = 'ERR_NETWORK';
      db.prepare(
        'INSERT INTO api_integration_logs (service_name, mode, status, latency_ms, message) VALUES (?, ?, ?, ?, ?)'
      ).run('TWILIO_WHATSAPP', 'LIVE', 'ERROR', 0, redactSecrets(err instanceof Error ? err.message : 'Twilio timeout'));
    }
  }

  const insert = db
    .prepare(
      `INSERT INTO notifications (
        disruption_id, passenger_id, channel, template_type,
        message_body, delivery_status, external_sid, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.disruptionId ?? null,
      input.passengerId,
      channel,
      input.templateType,
      input.messageBody,
      deliveryStatus,
      externalSid,
      idempotencyKey
    );

  db.prepare('UPDATE passengers SET notification_status = ? WHERE id = ?').run(
    deliveryStatus.startsWith('FAILED') ? 'FAILED' : 'SENT',
    input.passengerId
  );

  return {
    notificationId: Number(insert.lastInsertRowid),
    channel,
    deliveryStatus,
    externalSid,
    duplicateSkipped: false,
  };
}
