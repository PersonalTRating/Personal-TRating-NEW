/**
 * Small shared helpers for the review / appeal Netlify functions.
 * Tokens are only ever read here, server-side, with the service key.
 */
import { createClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';

export const SITE_URL    = 'https://www.coachcards.co.uk'; // fixed value: the SITE_URL env var pointed at the old, dead domain
export const ADMIN_EMAIL = 'modernisetraders@hotmail.com';
export const UUID_RE     = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** The caller's Supabase session token from "Authorization: Bearer …", or null. */
export function bearer(event) {
  const h = event.headers?.authorization ?? event.headers?.Authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

/** Client that acts AS the signed-in user (database sees auth.uid()). */
export function userClient(jwt) {
  return createClient(process.env.PUBLIC_SUPABASE_URL, process.env.PUBLIC_SUPABASE_ANON_KEY, {
    auth:   { persistSession: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
}

/** Service-key client (server only). Returns null if the key is missing. */
export function serviceClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!key) return null;
  return createClient(process.env.PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false } });
}

/**
 * One-way fingerprints of the caller, for spotting one person behind several
 * accounts. Never reversible, never sent to a browser.
 *   netHash    — same network (IP address: household wifi, office, or a shared mobile network)
 *   deviceHash — same device (IP address + browser)
 * Returns null if no secret is configured.
 */
export function requestFingerprint(event) {
  const secret = process.env.VIEW_HASH_SECRET || '';
  if (!secret) return null;
  const h  = event.headers ?? {};
  const ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const ua = String(h['user-agent'] || '').slice(0, 300);
  const mac = (s) => createHmac('sha256', secret).update(s).digest('hex');
  return { netHash: mac(`net|${ip}`), deviceHash: mac(`dev|${ip}|${ua}`) };
}

/** Admin check for functions called from /admin: verified session of the admin email. */
export async function requireAdmin(svc, event) {
  const jwt = bearer(event);
  if (!jwt) return null;
  const { data, error } = await svc.auth.getUser(jwt);
  const u = data?.user;
  if (error || !u || !u.email_confirmed_at || String(u.email).toLowerCase() !== ADMIN_EMAIL) return null;
  return u;
}

/** Sends an email to the admin through Resend. Never throws. */
export async function sendAdminEmail({ subject, html, idempotencyKey }) {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ from: 'CoachCards <onboarding@resend.dev>', to: [ADMIN_EMAIL], subject, html }),
    });
    if (!res.ok) console.error('[admin-email] Resend rejected:', res.status, await res.text());
    return res.ok;
  } catch (err) {
    console.error('[admin-email] send failed:', err.message);
    return false;
  }
}
