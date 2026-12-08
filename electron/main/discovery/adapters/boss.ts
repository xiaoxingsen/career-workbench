import type { LiveDiscoveryAdapter, LiveJobRecord, PlatformSearchFilters } from '../types';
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

const BOSS_EXPERIENCE_CODES: Record<string, string> = {
  student: '108',
  fresh: '102',
  lt1: '103',
  y1_3: '104',
  y3_5: '105',
  y5_10: '106',
  gt10: '107',
};

const BOSS_DEGREE_CODES: Record<string, string> = {
  associate: '202',
  bachelor: '203',
  master: '204',
  phd: '205',
};

const BOSS_SALARY_CODES: Record<string, string> = {
  lt10k: '404',
  k10_20: '405',
  k20_35: '406',
  k20_50: '406',
  gt50k: '407',
};

const BOSS_SCALE_CODES: Record<string, string> = {
  s0_99: '301,302',
  s100_499: '303',
  s500_999: '304',
  s1000_9999: '305',
  gt10000: '306',
};

const BOSS_STAGE_CODES: Record<string, string> = {
  angel: '801,802',
  a: '803',
  b: '804',
  c: '805',
  d_plus: '806',
  listed: '807',
  no_need: '808',
};

const BOSS_JOB_TYPE_CODES: Record<string, string> = {
  fulltime: '1901',
  parttime: '1903',
};

