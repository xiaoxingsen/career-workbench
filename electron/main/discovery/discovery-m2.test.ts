import { describe, expect, it } from 'vitest';
import {
  bossAdapter,
  buildBossSearchUrl,
  extractBossEncryptJobId,
  parseBossApiResponse,
  parseBossDetailApiResponse,
  resolveBossCityCode,
} from './adapters/boss';
import {
  buildLiepinSearchUrl,
  liepinAdapter,
  liepinJobDetailUrl,
  parseLiepinApiResponse,
  parseLiepinJobDetailHtml,
  resolveLiepinCityCode,
} from './adapters/liepin';
import { resolveAdapter } from './adapters/registry';
import {
  classifyFault,
  detectChallengeText,
  detectPlatformFromUrl,
  isAllowedDomain,
  mergeLiveJob,
  sanitizeJobSalary,
  sanitizeJobTitle,
  websiteUserAgent,
} from './utils';

describe('M2 Discovery Utils & Fault Classification', () => {
  it('strips app/Electron tokens from user-agent while keeping standard Chrome UA', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 CareerWorkbench/0.4.0 Chrome/134.0.0.0 Electron/43.3.0 Safari/537.36';
    const cleaned = websiteUserAgent(raw);
    expect(cleaned).not.toContain('CareerWorkbench');
    expect(cleaned).not.toContain('Electron');
    expect(cleaned).toContain('Chrome/134.0.0.0');
  });

  it('detects challenge / captcha states accurately without false positives on normal JD text', () => {
    expect(detectChallengeText('安全验证', 'https://www.zhipin.com/web/geek/job', '')).toBe(true);
    expect(detectChallengeText('岗位', 'https://www.zhipin.com/web/user/captcha', '')).toBe(true);
    expect(detectChallengeText('职位列表', 'https://www.liepin.com/zhaopin/', '请完成滑动验证后继续访问')).toBe(true);
    expect(
      detectChallengeText(
        'AI产品经理 - BOSS直聘',
        'https://www.zhipin.com/job_detail/abc.html',
        '岗位职责：负责智能客服系统规划与上线验收，熟悉数据安全规范。',
      ),
    ).toBe(false);
  });

  it('classifies fault scopes cleanly (queue vs platform)', () => {
    expect(classifyFault('challenge')).toBe('queue');
    expect(classifyFault('circuit_broken')).toBe('queue');
    expect(classifyFault('login_required')).toBe('platform');
    expect(classifyFault('error')).toBe('platform');
  });

  it('checks domain allowlist and infers platforms from URLs', () => {
    expect(isAllowedDomain('https://www.zhipin.com/web/geek/job', ['zhipin.com'])).toBe(true);
    expect(isAllowedDomain('https://evil.example.com/zhipin.com', ['zhipin.com'])).toBe(false);
    expect(detectPlatformFromUrl('https://www.zhipin.com/job_detail/1.html')).toBe('boss');
    expect(detectPlatformFromUrl('https://www.liepin.com/job/123.shtml')).toBe('liepin');
    expect(detectPlatformFromUrl('https://www.yupao.com/gongzuo/1')).toBe('yupao');
  });
});

