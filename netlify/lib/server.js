/**
 * Small shared helpers for the review / appeal Netlify functions.
 * Tokens are only ever read here, server-side, with the service key.
 */
import { createClient } from '@supabase/supabase-js';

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
