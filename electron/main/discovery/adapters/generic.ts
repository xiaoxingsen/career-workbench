import type { LiveDiscoveryAdapter } from '../types';

const DEFAULT_BASE_URLS: Record<string, { name: string; baseUrl: string; domains: string[] }> = {
  zhilian: { name: '智联招聘', baseUrl: 'https://www.zhaopin.com', domains: ['zhaopin.com'] },
  '51job': { name: '前程无忧', baseUrl: 'https://www.51job.com', domains: ['51job.com'] },
  yupao: { name: '鱼泡直聘', baseUrl: 'https://www.yupao.com', domains: ['yupao.com'] },
  maimai: { name: '脉脉', baseUrl: 'https://maimai.cn', domains: ['maimai.cn'] },
  lagou: { name: '拉勾网', baseUrl: 'https://www.lagou.com', domains: ['lagou.com'] },
};

function domainFromBaseUrl(baseUrl: string): string[] {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host ? [host] : [];
  } catch {
    return [];
  }
}

export function createGenericAdapter(
  platformId: string,
  options?: { name?: string; baseUrl?: string },
): LiveDiscoveryAdapter {
  const cleanId = platformId.trim().toLowerCase() || 'custom';
  const preset = DEFAULT_BASE_URLS[cleanId];
  const baseUrl = (options?.baseUrl || preset?.baseUrl || 'https://www.zhipin.com').trim();
  const domains = preset?.domains ?? domainFromBaseUrl(baseUrl);
  const name = options?.name || preset?.name || platformId;

  return {
    id: cleanId,
    name,
    domains,
    loginUrl: baseUrl,
    authCookieNames: [],
    supportsKeywordSearch: false,
    buildSearchUrl: () => baseUrl,
    listExtractionScript: () => `(() => ({
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 6000),
      hasLoginPrompt: false,
      jobs: []
    }))()`,
    detailPageExtractionScript: () => `(() => {
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const h1 = clean(document.querySelector('h1')?.innerText || document.title || '');
      const bodyText = (document.body?.innerText || '').trim().slice(0, 5000);
      if (!h1 && !bodyText) return { jobs: [] };
      return {
        url: location.href,
        title: document.title,
        bodySample: bodyText,
        jobs: [{
          platform: ${JSON.stringify(cleanId)},
          company: clean(document.querySelector('[class*="company"], .company-name')?.innerText || '') || '未标注公司',
          title: h1 || '未命名岗位',
          url: location.href,
          jd: bodyText,
          sourceMeta: { importedFrom: 'electron-live-generic' }
        }]
      };
    })()`,
  };
}
