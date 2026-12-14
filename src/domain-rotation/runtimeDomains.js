import { parseEnvMailDomains, parseRawEnvMailDomains } from '../config/mailDomains.js';
import { listActiveMailDomains } from '../db/mailDomains.js';
import { filterAllowedMailboxDomains } from './validator.js';

function isApexDomain(domain) {
  return String(domain || '').split('.').filter(Boolean).length === 2;
}

function sortDomainsForPicker(domains, env) {
  const envOrder = new Map(parseRawEnvMailDomains(env).map((d, idx) => [d, idx]));
  return [...domains].sort((a, b) => {
    const aApex = isApexDomain(a) ? 1 : 0;
    const bApex = isApexDomain(b) ? 1 : 0;
    if (aApex !== bApex) return bApex - aApex;
    if (aApex && bApex) {
      const aIdx = envOrder.has(a) ? envOrder.get(a) : Number.MAX_SAFE_INTEGER;
      const bIdx = envOrder.has(b) ? envOrder.get(b) : Number.MAX_SAFE_INTEGER;
      if (aIdx !== bIdx) return aIdx - bIdx;
    }
    const aPreferred = /^m[a-z0-9]{7}\.(959298\.xyz|iseeu\.asia)$/i.test(a) ? 1 : 0;
    const bPreferred = /^m[a-z0-9]{7}\.(959298\.xyz|iseeu\.asia)$/i.test(b) ? 1 : 0;
    if (aPreferred !== bPreferred) return bPreferred - aPreferred;
    return String(a).localeCompare(String(b));
  });
}

export async function getRuntimeMailDomains(db, env) {
  const dbDomains = filterAllowedMailboxDomains(await listActiveMailDomains(db), env);
  const envDomains = filterAllowedMailboxDomains(parseEnvMailDomains(env), env);
  return sortDomainsForPicker([...new Set([...envDomains, ...dbDomains])], env);
}
