import type { LiveDiscoveryAdapter, LiveJobRecord } from '../types';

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
    const title = typeof r.jobName === 'string' ? r.jobName.trim() : '';
    const company = typeof r.brandName === 'string' ? r.brandName.trim() : '';
    const salary = typeof r.salaryDesc === 'string' ? r.salaryDesc.trim() : '';
    if (!salary) missingSalary = true;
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
      sourceMeta: { importedFrom: 'electron-live-api' },
    });
  }

  if (jobs.length > 0 && missingSalary) {
    return { jobs, status: 'session_expired' };
  }
  return { jobs };
}

function bossListScript(): string {
  return `(() => {
    const selectors = [
      '.job-list-box .job-card-wrapper',
      'li.job-card-wrapper',
      '.search-job-result .job-card-wrapper',
      'li.job-card-box',
      '.job-card-box',
      '.job-list-box li',
      '.search-job-result li.job-card-box',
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

      const title = clean((card.querySelector('.job-name, .job-title, a[href*="job_detail"]')?.innerText) || '');
      const company = clean((card.querySelector('.company-name a, .company-name, .boss-name')?.innerText) || '');
      const salary = clean((card.querySelector('.salary, .job-salary')?.innerText) || '');
      const city = clean((card.querySelector('.job-area, .job-area-wrapper')?.innerText) || '');
      const tagEls = Array.from(card.querySelectorAll('.tag-list li, .job-info .tag-list span, .job-card-footer li'));
      const tags = tagEls.map((el) => clean(el.innerText)).filter(Boolean);
      const hrName = clean((card.querySelector('.info-public, .boss-info .name')?.innerText) || '');
      const onlineEl = card.querySelector('.boss-online-tag, .boss-online-icon, .icon-online');
      const activeText = clean((card.querySelector('.active-time, .boss-active-time')?.innerText) || '');
      const hrActive = onlineEl ? '在线' : activeText;
      if (!title && !company) continue;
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
        url: absUrl,
        sourceMeta: { importedFrom: 'electron-live-dom' }
      });
    }
    const inlineDesc = clean(document.querySelector('.job-detail-box .job-sec-text, .job-detail-body .job-sec-text')?.innerText || '');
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
    const title = clean(document.querySelector('.info-primary .name h1, .job-banner .name h1, h1')?.innerText || '');
    const salary = clean(document.querySelector('.info-primary .salary, .job-banner .salary')?.innerText || '');
    const company = clean(document.querySelector('.sider-company .company-info a, .company-info .name, .job-sec-company .company-name')?.innerText || '');
    const city = clean(document.querySelector('.info-primary p .text-city, .job-banner .text-city')?.innerText || '');
    const hrName = clean(document.querySelector('.detail-op .name, .job-boss-info .name')?.innerText || '');
    const hrActive = clean(document.querySelector('.boss-active-time, .detail-op .boss-active-time')?.innerText || '');
    const jdParts = Array.from(document.querySelectorAll('.job-sec-text'))
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean);
    const jd = jdParts.join('\\n\\n');
    if (!title && !jd) return { jobs: [] };
    return {
      url: location.href,
      title: document.title,
      bodySample: (document.body?.innerText || '').slice(0, 4000),
      jobs: [{
        platform: 'boss',
        company: company || '未标注公司',
        title: title || '未命名岗位',
        salary,
        city,
        hrName,
        hrActive,
        url: location.href,
        jd,
        sourceMeta: { importedFrom: 'electron-live-detail' }
      }]
    };
  })()`;
}

function bossEnrichScript(url: string): string {
  const encryptJobId = extractBossEncryptJobId(url);
  if (!encryptJobId) return 'null';
  const apiUrl = `https://www.zhipin.com/wapi/zpgeek/job/card.json?encryptJobId=${encodeURIComponent(encryptJobId)}`;
  return `(async () => {
    try {
      const res = await fetch(${JSON.stringify(apiUrl)}, { credentials: 'include' });
      const data = await res.json();
      if (!data || typeof data !== 'object') return null;
      if (data.code === 35 || data.code === 36 || data.code === 37) {
        return { errorCode: data.code };
      }
      const card = (data.zpData && data.zpData.jobCard) ? data.zpData.jobCard : null;
      if (!card) return null;
      return {
        jd: typeof card.postDescription === 'string' ? card.postDescription.trim() : '',
        hrActive: typeof card.activeTimeDesc === 'string' ? card.activeTimeDesc.trim() : '',
        hrName: typeof card.bossName === 'string' ? card.bossName.trim() : '',
        salary: typeof card.salaryDesc === 'string' ? card.salaryDesc.trim() : '',
        company: typeof card.brandName === 'string' ? card.brandName.trim() : '',
        experience: typeof card.experienceName === 'string' ? card.experienceName.trim() : '',
        education: typeof card.degreeName === 'string' ? card.degreeName.trim() : ''
      };
    } catch {
      return null;
    }
  })()`;
}

export const bossAdapter: LiveDiscoveryAdapter = {
  id: 'boss',
  name: 'BOSS直聘',
  domains: ['zhipin.com'],
  loginUrl: 'https://www.zhipin.com/web/user/?ka=header-login',
  authCookieNames: ['wt2', 'zp_at'],
  supportsKeywordSearch: true,
  buildSearchUrl: buildBossSearchUrl,
  listExtractionScript: bossListScript,
  detailPageExtractionScript: bossDetailScript,
  enrichDetailScript: bossEnrichScript,
  parseApiResponse: parseBossApiResponse,
};
