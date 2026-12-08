import type { LiveDiscoveryAdapter, LiveJobRecord, PlatformSearchFilters } from '../types';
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

const LIEPIN_EXPERIENCE_CODES: Record<string, string> = {
  student: '2',
  fresh: '1',
  lt1: '0$1',
  y1_3: '1$3',
  y3_5: '3$5',
  y5_10: '5$10',
  gt10: '10$999',
};

const LIEPIN_DEGREE_CODES: Record<string, string> = {
  associate: '040',
  bachelor: '030',
  master: '020',
  phd: '010',
};

const LIEPIN_SALARY_CODES: Record<string, string> = {
  lt10k: '0$15',
  k10_20: '15$30',
  k20_35: '25$50',
  k20_50: '30$70',
  gt50k: '70$999',
};

const LIEPIN_SCALE_CODES: Record<string, string> = {
  s0_99: '010,020',
  s100_499: '030',
  s500_999: '040',
  s1000_9999: '050,060,070',
  gt10000: '080',
};

const LIEPIN_STAGE_CODES: Record<string, string> = {
  angel: '01',
  a: '02',
  b: '03',
  c: '04',
  d_plus: '05',
  listed: '06',
  no_need: '99',
};

const LIEPIN_PUBTIME_CODES: Record<string, string> = {
  d1: '1',
  d3: '3',
  d7: '7',
  d30: '30',
};

