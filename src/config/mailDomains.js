export function getRootMailZone(env) {
  return String(env?.ROOT_MAIL_ZONE || '').trim().toLowerCase();
}

function hashString(input) {
  let hash = 2166136261;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function buildRotatingLabel(domain, windowKey) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let n = hashString(`${windowKey}:${domain}`);
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += chars[n % chars.length];
    n = Math.floor(n / chars.length);
  }
  return out;
}

function isRotatableBaseSubdomain(domain, env) {
  const rootZone = getRootMailZone(env);
  if (!rootZone || !domain) return false;
  const suffix = `.${rootZone}`;
  if (!domain.endsWith(suffix) || domain === rootZone) return false;
  const label = domain.slice(0, -suffix.length);
  return !!label && !label.includes('.');
}

function expandDomainWithRotatingMirror(domain, env) {
  const normalized = String(domain || '').trim().toLowerCase();
  if (!normalized) return [];
  // 仅当轮换开启且属于 ROOT_MAIL_ZONE 的单级子域名时才生成镜像域名，避免根域名或外部域名被播种死镜像
  if (!getAutoRotationEnabled(env) || !isRotatableBaseSubdomain(normalized, env)) {
    return [normalized];
  }
  const label = buildRotatingLabel(normalized, getRotationWindowKey(env));
  return [normalized, `${label}.${normalized}`];
}

export function parseRawEnvMailDomains(env) {
  const rawDomains = String(env?.MAIL_DOMAIN || 'temp.example.com')
    .split(/[,\s]+/)
    .map((d) => d.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, ''))
    .filter(Boolean);

  return [...new Set(rawDomains)];
}

export function parseEnvMailDomains(env) {
  const rawDomains = parseRawEnvMailDomains(env);
  return [...new Set(rawDomains.flatMap((domain) => expandDomainWithRotatingMirror(domain, env)))];
}

export function isRootZoneConfigured(env) {
  return !!getRootMailZone(env);
}

export function getAutoDomainPrefix(env) {
  return String(env?.AUTO_DOMAIN_PREFIX || 'auto').trim().toLowerCase() || 'auto';
}

export function getAutoRotationEnabled(env) {
  return String(env?.AUTO_ROTATION_ENABLED || '').trim().toLowerCase() === 'true';
}

export function getRotationWindowKey(env) {
  const minutes = Math.max(1, Number(env?.AUTO_DOMAIN_ROTATION_MINUTES || 60));
  return Math.floor(Date.now() / (minutes * 60 * 1000));
}

export function buildRotatingMirrorDomain(baseDomain, env) {
  const normalized = String(baseDomain || '').trim().toLowerCase();
  if (!normalized) return '';
  const label = buildRotatingLabel(normalized, getRotationWindowKey(env));
  return `${label}.${normalized}`;
}
