/**
 * Submit a review (replaces the browser calling submit_review_for_client and
 * then send-review-email with a browser-made token).
 *
 * POST { trainer_id, reviewer_name, reviewer_initials, reviewer_avatar_bg,
 *        reviewer_avatar_color, reviewer_location, rating, review_text, is_anonymous }
 * Authorization: Bearer <the client's Supabase session token>
 *
 * 1. Calls submit_review_for_client AS the signed-in client (the database checks
 *    the client account, the pending-review rule and the 30-day rule, and creates
 *    the approval token itself).
 * 2. Reads the new review's token with the service key and emails the admin the
 *    approve / reject links. The token never reaches the browser.
 */
import { SITE_URL, UUID_RE, escapeHtml, json, bearer, userClient, serviceClient, sendAdminEmail, requestFingerprint } from '../lib/server.js';
import { computeReviewFlags, flagsEmailHtml } from '../lib/reviewFlags.js';

const COLOR_RE = /^#[0-9a-f]{3,8}$/i;

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if ((event.body ?? '').length > 12000) return json(413, { error: 'Request too large' });

  const jwt = bearer(event);
  if (!jwt) return json(401, { status: 'not_authenticated' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const trainerId = String(b.trainer_id ?? '');
  const name      = String(b.reviewer_name ?? '').trim();
  const initials  = String(b.reviewer_initials ?? '').trim().slice(0, 4);
  const bg        = COLOR_RE.test(b.reviewer_avatar_bg ?? '') ? b.reviewer_avatar_bg : '#eaf7ec';
  const color     = COLOR_RE.test(b.reviewer_avatar_color ?? '') ? b.reviewer_avatar_color : '#2a9438';
  const location  = String(b.reviewer_location ?? '').trim().slice(0, 100) || null;
  const rating    = Number(b.rating);
  const text      = String(b.review_text ?? '').trim();
  const anonymous = b.is_anonymous === true;

  if (!UUID_RE.test(trainerId))                       return json(400, { error: 'Invalid trainer' });
  if (!name || name.length > 100)                     return json(400, { error: 'Please enter your name.' });
  if (text.length < 30 || text.length > 5000)         return json(400, { error: 'Your review needs between 30 and 5000 characters.' });
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) return json(400, { error: 'Invalid rating' });

  // 1. Submit as the signed-in client.
  const { data, error } = await userClient(jwt).rpc('submit_review_for_client', {
    p_trainer_id:            trainerId,
    p_reviewer_name:         name,
    p_reviewer_initials:     initials,
    p_reviewer_avatar_bg:    bg,
    p_reviewer_avatar_color: color,
    p_reviewer_location:     location,
    p_rating:                rating,
    p_review_text:           text,
    p_is_anonymous:          anonymous,
    p_approval_token:        null,   // ignored: the database creates the token
  });
  if (error) {
    console.error('[submit-review] rpc error:', error.code, error.message);
    return json(400, { error: { code: error.code, message: error.message } });
  }
  if (data?.status !== 'ok') return json(200, data ?? { status: 'unknown' });

  // 2. Email the admin (server-side token lookup). A failed email never fails the
  //    submission: the review is still pending and visible in /admin.
  const svc = serviceClient();
  if (!svc) {
    console.error('[submit-review] SUPABASE_SERVICE_ROLE_KEY missing — admin email not sent');
    return json(200, { status: 'ok' });
  }
  // Private one-way device/network fingerprint, for the admin warning signs.
  const fp = requestFingerprint(event);
  if (fp) {
    const { error: sigErr } = await svc.from('cc_review_signals')
      .insert({ review_id: data.review_id, net_hash: fp.netHash, device_hash: fp.deviceHash });
    if (sigErr) console.error('[submit-review] signal not saved:', sigErr.code, sigErr.message);
  }

  let flags = [];
  try { flags = (await computeReviewFlags(svc, [data.review_id]))[data.review_id] ?? []; }
  catch (err) { console.error('[submit-review] flags failed:', err?.message); }
  const hasHigh = flags.some((x) => x.level === 'high');

  const { data: rv, error: rvErr } = await svc
    .from('reviews')
    .select('approval_token, reviewer_name, rating, review_text, trainer_id, trainers(name)')
    .eq('id', data.review_id)
    .single();
  if (rvErr || !rv) {
    console.error('[submit-review] could not load new review for email:', rvErr?.message);
    return json(200, { status: 'ok' });
  }

  const approveUrl = `${SITE_URL}/.netlify/functions/approve-review?token=${rv.approval_token}&action=approve`;
  const rejectUrl  = `${SITE_URL}/.netlify/functions/approve-review?token=${rv.approval_token}&action=reject`;
  const bmp        = Math.round((rv.rating || 0) * 20);
  const trainerName = rv.trainers?.name ?? 'Trainer';

  await sendAdminEmail({
    subject: `${hasHigh ? '⚠️ CHECK — ' : '⏳ '}New Review Pending — ${trainerName}`,
    idempotencyKey: `coachcards-new-review-${data.review_id}`,
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f7f9f7;font-family:'Helvetica Neue',Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:32px 16px;">
    <div style="background:linear-gradient(135deg,#0d1a0e,#1a3d1e);border-radius:16px 16px 0 0;padding:28px 32px;text-align:center;">
      <div style="color:#3ab54a;font-size:11px;font-weight:800;letter-spacing:3px;text-transform:uppercase;margin-bottom:8px;">CoachCards</div>
      <div style="color:white;font-size:20px;font-weight:800;">New Review Pending Approval</div>
    </div>
    <div style="background:white;padding:32px;border:1px solid #e0e8e1;border-top:none;">
      <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#7a8f7c;margin-bottom:4px;">Trainer</div>
      <div style="font-size:18px;font-weight:800;color:#0d1a0e;margin-bottom:24px;">${escapeHtml(trainerName)}</div>
      ${flagsEmailHtml(flags, escapeHtml)}
      <div style="background:#f7f9f7;border:1px solid #e0e8e1;border-radius:12px;padding:16px 20px;margin-bottom:16px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#7a8f7c;margin-bottom:8px;">Reviewer</div>
        <div style="font-size:15px;font-weight:700;color:#0d1a0e;">${escapeHtml(rv.reviewer_name)}</div>
        <div style="font-size:13px;color:#7a8f7c;margin-top:4px;">✅ Registered client · Email verified</div>
      </div>
      <div style="background:#f7f9f7;border:1px solid #e0e8e1;border-radius:12px;padding:16px 20px;margin-bottom:16px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#7a8f7c;margin-bottom:8px;">Review Rating</div>
        <div style="font-size:36px;font-weight:900;color:#0d1a0e;line-height:1;">${bmp}<span style="font-size:16px;color:#7a8f7c;">%</span></div>
      </div>
      <div style="background:#f7f9f7;border:1px solid #e0e8e1;border-left:3px solid #3ab54a;border-radius:12px;padding:16px 20px;margin-bottom:28px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#7a8f7c;margin-bottom:8px;">Review</div>
        <div style="font-size:14px;color:#0d1a0e;line-height:1.7;font-style:italic;">"${escapeHtml(rv.review_text)}"</div>
      </div>
      <a href="${approveUrl}" style="display:block;background:#3ab54a;color:white;text-decoration:none;text-align:center;padding:18px;border-radius:12px;font-weight:800;font-size:16px;margin-bottom:12px;">✓ Approve This Review</a>
      <a href="${rejectUrl}" style="display:block;background:#f7f9f7;color:#c0392b;text-decoration:none;text-align:center;padding:14px;border-radius:12px;font-weight:700;font-size:14px;border:2px solid #f0d0ce;margin-bottom:12px;">✕ Reject &amp; Delete This Review</a>
      <p style="font-size:12px;color:#aab8ac;text-align:center;margin:0;">Each link opens a confirmation page first. Links expire after 14 days and work once — after that, use the admin page.</p>
    </div>
    <div style="background:#f0f4f0;border-radius:0 0 16px 16px;padding:16px 32px;border:1px solid #e0e8e1;border-top:none;text-align:center;">
      <a href="${SITE_URL}/trainers/${rv.trainer_id}" style="font-size:12px;color:#3ab54a;text-decoration:none;">View trainer profile →</a>
    </div>
  </div>
</body>
</html>`,
  });

  return json(200, { status: 'ok' });
};
