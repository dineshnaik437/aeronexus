import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { AuthUser, UserRole } from '../shared/types.ts';

// Ephemeral in-memory signing key fallback if not provided via environment
const SESSION_SIGNING_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface SessionEntry {
  user: AuthUser;
  expiresAt: number;
}

const activeSessions = new Map<string, SessionEntry>();

export function createSessionToken(user: AuthUser): string {
  const now = Date.now();
  if (activeSessions.size > 500) {
    for (const [k, v] of activeSessions.entries()) {
      if (now > v.expiresAt) activeSessions.delete(k);
    }
  }
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(rawToken)
    .digest('base64url');
  const fullToken = `${rawToken}.${sig}`;
  activeSessions.set(fullToken, {
    user,
    expiresAt: now + TOKEN_TTL_MS,
  });
  return fullToken;
}

export function verifySessionToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [rawToken, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(rawToken)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const session = activeSessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    activeSessions.delete(token);
    return null;
  }
  return session.user;
}

export function revokeSessionToken(token: string): void {
  activeSessions.delete(token);
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  authToken?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const user = verifySessionToken(token);
  if (!user) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.user = user;
  req.authToken = token;
  next();
}

export function requireRole(allowed: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowed.includes(req.user.role)) {
      res.status(403).json({ error: `Insufficient permissions. Requires ${allowed.join(' or ')} role.` });
      return;
    }
    next();
  };
}

// Simple bounded sliding-window rate limiter per IP & key
const rateBuckets = new Map<string, number[]>();

export function rateLimit(key: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const bucketKey = `${key}:${ip}`;
    const now = Date.now();
    if (rateBuckets.size > 5000) {
      for (const [k, timestamps] of rateBuckets.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= windowMs) {
          rateBuckets.delete(k);
        }
      }
      if (rateBuckets.size > 10000) rateBuckets.clear();
    }
    const history = (rateBuckets.get(bucketKey) || []).filter((ts) => now - ts < windowMs);
    if (history.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      return;
    }
    history.push(now);
    rateBuckets.set(bucketKey, history);
    next();
  };
}

// Redact sensitive keys/tokens from logs
const SECRET_PATTERNS = [
  /gsk_[A-Za-z0-9_-]{10,}/g,
  /sk-[A-Za-z0-9_-]{10,}/g,
  /AC[a-f0-9]{32}/gi,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
];

export function redactSecrets(input: string): string {
  let clean = input;
  for (const pat of SECRET_PATTERNS) {
    clean = clean.replace(pat, '[REDACTED]');
  }
  return clean;
}

// Twilio HMAC-SHA1 Webhook Signature Validator
export function verifyTwilioSignature(
  authToken: string,
  signatureHeader: string | undefined,
  fullUrl: string,
  params: Record<string, string>
): boolean {
  if (!authToken || !signatureHeader) return false;
  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    data += key + (params[key] ?? '');
  }
  const computed = crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  const sigBuf = Buffer.from(signatureHeader);
  const compBuf = Buffer.from(computed);
  if (sigBuf.length !== compBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, compBuf);
}
