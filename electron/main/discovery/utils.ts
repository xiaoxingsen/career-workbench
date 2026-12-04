import type { FaultScope, LiveJobRecord, LiveSearchStatus } from './types';

const PRIVATE_USE_RE = /[\uE000-\uF8FF]/;
const PRIVATE_USE_GLOBAL_RE = /[\uE000-\uF8FF]+/g;
const TRAILING_SALARY_RE =
  /\s*(?:\d+\s*[-~～]\s*\d+\s*[kKwW万](?:\s*[·•]\s*\d+\s*薪)?|[-~～]+\s*[kKwW万]?(?:\s*[·•]\s*\d*\s*薪)?|[kKwW万]\s*[·•]\s*\d*\s*薪)\s*$/u;

export function hasPrivateUseChars(value: string): boolean {
  return PRIVATE_USE_RE.test(value || '');
}

export function stripPrivateUseChars(value: string): string {
  return (value || '')
    .replace(PRIVATE_USE_GLOBAL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips Private-Use Area font glyphs (used by BOSS直聘 salary obfuscation) and
 * accidental trailing salary fragments glued into job titles by DOM selectors.
 */
export function sanitizeJobTitle(rawTitle: string, rawSalary?: string): string {
  let title = (rawTitle || '').replace(/\s+/g, ' ').trim();
  const salaryTrimmed = (rawSalary || '').replace(/\s+/g, ' ').trim();
  if (salaryTrimmed && title.endsWith(salaryTrimmed) && title.length > salaryTrimmed.length) {
    title = title.slice(0, title.length - salaryTrimmed.length).trim();
  }
  if (hasPrivateUseChars(title)) {
    title = stripPrivateUseChars(title);
  }
  title = title.replace(TRAILING_SALARY_RE, '').replace(/\s+/g, ' ').trim();
  return title;
}

export function sanitizeJobSalary(rawSalary: string): { salary: string; obfuscated: boolean } {
  const clean = (rawSalary || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { salary: '', obfuscated: false };
  if (hasPrivateUseChars(clean)) {
    return { salary: '', obfuscated: true };
  }
  return { salary: clean, obfuscated: false };
}

function isApiImported(job: LiveJobRecord): boolean {
  return job.sourceMeta?.importedFrom === 'electron-live-api';
}

function pickCleanField(
  preferred: string | undefined,
  fallback: string | undefined,
  allowOverrideWithApi: boolean,
): string | undefined {
  const p = (preferred ?? '').trim();
  const f = (fallback ?? '').trim();
  const pClean = p && !hasPrivateUseChars(p) ? p : '';
  const fClean = f && !hasPrivateUseChars(f) ? f : '';
  if (allowOverrideWithApi) {
    return pClean || fClean || undefined;
  }
  return fClean || pClean || undefined;
}

/**
 * Merges two LiveJobRecord snapshots for the same job (e.g., DOM card snapshot + passive JSON API response).
 * Clean API fields take priority over DOM fields; non-PUA text always wins over obfuscated text;
 * longer non-empty JD is preserved.
 */
export function mergeLiveJob(existing: LiveJobRecord, incoming: LiveJobRecord): LiveJobRecord {
  const incomingIsApi = isApiImported(incoming);
  const existingIsApi = isApiImported(existing);
  const preferIncoming = incomingIsApi && !existingIsApi;

  const existingTitle = sanitizeJobTitle(existing.title, existing.salary);
  const incomingTitle = sanitizeJobTitle(incoming.title, incoming.salary);
  const existingCompany = existing.company === '未标注公司' ? '' : existing.company;
  const incomingCompany = incoming.company === '未标注公司' ? '' : incoming.company;

  const existingJd = (existing.jd ?? '').trim();
  const incomingJd = (incoming.jd ?? '').trim();
  const bestJd = incomingJd.length >= existingJd.length ? incomingJd : existingJd;

  const mergedMeta: Record<string, unknown> = {
    ...(existing.sourceMeta ?? {}),
    ...(incoming.sourceMeta ?? {}),
  };
  if (existingIsApi || incomingIsApi) {
    mergedMeta.importedFrom = 'electron-live-api';
  }

  const salaryCandidate = pickCleanField(incoming.salary, existing.salary, preferIncoming || !existing.salary) ?? '';
  const cleanSalary = sanitizeJobSalary(salaryCandidate).salary;
  if (cleanSalary) {
    delete mergedMeta.salaryObfuscated;
  }

  return {
    ...existing,
    ...incoming,
    platform: incoming.platform || existing.platform,
    externalId: incoming.externalId || existing.externalId,
    company:
      pickCleanField(incomingCompany, existingCompany, preferIncoming || !existingCompany) ||
      '未标注公司',
    title:
      pickCleanField(incomingTitle, existingTitle, preferIncoming || !existingTitle) ||
      '未命名岗位',
    salary: cleanSalary,
    city: pickCleanField(incoming.city, existing.city, preferIncoming || !existing.city) ?? '',
    experience:
      pickCleanField(incoming.experience, existing.experience, preferIncoming || !existing.experience) ?? '',
    education:
      pickCleanField(incoming.education, existing.education, preferIncoming || !existing.education) ?? '',
    hrName: pickCleanField(incoming.hrName, existing.hrName, preferIncoming || !existing.hrName) ?? '',
    hrActive: pickCleanField(incoming.hrActive, existing.hrActive, preferIncoming || !existing.hrActive) ?? '',
    headhunter: incoming.headhunter ?? existing.headhunter,
    publishTime: incoming.publishTime || existing.publishTime,
    url: (incomingIsApi ? incoming.url || existing.url : existing.url || incoming.url) ?? '',
    ...(bestJd ? { jd: bestJd } : {}),
    sourceMeta: mergedMeta,
  };
}

export function websiteUserAgent(value: string): string {
  return value
    .replace(/(?:^|\s)(?:CareerWorkbench|JadeAI|Electron|zhiji)\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function detectChallengeText(title: string, url: string, bodyText: string): boolean {
  const cleanUrl = (url || '').trim();
  if (/captcha|verify|security-check|geetest/i.test(cleanUrl)) {
    return true;
  }
  const cleanTitle = (title || '').trim();
  if (/^(访问验证|安全验证|人机验证|安全中心)/.test(cleanTitle)) {
    return true;
  }
  if (/滑动验证|请完成验证|访问过于频繁|账号异常|安全验证|行为异常|人机验证|拖动滑块/.test(bodyText || '')) {
    return true;
  }
  return false;
}

export function classifyFault(status: LiveSearchStatus): FaultScope {
  if (status === 'challenge' || status === 'circuit_broken') {
    return 'queue';
  }
  return 'platform';
}

export function isAllowedDomain(rawUrl: string, domains: readonly string[]): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return domains.some((d) => {
      const clean = d.toLowerCase().replace(/^\./, '');
      return host === clean || host.endsWith(`.${clean}`);
    });
  } catch {
    return false;
  }
}

export function stripHtmlToText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|dd|dt|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function detectPlatformFromUrl(rawUrl: string): string | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'zhipin.com' || host.endsWith('.zhipin.com')) return 'boss';
    if (host === 'liepin.com' || host.endsWith('.liepin.com')) return 'liepin';
    if (host === 'zhaopin.com' || host.endsWith('.zhaopin.com')) return 'zhilian';
    if (host === '51job.com' || host.endsWith('.51job.com')) return '51job';
    if (host === 'yupao.com' || host.endsWith('.yupao.com')) return 'yupao';
    if (host === 'maimai.cn' || host.endsWith('.maimai.cn')) return 'maimai';
    if (host === 'lagou.com' || host.endsWith('.lagou.com')) return 'lagou';
    return null;
  } catch {
    return null;
  }
}
