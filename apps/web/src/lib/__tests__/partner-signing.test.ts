import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});
delete process.env.SENDGRID_API_KEY;

import { requestState, canSign, signerFieldsProblem } from '../partner-signing/rules';
import { checkSignature, hasEnoughInk, strokesToSvg, type SignatureStrokes } from '../partner-signing/signature';
import { parseAgreementBlocks } from '../partner-signing/agreement-blocks';
import { agreementSnapshot, finaliseSignedRequest } from '../partner-signing/server';
import { generateAgreementToken, hashAgreementToken } from '../agreements/agreement-token';
import { PARTNER_AGREEMENTS } from '../../content/agreements';

const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const NOW = new Date('2026-12-26T12:00:00Z');
const future = '2027-01-20T12:00:00Z';
const past = '2026-12-01T12:00:00Z';

/** A real-looking signature: a wavy line across most of the box. */
const SIGNATURE: SignatureStrokes = [Array.from({ length: 30 }, (_, i) => [0.1 + i * 0.025, 0.5 + 0.2 * Math.sin(i / 2)] as [number, number])];
const FIELDS = { fullName: 'Ada Obi', role: 'Director', companyName: 'Muje Technologies Ltd', agreed: true };

// ---------- Link checks ----------

test('link check: a live link is usable', () => {
  assert.equal(requestState({ status: 'sent', expires_at: future }, NOW), 'ok');
  assert.equal(requestState({ status: 'viewed', expires_at: future }, NOW), 'ok');
});

test('link check: expired, revoked, already used and unknown links are refused', () => {
  assert.equal(requestState({ status: 'viewed', expires_at: past }, NOW), 'expired');
  assert.equal(requestState({ status: 'sent', expires_at: NOW.toISOString() }, NOW), 'expired'); // expires at that exact moment
  assert.equal(requestState({ status: 'revoked', expires_at: future }, NOW), 'revoked');
  assert.equal(requestState({ status: 'signed', expires_at: future }, NOW), 'used');
  assert.equal(requestState(null, NOW), 'not_found');
});

test('tokens: long and random, and only a 64-character hash is ever stored', () => {
  const a = generateAgreementToken();
  const b = generateAgreementToken();
  assert.notEqual(a, b);
  assert.ok(a.length >= 43);
  assert.match(hashAgreementToken(a), /^[0-9a-f]{64}$/);
  assert.notEqual(hashAgreementToken(a), a);
  assert.equal(hashAgreementToken(a), sha256(a));
});

// ---------- Agreement text and its hash ----------

test('hash: SHA-256 of the exact text shown; any change to the wording changes it', () => {
  const agreement = { ...PARTNER_AGREEMENTS[0], text: '## Parties\n\n1. One.\n\n2. Two.' };
  const snap = agreementSnapshot(agreement);
  assert.equal(snap.textHash, sha256(snap.text));
  assert.equal(snap.text, '## Parties\n\n1. One.\n\n2. Two.');
  assert.equal(agreementSnapshot({ ...agreement, text: '## Parties\r\n\r\n1. One.\r\n\r\n2. Two.\n\n' }).textHash, snap.textHash); // line endings only
  assert.notEqual(agreementSnapshot({ ...agreement, text: '## Parties\n\n1. One.\n\n2. Two!' }).textHash, snap.textHash);
});

test('agreement text shows as headings and numbered clauses', () => {
  assert.deepEqual(parseAgreementBlocks('## Parties\n\n1. This is one.\n\n2. And two\ncontinues.\n\nA closing note.'), [
    { kind: 'heading', text: 'Parties' },
    { kind: 'clause', number: '1', text: 'This is one.' },
    { kind: 'clause', number: '2', text: 'And two\ncontinues.' },
    { kind: 'paragraph', text: 'A closing note.' },
  ]);
});

test('agreements on file: versioned, and no em dashes', () => {
  for (const a of PARTNER_AGREEMENTS) {
    assert.match(a.version, /^[a-z0-9-]+-v\d+$/);
    assert.ok(!a.text.includes('\u2014') && !a.title.includes('\u2014'), `${a.version} contains an em dash`);
  }
});

// ---------- Signature required ----------

