/**
 * Warning signs for reviews, shown to the admin at approval time.
 * Flags never block a review — clients can always sign up and review instantly.
 *
 *   computeReviewFlags(svc, reviewIds) → { [reviewId]: [{ level, text }] }
 *   level: 'high' | 'medium' | 'low' | 'info'   (sorted high → info)
 */

// Common disposable / temporary inbox domains (lower case). Flag only, never blocked.
const DISPOSABLE = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'anonaddy.me', 'burnermail.io',
  'byom.de', 'cs.email', 'discard.email', 'dispostable.com', 'dropmail.me', 'emailondeck.com', 'emltmp.com',
  'fakeinbox.com', 'fakemail.net', 'getairmail.com', 'getnada.com', 'guerrillamail.biz', 'guerrillamail.com',
  'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com',
  'harakirimail.com', 'inboxbear.com', 'inboxkitten.com', 'incognitomail.org', 'jetable.org', 'kasmail.com',
  'luxusmail.org', 'maildrop.cc', 'mailcatch.com', 'maildax.com', 'mailinator.com', 'mailinator.net',
  'mailnesia.com', 'mailpoof.com', 'mailsac.com', 'mailtemp.net', 'mintemail.com', 'moakt.com', 'mohmal.com',
  'mytemp.email', 'nada.email', 'pokemail.net', 'sharklasers.com', 'spam4.me', 'spamgourmet.com', 'spambox.us',
  'spamdecoy.net', 'temp-mail.io', 'temp-mail.org', 'tempail.com', 'tempinbox.com', 'tempmail.com',
  'tempmail.dev', 'tempmail.net', 'tempmail.plus', 'tempmailo.com', 'tempr.email', 'tempmailaddress.com',
  'throwawaymail.com', 'tmail.ws', 'tmpmail.net', 'tmpmail.org', 'trashmail.com', 'trashmail.de', 'trashmail.net',
  'wegwerfmail.de', 'yopmail.com', 'yopmail.fr', 'yopmail.net', 'zetmail.com', 'mail.tm', 'mailbox.in.ua',
  'grr.la', 'guerrillamail.co', 'tempmail.us.com', 'fexpost.com', 'fexbox.org', 'rover.info', 'tafmail.com',
  'dcpa.net', 'bltiwd.com', 'wnbaldwy.com', 'lnovic.com', 'ozsaip.com', 'daouse.com', 'mrotzis.com',
]);

const RANK = { high: 0, medium: 1, low: 2, info: 3 };
const HOUR = 3600e3;

function looksLikeGibberish(text) {
  const t = String(text || '');
  const letters = t.replace(/[^a-z]/gi, '').toLowerCase();
  const words = t.split(/\s+/).filter((w) => w.replace(/[^a-z]/gi, '').length >= 2);
  if (/(.)\1{5,}/i.test(t)) return 'repeated characters';
  if (letters.length >= 20 && new Set(letters).size / letters.length < 0.15) return 'very few different letters';
  if (words.length < 4) return 'fewer than 4 real words';
  return null;
}

async function loadAllUsers(svc) {
  const byId = new Map();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    for (const u of data?.users ?? []) byId.set(u.id, u);
    if ((data?.users ?? []).length < 1000) break;
  }
  return byId;
}

