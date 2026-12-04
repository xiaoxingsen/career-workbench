import type { LiveDiscoveryAdapter, LiveJobRecord } from '../types';
import { stripHtmlToText } from '../utils';

export const LIEPIN_CITY_CODES: Record<string, string> = {
  全国: '410',
  北京: '010',
  上海: '020',
  广州: '050020',
  深圳: '050090',
  杭州: '070020',
  成都: '280020',
  南京: '060020',
  武汉: '170020',
  西安: '270020',
  苏州: '060080',
  天津: '030',
  重庆: '040',
  长沙: '180020',
  合肥: '080020',
  厦门: '090040',
  青岛: '250070',
  郑州: '150020',
  宁波: '070030',
  东莞: '050040',
  佛山: '050050',
  无锡: '060100',
};

export function resolveLiepinCityCode(city?: string): string {
  const clean = (city ?? '').trim().replace(/市$/, '');
  if (!clean) return LIEPIN_CITY_CODES['全国'];
  return LIEPIN_CITY_CODES[clean] ?? LIEPIN_CITY_CODES['全国'];
}

export function buildLiepinSearchUrl(query: { keyword: string; city?: string }): string {
  const code = resolveLiepinCityCode(query.city);
  const params = new URLSearchParams();
  if (query.keyword.trim()) params.set('key', query.keyword.trim());
  params.set('dq', code);
  params.set('city', code);
  return `https://www.liepin.com/zhaopin/?${params.toString()}`;
}

export function liepinJobDetailUrl(raw: string): string {
  const s = String(raw ?? '').trim();
  if (/^\d{4,}$/.test(s)) return `https://www.liepin.com/job/${s}.shtml`;
  const m = /\/(?:job|a)\/(\d+)\.shtml/i.exec(s);
  if (m) return `https://www.liepin.com/job/${m[1]}.shtml`;
  return s.startsWith('http') ? s : '';
}

export function parseLiepinApiResponse(
  url: string,
  body: unknown,
): { jobs: LiveJobRecord[]; status?: 'login_required' | 'challenge' | 'session_expired' } | null {
  if (!url.includes('com.liepin.searchfront4c.pc-search-job')) return null;
  if (!body || typeof body !== 'object') return null;
  const root = body as Record<string, unknown>;
  if (root.flag !== 1) return { jobs: [] };

  const level1 = (root.data && typeof root.data === 'object' ? root.data : {}) as Record<string, unknown>;
  const level2 = (level1.data && typeof level1.data === 'object' ? level1.data : {}) as Record<string, unknown>;
  const cards = Array.isArray(level2.jobCardList) ? level2.jobCardList : [];
  const jobs: LiveJobRecord[] = [];

  for (const item of cards) {
    if (!item || typeof item !== 'object') continue;
    const card = item as Record<string, unknown>;
    const job = (card.job && typeof card.job === 'object' ? card.job : {}) as Record<string, unknown>;
    const comp = (card.comp && typeof card.comp === 'object' ? card.comp : {}) as Record<string, unknown>;
    const rec = (card.recruiter && typeof card.recruiter === 'object' ? card.recruiter : {}) as Record<string, unknown>;
    const title = typeof job.title === 'string' ? job.title.trim() : '';
    const company = typeof comp.compName === 'string' ? comp.compName.trim() : '';
    if (!title && !company) continue;
    const rawLink = typeof job.link === 'string' ? job.link.trim() : '';
    const detailUrl = liepinJobDetailUrl(rawLink || String(job.jobId ?? ''));
    const idMatch = /\/job\/(\d+)\.shtml/i.exec(detailUrl);

    jobs.push({
      platform: 'liepin',
      externalId: idMatch?.[1] || (job.jobId ? String(job.jobId) : undefined),
      company: company || '未标注公司',
      title: title || '未命名岗位',
      salary: typeof job.salary === 'string' ? job.salary.trim() : '',
      city: typeof job.dq === 'string' ? job.dq.trim() : '',
      experience: typeof job.requireWorkYears === 'string' ? job.requireWorkYears.trim() : '',
      education: typeof job.requireEduLevel === 'string' ? job.requireEduLevel.trim() : '',
      hrName: typeof rec.recruiterName === 'string' ? rec.recruiterName.trim() : '',
      hrActive: typeof rec.recruiterActiveTime === 'string' ? rec.recruiterActiveTime.trim() : '',
      headhunter: String(job.jobKind ?? '') === '1',
      url: detailUrl,
      sourceMeta: { importedFrom: 'electron-live-api' },
    });
  }
  return { jobs };
}