export function buildBossSearchUrl(query: {
  keyword: string;
  city?: string;
  filters?: PlatformSearchFilters;
  page?: number;
}): string {
  const params = new URLSearchParams();
  if (query.keyword.trim()) params.set('query', query.keyword.trim());
  params.set('city', resolveBossCityCode(query.city));

  const f = query.filters;
  if (f) {
    if (f.experience && f.experience !== 'any' && BOSS_EXPERIENCE_CODES[f.experience]) {
      params.set('experience', BOSS_EXPERIENCE_CODES[f.experience]);
    }
    if (f.degree && f.degree !== 'any' && BOSS_DEGREE_CODES[f.degree]) {
      params.set('degree', BOSS_DEGREE_CODES[f.degree]);
    }
    if (f.salaryBand && f.salaryBand !== 'any' && BOSS_SALARY_CODES[f.salaryBand]) {
      params.set('salary', BOSS_SALARY_CODES[f.salaryBand]);
    }
    if (f.companyScale && f.companyScale !== 'any' && BOSS_SCALE_CODES[f.companyScale]) {
      params.set('scale', BOSS_SCALE_CODES[f.companyScale]);
    }
    if (f.financingStage && f.financingStage !== 'any' && BOSS_STAGE_CODES[f.financingStage]) {
      params.set('stage', BOSS_STAGE_CODES[f.financingStage]);
    }
    if (f.jobType && f.jobType !== 'any' && BOSS_JOB_TYPE_CODES[f.jobType]) {
      params.set('jobType', BOSS_JOB_TYPE_CODES[f.jobType]);
    }
    if (f.extraQueryParams?.trim()) {
      const extra = new URLSearchParams(f.extraQueryParams.trim().replace(/^\?/, ''));
      extra.forEach((v, k) => {
        if (k && v) params.set(k, v);
      });
    }
  }
  if (typeof query.page === 'number' && query.page > 1) {
    params.set('page', String(Math.floor(query.page)));
  }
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
      '.job-card-wrap',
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
    const cleanNonPua = (s) => {
      const v = clean(s);
      return v && !puaRe.test(v) ? v : '';
    };
    const expRe = /经验不限|应届|在校|一年以内|\\d+\\s*[-~～]?\\s*\\d*\\s*年(?:以内|以上)?/;
    const eduRe = /学历不限|初中|中专|高中|大专|本科|硕士|博士|MBA|EMBA/i;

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

    // Bounded cycle-safe Vue 2 / Vue 3 state harvester for plain-text salaryDesc, securityId, lid, and metadata
    const vueById = new Map();
    const vueByTitleCompany = new Map();
    const inlineDetailById = new Map();
    const seenObjects = new WeakSet();

    const recordVueJob = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      const eid = typeof obj.encryptJobId === 'string'
        ? obj.encryptJobId.trim()
        : (typeof obj.encryptId === 'string' ? obj.encryptId.trim() : '');
      const rawName = typeof obj.jobName === 'string' ? clean(obj.jobName) : '';
      const rawBrand = typeof obj.brandName === 'string' ? clean(obj.brandName) : '';
      const rawSalary = typeof obj.salaryDesc === 'string' ? clean(obj.salaryDesc) : '';
      if (!eid && !(rawName && rawBrand)) return;

      const salary = cleanNonPua(rawSalary);
      const title = sanitizeTitle(rawName, rawSalary);
      const company = rawBrand;
      const city = [obj.cityName, obj.areaDistrict, obj.businessDistrict]
        .filter((v) => typeof v === 'string' && v.trim() && !puaRe.test(v))
        .slice(0, 2)
        .join('·');
      const experience = cleanNonPua(obj.jobExperience || obj.experienceName || '');
      const education = cleanNonPua(obj.jobDegree || obj.degreeName || '');
      const hrName = cleanNonPua(obj.bossName || '');
      const hrActive = obj.bossOnline ? '在线' : cleanNonPua(obj.activeTimeDesc || '');
      const securityId = typeof obj.securityId === 'string' ? obj.securityId.trim() : '';
      const lid = typeof obj.lid === 'string' ? obj.lid.trim() : '';
      const jd = typeof obj.postDescription === 'string' ? obj.postDescription.trim() : '';

      const rec = {
        externalId: eid || undefined,
        title,
        company,
        salary,
        city,
        experience,
        education,
        hrName,
        hrActive,
        securityId,
        lid,
        jd,
      };
      if (eid) {
        const prev = vueById.get(eid) || {};
        vueById.set(eid, {
          ...prev,
          ...rec,
          salary: rec.salary || prev.salary || '',
          jd: (rec.jd || '').length >= (prev.jd || '').length ? rec.jd : prev.jd,
          securityId: rec.securityId || prev.securityId || '',
          lid: rec.lid || prev.lid || '',
          experience: rec.experience || prev.experience || '',
          education: rec.education || prev.education || '',
        });
      }
      if (title && company) {
        vueByTitleCompany.set(company + '::' + title, rec);
      }
    };

    const inspectObject = (val, depth) => {
      if (!val || typeof val !== 'object' || depth > 3) return;
      if (seenObjects.has(val)) return;
      try { seenObjects.add(val); } catch { return; }

      if (Array.isArray(val)) {
        const limit = Math.min(val.length, 120);
        for (let i = 0; i < limit; i++) {
          inspectObject(val[i], depth + 1);
        }
        return;
      }

      if (val.encryptJobId || val.encryptId || (val.jobName && (val.brandName || val.salaryDesc))) {
        recordVueJob(val);
      }
      if (val.jobInfo && typeof val.jobInfo === 'object') {
        const jInfo = val.jobInfo;
        const bInfo = val.brandComInfo || {};
        const boss = val.bossInfo || {};
        const combined = {
          ...jInfo,
          brandName: bInfo.brandName || jInfo.brandName,
          bossName: boss.name || jInfo.bossName,
          bossOnline: boss.bossOnline,
          activeTimeDesc: boss.activeTimeDesc,
        };
        recordVueJob(combined);
        const jEid = typeof jInfo.encryptId === 'string'
          ? jInfo.encryptId.trim()
          : (typeof jInfo.encryptJobId === 'string' ? jInfo.encryptJobId.trim() : '');
        if (jEid && typeof jInfo.postDescription === 'string' && jInfo.postDescription.trim()) {
          inlineDetailById.set(jEid, {
            jd: jInfo.postDescription.trim(),
            salary: cleanNonPua(jInfo.salaryDesc || ''),
          });
        }
      }

      const candidateKeys = ['data', 'item', 'job', 'jobData', 'jobCard', 'jobList', 'list', 'zpData', 'detailData', '_data'];
      for (const k of candidateKeys) {
        if (val[k] && typeof val[k] === 'object') {
          inspectObject(val[k], depth + 1);
        }
      }
    };

    const harvestVueFromElement = (el) => {
      if (!el) return;
      let v2 = el.__vue__;
      for (let up = 0; v2 && up < 3; up++) {
        inspectObject(v2.$props, 0);
        inspectObject(v2.$data, 0);
        inspectObject(v2._data, 0);
        inspectObject(v2, 0);
        v2 = v2.$parent;
      }
      let v3 = el.__vueParentComponent;
      for (let up = 0; v3 && up < 3; up++) {
        inspectObject(v3.props, 0);
        inspectObject(v3.setupState, 0);
        inspectObject(v3.data, 0);
        inspectObject(v3.ctx, 0);
        v3 = v3.parent;
      }
    };

    const containerSelectors = ['.page-jobs-main', '.job-list-container', '.rec-job-list', '.search-job-result', '.job-list-box', '.job-detail-box', '.job-detail-body', '#main'];
    for (const cSel of containerSelectors) {
      const cEl = document.querySelector(cSel);
      if (cEl) harvestVueFromElement(cEl);
    }

    const seen = new Set();
    const jobs = [];
    for (const raw of cards) {
      harvestVueFromElement(raw);
      const card = raw.closest('.job-card-wrapper, .job-card-box, .job-card-wrap, li') || raw;
      if (card !== raw) harvestVueFromElement(card);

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
      const domSalaryObfuscated = puaRe.test(rawSalary);
      const domSalary = domSalaryObfuscated ? '' : rawSalary;

      const titleEl =
        card.querySelector('.job-name') ||
        card.querySelector('.job-title .job-name, .job-info .job-name') ||
        card.querySelector('.job-title, a[href*="job_detail"]');
      const rawTitle = extractTextWithout(titleEl, '.salary, .job-salary, .job-area, .job-area-wrapper, .company-location, .job-tag');
      const domTitle = sanitizeTitle(rawTitle, rawSalary);

      const domCompany = clean((card.querySelector('.boss-name, .company-name a, .company-name')?.innerText) || '');
      const domCity = clean((card.querySelector('.company-location, .job-area, .job-area-wrapper, .job-card-footer .company-location, .job-info .company-location')?.innerText) || '');
      const tagEls = Array.from(card.querySelectorAll('.tag-list li, .card-labels li, .job-info li, .job-info span, .job-limit li'));
      const tags = tagEls.map((el) => clean(el.innerText)).filter((t) => Boolean(t) && !puaRe.test(t) && t.length <= 24);
      const domExperience = tags.find((t) => expRe.test(t)) || '';
      const domEducation = tags.find((t) => eduRe.test(t)) || '';
      const domHrName = clean((card.querySelector('.boss-info .name, .info-public, .job-card-footer .boss-info')?.innerText) || '');
      const onlineEl = card.querySelector('.boss-online-tag, .boss-online-icon, .icon-online');
      const activeText = clean((card.querySelector('.active-time, .boss-active-time')?.innerText) || '');
      const domHrActive = onlineEl ? '在线' : activeText;

      const vueRec =
        (externalId && vueById.get(externalId)) ||
        (domTitle && domCompany && vueByTitleCompany.get(domCompany + '::' + domTitle)) ||
        null;

      const title = (vueRec && vueRec.title) || domTitle;
      const company = (vueRec && vueRec.company) || domCompany;
      const salary = (vueRec && vueRec.salary) || domSalary;
      const salaryObfuscated = !salary && domSalaryObfuscated;
      const city = (vueRec && vueRec.city) || domCity;
      const experience = (vueRec && vueRec.experience) || domExperience;
      const education = (vueRec && vueRec.education) || domEducation;
      const hrName = (vueRec && vueRec.hrName) || domHrName;
      const hrActive = (vueRec && vueRec.hrActive) || domHrActive;
      securityId = (vueRec && vueRec.securityId) || securityId;
      lid = (vueRec && vueRec.lid) || lid;
      const inlineMatch = (externalId && inlineDetailById.get(externalId)) || null;
      const jd = (inlineMatch && inlineMatch.jd) || (vueRec && vueRec.jd) || '';

      if (!title && !company) continue;
      const canonicalUrl = externalId ? ('https://www.zhipin.com/job_detail/' + externalId + '.html') : absUrl;
      jobs.push({
        platform: 'boss',
        externalId: externalId || undefined,
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        experience,
        education,
        hrName,
        hrActive,
        url: canonicalUrl,
        ...(jd ? { jd } : {}),
        sourceMeta: {
          importedFrom: vueRec ? 'electron-live-vue' : 'electron-live-dom',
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
    const cleanNonPua = (s) => {
      const v = clean(s);
      return v && !puaRe.test(v) ? v : '';
    };
    const extractTextWithout = (el, excludeSel) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll(excludeSel).forEach((n) => n.remove());
      }
      return clean(clone.textContent || '');
    };
    const rawSalary = clean(document.querySelector('.info-primary .salary, .job-banner .salary, .job-detail-box .salary')?.innerText || '');
    const domSalaryObfuscated = puaRe.test(rawSalary);
    const domSalary = domSalaryObfuscated ? '' : rawSalary;

    const titleEl = document.querySelector('.info-primary .name h1, .job-banner .name h1, h1');
    let domTitle = extractTextWithout(titleEl, '.salary, .job-salary, .badge');
    if (rawSalary && domTitle.endsWith(rawSalary) && domTitle.length > rawSalary.length) {
      domTitle = domTitle.slice(0, domTitle.length - rawSalary.length).trim();
    }
    domTitle = stripPua(domTitle).replace(/\\s*(?:\\d+\\s*[-~～]\\s*\\d+\\s*[kKwW万](?:\\s*[·•]\\s*\\d+\\s*薪)?|[-~～]+\\s*[kKwW万]?(?:\\s*[·•]\\s*\\d*\\s*薪)?|[kKwW万]\\s*[·•]\\s*\\d*\\s*薪)\\s*$/u, '').trim();

    const domCompany = clean(document.querySelector('.sider-company .company-info a, .company-info .name, .job-sec-company .company-name')?.innerText || '');
    const domCity = clean(document.querySelector('.info-primary p .text-city, .job-banner .text-city, .location-address, .job-address')?.innerText || '');
    const domExperience = clean(document.querySelector('.info-primary p .text-experiece, .job-banner .text-experiece')?.innerText || '');
    const domEducation = clean(document.querySelector('.info-primary p .text-degree, .job-banner .text-degree')?.innerText || '');
    const domHrName = clean(document.querySelector('.detail-op .name, .job-boss-info .name')?.innerText || '');
    const domHrActive = clean(document.querySelector('.boss-active-time, .detail-op .boss-active-time')?.innerText || '');
    const jdParts = Array.from(document.querySelectorAll('.job-sec-text'))
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean);
    const domJd = jdParts.join('\\n\\n');

    let vueDetail = null;
    const seen = new WeakSet();
    const scanVue = (val, depth) => {
      if (!val || typeof val !== 'object' || depth > 3 || vueDetail) return;
      if (seen.has(val)) return;
      try { seen.add(val); } catch { return; }
      if (val.jobInfo && typeof val.jobInfo === 'object') {
        vueDetail = val;
        return;
      }
      for (const k of ['data', 'detailData', 'zpData', '_data']) {
        if (val[k] && typeof val[k] === 'object') scanVue(val[k], depth + 1);
      }
    };
    for (const sel of ['.job-detail-box', '.job-detail-body', '#main']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      let v2 = el.__vue__;
      for (let up = 0; v2 && up < 3; up++) { scanVue(v2.$data, 0); scanVue(v2, 0); v2 = v2.$parent; }
      let v3 = el.__vueParentComponent;
      for (let up = 0; v3 && up < 3; up++) { scanVue(v3.setupState, 0); scanVue(v3.data, 0); v3 = v3.parent; }
    }

    const jInfo = (vueDetail && vueDetail.jobInfo) || {};
    const bInfo = (vueDetail && vueDetail.brandComInfo) || {};
    const boss = (vueDetail && vueDetail.bossInfo) || {};
    const title = cleanNonPua(jInfo.jobName || '') || domTitle;
    const salary = cleanNonPua(jInfo.salaryDesc || '') || domSalary;
    const salaryObfuscated = !salary && domSalaryObfuscated;
    const company = cleanNonPua(bInfo.brandName || '') || domCompany;
    const city = cleanNonPua([jInfo.locationName, jInfo.cityName].filter(Boolean).slice(0, 2).join('·')) || domCity;
    const experience = cleanNonPua(jInfo.experienceName || '') || domExperience;
    const education = cleanNonPua(jInfo.degreeName || '') || domEducation;
    const hrName = cleanNonPua(boss.name || '') || domHrName;
    const hrActive = boss.bossOnline ? '在线' : (cleanNonPua(boss.activeTimeDesc || '') || domHrActive);
    const jd = (typeof jInfo.postDescription === 'string' && jInfo.postDescription.trim()) || domJd;

    const idMatch = /\\/job_detail\\/([^/.?#]+)\\.html/i.exec(location.href);
    const externalId = (typeof jInfo.encryptId === 'string' && jInfo.encryptId.trim()) || (idMatch ? idMatch[1] : undefined);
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
        experience,
        education,
        hrName,
        hrActive,
        url: externalId ? ('https://www.zhipin.com/job_detail/' + externalId + '.html') : location.href,
        jd,
        sourceMeta: {
          importedFrom: vueDetail ? 'electron-live-vue-detail' : 'electron-live-detail',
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

  const cardParams = new URLSearchParams({ encryptJobId });
  if (securityId) cardParams.set('securityId', securityId);
  if (lid) cardParams.set('lid', lid);
  const cardApiUrl = `https://www.zhipin.com/wapi/zpgeek/job/card.json?${cardParams.toString()}`;

  const detailParams = new URLSearchParams();
  if (securityId) detailParams.set('securityId', securityId);
  if (lid) detailParams.set('lid', lid);
  const detailApiUrl = securityId
    ? `https://www.zhipin.com/wapi/zpgeek/job/detail.json?${detailParams.toString()}`
    : '';

  return `(async () => {
    const puaRe = /[\\uE000-\\uF8FF]/;
    const pickClean = (v) => {
      const s = typeof v === 'string' ? v.trim() : '';
      return s && !puaRe.test(s) ? s : '';
    };
    const fetchJson = async (targetUrl) => {
      const res = await fetch(targetUrl, {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      });
      return res.json();
    };

    try {
      const detailApiUrl = ${JSON.stringify(detailApiUrl)};
      if (detailApiUrl) {
        try {
          const dData = await fetchJson(detailApiUrl);
          if (dData && typeof dData === 'object') {
            if (dData.code === 35 || dData.code === 36 || dData.code === 37) {
              return { errorCode: dData.code, errorMessage: typeof dData.message === 'string' ? dData.message : '' };
            }
            const jobInfo = dData.zpData && dData.zpData.jobInfo ? dData.zpData.jobInfo : null;
            const brandInfo = dData.zpData && dData.zpData.brandComInfo ? dData.zpData.brandComInfo : {};
            const bossInfo = dData.zpData && dData.zpData.bossInfo ? dData.zpData.bossInfo : {};
            if (dData.code === 0 && jobInfo && typeof jobInfo.postDescription === 'string' && jobInfo.postDescription.trim()) {
              return {
                jd: jobInfo.postDescription.trim(),
                salary: pickClean(jobInfo.salaryDesc),
                title: pickClean(jobInfo.jobName),
                city: [jobInfo.locationName, jobInfo.cityName, jobInfo.address].filter((v) => typeof v === 'string' && v.trim() && !puaRe.test(v)).slice(0, 2).join('·'),
                company: pickClean(brandInfo.brandName),
                experience: pickClean(jobInfo.experienceName),
                education: pickClean(jobInfo.degreeName),
                hrName: pickClean(bossInfo.name),
                hrActive: bossInfo.bossOnline ? '在线' : pickClean(bossInfo.activeTimeDesc),
              };
            }
          }
        } catch {}
      }

      const data = await fetchJson(${JSON.stringify(cardApiUrl)});
      if (!data || typeof data !== 'object') return null;
      if (data.code !== 0) {
        return {
          errorCode: typeof data.code === 'number' ? data.code : -1,
          errorMessage: typeof data.message === 'string' ? data.message : ''
        };
      }
      const card = (data.zpData && data.zpData.jobCard) ? data.zpData.jobCard : null;
      if (!card) return null;
      return {
        jd: typeof card.postDescription === 'string' ? card.postDescription.trim() : '',
        hrActive: typeof card.activeTimeDesc === 'string' ? card.activeTimeDesc.trim() : '',
        hrName: typeof card.bossName === 'string' ? card.bossName.trim() : '',
        salary: pickClean(card.salaryDesc),
        city: [card.cityName, card.areaDistrict, card.address].filter((v) => typeof v === 'string' && v.trim() && !puaRe.test(v)).slice(0, 2).join('·'),
        title: pickClean(card.jobName),
        company: pickClean(card.brandName),
        experience: pickClean(card.experienceName),
        education: pickClean(card.degreeName)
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
        card = link.closest('.job-card-box, .job-card-wrap, .job-card-wrapper, li');
      }
    }
    if (!card && expectedTitle) {
      const allCards = Array.from(document.querySelectorAll('li.job-card-box, .job-card-box, .job-card-wrap, .job-card-wrapper'));
      card = allCards.find((el) => {
        const text = clean(el.innerText || '');
        return text.includes(expectedTitle) && (!expectedCompany || text.includes(expectedCompany));
      }) || null;
    }
    if (!card) return { clicked: false };

    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    // Prevent <a href="/job_detail/..." target="_blank"> navigation while still firing Vue's split-pane selection click
    const blockAnchorNav = (ev) => {
      const t = ev.target;
      const anchor = t && t.closest ? t.closest('a') : null;
      if (anchor) ev.preventDefault();
    };
    card.addEventListener('click', blockAnchorNav, true);
    try {
      const candidate =
        card.querySelector('.job-info, .job-card-body, .job-card-wrap, .job-card-footer') ||
        card;
      const target = candidate && candidate.tagName === 'A' ? card : candidate;
      if (target && typeof target.click === 'function') {
        target.click();
      } else if (typeof card.click === 'function') {
        card.click();
      }
    } finally {
      card.removeEventListener('click', blockAnchorNav, true);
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
    const cleanNonPua = (s) => {
      const v = clean(s);
      return v && !puaRe.test(v) ? v : '';
    };
    const expRe = /经验不限|应届|在校|一年以内|\\d+\\s*[-~～]?\\s*\\d*\\s*年(?:以内|以上)?/;
    const eduRe = /学历不限|初中|中专|高中|大专|本科|硕士|博士|MBA|EMBA/i;

    const box = document.querySelector('.job-detail-box, .job-detail-body, .job-detail-container');
    if (!box) return { matched: false, jd: '' };

    let vueDetail = null;
    const seen = new WeakSet();
    const scanVue = (val, depth) => {
      if (!val || typeof val !== 'object' || depth > 3 || vueDetail) return;
      if (seen.has(val)) return;
      try { seen.add(val); } catch { return; }
      if (val.jobInfo && typeof val.jobInfo === 'object') {
        vueDetail = val;
        return;
      }
      for (const k of ['data', 'detailData', 'zpData', 'currentJob', '_data']) {
        if (val[k] && typeof val[k] === 'object') scanVue(val[k], depth + 1);
      }
    };
    let v2 = box.__vue__;
    for (let up = 0; v2 && up < 3; up++) { scanVue(v2.$props, 0); scanVue(v2.$data, 0); scanVue(v2, 0); v2 = v2.$parent; }
    let v3 = box.__vueParentComponent;
    for (let up = 0; v3 && up < 3; up++) { scanVue(v3.props, 0); scanVue(v3.setupState, 0); scanVue(v3.data, 0); v3 = v3.parent; }

    const jInfo = (vueDetail && vueDetail.jobInfo) || {};
    const bInfo = (vueDetail && vueDetail.brandComInfo) || {};
    const boss = (vueDetail && vueDetail.bossInfo) || {};

    const detailTitleRaw = clean(box.querySelector('.job-name, .job-detail-header .name, h2, h1')?.innerText || '');
    const detailSalaryRaw = clean(box.querySelector('.job-salary, .salary')?.innerText || '');
    const detailTitle = cleanNonPua(jInfo.jobName || '') || stripPua(detailTitleRaw);
    const detailSalary = cleanNonPua(jInfo.salaryDesc || '') || (detailSalaryRaw && !puaRe.test(detailSalaryRaw) ? detailSalaryRaw : '');
    const detailHref = box.querySelector('a[href*="job_detail"]')?.getAttribute('href') || '';
    const detailId = (typeof jInfo.encryptId === 'string' && jInfo.encryptId.trim()) || (typeof jInfo.encryptJobId === 'string' && jInfo.encryptJobId.trim()) || '';

    const domCity = clean(box.querySelector('.job-detail-op .city, .job-area, .company-location, .location-address')?.innerText || '');
    const city = cleanNonPua([jInfo.locationName, jInfo.cityName].filter(Boolean).slice(0, 2).join('·')) || domCity;
    const company = cleanNonPua(bInfo.brandName || '') || clean(box.querySelector('.brand-name, .company-name')?.innerText || '');
    const tagTexts = Array.from(box.querySelectorAll('.tag-list li, .job-detail-header li, .job-detail-header span')).map((el) => clean(el.innerText)).filter((t) => t && !puaRe.test(t));
    const experience = cleanNonPua(jInfo.experienceName || '') || tagTexts.find((t) => expRe.test(t)) || '';
    const education = cleanNonPua(jInfo.degreeName || '') || tagTexts.find((t) => eduRe.test(t)) || '';
    const hrName = cleanNonPua(boss.name || '') || clean(box.querySelector('.job-boss-info .name, .boss-info .name')?.innerText || '');
    const hrActive = boss.bossOnline ? '在线' : (cleanNonPua(boss.activeTimeDesc || '') || clean(box.querySelector('.boss-active-time, .job-boss-info .active-time')?.innerText || ''));

    const descParts = Array.from(box.querySelectorAll('.job-sec-text, .desc, .job-detail-section .desc'))
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean);
    const domJd = Array.from(new Set(descParts)).join('\\n\\n');
    const jd = (typeof jInfo.postDescription === 'string' && jInfo.postDescription.trim()) || domJd;

    const idMatches = Boolean(expectedId && (detailHref.includes(expectedId) || detailId === expectedId));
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
      company,
      experience,
      education,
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