export async function computeReviewFlags(svc, reviewIds) {
  const ids = [...new Set(reviewIds)].slice(0, 200);
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  if (!ids.length) return out;

  const { data: reviews, error } = await svc
    .from('reviews').select('id, trainer_id, client_id, review_text, created_at').in('id', ids);
  if (error) throw error;

  const trainerIds = [...new Set(reviews.map((r) => r.trainer_id))];
  const clientIds  = [...new Set(reviews.map((r) => r.client_id).filter(Boolean))];

  const [{ data: peers }, { data: clients }, { data: trainerSig }, users] = await Promise.all([
    svc.from('reviews').select('id, trainer_id, client_id, created_at').in('trainer_id', trainerIds),
    clientIds.length ? svc.from('clients').select('id, user_id').in('id', clientIds) : Promise.resolve({ data: [] }),
    svc.from('cc_trainer_signals').select('trainer_id, net_hash, device_hash').in('trainer_id', trainerIds),
    loadAllUsers(svc),
  ]);
  const peerIds = (peers ?? []).map((p) => p.id);
  const { data: sigs } = peerIds.length
    ? await svc.from('cc_review_signals').select('review_id, net_hash, device_hash').in('review_id', peerIds)
    : { data: [] };

  const sigByReview = new Map((sigs ?? []).map((s) => [s.review_id, s]));
  const userByClient = new Map((clients ?? []).map((c) => [c.id, users.get(c.user_id)]));
  const { data: trainerRows } = await svc.from('trainers').select('id, user_id').in('id', trainerIds);
  const trainerUserById = new Map((trainerRows ?? []).map((t) => [t.id, t.user_id]));

  for (const r of reviews) {
    const f = out[r.id];
    const created = new Date(r.created_at).getTime();

    // ── Who wrote it ────────────────────────────────────────────────────────
    const u = r.client_id ? userByClient.get(r.client_id) : null;
    if (!r.client_id) {
      f.push({ level: 'info', text: 'Not linked to a client account (older review)' });
    } else if (!u) {
      f.push({ level: 'medium', text: 'Client account no longer exists' });
    } else {
      if (u.id === trainerUserById.get(r.trainer_id)) f.push({ level: 'high', text: 'Written from the trainer’s own login' });
      const mins = Math.round((created - new Date(u.created_at).getTime()) / 60000);
      if (mins >= 0 && mins < 60) f.push({ level: 'low', text: `Account created ${mins} min before the review` });
      const domain = String(u.email || '').split('@')[1]?.toLowerCase() ?? '';
      if (DISPOSABLE.has(domain)) f.push({ level: 'medium', text: `Disposable email address (${domain})` });
    }

    // ── Same device / network ──────────────────────────────────────────────
    const s = sigByReview.get(r.id);
    if (!s) {
      f.push({ level: 'info', text: 'Device check not available (submitted before warning signs existed)' });
    } else {
      const ts = (trainerSig ?? []).filter((t) => t.trainer_id === r.trainer_id);
      if (ts.some((t) => t.device_hash === s.device_hash))      f.push({ level: 'high', text: 'Same device as the trainer' });
      else if (ts.some((t) => t.net_hash === s.net_hash))       f.push({ level: 'high', text: 'Same network as the trainer' });

      const others = (peers ?? []).filter((p) => p.trainer_id === r.trainer_id && p.id !== r.id && p.client_id !== r.client_id);
      const sameDev = others.filter((p) => sigByReview.get(p.id)?.device_hash === s.device_hash).length;
      const sameNet = others.filter((p) => sigByReview.get(p.id)?.net_hash === s.net_hash).length;
      if (sameDev)               f.push({ level: 'high',   text: `Same device as ${sameDev} other review${sameDev > 1 ? 's' : ''} for this trainer` });
      else if (sameNet)          f.push({ level: 'medium', text: `Same network as ${sameNet} other review${sameNet > 1 ? 's' : ''} for this trainer (could be a shared wifi or mobile network)` });
    }

    // ── Burst ──────────────────────────────────────────────────────────────
    const near = (peers ?? []).filter((p) => p.trainer_id === r.trainer_id && p.id !== r.id
      && Math.abs(new Date(p.created_at).getTime() - created) <= 48 * HOUR).length;
    if (near >= 2)      f.push({ level: 'medium', text: `${near} other reviews for this trainer within 48 hours` });
    else if (near === 1) f.push({ level: 'low',   text: '1 other review for this trainer within 48 hours' });

    // ── Text ───────────────────────────────────────────────────────────────
    const g = looksLikeGibberish(r.review_text);
    if (g) f.push({ level: 'medium', text: `Review text looks low-effort (${g})` });

    f.sort((a, b) => RANK[a.level] - RANK[b.level]);
  }
  return out;
}

/** Small HTML block for the admin email. Empty string when there are no real flags. */
export function flagsEmailHtml(flags, escapeHtml) {
  const real = (flags ?? []).filter((x) => x.level !== 'info');
  if (!real.length) return '';
  const colour = { high: '#c0392b', medium: '#b9770e', low: '#7a8f7c' };
  return `<div style="background:#fff7f5;border:1px solid #f0d0ce;border-radius:12px;padding:16px 20px;margin-bottom:16px;">
    <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#c0392b;margin-bottom:8px;">⚠ Warning signs</div>
    ${real.map((x) => `<div style="font-size:13px;color:${colour[x.level]};margin:4px 0;"><strong>${x.level.toUpperCase()}</strong> · ${escapeHtml(x.text)}</div>`).join('')}
    <div style="font-size:12px;color:#7a8f7c;margin-top:8px;">Signs to look at, not proof. Approve or reject as usual.</div>
  </div>`;
}
