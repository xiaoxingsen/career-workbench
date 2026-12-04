import type { LiveDiscoveryAdapter, LiveJobRecord } from '../types';
import { sanitizeJobSalary, sanitizeJobTitle } from '../utils';

export const BOSS_CITY_CODES: Record<string, string> = {
  全国: '100010000',
  北京: '101010100',
  上海: '101020100',
  广州: '101280100',
  深圳: '101280600',
  杭州: '101210100',
  成都: '101270100',
  南京: '101190100',
  武汉: '101200100',
  西安: '101110100',
  苏州: '101190400',
  天津: '101030100',
  重庆: '101040100',
  长沙: '101250100',
  郑州: '101180100',
  合肥: '101220100',
  厦门: '101230200',
  青岛: '101120200',
  宁波: '101210400',
  佛山: '101280800',
  东莞: '101281600',
  无锡: '101190200',
  大连: '101070200',
  沈阳: '101070100',
  济南: '101120100',
  珠海: '101280700',
};

export function resolveBossCityCode(city?: string): string {
  const clean = (city ?? '').trim().replace(/市$/, '');
  if (!clean) return BOSS_CITY_CODES['全国'];
  return BOSS_CITY_CODES[clean] ?? BOSS_CITY_CODES['全国'];
}

export function buildBossSearchUrl(query: { keyword: string; city?: string }): string {
  const params = new URLSearchParams();
  if (query.keyword.trim()) params.set('query', query.keyword.trim());
  params.set('city', resolveBossCityCode(query.city));
  return `https://www.zhipin.com/web/geek/job?${params.toString()}`;
}

