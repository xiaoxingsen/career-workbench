import type { FaultScope, LiveSearchStatus } from './types';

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
