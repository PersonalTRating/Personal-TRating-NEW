/**
 * Warning signs for reviews, for the /admin page.
 *
 * POST { reviewIds: [uuid, …] }   Authorization: Bearer <admin session token>
 * → { flags: { [reviewId]: [{ level, text }] } }
 *
 * Admin only (verified session of the admin email). Uses the service key server-side
 * to read account ages, email domains and the private device/network fingerprints;
 * only the plain-language flags are returned, never emails or fingerprints.
 */
import { UUID_RE, json, serviceClient, requireAdmin } from '../lib/server.js';
import { computeReviewFlags } from '../lib/reviewFlags.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if ((event.body ?? '').length > 20000) return json(413, { error: 'Request too large' });

  const svc = serviceClient();
  if (!svc) return json(500, { error: 'server_misconfigured' });
  if (!(await requireAdmin(svc, event))) return json(403, { error: 'Forbidden' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
  const ids = Array.isArray(b.reviewIds) ? b.reviewIds.filter((x) => UUID_RE.test(String(x))).slice(0, 200) : [];

  try {
    return json(200, { flags: await computeReviewFlags(svc, ids) });
  } catch (err) {
    console.error('[review-flags] failed:', err?.message);
    return json(500, { error: 'flags_failed' });
  }
};