export function extractBossEncryptJobId(url: string): string {
  const m = /\/job_detail\/([^/.?#]+)\.html/i.exec(url || '');
  return m ? m[1] : '';
}

function extractBossQueryTokens(url: string): { securityId: string; lid: string } {
  try {
    const parsed = new URL(url, 'https://www.zhipin.com');
    return {
      securityId: (parsed.searchParams.get('securityId') ?? '').trim(),
      lid: (parsed.searchParams.get('lid') ?? '').trim(),
    };
  } catch {
    return { securityId: '', lid: '' };
  }
}

export function parseBossApiResponse(
  url: string,
  body: unknown,
): { jobs: LiveJobRecord[]; status?: 'login_required' | 'challenge' | 'session_expired' } | null {
  if (!url.includes('/wapi/zpgeek/search/joblist.json')) return null;
  if (!body || typeof body !== 'object') return null;
  const root = body as Record<string, unknown>;
  const code = typeof root.code === 'number' ? root.code : -1;
  if (code !== 0) {
    if (code === 35) return { jobs: [], status: 'login_required' };
    if (code === 37 || code === 36) return { jobs: [], status: 'challenge' };
    return { jobs: [] };
  }
  const zpData = (root.zpData && typeof root.zpData === 'object' ? root.zpData : {}) as Record<string, unknown>;
  const list = Array.isArray(zpData.jobList) ? zpData.jobList : [];
  const jobs: LiveJobRecord[] = [];
  let missingSalary = false;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const encryptJobId = typeof r.encryptJobId === 'string' ? r.encryptJobId.trim() : '';
    const securityId = typeof r.securityId === 'string' ? r.securityId.trim() : '';
    const lid = typeof r.lid === 'string' ? r.lid.trim() : '';
    const rawSalary = typeof r.salaryDesc === 'string' ? r.salaryDesc.trim() : '';
    if (!rawSalary) missingSalary = true;
    const { salary, obfuscated } = sanitizeJobSalary(rawSalary);
    const rawTitle = typeof r.jobName === 'string' ? r.jobName.trim() : '';
    const title = sanitizeJobTitle(rawTitle, rawSalary);
    const company = typeof r.brandName === 'string' ? r.brandName.trim() : '';
    const city = [r.cityName, r.areaDistrict, r.businessDistrict]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join('·');
    const bossOnline = Boolean(r.bossOnline);
    const activeTimeDesc = typeof r.activeTimeDesc === 'string' ? r.activeTimeDesc.trim() : '';
    const hrActive = bossOnline ? '在线' : activeTimeDesc;
    if (!title && !company) continue;
    jobs.push({
      platform: 'boss',
      externalId: encryptJobId || undefined,
      company: company || '未标注公司',
      title: title || '未命名岗位',
      salary,
      city,
      experience: typeof r.jobExperience === 'string' ? r.jobExperience.trim() : '',
      education: typeof r.jobDegree === 'string' ? r.jobDegree.trim() : '',
      hrName: typeof r.bossName === 'string' ? r.bossName.trim() : '',
      hrActive,
      url: encryptJobId ? `https://www.zhipin.com/job_detail/${encryptJobId}.html` : '',
      sourceMeta: {
        importedFrom: 'electron-live-api',
        ...(securityId ? { securityId } : {}),
        ...(lid ? { lid } : {}),
        ...(obfuscated ? { salaryObfuscated: true } : {}),
      },
    });
  }

  if (jobs.length > 0 && missingSalary) {
    return { jobs, status: 'session_expired' };
  }
  return { jobs };
}

export function parseBossDetailApiResponse(
  url: string,
  body: unknown,
): { externalId?: string; patch: Partial<LiveJobRecord>; status?: 'login_required' | 'challenge' } | null {
  const isDetailJson = url.includes('/wapi/zpgeek/job/detail.json');
  const isCardJson = url.includes('/wapi/zpgeek/job/card.json');
  if (!isDetailJson && !isCardJson) return null;
  if (!body || typeof body !== 'object') return null;
  const root = body as Record<string, unknown>;
  const code = typeof root.code === 'number' ? root.code : -1;
  if (code !== 0) {
    if (code === 35) return { patch: {}, status: 'login_required' };
    if (code === 36 || code === 37) return { patch: {}, status: 'challenge' };
    return null;
  }

  const zpData = (root.zpData && typeof root.zpData === 'object' ? root.zpData : {}) as Record<string, unknown>;

  if (isDetailJson) {
    const jobInfo = (zpData.jobInfo && typeof zpData.jobInfo === 'object' ? zpData.jobInfo : {}) as Record<string, unknown>;
    const brandInfo = (
      zpData.brandComInfo && typeof zpData.brandComInfo === 'object' ? zpData.brandComInfo : {}
    ) as Record<string, unknown>;
    const bossInfo = (
      zpData.bossInfo && typeof zpData.bossInfo === 'object' ? zpData.bossInfo : {}
    ) as Record<string, unknown>;

    const encryptId =
      (typeof jobInfo.encryptId === 'string' && jobInfo.encryptId.trim()) ||
      (typeof jobInfo.encryptJobId === 'string' && jobInfo.encryptJobId.trim()) ||
      '';
    let urlEncryptJobId = '';
    try {
      urlEncryptJobId = new URL(url, 'https://www.zhipin.com').searchParams.get('encryptJobId') ?? '';
    } catch {
      urlEncryptJobId = '';
    }
    const externalId = encryptId || urlEncryptJobId.trim() || undefined;

    const rawSalary = typeof jobInfo.salaryDesc === 'string' ? jobInfo.salaryDesc.trim() : '';
    const { salary } = sanitizeJobSalary(rawSalary);
    const rawTitle = typeof jobInfo.jobName === 'string' ? jobInfo.jobName.trim() : '';
    const title = sanitizeJobTitle(rawTitle, rawSalary);
    const jd = typeof jobInfo.postDescription === 'string' ? jobInfo.postDescription.trim() : '';
    const city = [jobInfo.locationName, jobInfo.cityName, jobInfo.address]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .slice(0, 2)
      .join('·');
    const experience = typeof jobInfo.experienceName === 'string' ? jobInfo.experienceName.trim() : '';
    const education = typeof jobInfo.degreeName === 'string' ? jobInfo.degreeName.trim() : '';
    const company = typeof brandInfo.brandName === 'string' ? brandInfo.brandName.trim() : '';
    const hrName = typeof bossInfo.name === 'string' ? bossInfo.name.trim() : '';
    const bossOnline = Boolean(bossInfo.bossOnline);
    const activeTimeDesc = typeof bossInfo.activeTimeDesc === 'string' ? bossInfo.activeTimeDesc.trim() : '';
    const hrActive = bossOnline ? '在线' : activeTimeDesc;

    if (!jd && !title && !salary && !city) return null;
    return {
      externalId,
      patch: {
        ...(externalId ? { externalId } : {}),
        ...(jd ? { jd } : {}),
        ...(title ? { title } : {}),
        ...(salary ? { salary } : {}),
        ...(city ? { city } : {}),
        ...(company ? { company } : {}),
        ...(experience ? { experience } : {}),
        ...(education ? { education } : {}),
        ...(hrName ? { hrName } : {}),
        ...(hrActive ? { hrActive } : {}),
      },
    };
  }

  const card = (zpData.jobCard && typeof zpData.jobCard === 'object' ? zpData.jobCard : null) as
    | Record<string, unknown>
    | null;
  if (!card) return null;

  let cardUrlId = '';
  try {
    cardUrlId = new URL(url, 'https://www.zhipin.com').searchParams.get('encryptJobId') ?? '';
  } catch {
    cardUrlId = '';
  }
  const externalId =
    (typeof card.encryptJobId === 'string' && card.encryptJobId.trim()) ||
    cardUrlId.trim() ||
    undefined;
  const rawSalary = typeof card.salaryDesc === 'string' ? card.salaryDesc.trim() : '';
  const { salary } = sanitizeJobSalary(rawSalary);
  const rawTitle = typeof card.jobName === 'string' ? card.jobName.trim() : '';
  const title = sanitizeJobTitle(rawTitle, rawSalary);
  const jd = typeof card.postDescription === 'string' ? card.postDescription.trim() : '';
  const city = [card.cityName, card.areaDistrict]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('·');
  const experience = typeof card.experienceName === 'string' ? card.experienceName.trim() : '';
  const education = typeof card.degreeName === 'string' ? card.degreeName.trim() : '';
  const company = typeof card.brandName === 'string' ? card.brandName.trim() : '';
  const hrName = typeof card.bossName === 'string' ? card.bossName.trim() : '';
  const hrActive = typeof card.activeTimeDesc === 'string' ? card.activeTimeDesc.trim() : '';

  if (!jd && !title && !salary && !city) return null;
  return {
    externalId,
    patch: {
      ...(externalId ? { externalId } : {}),
      ...(jd ? { jd } : {}),
      ...(title ? { title } : {}),
      ...(salary ? { salary } : {}),
      ...(city ? { city } : {}),
      ...(company ? { company } : {}),
      ...(experience ? { experience } : {}),
      ...(education ? { education } : {}),
      ...(hrName ? { hrName } : {}),
      ...(hrActive ? { hrActive } : {}),
    },
  };
}

function bossListScript(): string {
  return `(() => {
    const selectors = [
      'li.job-card-box',
      '.job-card-box',
      '.job-list-box .job-card-wrapper',
      'li.job-card-wrapper',
      '.search-job-result .job-card-wrapper',
      '.job-list-box li',
      'a[href*="/job_detail/"]'
    ];
    let cards = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) {
        cards = found;
        break;
      }
    }
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const puaRe = /[\\uE000-\\uF8FF]/;
    const stripPua = (s) => clean(s).replace(/[\\uE000-\\uF8FF]+/g, '').replace(/\\s+/g, ' ').trim();
    const extractTextWithout = (el, excludeSel) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll(excludeSel).forEach((n) => n.remove());
      }
      return clean(clone.textContent || '');
    };
    const sanitizeTitle = (rawTitle, rawSalary) => {
      let t = clean(rawTitle);
      const s = clean(rawSalary);
      if (s && t.endsWith(s) && t.length > s.length) {
        t = t.slice(0, t.length - s.length).trim();
      }
      t = stripPua(t);
      t = t.replace(/\\s*(?:\\d+\\s*[-~～]\\s*\\d+\\s*[kKwW万](?:\\s*[·•]\\s*\\d+\\s*薪)?|[-~～]+\\s*[kKwW万]?(?:\\s*[·•]\\s*\\d*\\s*薪)?|[kKwW万]\\s*[·•]\\s*\\d*\\s*薪)\\s*$/u, '').trim();
      return t;
    };

    const seen = new Set();
    const jobs = [];
    for (const raw of cards) {
      const card = raw.closest('.job-card-wrapper, .job-card-box, li') || raw;
      const linkEl = card.matches('a[href*="job_detail"]') ? card : card.querySelector('a[href*="job_detail"]');
      const href = linkEl ? (linkEl.href || linkEl.getAttribute('href') || '') : '';
      const absUrl = href.startsWith('http') ? href : (href ? ('https://www.zhipin.com' + href) : '');
      const idMatch = /\\/job_detail\\/([^/.?#]+)\\.html/i.exec(absUrl);
      const externalId = idMatch ? idMatch[1] : '';
      const key = externalId || absUrl;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);

      let securityId = '';
      let lid = '';
      try {
        if (absUrl) {
          const parsedUrl = new URL(absUrl);
          securityId = (parsedUrl.searchParams.get('securityId') || '').trim();
          lid = (parsedUrl.searchParams.get('lid') || '').trim();
        }
      } catch {}

      const rawSalary = clean((card.querySelector('.job-salary, .salary')?.innerText) || '');
      const salaryObfuscated = puaRe.test(rawSalary);
      const salary = salaryObfuscated ? '' : rawSalary;

      const titleEl =
        card.querySelector('.job-name') ||
        card.querySelector('.job-title .job-name, .job-info .job-name') ||
        card.querySelector('.job-title, a[href*="job_detail"]');
      const rawTitle = extractTextWithout(titleEl, '.salary, .job-salary, .job-area, .job-area-wrapper, .company-location, .job-tag');
      const title = sanitizeTitle(rawTitle, rawSalary);

      const company = clean((card.querySelector('.boss-name, .company-name a, .company-name')?.innerText) || '');
      const city = clean((card.querySelector('.company-location, .job-area, .job-area-wrapper, .job-card-footer .company-location, .job-info .company-location')?.innerText) || '');
      const tagEls = Array.from(card.querySelectorAll('.tag-list li, .job-info .tag-list span, .job-card-footer li, .job-card-body .tag-list li'));
      const tags = tagEls.map((el) => clean(el.innerText)).filter((t) => Boolean(t) && !puaRe.test(t));
      const hrName = clean((card.querySelector('.boss-info .name, .info-public, .job-card-footer .boss-info')?.innerText) || '');
      const onlineEl = card.querySelector('.boss-online-tag, .boss-online-icon, .icon-online');
      const activeText = clean((card.querySelector('.active-time, .boss-active-time')?.innerText) || '');
      const hrActive = onlineEl ? '在线' : activeText;
      if (!title && !company) continue;
      const canonicalUrl = externalId ? ('https://www.zhipin.com/job_detail/' + externalId + '.html') : absUrl;
      jobs.push({
        platform: 'boss',
        externalId: externalId || undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        experience: tags[0] || '',
        education: tags[1] || '',
        hrName,
        hrActive,
        url: canonicalUrl,
        sourceMeta: {
          importedFrom: 'electron-live-dom',
          ...(securityId ? { securityId } : {}),
          ...(lid ? { lid } : {}),
          ...(salaryObfuscated ? { salaryObfuscated: true } : {})
        }
      });
    }
    const inlineDesc = clean(document.querySelector('.job-detail-box .job-sec-text, .job-detail-body .job-sec-text, .job-detail-container .desc')?.innerText || '');
    return {
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 6000),
      hasLoginPrompt: Boolean(document.querySelector('.login-dialog-wrapper, .sign-form-wrapper, .wx-login-box, a[href*="/web/user/"]')),
      inlineDesc,
      jobs
    };
  })()`;
}

function bossDetailScript(): string {
  return `(() => {
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const puaRe = /[\\uE000-\\uF8FF]/;
    const stripPua = (s) => clean(s).replace(/[\\uE000-\\uF8FF]+/g, '').replace(/\\s+/g, ' ').trim();
    const extractTextWithout = (el, excludeSel) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll(excludeSel).forEach((n) => n.remove());
      }
      return clean(clone.textContent || '');
    };
    const rawSalary = clean(document.querySelector('.info-primary .salary, .job-banner .salary, .job-detail-box .salary')?.innerText || '');
    const salaryObfuscated = puaRe.test(rawSalary);
    const salary = salaryObfuscated ? '' : rawSalary;

    const titleEl = document.querySelector('.info-primary .name h1, .job-banner .name h1, h1');
    let title = extractTextWithout(titleEl, '.salary, .job-salary, .badge');
    if (rawSalary && title.endsWith(rawSalary) && title.length > rawSalary.length) {
      title = title.slice(0, title.length - rawSalary.length).trim();
    }
    title = stripPua(title).replace(/\\s*(?:\\d+\\s*[-~～]\\s*\\d+\\s*[kKwW万](?:\\s*[·•]\\s*\\d+\\s*薪)?|[-~～]+\\s*[kKwW万]?(?:\\s*[·•]\\s*\\d*\\s*薪)?|[kKwW万]\\s*[·•]\\s*\\d*\\s*薪)\\s*$/u, '').trim();

    const company = clean(document.querySelector('.sider-company .company-info a, .company-info .name, .job-sec-company .company-name')?.innerText || '');
    const city = clean(document.querySelector('.info-primary p .text-city, .job-banner .text-city, .location-address, .job-address')?.innerText || '');
    const hrName = clean(document.querySelector('.detail-op .name, .job-boss-info .name')?.innerText || '');
    const hrActive = clean(document.querySelector('.boss-active-time, .detail-op .boss-active-time')?.innerText || '');
    const jdParts = Array.from(document.querySelectorAll('.job-sec-text'))
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean);
    const jd = jdParts.join('\\n\\n');
    const idMatch = /\\/job_detail\\/([^/.?#]+)\\.html/i.exec(location.href);
    const externalId = idMatch ? idMatch[1] : undefined;
    if (!title && !jd) return { jobs: [] };
    return {
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 4000),
      jobs: [{
        platform: 'boss',
        externalId,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        hrName,
        hrActive,
        url: externalId ? ('https://www.zhipin.com/job_detail/' + externalId + '.html') : location.href,
        jd,
        sourceMeta: {
          importedFrom: 'electron-live-detail',
          ...(salaryObfuscated ? { salaryObfuscated: true } : {})
        }
      }]
    };
  })()`;
}

function bossEnrichScript(url: string, job?: LiveJobRecord): string {
  const encryptJobId = job?.externalId || extractBossEncryptJobId(url);
  if (!encryptJobId) return 'null';
  const fromUrl = extractBossQueryTokens(url);
  const securityId =
    (typeof job?.sourceMeta?.securityId === 'string' ? job.sourceMeta.securityId.trim() : '') ||
    fromUrl.securityId;
  const lid =
    (typeof job?.sourceMeta?.lid === 'string' ? job.sourceMeta.lid.trim() : '') || fromUrl.lid;

  const params = new URLSearchParams({ encryptJobId });
  if (securityId) params.set('securityId', securityId);
  if (lid) params.set('lid', lid);

  const apiUrl = `https://www.zhipin.com/wapi/zpgeek/job/card.json?${params.toString()}`;
  return `(async () => {
    try {
      const res = await fetch(${JSON.stringify(apiUrl)}, { credentials: 'include' });
      const data = await res.json();
      if (!data || typeof data !== 'object') return null;
      if (data.code !== 0) {
        return {
          errorCode: typeof data.code === 'number' ? data.code : -1,
          errorMessage: typeof data.message === 'string' ? data.message : ''
        };
      }
      const card = (data.zpData && data.zpData.jobCard) ? data.zpData.jobCard : null;
      if (!card) return null;
      const puaRe = /[\\uE000-\\uF8FF]/;
      const rawSalary = typeof card.salaryDesc === 'string' ? card.salaryDesc.trim() : '';
      const salary = rawSalary && !puaRe.test(rawSalary) ? rawSalary : '';
      const rawTitle = typeof card.jobName === 'string' ? card.jobName.trim() : '';
      const title = rawTitle && !puaRe.test(rawTitle) ? rawTitle : '';
      const city = [card.cityName, card.areaDistrict, card.address]
        .filter((v) => typeof v === 'string' && v.trim().length > 0)
        .slice(0, 2)
        .join('·');
      return {
        jd: typeof card.postDescription === 'string' ? card.postDescription.trim() : '',
        hrActive: typeof card.activeTimeDesc === 'string' ? card.activeTimeDesc.trim() : '',
        hrName: typeof card.bossName === 'string' ? card.bossName.trim() : '',
        salary,
        city,
        title,
        company: typeof card.brandName === 'string' ? card.brandName.trim() : '',
        experience: typeof card.experienceName === 'string' ? card.experienceName.trim() : '',
        education: typeof card.degreeName === 'string' ? card.degreeName.trim() : ''
      };
    } catch {
      return null;
    }
  })()`;
}

function bossSelectCardScript(job: LiveJobRecord): string {
  const targetId = job.externalId || extractBossEncryptJobId(job.url || '');
  const expectedTitle = sanitizeJobTitle(job.title, job.salary);
  const expectedCompany = job.company === '未标注公司' ? '' : job.company;

  return `(() => {
    const targetId = ${JSON.stringify(targetId)};
    const expectedTitle = ${JSON.stringify(expectedTitle)};
    const expectedCompany = ${JSON.stringify(expectedCompany)};
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();

    let card = null;
    if (targetId) {
      const link = document.querySelector('a[href*="' + targetId + '"]');
      if (link) {
        card = link.closest('.job-card-box, .job-card-wrapper, li');
      }
    }
    if (!card && expectedTitle) {
      const allCards = Array.from(document.querySelectorAll('li.job-card-box, .job-card-box, .job-card-wrapper'));
      card = allCards.find((el) => {
        const text = clean(el.innerText || '');
        return text.includes(expectedTitle) && (!expectedCompany || text.includes(expectedCompany));
      }) || null;
    }
    if (!card) return { clicked: false };

    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    // Prefer clicking non-link container/header to trigger split-pane load without opening/navigating away
    const target =
      card.querySelector('.job-card-body, .job-info, .job-card-footer') ||
      card;
    if (target && typeof target.click === 'function') {
      target.click();
    } else if (typeof card.click === 'function') {
      card.click();
    }
    return { clicked: true };
  })()`;
}

function bossReadInlineDetailScript(options: {
  previousJd?: string;
  expectedTitle?: string;
  expectedId?: string;
}): string {
  return `(() => {
    const previousJd = ${JSON.stringify((options.previousJd ?? '').trim())};
    const expectedTitle = ${JSON.stringify((options.expectedTitle ?? '').trim())};
    const expectedId = ${JSON.stringify((options.expectedId ?? '').trim())};
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const puaRe = /[\\uE000-\\uF8FF]/;
    const stripPua = (s) => clean(s).replace(/[\\uE000-\\uF8FF]+/g, '').replace(/\\s+/g, ' ').trim();

    const box = document.querySelector('.job-detail-box, .job-detail-body, .job-detail-container');
    if (!box) return { matched: false, jd: '' };

    const detailTitleRaw = clean(box.querySelector('.job-name, .job-detail-header .name, h2, h1')?.innerText || '');
    const detailSalaryRaw = clean(box.querySelector('.job-salary, .salary')?.innerText || '');
    const detailTitle = stripPua(detailTitleRaw);
    const detailSalary = detailSalaryRaw && !puaRe.test(detailSalaryRaw) ? detailSalaryRaw : '';
    const detailHref = box.querySelector('a[href*="job_detail"]')?.getAttribute('href') || '';
    const city = clean(box.querySelector('.job-detail-op .city, .job-area, .company-location, .location-address')?.innerText || '');
    const hrName = clean(box.querySelector('.job-boss-info .name, .boss-info .name')?.innerText || '');
    const hrActive = clean(box.querySelector('.boss-active-time, .job-boss-info .active-time')?.innerText || '');

    const descParts = Array.from(box.querySelectorAll('.job-sec-text, .desc, .job-detail-section .desc'))
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean);
    const jd = Array.from(new Set(descParts)).join('\\n\\n');

    const idMatches = Boolean(expectedId && detailHref.includes(expectedId));
    const titleMatches = Boolean(
      expectedTitle &&
      detailTitle &&
      (detailTitle.includes(expectedTitle) || expectedTitle.includes(detailTitle))
    );
    const changedFromPrev = Boolean(jd && (!previousJd || jd !== previousJd));
    const matched = Boolean(jd.length > 20 && (idMatches || titleMatches || changedFromPrev));

    return {
      matched,
      jd,
      salary: detailSalary,
      city,
      hrName,
      hrActive,
      detailTitle,
    };
  })()`;
}

export const bossAdapter: LiveDiscoveryAdapter = {
  id: 'boss',
  name: 'BOSS直聘',
  domains: ['zhipin.com'],
  loginUrl: 'https://www.zhipin.com/web/user/?ka=header-login',
  authCookieNames: ['wt2', 'zp_at'],
  supportsKeywordSearch: true,
  apiUrlPatterns: [
    '/wapi/zpgeek/search/joblist.json',
    '/wapi/zpgeek/job/detail.json',
    '/wapi/zpgeek/job/card.json',
  ],
  buildSearchUrl: buildBossSearchUrl,
  listExtractionScript: bossListScript,
  detailPageExtractionScript: bossDetailScript,
  isDetailPageUrl: (url: string) => /\/job_detail\/[^/.?#]+\.html/i.test(url || ''),
  enrichDetailScript: bossEnrichScript,
  parseApiResponse: parseBossApiResponse,
  parseDetailApiResponse: parseBossDetailApiResponse,
  selectCardForInlineDetailScript: bossSelectCardScript,
  readInlineDetailScript: bossReadInlineDetailScript,
};