test('signature required: empty, a dot or a tiny slip is not a signature', () => {
  assert.equal(checkSignature([]).ok, false);
  assert.equal(checkSignature(undefined).ok, false);
  assert.equal(checkSignature([[[0.5, 0.5]]]).ok, false); // a tap
  assert.equal(checkSignature([[[0.5, 0.5], [0.52, 0.5]]]).ok, false); // 10px
  assert.equal(hasEnoughInk([]), false);
});

test('signature required: bad points are refused', () => {
  assert.equal(checkSignature([[[0.1, 0.1], [2, 0.5]]]).ok, false); // outside the box
  assert.equal(checkSignature([[[0.1, 0.1], ['x', 0.5]]]).ok, false);
  assert.equal(checkSignature([[[0.1, 0.1], [NaN, 0.5]]]).ok, false);
  assert.equal(checkSignature('data:image/png;base64,AAAA').ok, false); // a picture is not accepted
});

test('signature required: a real signature passes and is drawn as a clean SVG', () => {
  const result = checkSignature(SIGNATURE);
  assert.equal(result.ok, true);
  const svg = strokesToSvg(result.ok ? result.strokes : []);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /<path d="M[\d. LM]+"\/>/);
});

test('Sign button: only with every field, the box ticked and a signature', () => {
  assert.equal(canSign(FIELDS, SIGNATURE), true);
  assert.equal(canSign(FIELDS, []), false);
  assert.equal(canSign({ ...FIELDS, agreed: false }, SIGNATURE), false);
  assert.equal(canSign({ ...FIELDS, fullName: '  ' }, SIGNATURE), false);
  assert.equal(canSign({ ...FIELDS, role: '' }, SIGNATURE), false);
  assert.equal(canSign({ ...FIELDS, companyName: '' }, SIGNATURE), false);
  assert.match(signerFieldsProblem({ ...FIELDS, agreed: false }) ?? '', /tick the box/);
});

// ---------- Public routes, against a fake database ----------

type Call = { method: string; path: string; query: URLSearchParams; body: any };

const TOKEN = generateAgreementToken();
const REQUEST_ID = '5d2c1a4e-0000-4000-8000-000000000001';
const TEXT = '## Parties\n\n1. One.';

function requestRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: REQUEST_ID,
    agreement_key: 'muje',
    agreement_version: 'muje-v1',
    agreement_title: 'Partnership agreement between SoundBridge Live Ltd and Muje',
    agreement_text: TEXT,
    text_hash: sha256(TEXT),
    partner_name: 'Muje',
    partner_email: 'partner@example.com',
    token_hash: hashAgreementToken(TOKEN),
    expires_at: future,
    status: 'viewed',
    pdf_path: null,
    emailed_at: null,
    signed_at: null,
    created_by: 'bd8a455d-a54d-45c5-968d-e4cf5e8d928e',
    ...over,
  };
}

const sbSignature = { signer_name: 'Justice Asibe', signer_role: 'Founder and CEO', company_name: 'SoundBridge Live Ltd', signed_at: '2026-12-26T10:00:00Z' };

