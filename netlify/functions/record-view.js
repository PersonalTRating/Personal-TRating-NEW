/**
 * Record a profile view (replaces the browser inserting into profile_views).
 *
 * POST { trainer_id }   optional: Authorization: Bearer <session token>
 *
 * The visitor is identified by a one-way hash of their IP address + browser +
 * today's date, made here on the server with a secret and never sent back.
 * The database (record_profile_view) counts at most one view per visitor per
 * trainer per day, and only for active trainers. A trainer viewing their own
 * profile is not counted. Always answers 200 so a page never shows an error.
 */
import { createHmac } from 'node:crypto';
import { UUID_RE, json, bearer, serviceClient } from '../lib/server.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if ((event.body ?? '').length > 500) return json(413, { error: 'Request too large' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
  const trainerId = String(b.trainer_id ?? '');
  if (!UUID_RE.test(trainerId)) return json(400, { error: 'Invalid trainer' });

  const svc = serviceClient();
  const secret = process.env.VIEW_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!svc || !secret) {
    console.error('[record-view] service key missing — view not recorded');
    return json(200, { counted: false });
  }

  // Don't count a trainer looking at their own profile.
  const jwt = bearer(event);
  if (jwt) {
    try {
      const [{ data: u }, { data: t }] = await Promise.all([
        svc.auth.getUser(jwt),
        svc.from('trainers').select('user_id').eq('id', trainerId).maybeSingle(),
      ]);
      if (u?.user?.id && t?.user_id && u.user.id === t.user_id) {
        return json(200, { counted: false, reason: 'own profile' });
      }
    } catch { /* treat as a visitor */ }
  }

  const h  = event.headers ?? {};
  const ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const ua = String(h['user-agent'] || '').slice(0, 300);
  const day = new Date().toISOString().slice(0, 10);
  const visitorHash = createHmac('sha256', secret).update(`${ip}|${ua}|${day}`).digest('hex');

  const { data: counted, error } = await svc.rpc('record_profile_view', {
    p_trainer_id: trainerId,
    p_visitor_hash: visitorHash,
  });
  if (error) {
    console.error('[record-view] rpc error:', error.code, error.message);
    return json(200, { counted: false });
  }
  return json(200, { counted: counted === true });
};
