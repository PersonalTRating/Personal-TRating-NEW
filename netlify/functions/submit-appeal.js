/**
 * Submit a review appeal (trainer).
 *
 * POST { review_id, reason }   Authorization: Bearer <the trainer's session token>
 *
 * 1. Calls submit_review_appeal AS the signed-in trainer (the database checks the
 *    review belongs to them, creates the appeal token and a 14-day expiry, and no
 *    longer returns the token).
 * 2. Reads the token with the service key and emails the admin Remove / Uphold
 *    links. The token never reaches the browser.
 */
import { SITE_URL, UUID_RE, escapeHtml, json, bearer, userClient, serviceClient, sendAdminEmail } from '../lib/server.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if ((event.body ?? '').length > 6000) return json(413, { error: 'Request too large' });

  const jwt = bearer(event);
  if (!jwt) return json(401, { error: 'not_authenticated' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
  const reviewId = String(b.review_id ?? '');
  const reason   = String(b.reason ?? '').trim().slice(0, 2000);
  if (!UUID_RE.test(reviewId)) return json(400, { error: 'invalid_review' });

  const { data, error } = await userClient(jwt).rpc('submit_review_appeal', {
    p_review_id: reviewId,
    p_reason:    reason,
  });
  if (error) {
    console.error('[submit-appeal] rpc error:', error.code, error.message);
    return json(400, { error: 'server_error' });
  }
  if (data?.error) return json(200, { error: data.error });   // not_found / unauthorized / already_appealed

  const svc = serviceClient();
  if (!svc) {
    console.error('[submit-appeal] SUPABASE_SERVICE_ROLE_KEY missing — admin email not sent');
    return json(200, { ok: true });
  }
  const { data: rv, error: rvErr } = await svc
    .from('reviews')
    .select('appeal_token, reviewer_name, review_text, rating, trainers(name)')
    .eq('id', reviewId)
    .single();
  if (rvErr || !rv) {
    console.error('[submit-appeal] could not load review for email:', rvErr?.message);
    return json(200, { ok: true });
  }

  const removeUrl   = `${SITE_URL}/.netlify/functions/action-appeal?token=${rv.appeal_token}&action=remove`;
  const upholdUrl   = `${SITE_URL}/.netlify/functions/action-appeal?token=${rv.appeal_token}&action=uphold`;
  // Same conversion as everywhere else: stored 1–5 rating × 20, rounded (4.35 → 87%).
  const bmpPct      = Math.round((rv.rating ?? 0) * 20);
  const trainerName = rv.trainers?.name ?? 'A trainer';
  const reasonHtml  = reason
    ? `<div style="background:#fff8e1;border-left:3px solid #f59e0b;padding:1rem 1.25rem;border-radius:0 8px 8px 0;margin:1.25rem 0;">
        <div style="font-size:0.7rem;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#b45309;margin-bottom:0.4rem;">Trainer's Reason</div>
        <div style="font-size:0.9rem;color:#1c1c1e;line-height:1.7;">${escapeHtml(reason)}</div>
       </div>`
    : `<p style="font-size:0.85rem;color:#7a8f7c;font-style:italic;margin:1.25rem 0;">No reason provided.</p>`;

  await sendAdminEmail({
    subject: `Review Appeal — ${trainerName} disputes ${rv.reviewer_name}'s review`,
    idempotencyKey: `coachcards-appeal-${reviewId}`,
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f7f9f7;font-family:'Helvetica Neue',Arial,sans-serif;">
  <div style="max-width:560px;margin:40px auto;background:white;border-radius:20px;overflow:hidden;box-shadow:0 8px 40px rgba(0,0,0,0.08);">
    <div style="background:linear-gradient(135deg,#0d1a0e,#1a3d1e);padding:32px 40px;">
      <div style="font-size:0.65rem;font-weight:700;letter-spacing:3px;text-transform:uppercase;color:#7de88a;margin-bottom:8px;">Action Required</div>
      <h1 style="margin:0;font-size:1.5rem;font-weight:900;color:white;">Review Appeal</h1>
    </div>
    <div style="padding:32px 40px;">
      <p style="font-size:0.9rem;color:#3a4a3b;line-height:1.7;margin:0 0 1.5rem;">
        <strong>${escapeHtml(trainerName)}</strong> has appealed a verified review left by <strong>${escapeHtml(rv.reviewer_name)}</strong>.
      </p>
      <div style="background:#f4f6f4;border-radius:12px;padding:1.25rem 1.5rem;margin-bottom:0.5rem;">
        <div style="font-size:0.7rem;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#3ab54a;margin-bottom:0.5rem;">The Review</div>
        <div style="font-size:1rem;font-weight:800;color:#0d1a0e;margin-bottom:0.5rem;">BMP ${bmpPct}%</div>
        <div style="font-size:0.9rem;color:#1c1c1e;line-height:1.7;font-style:italic;">"${escapeHtml(rv.review_text)}"</div>
        <div style="font-size:0.75rem;color:#7a8f7c;margin-top:0.5rem;">— ${escapeHtml(rv.reviewer_name)}</div>
      </div>
      ${reasonHtml}
      <div style="display:flex;gap:12px;margin-top:1.75rem;">
        <a href="${removeUrl}" style="flex:1;display:inline-block;background:#dc2626;color:white;text-decoration:none;padding:14px 0;border-radius:10px;font-weight:700;font-size:0.88rem;text-align:center;">Remove Review</a>
        <a href="${upholdUrl}" style="flex:1;display:inline-block;background:#3ab54a;color:white;text-decoration:none;padding:14px 0;border-radius:10px;font-weight:700;font-size:0.88rem;text-align:center;">Uphold Review</a>
      </div>
      <p style="font-size:0.72rem;color:#aaa;margin-top:1rem;text-align:center;">
        Remove = delete the review &amp; recalculate BMP. Uphold = keep the review live. Links expire after 14 days and work once.
      </p>
    </div>
  </div>
</body>
</html>`,
  });

  return json(200, { ok: true });
};
