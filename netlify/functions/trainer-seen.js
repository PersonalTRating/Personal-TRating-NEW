/**
 * Remember which network / device a trainer uses (one-way fingerprints only), so
 * /admin can warn when a review comes from the trainer's own device or network.
 *
 * POST (no body)   Authorization: Bearer <trainer session token>
 * Called once per browser session by the dashboard. Always answers 200.
 */
import { json, bearer, serviceClient, requestFingerprint } from '../lib/server.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const jwt = bearer(event);
  const svc = serviceClient();
  const fp  = requestFingerprint(event);
  if (!jwt || !svc || !fp) return json(200, { recorded: false });

  try {
    const { data: u } = await svc.auth.getUser(jwt);
    if (!u?.user?.id) return json(200, { recorded: false });
    const { data: t } = await svc.from('trainers').select('id').eq('user_id', u.user.id).maybeSingle();
    if (!t?.id) return json(200, { recorded: false });

    const { error } = await svc.from('cc_trainer_signals').upsert(
      { trainer_id: t.id, net_hash: fp.netHash, device_hash: fp.deviceHash, last_seen: new Date().toISOString() },
      { onConflict: 'trainer_id,net_hash,device_hash' },
    );
    if (error) console.error('[trainer-seen] upsert failed:', error.code, error.message);
    return json(200, { recorded: !error });
  } catch (err) {
    console.error('[trainer-seen] failed:', err?.message);
    return json(200, { recorded: false });
  }
};