function extractBlockByPattern(html: string, pattern: RegExp): string {
  const m = pattern.exec(html);
  if (!m) return '';
  return stripHtmlToText(m[1] ?? m[0]);
}

/**
 * Pure SSR HTML detail parser for Liepin (adapted from Boss-Claw's verified selectors,
 * zero DOM dependency so it runs cleanly in unit tests and main process).
 */
export function parseLiepinJobDetailHtml(html: string): Partial<LiveJobRecord> | null {
  const src = String(html ?? '');
  if (src.length < 300) return null;

  const jd =
    extractBlockByPattern(src, /<dd[^>]*data-selector=["']job-intro-content["'][^>]*>([\s\S]*?)<\/dd>/i) ||
    extractBlockByPattern(src, /<section[^>]*class=["'][^"']*job-intro-container[^"']*["'][^>]*>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/i) ||
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*job-intro-container[^"']*["'][^>]*>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/i);

  const title =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*name-box[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*job-title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
    extractBlockByPattern(src, /<span[^>]*class=["'][^"']*job-title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
    extractBlockByPattern(src, /<h1[^>]*>([\s\S]*?)<\/h1>/i);

  const salary =
    extractBlockByPattern(src, /<span[^>]*class=["'][^"']*salary[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);

  const company =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*recruiter-container[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i) ||
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*company-info[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);

  const hrName =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*recruiter-container[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);

  if (!jd && !title) return null;
  return {
    ...(jd ? { jd } : {}),
    ...(title ? { title } : {}),
    ...(salary ? { salary } : {}),
    ...(company ? { company } : {}),
    ...(hrName ? { hrName } : {}),
  };
}

function liepinListScript(): string {
  return `(() => {
    const selectors = [
      'div[class*="jobCardPcContainer"]',
      'div[class*="job-card-pc-container"]',
      'a[data-nick="job-detail-job-info"]',
      'li[data-tlg-ext]',
      'a[href*="/job/"]',
      'a[href*="/a/"]'
    ];
    let nodes = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) {
        nodes = found;
        break;
      }
    }
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const seen = new Set();
    const jobs = [];
    for (const raw of nodes) {
      const card = raw.closest('div[class*="jobCardPcContainer"], div[class*="job-card-pc-container"], li[data-tlg-ext], .job-card-pc-container') || raw;
      const anchor = card.matches('a[href*="/job/"], a[href*="/a/"]')
        ? card
        : card.querySelector('a[data-nick="job-detail-job-info"], a[href*="/job/"], a[href*="/a/"]');
      const href = anchor ? (anchor.href || anchor.getAttribute('href') || '') : '';
      const idMatch = /\\/(?:job|a)\\/(\\d+)\\.shtml/i.exec(href);
      const externalId = idMatch ? idMatch[1] : '';
      const absUrl = externalId ? ('https://www.liepin.com/job/' + externalId + '.shtml') : (href.startsWith('http') ? href : '');
      const key = externalId || absUrl;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);

      const title = clean((card.querySelector('[class*="job-title"], [data-nick="job-detail-job-info"] [class*="title"], a[data-nick="job-detail-job-info"]')?.innerText) || '');
      const salary = clean((card.querySelector('[class*="job-salary"], [class*="salary"]')?.innerText) || '');
      const company = clean((card.querySelector('[class*="company-name"], [data-nick="job-detail-company-info"]')?.innerText) || '');
      const city = clean((card.querySelector('[class*="job-dq"], [class*="dq-box"]')?.innerText) || '');
      const labels = Array.from(card.querySelectorAll('[class*="job-labels-box"] span, [class*="labels-tag"]')).map((el) => clean(el.innerText)).filter(Boolean);
      const hrName = clean((card.querySelector('[class*="recruiter-name"]')?.innerText) || '');
      const hrActive = clean((card.querySelector('[class*="active-time"], [class*="recruiter-active"]')?.innerText) || '');
      const headhunter = /猎头/.test(card.innerText || '');
      if (!title && !company) continue;
      jobs.push({
        platform: 'liepin',
        externalId: externalId || undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        experience: labels[0] || '',
        education: labels[1] || '',
        hrName,
        hrActive,
        headhunter,
        url: absUrl,
        sourceMeta: { importedFrom: 'electron-live-dom' }
      });
    }
    return {
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 6000),
      hasLoginPrompt: Boolean(document.querySelector('.login-dialog, [class*="login-box"], [class*="passport-login"]')),
      jobs
    };
  })()`;
}

function liepinDetailScript(): string {
  return `(() => {
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const title = clean(document.querySelector('.job-apply-content .name-box .job-title, .job-apply-content .job-title, h1')?.innerText || '');
    const salary = clean(document.querySelector('.job-apply-content .name-box .salary, .job-apply-content .salary')?.innerText || '');
    const company = clean(document.querySelector('.recruiter-container .title-box a, .company-info a')?.innerText || '');
    const hrName = clean(document.querySelector('.recruiter-container .name-box .name')?.innerText || '');
    const jd = (document.querySelector('[data-selector="job-intro-content"], section.job-intro-container dd, .job-intro-container dd')?.innerText || '').trim();
    const propsEl = document.querySelector('.job-apply-content .job-properties, .job-properties');
    const city = propsEl ? clean((propsEl.querySelector('span')?.innerText) || '') : '';
    const canonical = /\\/(?:job|a)\\/(\\d+)\\.shtml/i.exec(location.href);
    const url = canonical ? ('https://www.liepin.com/job/' + canonical[1] + '.shtml') : location.href;
    if (!title && !jd) return { jobs: [] };
    return {
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 4000),
      jobs: [{
        platform: 'liepin',
        externalId: canonical ? canonical[1] : undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        hrName,
        url,
        jd,
        sourceMeta: { importedFrom: 'electron-live-detail' }
      }]
    };
  })()`;
}

function liepinEnrichScript(url: string): string {
  const target = liepinJobDetailUrl(url);
  if (!target) return 'null';
  return `(async () => {
    try {
      const res = await fetch(${JSON.stringify(target)}, { credentials: 'include' });
      if (!res.ok) return { errorCode: res.status };
      const html = await res.text();
      return { html };
    } catch {
      return null;
    }
  })()`;
}

export const liepinAdapter: LiveDiscoveryAdapter = {
  id: 'liepin',
  name: '猎聘',
  domains: ['liepin.com'],
  loginUrl: 'https://www.liepin.com/zhaopin/',
  authCookieNames: ['UniqueKey', 'lt_auth', 'c_flag'],
  supportsKeywordSearch: true,
  apiUrlPatterns: ['com.liepin.searchfront4c.pc-search-job'],
  buildSearchUrl: buildLiepinSearchUrl,
  listExtractionScript: liepinListScript,
  detailPageExtractionScript: liepinDetailScript,
  isDetailPageUrl: (url: string) => /\/(?:job|a)\/\d+\.shtml/i.test(url || ''),
  enrichDetailScript: liepinEnrichScript,
  parseDetailHtml: parseLiepinJobDetailHtml,
  parseApiResponse: parseLiepinApiResponse,
};