function fakeDb(opts: { row?: Record<string, unknown> | null; rpcError?: string; hits?: number }) {
  const calls: Call[] = [];
  let signed = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (() => { try { return JSON.parse(init.body as string); } catch { return init.body; } })() : null;
    const path = url.pathname.replace('/rest/v1/', '');
    calls.push({ method, path, query: url.searchParams, body });

    if (path === 'agreement_rate_limit_hits') {
      if (method === 'HEAD' || method === 'GET') return new Response(null, { status: 200, headers: { 'content-range': `*/${opts.hits ?? 0}` } });
      return new Response(null, { status: 201 });
    }
    if (path === 'partner_signing_requests') {
      if (method !== 'GET') return Response.json([]);
      const wanted = url.searchParams.get('token_hash');
      const base = opts.row === undefined ? requestRow() : opts.row;
      const row = base && signed ? { ...base, status: 'signed' } : base;
      return Response.json(row && (!wanted || wanted === `eq.${row.token_hash}`) ? [row] : []);
    }
    if (path === 'partner_signing_signatures') {
      const rows: unknown[] = [{ party: 'soundbridge', ...sbSignature, signature_strokes: SIGNATURE }];
      if (signed) rows.push({ party: 'partner', signer_name: 'Ada Obi', signer_role: 'Director', company_name: 'Muje Technologies Ltd', signed_at: '2026-12-26T11:00:00Z', signature_strokes: SIGNATURE });
      const party = url.searchParams.get('party');
      return Response.json(party ? rows.filter((r) => `eq.${(r as { party: string }).party}` === party) : rows);
    }
    if (path === 'rpc/sign_partner_signing_request') {
      if (opts.rpcError) return Response.json({ message: opts.rpcError, code: 'P0001' }, { status: 400 });
      signed = true;
      return Response.json(REQUEST_ID);
    }
    if (url.pathname.startsWith('/storage/v1/object/sign/')) {
      return Response.json({ signedURL: `${url.pathname.replace('/storage/v1', '')}?token=short-lived` });
    }
    if (url.pathname.startsWith('/storage/v1/object/')) return Response.json({ Key: url.pathname });
    return Response.json([]);
  }) as typeof fetch;
  return calls;
}