describe('M2 BOSS Adapter', () => {
  it('resolves city codes and constructs search URLs', () => {
    expect(resolveBossCityCode('深圳市')).toBe('101280600');
    expect(resolveBossCityCode('北京')).toBe('101010100');
    expect(resolveBossCityCode(undefined)).toBe('100010000');
    expect(buildBossSearchUrl({ keyword: 'AI 产品经理', city: '深圳' })).toBe(
      'https://www.zhipin.com/web/geek/job?query=AI+%E4%BA%A7%E5%93%81%E7%BB%8F%E7%90%86&city=101280600',
    );
    expect(extractBossEncryptJobId('https://www.zhipin.com/job_detail/xyz987.html?ka=search')).toBe('xyz987');
  });

  it('parses BOSS joblist API responses and handles auth/challenge codes', () => {
    const ok = parseBossApiResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json?page=1', {
      code: 0,
      zpData: {
        jobList: [
          {
            encryptJobId: 'enc123',
            jobName: 'AI 产品经理',
            brandName: '示例科技',
            salaryDesc: '25-35K',
            cityName: '深圳',
            areaDistrict: '南山区',
            jobExperience: '3-5年',
            jobDegree: '本科',
            bossName: '张先生',
            bossOnline: true,
          },
        ],
      },
    });
    expect(ok?.status).toBeUndefined();
    expect(ok?.jobs).toHaveLength(1);
    expect(ok?.jobs[0]).toMatchObject({
      platform: 'boss',
      externalId: 'enc123',
      company: '示例科技',
      title: 'AI 产品经理',
      salary: '25-35K',
      city: '深圳·南山区',
      hrActive: '在线',
      url: 'https://www.zhipin.com/job_detail/enc123.html',
    });

    expect(
      parseBossApiResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json', { code: 35 })?.status,
    ).toBe('login_required');
    expect(
      parseBossApiResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json', { code: 37 })?.status,
    ).toBe('challenge');
    expect(
      parseBossApiResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json', {
        code: 0,
        zpData: { jobList: [{ encryptJobId: 'e1', jobName: 'PM', brandName: 'A', salaryDesc: '' }] },
      })?.status,
    ).toBe('session_expired');
  });

  it('extracts securityId/lid tokens, parses detail/card JSON, cleans PUA glyphs, and merges API+DOM jobs', () => {
    const listWithTokens = parseBossApiResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json', {
      code: 0,
      zpData: {
        jobList: [
          {
            encryptJobId: 'enc999',
            securityId: 'sec_abc',
            lid: 'lid_xyz',
            jobName: 'Agent 产品经理',
            brandName: '某出海科技',
            salaryDesc: '25-40K·15薪',
            cityName: '深圳',
            areaDistrict: '南山区',
            bossOnline: true,
          },
        ],
      },
    });
    expect(listWithTokens?.jobs[0].sourceMeta).toMatchObject({
      importedFrom: 'electron-live-api',
      securityId: 'sec_abc',
      lid: 'lid_xyz',
    });

    const enrichScript = bossAdapter.enrichDetailScript?.(
      'https://www.zhipin.com/job_detail/enc999.html',
      listWithTokens?.jobs[0],
    );
    expect(enrichScript).toContain('/wapi/zpgeek/job/detail.json');
    expect(enrichScript).toContain('/wapi/zpgeek/job/card.json');
    expect(enrichScript).toContain('encryptJobId=enc999');
    expect(enrichScript).toContain('securityId=sec_abc');
    expect(enrichScript).toContain('lid=lid_xyz');

    const selectScript = bossAdapter.selectCardForInlineDetailScript?.(listWithTokens!.jobs[0]);
    expect(selectScript).toContain('blockAnchorNav');
    expect(selectScript).toContain('preventDefault');

    const detailJson = parseBossDetailApiResponse(
      'https://www.zhipin.com/wapi/zpgeek/job/detail.json?securityId=sec_abc',
      {
        code: 0,
        zpData: {
          jobInfo: {
            encryptId: 'enc999',
            jobName: 'Agent 产品经理',
            postDescription: '1. 负责企业级 Agent 编排平台；\n2. 主导 RAG 检索效果评测。',
            salaryDesc: '25-40K·15薪',
            locationName: '深圳',
          },
          brandComInfo: { brandName: '某出海科技' },
          bossInfo: { name: '林总', bossOnline: true },
        },
      },
    );
    expect(detailJson?.externalId).toBe('enc999');
    expect(detailJson?.patch.jd).toContain('Agent 编排平台');
    expect(detailJson?.patch.salary).toBe('25-40K·15薪');

    const challengeDetail = parseBossDetailApiResponse(
      'https://www.zhipin.com/wapi/zpgeek/job/card.json',
      { code: 37 },
    );
    expect(challengeDetail?.status).toBe('challenge');

    // DOM salary font obfuscation & title concatenation cleanup
    const puaSalary = '\uE031\uE032-\uE033\uE034K\u00B7\uE031\uE035\u85AA';
    expect(sanitizeJobSalary(puaSalary)).toEqual({ salary: '', obfuscated: true });
    expect(sanitizeJobSalary('25-40K·15薪')).toEqual({ salary: '25-40K·15薪', obfuscated: false });
    expect(sanitizeJobTitle(`Agent 产品经理 ${puaSalary}`, puaSalary)).toBe('Agent 产品经理');
    expect(sanitizeJobTitle('AI产品经理 25-40K·15薪')).toBe('AI产品经理');

    // Merge DOM polluted snapshot with clean API record while preserving existing JD
    const merged = mergeLiveJob(
      {
        platform: 'boss',
        externalId: 'enc999',
        company: '某出海科技',
        title: `Agent 产品经理 ${puaSalary}`,
        salary: puaSalary,
        city: '',
        jd: '已补齐的岗位职责：负责 Agent 与工作流设计。',
        url: 'https://www.zhipin.com/job_detail/enc999.html',
        sourceMeta: { importedFrom: 'electron-live-dom', salaryObfuscated: true },
      },
      listWithTokens!.jobs[0],
    );
    expect(merged.title).toBe('Agent 产品经理');
    expect(merged.salary).toBe('25-40K·15薪');
    expect(merged.city).toBe('深圳·南山区');
    expect(merged.jd).toContain('Agent 与工作流设计');
    expect(merged.sourceMeta?.salaryObfuscated).toBeUndefined();

    expect(bossAdapter.isDetailPageUrl?.('https://www.zhipin.com/job_detail/enc999.html')).toBe(true);
    expect(bossAdapter.isDetailPageUrl?.('https://www.zhipin.com/web/geek/job?query=PM')).toBe(false);
    expect(liepinAdapter.isDetailPageUrl?.('https://www.liepin.com/job/12345.shtml')).toBe(true);
    expect(liepinAdapter.isDetailPageUrl?.('https://www.liepin.com/zhaopin/?key=PM')).toBe(false);
  });
});

