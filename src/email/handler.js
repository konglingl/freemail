/**
 * 邮件事件处理器（支持原生 Email Routing 与跨账号中继入站）
 * @module email/handler
 */

import { getInitializedDatabase } from '../db/index.js';
import { extractEmail, normalizeEmailAlias } from '../utils/common.js';
import { forwardByLocalPart, forwardByMailboxConfig } from './forwarder.js';
import { parseEmailBody, extractVerificationCode } from './parser.js';
import { getForwardTarget } from '../db/mailboxes.js';
import { invalidateSystemStatCache } from '../utils/cache.js';

/**
 * 通用原始邮件入库与 R2 归档管线（原生 email() 与跨账号 HTTP 中继共用）
 */
export async function ingestRawEmail({
  db,
  env,
  rawBuffer = null,
  fromHeader = '',
  toHeader = '',
  envelopeTo = '',
  subject = '',
  toAddrs = ''
}) {
  let textContent = '';
  let htmlContent = '';
  let parsedSubject = '';
  let parsedFrom = '';
  let parsedTo = '';

  if (rawBuffer) {
    try {
      const rawText = new TextDecoder().decode(rawBuffer);
      const parsed = await parseEmailBody(rawText);
      textContent = parsed.text || '';
      htmlContent = parsed.html || '';
      parsedSubject = parsed.subject || '';
      parsedFrom = parsed.from || '';
      parsedTo = parsed.to || '';
      if (!textContent && !htmlContent) textContent = (rawText || '').slice(0, 100000);
    } catch (_) { }
  }

  const resolvedRecipient = (envelopeTo || toHeader || parsedTo || '').toString();
  const resolvedAddr = extractEmail(resolvedRecipient);
  const normalizedAddr = normalizeEmailAlias(resolvedAddr);
  const mailbox = normalizedAddr || normalizeEmailAlias(extractEmail(toHeader || parsedTo));
  const sender = extractEmail(fromHeader || parsedFrom || '');
  const finalSubject = String(subject || parsedSubject || '(无主题)').trim() || '(无主题)';

  const r2 = env.MAIL_EML;
  let objectKey = '';
  try {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const hh = String(now.getUTCHours()).padStart(2, '0');
    const mm = String(now.getUTCMinutes()).padStart(2, '0');
    const ss = String(now.getUTCSeconds()).padStart(2, '0');
    const keyId = (globalThis.crypto?.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const safeMailbox = (mailbox || 'unknown').toLowerCase().replace(/[^a-z0-9@._-]/g, '_');
    objectKey = `${y}/${m}/${d}/${safeMailbox}/${hh}${mm}${ss}-${keyId}.eml`;
    if (r2 && rawBuffer) {
      await r2.put(objectKey, new Uint8Array(rawBuffer), { httpMetadata: { contentType: 'message/rfc822' } });
    }
  } catch (e) { console.error('R2 put failed:', e); }

  const preview = String(
    (textContent?.trim() ? textContent : (htmlContent || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) || ''
  ).slice(0, 120);
  let verificationCode = '';
  try { verificationCode = extractVerificationCode({ subject: finalSubject, text: textContent, html: htmlContent }); } catch (_) { }

  const resMb = await db.prepare('SELECT id FROM mailboxes WHERE address = ?').bind(mailbox.toLowerCase()).all();
  let mailboxId;
  if (Array.isArray(resMb?.results) && resMb.results.length) {
    mailboxId = resMb.results[0].id;
  } else {
    const [localPartMb, domain] = (mailbox || '').toLowerCase().split('@');
    if (localPartMb && domain) {
      await db.prepare('INSERT INTO mailboxes (address, local_part, domain, password_hash, last_accessed_at) VALUES (?, ?, ?, NULL, CURRENT_TIMESTAMP)')
        .bind((mailbox || '').toLowerCase(), localPartMb, domain).run();
      invalidateSystemStatCache('total_mailboxes');
      const created = await db.prepare('SELECT id FROM mailboxes WHERE address = ?').bind((mailbox || '').toLowerCase()).all();
      mailboxId = created?.results?.[0]?.id;
    }
  }
  if (!mailboxId) throw new Error('无法解析或创建 mailbox 记录');

  const finalToAddrs = String(toAddrs || resolvedRecipient || toHeader || parsedTo || '');

  await db.prepare(`
    INSERT INTO messages (mailbox_id, sender, to_addrs, subject, verification_code, preview, r2_bucket, r2_object_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(mailboxId, sender, finalToAddrs, finalSubject, verificationCode || null, preview || null, 'mail-eml', objectKey || '').run();

  return {
    ok: true,
    mailbox: mailbox.toLowerCase(),
    mailboxId,
    r2Key: objectKey,
    verificationCode: verificationCode || null
  };
}

export async function handleEmailEvent(message, env, ctx) {
  let DB;
  try {
    DB = await getInitializedDatabase(env);
  } catch (error) {
    console.error('邮件处理时数据库连接失败:', error.message);
    return;
  }

  try {
    const headers = message.headers;
    const toHeader = headers.get('to') || headers.get('To') || '';
    const fromHeader = headers.get('from') || headers.get('From') || '';
    const subject = headers.get('subject') || headers.get('Subject') || '';

    let envelopeTo = '';
    try {
      const toValue = message.to;
      if (Array.isArray(toValue) && toValue.length > 0) {
        envelopeTo = typeof toValue[0] === 'string' ? toValue[0] : (toValue[0].address || '');
      } else if (typeof toValue === 'string') {
        envelopeTo = toValue;
      }
    } catch (_) { }

    const resolvedRecipient = (envelopeTo || toHeader || '').toString();
    const resolvedAddr = extractEmail(resolvedRecipient);
    const normalizedAddr = normalizeEmailAlias(resolvedAddr);
    const localPart = (normalizedAddr.split('@')[0] || '').toLowerCase();

    const mailboxForwardTo = await getForwardTarget(DB, normalizedAddr);
    let result;
    if (mailboxForwardTo) {
      result = forwardByMailboxConfig(message, mailboxForwardTo, ctx);
    } else {
      result = forwardByLocalPart(message, localPart, ctx, env);
    }
    if (result.hasTarget && !result.forwarded) {
      message.setReject('Forward failed');
    }

    let rawBuffer = null;
    try {
      const resp = new Response(message.raw);
      rawBuffer = await resp.arrayBuffer();
    } catch (_) { }

    let toAddrs = '';
    try {
      const toValue = message.to;
      if (Array.isArray(toValue)) {
        toAddrs = toValue.map(v => (typeof v === 'string' ? v : (v?.address || ''))).filter(Boolean).join(',');
      } else if (typeof toValue === 'string') {
        toAddrs = toValue;
      } else {
        toAddrs = resolvedRecipient || toHeader || '';
      }
    } catch (_) { toAddrs = resolvedRecipient || toHeader || ''; }

    await ingestRawEmail({
      db: DB,
      env,
      rawBuffer,
      fromHeader,
      toHeader,
      envelopeTo,
      subject,
      toAddrs
    });
  } catch (err) {
    console.error('Email event handling error:', err);
  }
}
