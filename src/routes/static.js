/**
 * 静态资源路由：首页、登录页、受保护页面、通配符
 * @module routes/static
 */

import { Hono } from 'hono';
import { resolveAuthPayload } from '../middleware/auth.js';
import { getInitializedDatabase } from '../db/index.js';
import { ensureMailDomainSeeded } from '../domain-rotation/service.js';
import { getRuntimeMailDomains } from '../domain-rotation/runtimeDomains.js';

const PATH_MAP = {
  '/admin': '/html/admin',
  '/admin/': '/html/admin',
  '/admin.html': '/html/admin',
  '/mailbox': '/html/mailbox',
  '/mailbox/': '/html/mailbox',
  '/mailbox.html': '/html/mailbox',
  '/mailboxes.html': '/html/mailboxes',
};

const SINGLE_MAILBOX_PATHS = new Set([
  '/mailbox', '/mailbox/', '/mailbox.html', '/html/mailbox.html'
]);

const ALL_MAILBOXES_PATHS = new Set([
  '/mailboxes.html', '/html/mailboxes.html'
]);

const PROTECTED = new Set([
  '/admin', '/admin/', '/admin.html', '/html/admin.html',
  ...ALL_MAILBOXES_PATHS,
  ...SINGLE_MAILBOX_PATHS
]);

const KNOWN_PATHS = new Set([
  '/', '/index.html', '/favicon.svg',
  '/login', '/login.html',
  ...Object.keys(PATH_MAP),
  '/app.js', '/app.css', '/app-router.js',
  '/admin.js', '/admin.css', '/login.js', '/login.css',
  '/mailbox.js', '/mailbox.css', '/mailboxes.js',
  '/mock.js', '/route-guard.js', '/app-mobile.js', '/app-mobile.css',
  '/auth-guard.js', '/storage.js', '/theme-toggle.js',
  '/toast-utils.js', '/mailbox-settings.js',
  '/html/mailbox.html', '/html/mailboxes.html', '/html/admin.html', '/html/app.html',
  '/templates/app.html', '/templates/footer.html',
  '/templates/loading.html', '/templates/loading-inline.html', '/templates/toast.html',
]);

function serveAsset(c, targetPath) {
  if (!c.env.ASSETS?.fetch) return c.notFound();
  if (targetPath) return c.env.ASSETS.fetch(new Request(new URL(targetPath, c.req.url), c.req.raw));
  return c.env.ASSETS.fetch(c.req.raw);
}

async function redirectIfLoggedIn(c, redirectTo) {
  const JWT_TOKEN = c.env.JWT_TOKEN || c.env.JWT_SECRET || '';
  const payload = await resolveAuthPayload(c.req.raw, JWT_TOKEN);
  if (payload) return c.redirect(redirectTo, 302);
  return serveAsset(c);
}

async function serveHomePage(c) {
  let domains = [];
  try {
    const DB = await getInitializedDatabase(c.env);
    await ensureMailDomainSeeded(DB, c.env);
    domains = await getRuntimeMailDomains(DB, c.env);
  } catch (error) {
    console.error('home mail_domains init failed:', error?.message || error);
    domains = [];
  }

  const JWT_TOKEN = c.env.JWT_TOKEN || c.env.JWT_SECRET || '';
  const payload = await resolveAuthPayload(c.req.raw, JWT_TOKEN);
  if (payload?.role === 'mailbox') return c.redirect('/html/mailbox.html', 302);
  if (!c.env.ASSETS?.fetch) return c.redirect('/login.html', 302);

  const resp = await c.env.ASSETS.fetch(c.req.raw);
  try {
    const text = await resp.text();
    return new Response(
      text.replace('<meta name="mail-domains" content="">', `<meta name="mail-domains" content="${domains.join(',')}">`),
      { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0' } }
    );
  } catch (_) { return resp; }
}

const router = new Hono();

router.get('/', serveHomePage);
router.get('/index.html', serveHomePage);
router.get('/login', async (c) => redirectIfLoggedIn(c, '/'));
router.get('/login.html', async (c) => redirectIfLoggedIn(c, '/'));

router.get('*', async (c) => {
  const pathname = new URL(c.req.url).pathname;
  const JWT_TOKEN = c.env.JWT_TOKEN || c.env.JWT_SECRET || '';

  if (!KNOWN_PATHS.has(pathname)
      && !pathname.startsWith('/assets/')
      && !pathname.startsWith('/pic/')
      && !pathname.startsWith('/templates/')
      && !pathname.startsWith('/public/')
      && !pathname.startsWith('/js/')
      && !pathname.startsWith('/css/')
      && !pathname.startsWith('/html/')
      && !pathname.startsWith('/icons/')) {
    const payload = await resolveAuthPayload(c.req.raw, JWT_TOKEN);
    if (!payload) return c.redirect('/templates/loading.html', 302);
  }

  if (PROTECTED.has(pathname)) {
    const payload = await resolveAuthPayload(c.req.raw, JWT_TOKEN);
    const isSingleMailbox = SINGLE_MAILBOX_PATHS.has(pathname);
    const isAllMailboxes = ALL_MAILBOXES_PATHS.has(pathname);

    if (!payload) {
      const redirect = isSingleMailbox
        ? '/html/mailbox.html'
        : (isAllMailboxes ? '/html/mailboxes.html' : '/admin.html');
      return c.redirect(`/templates/loading.html?redirect=${encodeURIComponent(redirect)}`, 302);
    }

    if (isSingleMailbox) {
      if (payload.role !== 'mailbox') {
        if (payload.role === 'admin' || payload.role === 'guest') return c.redirect('/', 302);
        return c.redirect('/login.html', 302);
      }
    } else if (isAllMailboxes) {
      const isStrictAdmin = (payload.role === 'admin' && (payload.username === '__root__' || payload.username));
      if (!isStrictAdmin) return c.redirect('/', 302);
    } else {
      const allowed = (payload.role === 'admin' || payload.role === 'guest' || payload.role === 'mailbox');
      if (!allowed) return c.redirect('/', 302);
    }
  }

  return serveAsset(c, PATH_MAP[pathname] || null);
});

export default router;
