// Cloudflare Worker — Turnstile-verified Postmark email proxy.
// Verifies the contact form's Turnstile token, then sends the
// submission as a transactional email via Postmark.

const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const POSTMARK_ENDPOINT = 'https://api.postmarkapp.com/email';

const FROM_ADDRESS = 'hello@everydaystudios.com';
const TO_ADDRESS = 'kquilty@gmail.com';

const ALLOWED_ORIGINS = [
  'https://everydaystudios.com',
  'https://www.everydaystudios.com',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: cors });
    }

    let formData;
    try {
      formData = await request.formData();
    } catch {
      return json({ ok: false, errors: [{ message: 'Invalid form data.' }] }, 400, cors);
    }

    // Honeypot: bots fill _gotcha; humans never see it.
    // Return success so bots don't learn the field is a trap.
    if (formData.get('_gotcha')) {
      return json({ ok: true }, 200, cors);
    }

    const token = formData.get('cf-turnstile-response');
    if (!token) {
      return json({ ok: false, errors: [{ message: 'Please complete the challenge.' }] }, 400, cors);
    }

    const verifyBody = new URLSearchParams();
    verifyBody.set('secret', env.TURNSTILE_SECRET);
    verifyBody.set('response', String(token));
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) verifyBody.set('remoteip', ip);

    const verifyRes = await fetch(TURNSTILE_VERIFY, {
      method: 'POST',
      body: verifyBody,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    const verifyJson = await verifyRes.json();
    if (!verifyJson.success) {
      return json({ ok: false, errors: [{ message: 'Challenge failed. Please try again.' }] }, 400, cors);
    }

    const name = (formData.get('name') || '').toString().trim();
    const email = (formData.get('email') || '').toString().trim();
    const message = (formData.get('message') || '').toString().trim();

    if (!email || !message) {
      return json({ ok: false, errors: [{ message: 'Please include an email and message.' }] }, 400, cors);
    }

    const displayName = name || 'Anonymous';

    const textBody = [
      `From: ${displayName} <${email}>`,
      '',
      message,
      '',
      '—',
      'Sent via everydaystudios.com contact form',
    ].join('\n');

    const htmlBody = [
      `<p><strong>From:</strong> ${escapeHtml(displayName)} &lt;${escapeHtml(email)}&gt;</p>`,
      `<p style="white-space:pre-wrap">${escapeHtml(message)}</p>`,
      '<hr>',
      '<p style="color:#888;font-size:12px">Sent via everydaystudios.com contact form</p>',
    ].join('');

    const pmRes = await fetch(POSTMARK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': env.POSTMARK_SERVER_TOKEN,
      },
      body: JSON.stringify({
        From: FROM_ADDRESS,
        To: TO_ADDRESS,
        ReplyTo: email,
        Subject: `Contact form: ${displayName}`,
        TextBody: textBody,
        HtmlBody: htmlBody,
        MessageStream: 'outbound',
      }),
    });

    if (!pmRes.ok) {
      const errJson = await pmRes.json().catch(() => ({}));
      console.error('Postmark error', pmRes.status, errJson);
      return json(
        { ok: false, errors: [{ message: 'Something went wrong delivering your message. Please email kquilty@gmail.com directly.' }] },
        502,
        cors
      );
    }

    return json({ ok: true }, 200, cors);
  },
};

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Vary': 'Origin',
  };
}

function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