export function buildLiepinSearchUrl(query: {
  keyword: string;
  city?: string;
  filters?: PlatformSearchFilters;
  page?: number;
}): string {
  const code = resolveLiepinCityCode(query.city);
  const params = new URLSearchParams();
  if (query.keyword.trim()) params.set('key', query.keyword.trim());
  params.set('dq', code);
  params.set('city', code);

  const f = query.filters;
  if (f) {
    if (f.experience && f.experience !== 'any' && LIEPIN_EXPERIENCE_CODES[f.experience]) {
      params.set('workYearCode', LIEPIN_EXPERIENCE_CODES[f.experience]);
    }
    if (f.degree && f.degree !== 'any' && LIEPIN_DEGREE_CODES[f.degree]) {
      params.set('eduLevel', LIEPIN_DEGREE_CODES[f.degree]);
    }
    if (f.salaryBand && f.salaryBand !== 'any' && LIEPIN_SALARY_CODES[f.salaryBand]) {
      params.set('salary', LIEPIN_SALARY_CODES[f.salaryBand]);
    }
    if (f.companyScale && f.companyScale !== 'any' && LIEPIN_SCALE_CODES[f.companyScale]) {
      params.set('compScale', LIEPIN_SCALE_CODES[f.companyScale]);
    }
    if (f.financingStage && f.financingStage !== 'any' && LIEPIN_STAGE_CODES[f.financingStage]) {
      params.set('compStage', LIEPIN_STAGE_CODES[f.financingStage]);
    }
    if (f.publishTime && f.publishTime !== 'any' && LIEPIN_PUBTIME_CODES[f.publishTime]) {
      params.set('pubTime', LIEPIN_PUBTIME_CODES[f.publishTime]);
    }
    if (f.directRecruitOnly) {
      params.set('jobKind', '2');
    }
    if (f.extraQueryParams?.trim()) {
      const extra = new URLSearchParams(f.extraQueryParams.trim().replace(/^\?/, ''));
      extra.forEach((v, k) => {
        if (k && v) params.set(k, v);
      });
    }
  }
  if (typeof query.page === 'number' && query.page > 1) {
    params.set('currentPage', String(Math.floor(query.page) - 1));
  }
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

  let jd =
    extractBlockByPattern(src, /<(?:dd|div|section)[^>]*data-selector=["']job-intro-content["'][^>]*>([\s\S]*?)<\/(?:dd|div|section)>/i) ||
    extractBlockByPattern(src, /<section[^>]*class=["'][^"']*job-intro-container[^"']*["'][^>]*>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/i) ||
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*job-intro-container[^"']*["'][^>]*>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/i) ||
    extractBlockByPattern(src, /<(?:dd|div|section)[^>]*class=["'][^"']*job-intro-content[^"']*["'][^>]*>([\s\S]*?)<\/(?:dd|div|section)>/i) ||
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*paragraph[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);

  if (!jd) {
    const jsonDescMatch = /"(?:jobDesc|postDescription|jobIntroContent)"\s*:\s*"((?:\\.|[^"\\])+)"/.exec(src);
    if (jsonDescMatch) {
      try {
        jd = stripHtmlToText(JSON.parse(`"${jsonDescMatch[1]}"`) as string);
      } catch {
        jd = stripHtmlToText(jsonDescMatch[1]);
      }
    }
  }

  let title =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*name-box[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*job-title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
    extractBlockByPattern(src, /<span[^>]*class=["'][^"']*job-title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
    extractBlockByPattern(src, /<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (!title) {
    const jsonTitle = /"jobTitle"\s*:\s*"((?:\\.|[^"\\])+)"/.exec(src);
    if (jsonTitle) {
      try {
        title = String(JSON.parse(`"${jsonTitle[1]}"`)).trim();
      } catch {}
    }
  }

  const salary =
    extractBlockByPattern(src, /<span[^>]*class=["'][^"']*salary[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);

  const company =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*recruiter-container[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i) ||
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*company-info[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);

  const hrName =
    extractBlockByPattern(src, /<div[^>]*class=["'][^"']*recruiter-container[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);

  let city = '';
  let experience = '';
  let education = '';
  const propBox = /<div[^>]*class=["'][^"']*job-properties[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(src);
  if (propBox) {
    const spans = Array.from(propBox[1].matchAll(/<span[^>]*>([\s\S]*?)<\/span>/gi))
      .map((m) => stripHtmlToText(m[1] ?? ''))
      .filter(Boolean);
    for (const token of spans) {
      if (/经验不限|应届|在校|一年以内|\d+\s*[-~～]?\s*\d*\s*年/.test(token)) {
        if (!experience) experience = token;
      } else if (/学历不限|初中|中专|高中|大专|本科|硕士|博士|MBA|EMBA/i.test(token)) {
        if (!education) education = token;
      } else if (!city) {
        city = token;
      }
    }
  }

  if (!jd && !title) return null;
  return {
    ...(jd ? { jd } : {}),
    ...(title ? { title } : {}),
    ...(salary ? { salary } : {}),
    ...(city ? { city } : {}),
    ...(experience ? { experience } : {}),
    ...(education ? { education } : {}),
    ...(company ? { company } : {}),
    ...(hrName ? { hrName } : {}),
  };
}

function liepinListScript(): string {
  return `(() => {
    const selectors = [
      'div[class*="jobCardPcContainer"]',
      'div[class*="job-card-pc-container"]',
      '.job-card',
      '.job-card-item',
      'a[data-nick="job-detail-job-info"]',
      'li[data-tlg-ext]',
      'a[href*="/job/"]',
      'a[href*="/a/"]',
      'a[href*="/lptjob/"]'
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
    const expRe = /经验不限|应届|在校|一年以内|\\d+\\s*[-~～]?\\s*\\d*\\s*年(?:以内|以上)?/;
    const eduRe = /学历不限|初中|中专|高中|大专|本科|硕士|博士|MBA|EMBA/i;

    const toAbsUrl = (rawHref) => {
      const s = clean(rawHref);
      if (!s || /^javascript:/i.test(s)) return '';
      if (s.startsWith('http://') || s.startsWith('https://')) return s;
      if (s.startsWith('//')) return 'https:' + s;
      if (s.startsWith('/')) return 'https://www.liepin.com' + s;
      return '';
    };
    const extractId = (raw) => {
      const m = /\\/(?:job|a|lptjob)\\/([A-Za-z0-9_-]+)/i.exec(String(raw || ''));
      return m ? m[1] : '';
    };

    // Cycle-safe bounded React Fiber & hook harvester (walks up to 16 parent fibers & 20 hooks)
    const reactById = new Map();
    const reactByTitleCompany = new Map();
    const reactOrdered = [];
    const reactSeenIds = new Set();
    const visitedObjects = new WeakSet();

    const recordReactItem = (item) => {
      if (!item || typeof item !== 'object') return;
      const rJob = (item.job && typeof item.job === 'object') ? item.job : item;
      const rComp = (item.comp && typeof item.comp === 'object') ? item.comp : (item.company && typeof item.company === 'object' ? item.company : {});
      const rRec = (item.recruiter && typeof item.recruiter === 'object') ? item.recruiter : {};
      const title = clean(rJob.title || rJob.jobName || '');
      const company = clean(rComp.compName || rComp.brandName || rComp.name || '');
      const rawLink = typeof rJob.link === 'string' ? rJob.link.trim() : (typeof item.link === 'string' ? item.link.trim() : '');
      const rawJobId = rJob.jobId != null ? String(rJob.jobId).trim() : (extractId(rawLink) || '');
      if (!rawJobId && (!title || !company)) return;
      const entry = { job: rJob, comp: rComp, recruiter: rRec, title, company, rawLink, rawJobId };
      if (rawJobId) {
        reactById.set(rawJobId, entry);
        if (!reactSeenIds.has(rawJobId)) {
          reactSeenIds.add(rawJobId);
          reactOrdered.push(entry);
        }
      }
      if (title && company) {
        reactByTitleCompany.set(company + '::' + title, entry);
        if (!rawJobId) reactOrdered.push(entry);
      }
    };

    const scanObject = (val, depth) => {
      if (!val || typeof val !== 'object' || depth > 3) return;
      if (visitedObjects.has(val)) return;
      try { visitedObjects.add(val); } catch { return; }

      if (Array.isArray(val)) {
        const limit = Math.min(val.length, 120);
        for (let i = 0; i < limit; i++) {
          const el = val[i];
          if (el && typeof el === 'object' && (el.job || (el.jobId && el.title))) {
            recordReactItem(el);
          } else {
            scanObject(el, depth + 1);
          }
        }
        return;
      }

      if (val.job && typeof val.job === 'object') {
        recordReactItem(val);
      } else if ((val.jobId || val.link) && (val.title || val.comp)) {
        recordReactItem(val);
      }

      const keys = ['data', 'jobCardList', 'list', 'jobList', 'records', 'items', 'item', 'cardData', 'value', 'current'];
      for (const k of keys) {
        if (val[k] && typeof val[k] === 'object') {
          scanObject(val[k], depth + 1);
        }
      }
    };

    const harvestReactFromElement = (el) => {
      if (!el) return;
      try {
        const propKeys = Object.keys(el).filter((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$'));
        for (const key of propKeys) {
          let fiber = el[key];
          if (!fiber || typeof fiber !== 'object') continue;
          if (key.startsWith('__reactProps$')) {
            scanObject(fiber, 0);
            continue;
          }
          for (let up = 0; fiber && up < 16; up++) {
            scanObject(fiber.memoizedProps, 0);
            let hook = fiber.memoizedState;
            for (let h = 0; hook && h < 20; h++) {
              scanObject(hook.memoizedState, 0);
              hook = hook.next;
            }
            fiber = fiber.return;
          }
        }
      } catch {}
    };

    const containerSelectors = ['[class*="job-list-box"]', '[class*="left-list-box"]', '#lp-search-job-box', 'main', '#root', '#app'];
    for (const cSel of containerSelectors) {
      const cEl = document.querySelector(cSel);
      if (cEl) harvestReactFromElement(cEl);
    }

    const seen = new Set();
    const jobs = [];
    for (const raw of nodes) {
      const card = raw.closest('div[class*="jobCardPcContainer"], div[class*="job-card-pc-container"], .job-card, .job-card-item, li[data-tlg-ext], .job-card-pc-container') || raw;
      harvestReactFromElement(card);
      if (card !== raw) harvestReactFromElement(raw);

      const anchor = card.matches('a[href*="/job/"], a[href*="/a/"], a[href*="/lptjob/"]')
        ? card
        : card.querySelector('a[data-nick="job-detail-job-info"], .job-title-box a, .job-detail-box a, a[href*="/job/"], a[href*="/a/"], a[href*="/lptjob/"], a[href*="liepin.com"]');
      const domHref = toAbsUrl(anchor ? (anchor.href || anchor.getAttribute('href') || '') : '');
      const domId = extractId(domHref) || clean(card.getAttribute('data-job-id') || card.getAttribute('data-id') || '');

      const domTitle = clean((card.querySelector('[class*="job-title"], [data-nick="job-detail-job-info"] [class*="title"], a[data-nick="job-detail-job-info"]')?.innerText) || '');
      const domSalary = clean((card.querySelector('[class*="job-salary"], [class*="salary"]')?.innerText) || '');
      const domCompany = clean((card.querySelector('[class*="company-name"], [data-nick="job-detail-company-info"]')?.innerText) || '');
      const domCity = clean((card.querySelector('[class*="job-dq"], [class*="dq-box"]')?.innerText) || '');
      const labels = Array.from(card.querySelectorAll('[class*="job-labels-box"] span, [class*="labels-tag"]')).map((el) => clean(el.innerText)).filter(Boolean);
      const domExperience = labels.find((t) => expRe.test(t)) || '';
      const domEducation = labels.find((t) => eduRe.test(t)) || '';
      const domHrName = clean((card.querySelector('[class*="recruiter-name"]')?.innerText) || '');
      const domHrActive = clean((card.querySelector('[class*="active-time"], [class*="recruiter-active"]')?.innerText) || '');

      const rEntry =
        (domId && reactById.get(domId)) ||
        (domTitle && domCompany && reactByTitleCompany.get(domCompany + '::' + domTitle)) ||
        null;
      const rJob = (rEntry && rEntry.job) || {};
      const rComp = (rEntry && rEntry.comp) || {};
      const rRec = (rEntry && rEntry.recruiter) || {};

      const title = clean(rJob.title || rJob.jobName || domTitle);
      const salary = clean(rJob.salary || domSalary);
      const company = clean(rComp.compName || rComp.brandName || domCompany);
      const city = clean(rJob.dq || domCity);
      const experience = clean(rJob.requireWorkYears || domExperience);
      const education = clean(rJob.requireEduLevel || domEducation);
      const hrName = clean(rRec.recruiterName || domHrName);
      const hrActive = clean(rRec.recruiterActiveTime || domHrActive);
      const headhunter = rJob.jobKind != null ? String(rJob.jobKind) === '1' : (/猎头/.test(card.innerText || '') || /\\/a\\//i.test(domHref));

      const rawLink = toAbsUrl(rJob.link || domHref || '');
      const externalId = (rJob.jobId != null && String(rJob.jobId).trim()) || extractId(rawLink) || domId || '';
      const absUrl = rawLink || (/^\\d{4,}$/.test(externalId) ? ('https://www.liepin.com/' + (headhunter ? 'a' : 'job') + '/' + externalId + '.shtml') : '');
      const key = externalId || absUrl || (company + '::' + title);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);

      if (!title && !company) continue;
      jobs.push({
        platform: 'liepin',
        externalId: externalId || undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        experience,
        education,
        hrName,
        hrActive,
        headhunter,
        url: absUrl,
        sourceMeta: { importedFrom: rEntry ? 'electron-live-react' : 'electron-live-dom' }
      });
    }

    // Append any remaining current-page React jobCardList items not rendered in DOM
    for (const rEntry of reactOrdered) {
      if (jobs.length >= 120) break;
      const rJob = rEntry.job || {};
      const rComp = rEntry.comp || {};
      const rRec = rEntry.recruiter || {};
      const title = clean(rJob.title || rJob.jobName || rEntry.title || '');
      const company = clean(rComp.compName || rComp.brandName || rEntry.company || '');
      if (!title && !company) continue;
      const headhunter = String(rJob.jobKind ?? '') === '1';
      const rawLink = toAbsUrl(rJob.link || rEntry.rawLink || '');
      const externalId = (rJob.jobId != null && String(rJob.jobId).trim()) || extractId(rawLink) || rEntry.rawJobId || '';
      const absUrl = rawLink || (/^\\d{4,}$/.test(externalId) ? ('https://www.liepin.com/' + (headhunter ? 'a' : 'job') + '/' + externalId + '.shtml') : '');
      const key = externalId || absUrl || (company + '::' + title);
      if (seen.has(key)) continue;
      seen.add(key);

      jobs.push({
        platform: 'liepin',
        externalId: externalId || undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary: clean(rJob.salary || ''),
        city: clean(rJob.dq || ''),
        experience: clean(rJob.requireWorkYears || ''),
        education: clean(rJob.requireEduLevel || ''),
        hrName: clean(rRec.recruiterName || ''),
        hrActive: clean(rRec.recruiterActiveTime || ''),
        headhunter,
        url: absUrl,
        sourceMeta: { importedFrom: 'electron-live-react' }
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
    const jd = (document.querySelector('[data-selector="job-intro-content"], section.job-intro-container dd, .job-intro-container dd, [class*="job-intro-content"]')?.innerText || '').trim();
    const propsEl = document.querySelector('.job-apply-content .job-properties, .job-properties');
    let city = '';
    let experience = '';
    let education = '';
    if (propsEl) {
      const spans = Array.from(propsEl.querySelectorAll('span')).map((el) => clean(el.innerText)).filter(Boolean);
      for (const token of spans) {
        if (/经验不限|应届|在校|一年以内|\\d+\\s*[-~～]?\\s*\\d*\\s*年/.test(token)) {
          if (!experience) experience = token;
        } else if (/学历不限|初中|中专|高中|大专|本科|硕士|博士|MBA|EMBA/i.test(token)) {
          if (!education) education = token;
        } else if (!city) {
          city = token;
        }
      }
    }
    const canonical = /\\/(?:job|a|lptjob)\\/(\\d+)/i.exec(location.href);
    const isHeadhunter = /\\/a\\//i.test(location.href);
    const url = canonical ? ('https://www.liepin.com/' + (isHeadhunter ? 'a' : 'job') + '/' + canonical[1] + '.shtml') : location.href;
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
        experience,
        education,
        hrName,
        headhunter: isHeadhunter,
        url,
        jd,
        sourceMeta: { importedFrom: 'electron-live-detail' }
      }]
    };
  })()`;
}

function liepinEnrichScript(url: string, job?: LiveJobRecord): string {
  const candidates: string[] = [];
  const push = (u: string) => {
    const trimmed = u.trim();
    if (trimmed && /^https?:\/\//i.test(trimmed) && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  if (url) {
    try {
      const parsed = new URL(url);
      if (/\.(?:shtml|html)$/i.test(parsed.pathname)) {
        push(`${parsed.origin}${parsed.pathname}`);
      }
      push(url);
    } catch {
      push(url);
    }
  }

  const rawId =
    (job?.externalId ?? '').trim() ||
    (/\/(?:job|a|lptjob)\/([A-Za-z0-9_-]+)/i.exec(url || '')?.[1] ?? '');
  if (/^\d{4,}$/.test(rawId)) {
    if (job?.headhunter) {
      push(`https://www.liepin.com/a/${rawId}.shtml`);
      push(`https://www.liepin.com/job/${rawId}.shtml`);
    } else {
      push(`https://www.liepin.com/job/${rawId}.shtml`);
      push(`https://www.liepin.com/a/${rawId}.shtml`);
    }
  }

  if (candidates.length === 0) return 'null';
  return `(async () => {
    const candidates = ${JSON.stringify(candidates)};
    let lastStatus = 0;
    for (const target of candidates) {
      try {
        const res = await fetch(target, { credentials: 'include' });
        lastStatus = res.status;
        if (!res.ok) continue;
        const html = await res.text();
        if (html && html.length > 500 && (/job-intro|job-detail|jobDesc|<h1/i.test(html))) {
          return { html };
        }
      } catch {}
    }
    return lastStatus ? { errorCode: lastStatus } : null;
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
  isDetailPageUrl: (url: string) => /\/(?:job|a|lptjob)\//i.test(url || ''),
  enrichDetailScript: liepinEnrichScript,
  parseDetailHtml: parseLiepinJobDetailHtml,
  parseApiResponse: parseLiepinApiResponse,
};