const req = (method: string, body?: unknown) =>
  new NextRequest(`http://localhost/api/sign/${TOKEN}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', 'user-agent': 'TestBrowser/1.0' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (token = TOKEN) => ({ params: Promise.resolve({ token }) });
const signBody = (over: Record<string, unknown> = {}) => ({ ...FIELDS, textHash: sha256(TEXT), signature: SIGNATURE, ...over });

test('GET /sign: a valid link shows the agreement and SoundBridge signature, and marks it viewed', async () => {
  const { GET } = await import('../../../app/api/sign/[token]/route');
  const calls = fakeDb({ row: requestRow({ status: 'sent' }) });
  const res = await GET(req('GET'), params());
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.text, TEXT);
  assert.equal(json.textHash, sha256(TEXT));
  assert.equal(json.soundbridge.fullName, 'Justice Asibe');
  assert.equal(JSON.stringify(json).includes('token_hash'), false);
  assert.ok(calls.some((c) => c.path === 'partner_signing_requests' && c.method === 'PATCH' && c.body?.status === 'viewed'));
});

test('GET /sign: expired, revoked, already used and wrong links all get the same "not active" answer', async () => {
  const { GET } = await import('../../../app/api/sign/[token]/route');
  for (const row of [requestRow({ expires_at: past }), requestRow({ status: 'revoked' }), requestRow({ status: 'signed' }), null]) {
    fakeDb({ row });
    const res = await GET(req('GET'), params());
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'invalid' });
  }
  fakeDb({});
  assert.equal((await GET(req('GET'), params(generateAgreementToken()))).status, 404); // a different token
  assert.equal((await GET(req('GET'), params('short'))).status, 404);
});

test('GET /sign: too many requests from one connection are slowed down', async () => {
  const { GET } = await import('../../../app/api/sign/[token]/route');
  const calls = fakeDb({ hits: 20 });
  assert.equal((await GET(req('GET'), params())).status, 429);
  assert.equal(calls.some((c) => c.path === 'partner_signing_requests'), false);
});

test('POST /sign: no signature, or a missing field, is refused before anything is saved', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  for (const body of [signBody({ signature: [] }), signBody({ signature: [[[0.5, 0.5]]] }), signBody({ agreed: false }), signBody({ companyName: '' })]) {
    const calls = fakeDb({});
    const res = await POST(req('POST', body), params());
    assert.equal(res.status, 400);
    assert.equal(calls.some((c) => c.path.startsWith('rpc/') || c.path.includes('storage')), false);
  }
});

test('POST /sign: a valid signature is saved as an SVG and recorded with the text hash, IP and browser', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  const calls = fakeDb({});
  const res = await POST(req('POST', signBody()), params());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).success, true);
  const upload = calls.find((c) => c.path.startsWith('/storage/v1/object/agreement-files/partner-signing/'));
  assert.ok(upload?.path.endsWith(`${REQUEST_ID}/partner-signature.svg`));
  const rpc = calls.find((c) => c.path === 'rpc/sign_partner_signing_request');
  assert.equal(rpc?.body.p_token_hash, hashAgreementToken(TOKEN));
  assert.equal(rpc?.body.p_text_hash, sha256(TEXT));
  assert.equal(rpc?.body.p_company_name, 'Muje Technologies Ltd');
  assert.equal(rpc?.body.p_ip_address, '203.0.113.9');
  assert.equal(rpc?.body.p_user_agent, 'TestBrowser/1.0');
  assert.equal(JSON.stringify(rpc?.body).includes(TOKEN), false); // the raw token never goes to the database
});

test('POST /sign: with email paused, the partner still gets a 1-hour download link for the signed PDF', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  const calls = fakeDb({});
  const res = await POST(req('POST', signBody()), params());
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.emailed, false); // no email key in tests, like email being paused
  assert.match(json.downloadUrl, /partner-signing\/.*\/signed-agreement\.pdf\?token=short-lived/);
  const sign = calls.find((c) => c.path.startsWith('/storage/v1/object/sign/'));
  assert.equal(sign?.body.expiresIn, 3600);
  assert.ok(calls.some((c) => c.path === `/storage/v1/object/agreement-files/partner-signing/${REQUEST_ID}/signed-agreement.pdf`));
});

test('POST /sign: the admin who sent the link gets one bell notification that opens the signed request', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  const calls = fakeDb({});
  assert.equal((await POST(req('POST', signBody()), params())).status, 200);
  const notes = calls.filter((c) => c.path === 'notifications' && c.method === 'POST');
  assert.equal(notes.length, 1);
  const n = notes[0].body;
  assert.equal(n.user_id, 'bd8a455d-a54d-45c5-968d-e4cf5e8d928e');
  assert.equal(n.type, 'system');
  assert.equal(n.title, 'Muje Technologies Ltd signed the agreement');
  assert.match(n.body, /Ada Obi \(Director\) signed/);
  assert.equal(n.dedupe_key, `partner-signing:${REQUEST_ID}:signed`);
  assert.equal(n.action_url, `/admin/partner-signing?request=${REQUEST_ID}`);
  assert.match(notes[0].query.get('on_conflict') ?? '', /user_id,dedupe_key/);
  assert.ok(!n.title.includes('\u2014') && !n.body.includes('\u2014'));
});

test('bell: the partner-signed notification opens the request; other notifications are unchanged', async () => {
  const { getNotificationUrl } = await import('../../components/ui/NotificationBell');
  const base = { id: 'n', user_id: 'u', title: 't', body: 'b', read: false, created_at: '' } as Record<string, unknown>;
  const open = (n: Record<string, unknown>) => getNotificationUrl({ ...base, ...n } as never);
  assert.equal(open({ type: 'system', data: { kind: 'partner_signed', request_id: REQUEST_ID } }), `/admin/partner-signing?request=${REQUEST_ID}`);
  assert.equal(open({ type: 'system', data: { kind: 'partner_signed', request_id: '../../evil' } }), null);
  assert.equal(open({ type: 'system', data: { url: '/somewhere' } }), null); // other system notifications: as before
  assert.equal(open({ type: 'gig_accepted', data: { gig_id: 'g1' } }), '/gigs/g1/responses');
});

test('signing link: points at the preview when made on a preview, else at the main site', async () => {
  const { signingLinkOrigin } = await import('../partner-signing/signing-link');
  const preview = new NextRequest('https://soundbridge-git-feat-partner-signing-x.vercel.app/api/admin/partner-signing', { method: 'POST' });
  const live = new NextRequest('https://www.soundbridge.live/api/admin/partner-signing', { method: 'POST' });
  assert.equal(signingLinkOrigin(preview, 'preview'), 'https://soundbridge-git-feat-partner-signing-x.vercel.app');
  assert.equal(signingLinkOrigin(live, 'production'), 'https://www.soundbridge.live');
  assert.equal(signingLinkOrigin(preview, 'production'), 'https://www.soundbridge.live');
  assert.equal(signingLinkOrigin(live, 'preview'), 'https://www.soundbridge.live'); // only *.vercel.app hosts
});

test('POST /sign: a link already used, expired or revoked cannot be signed again', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  for (const row of [requestRow({ status: 'signed' }), requestRow({ expires_at: past }), requestRow({ status: 'revoked' })]) {
    const calls = fakeDb({ row });
    const res = await POST(req('POST', signBody()), params());
    assert.equal(res.status, 404);
    assert.equal(calls.some((c) => c.path.startsWith('rpc/')), false);
  }
  // Two submits at the same moment: the database refuses the second one.
  fakeDb({ rpcError: 'already_signed' });
  assert.equal((await POST(req('POST', signBody()), params())).status, 404);
});

test('POST /sign: if the agreement text changed since the page loaded, signing is refused', async () => {
  const { POST } = await import('../../../app/api/sign/[token]/route');
  fakeDb({ rpcError: 'text_mismatch' });
  const res = await POST(req('POST', signBody({ textHash: sha256('older text') })), params());
  assert.equal(res.status, 409);
});

// ---------- Signed copy ----------

test('signed copy: a PDF with both signatures is stored privately and emailed to both parties', async () => {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/rest/v1/', '');
    calls.push({ method, path, query: url.searchParams, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (path === 'partner_signing_requests' && method === 'GET') return Response.json([requestRow({ status: 'signed' })]);
    if (path === 'partner_signing_signatures') {
      return Response.json([
        { party: 'soundbridge', ...sbSignature, signature_strokes: SIGNATURE },
        { party: 'partner', signer_name: 'Ada Obi', signer_role: 'Director', company_name: 'Muje Technologies Ltd', signed_at: '2026-12-26T11:00:00Z', signature_strokes: SIGNATURE },
      ]);
    }
    if (url.pathname.startsWith('/storage/v1/object/')) return Response.json({ Key: url.pathname });
    return Response.json([]);
  }) as typeof fetch;

  const { createServiceClient } = await import('../supabase');
  const sent: Array<{ to: string; subject: string; html: string; pdf: Buffer }> = [];
  const result = await finaliseSignedRequest(createServiceClient(), REQUEST_ID, {
    sendEmail: async (to, subject, html, options) => {
      sent.push({ to, subject, html, pdf: Buffer.from(options.attachments[0].content, 'base64') });
      return true;
    },
  });

  assert.deepEqual(result, { pdfSaved: true, emailed: true, pdfPath: `partner-signing/${REQUEST_ID}/signed-agreement.pdf` });
  assert.deepEqual(sent.map((s) => s.to).sort(), ['contact@soundbridge.live', 'partner@example.com']);
  assert.equal(sent[0].pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(!sent[0].html.includes('\u2014') && !sent[0].subject.includes('\u2014'));
  assert.ok(calls.some((c) => c.path === `/storage/v1/object/agreement-files/partner-signing/${REQUEST_ID}/signed-agreement.pdf`));
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.body?.pdf_path === `partner-signing/${REQUEST_ID}/signed-agreement.pdf`));
  assert.ok(calls.some((c) => c.method === 'PATCH' && typeof c.body?.emailed_at === 'string'));
});

test('signed copy: nothing is made or sent before both parties have signed', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname.replace('/rest/v1/', '');
    if (path === 'partner_signing_requests') return Response.json([requestRow({ status: 'viewed' })]);
    return Response.json([]);
  }) as typeof fetch;
  const { createServiceClient } = await import('../supabase');
  let emails = 0;
  const result = await finaliseSignedRequest(createServiceClient(), REQUEST_ID, { sendEmail: async () => (emails++, true) });
  assert.equal(result.pdfSaved, false);
  assert.equal(emails, 0);
});

test('Muje v1: final text, not a draft, intro plus 10 numbered sections', () => {
  const muje = PARTNER_AGREEMENTS.find((a) => a.version === 'muje-v1');
  assert.ok(muje);
  assert.equal(muje.draft, false);
  const blocks = parseAgreementBlocks(muje.text);
  const headings = blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
  assert.equal(headings.length, 10);
  assert.equal(headings[0], '1. Coupon codes');
  assert.equal(headings[9], '10. Disagreements');
  assert.equal(blocks[0].kind, 'paragraph');
  assert.equal(blocks.length, 21); // intro + 10 headings + 10 bodies
});