describe('M2 Liepin & Registry Adapters', () => {
  it('resolves Liepin city codes, detail URLs, and API responses including headhunter detection', () => {
    expect(resolveLiepinCityCode('上海')).toBe('020');
    expect(buildLiepinSearchUrl({ keyword: '产品经理', city: '深圳' })).toContain('dq=050090');
    expect(liepinJobDetailUrl('https://www.liepin.com/a/80379415.shtml?foo=1')).toBe(
      'https://www.liepin.com/job/80379415.shtml',
    );
    expect(liepinJobDetailUrl('1984773863')).toBe('https://www.liepin.com/job/1984773863.shtml');

    const parsed = parseLiepinApiResponse('https://api-c.liepin.com/api/com.liepin.searchfront4c.pc-search-job', {
      flag: 1,
      data: {
        data: {
          jobCardList: [
            {
              job: {
                title: '大模型产品经理',
                salary: '30-45k',
                dq: '深圳-南山区',
                link: 'https://www.liepin.com/job/1984773863.shtml',
                requireWorkYears: '3-5年',
                requireEduLevel: '本科',
                jobKind: '1',
              },
              comp: { compName: '猎聘示例企业' },
              recruiter: { recruiterName: '李顾问', recruiterActiveTime: '今日活跃' },
            },
          ],
        },
      },
    });
    expect(parsed?.jobs).toHaveLength(1);
    expect(parsed?.jobs[0]).toMatchObject({
      platform: 'liepin',
      externalId: '1984773863',
      company: '猎聘示例企业',
      headhunter: true,
      hrActive: '今日活跃',
    });
  });

  it('parses Liepin SSR detail HTML cleanly and strips script tags', () => {
    const html = `
      <html><body>
        <div class="job-apply-content">
          <div class="name-box">
            <span class="job-title">智能体产品经理</span>
            <span class="salary">28-40k·15薪</span>
          </div>
          <div class="job-properties">
            <span>深圳-南山区</span>
            <span>3-5年</span>
            <span>本科</span>
          </div>
        </div>
        <div class="recruiter-container">
          <div class="name-box"><span class="name">王经理</span></div>
          <div class="title-box"><span>HRM</span><a href="/company/1">星海智能</a></div>
        </div>
        <section class="job-intro-container">
          <dd data-selector="job-intro-content">
            岗位职责：<br/>1. 负责多智能体工作流编排。<script>alert(1)</script><p>2. 对接企业知识库。</p>
          </dd>
        </section>
      </body></html>
    `.padEnd(400, ' ');

    const detail = parseLiepinJobDetailHtml(html);
    expect(detail?.title).toBe('智能体产品经理');
    expect(detail?.salary).toBe('28-40k·15薪');
    expect(detail?.city).toBe('深圳-南山区');
    expect(detail?.experience).toBe('3-5年');
    expect(detail?.education).toBe('本科');
    expect(detail?.company).toBe('星海智能');
    expect(detail?.hrName).toBe('王经理');
    expect(detail?.jd).toContain('负责多智能体工作流编排');
    expect(detail?.jd).not.toContain('alert(1)');

    // Div job-intro-content + JSON jobDesc fallback + headhunter /a/ enrichScript candidate priority
    const divAndJsonHtml = `
      <html><body>
        <div class="name-box"><span class="job-title">大模型解决方案PM</span></div>
        <script>window.__INITIAL__ = {"jobDesc":"1. 负责企业知识库落地；\\n2. 输出行业方案。"}</script>
      </body></html>
    `.padEnd(360, ' ');
    const jsonParsed = parseLiepinJobDetailHtml(divAndJsonHtml);
    expect(jsonParsed?.jd).toContain('企业知识库落地');

    const headhunterEnrich = liepinAdapter.enrichDetailScript?.('https://www.liepin.com/a/80379415.shtml?imscid=abc', {
      platform: 'liepin',
      externalId: '80379415',
      company: '猎聘示例企业',
      title: 'AI PM',
      headhunter: true,
    });
    expect(headhunterEnrich).toContain('https://www.liepin.com/a/80379415.shtml');
    expect(headhunterEnrich).toContain('https://www.liepin.com/job/80379415.shtml');
    expect(liepinAdapter.isDetailPageUrl?.('https://www.liepin.com/a/80379415.shtml')).toBe(true);
    expect(liepinAdapter.isDetailPageUrl?.('https://www.liepin.com/lptjob/999')).toBe(true);
  });

  it('resolves builtin adapters and falls back to generic adapter for other/custom platforms', () => {
    expect(resolveAdapter('boss').supportsKeywordSearch).toBe(true);
    expect(resolveAdapter('liepin').supportsKeywordSearch).toBe(true);

    const yupao = resolveAdapter('yupao');
    expect(yupao.supportsKeywordSearch).toBe(false);
    expect(yupao.loginUrl).toBe('https://www.yupao.com');

    const custom = resolveAdapter('nowcoder', { name: '牛客网', baseUrl: 'https://www.nowcoder.com/jobs' });
    expect(custom.id).toBe('nowcoder');
    expect(custom.domains).toEqual(['nowcoder.com']);
  });

  it('maps platform-aligned search filters into BOSS and Liepin search URLs cleanly', () => {
    const bossFiltered = buildBossSearchUrl({
      keyword: 'AI 产品经理',
      city: '上海',
      page: 2,
      filters: {
        experience: 'y3_5',
        degree: 'bachelor',
        salaryBand: 'k20_35',
        companyScale: 's100_499',
        financingStage: 'b',
        jobType: 'fulltime',
        extraQueryParams: 'industry=100020',
      },
    });
    const bossParams = new URL(bossFiltered).searchParams;
    expect(bossParams.get('query')).toBe('AI 产品经理');
    expect(bossParams.get('city')).toBe('101020100');
    expect(bossParams.get('experience')).toBe('105');
    expect(bossParams.get('degree')).toBe('203');
    expect(bossParams.get('salary')).toBe('406');
    expect(bossParams.get('scale')).toBe('303');
    expect(bossParams.get('stage')).toBe('804');
    expect(bossParams.get('jobType')).toBe('1901');
    expect(bossParams.get('industry')).toBe('100020');
    expect(bossParams.get('page')).toBe('2');

    const liepinFiltered = buildLiepinSearchUrl({
      keyword: 'Agent 产品',
      city: '北京',
      page: 2,
      filters: {
        experience: 'y3_5',
        degree: 'master',
        salaryBand: 'k20_50',
        companyScale: 's1000_9999',
        financingStage: 'listed',
        publishTime: 'd7',
        directRecruitOnly: true,
      },
    });
    const lpParams = new URL(liepinFiltered).searchParams;
    expect(lpParams.get('key')).toBe('Agent 产品');
    expect(lpParams.get('dq')).toBe('010');
    expect(lpParams.get('workYearCode')).toBe('3$5');
    expect(lpParams.get('eduLevel')).toBe('020');
    expect(lpParams.get('salary')).toBe('30$70');
    expect(lpParams.get('compScale')).toBe('050,060,070');
    expect(lpParams.get('compStage')).toBe('06');
    expect(lpParams.get('pubTime')).toBe('7');
    expect(lpParams.get('jobKind')).toBe('2');
    expect(lpParams.get('currentPage')).toBe('1');
  });
});
