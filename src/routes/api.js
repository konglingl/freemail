/**
 * API 路由：全部委托到 src/api/index.js
 * @module routes/api
 */

import { Hono } from 'hono';
import { getInitializedDatabase } from '../db/index.js';
import { handleApiRequest } from '../api/index.js';
import { ensureMailDomainSeeded } from '../domain-rotation/service.js';
import { ingestRawEmail } from '../email/handler.js';

const router = new Hono();

// 跨 Cloudflare 账号邮件中继接收端点（仅允许持有 JWT_TOKEN 的 __root__ 调用）
router.post('/api/internal/inbound-relay', async (c) => {
  const authPayload = c.get('authPayload');
  if (!authPayload || authPayload.role !== 'admin' || authPayload.username !== '__root__') {
    return c.json({ error: 'Forbidden' }, 403);
  }

  let DB;
  try {
    DB = await getInitializedDatabase(c.env);
  } catch (_) {
    return c.json({ error: '数据库连接失败' }, 500);
  }

  try {
    const rawBuffer = await c.req.arrayBuffer();
    if (!rawBuffer || rawBuffer.byteLength === 0) {
      return c.json({ error: 'Empty EML payload' }, 400);
    }

    const decodeHeader = (name) => {
      const val = c.req.header(name) || '';
      if (!val) return '';
      try { return decodeURIComponent(val); } catch (_) { return val; }
    };

    const envelopeTo = decodeHeader('x-envelope-to');
    const envelopeFrom = decodeHeader('x-envelope-from');
    const toHeader = decodeHeader('x-mail-to') || envelopeTo;
    const fromHeader = decodeHeader('x-mail-from') || envelopeFrom;
    const subject = decodeHeader('x-mail-subject');

    const result = await ingestRawEmail({
      db: DB,
      env: c.env,
      rawBuffer,
      fromHeader,
      toHeader,
      envelopeTo,
      subject,
      toAddrs: envelopeTo || toHeader
    });

    return c.json(result, 200);
  } catch (error) {
    console.error('Inbound relay error:', error?.message || error);
    return c.json({ error: String(error?.message || 'Inbound relay failed') }, 500);
  }
});

router.get('/api/session', (c) => {
  const p = c.get('authPayload');
  if (!p) return c.text('Unauthorized', 401);
  const ADMIN_NAME = String(c.env.ADMIN_NAME || 'admin').trim().toLowerCase();
  const resp = {
    authenticated: true,
    role: p.role || 'admin',
    username: p.username || '',
    strictAdmin: (p.role === 'admin') && (
      String(p.username || '').trim().toLowerCase() === ADMIN_NAME ||
      String(p.username || '') === '__root__'
    )
  };
  if (p.role === 'mailbox' && p.mailboxAddress) resp.mailboxAddress = p.mailboxAddress;
  return c.json(resp);
});

router.all('/api/*', async (c) => {
  const authPayload = c.get('authPayload');
  let DB;
  try { DB = await getInitializedDatabase(c.env); } catch (_) { return c.text('数据库连接失败', 500); }

  try {
    await ensureMailDomainSeeded(DB, c.env);
  } catch (error) {
    console.error('mail_domains init failed:', error?.message || error);
  }

  const baseOpts = {
    mockOnly: false,
    resendApiKey: c.env.RESEND_API_KEY || c.env.RESEND_TOKEN || c.env.RESEND || '',
    sendflareApiKey: c.env.SENDFLARE_API_KEY || c.env.SENDFLARE_TOKEN || '',
    cyberpersonsApiKey: c.env.CYBERPERSONS_API_KEY || c.env.CYBERPERSONS_API_TOKEN || c.env.CYBERPERSONS || '',
    adminName: String(c.env.ADMIN_NAME || 'admin').trim().toLowerCase(),
    r2: c.env.MAIL_EML,
    authPayload
  };

  if ((authPayload?.role || 'admin') === 'guest') {
    return handleApiRequest(c.req.raw, DB, c.env, { ...baseOpts, mockOnly: true });
  }
  if (authPayload?.role === 'mailbox') {
    return handleApiRequest(c.req.raw, DB, c.env, { ...baseOpts, mailboxOnly: true });
  }
  return handleApiRequest(c.req.raw, DB, c.env, baseOpts);
});

export default router;
