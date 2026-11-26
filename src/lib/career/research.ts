import type { CompanyResearch, CompanySource } from './types';

/**
 * Finding what a recruiting company does, from the company itself.
 *
 * Order of trust, as the plan sets it: the page the job link points at, then
 * the company's own domain and product pages. A search engine is only used to
 * *find* that domain; what it says about the company is never shown as company
 * background. When only a name match is possible the candidates are offered to
 * the user instead of being guessed at, and nothing here can block generating
 * a résumé from the JD alone.
 *
 * Queries carry the public company name and nothing else — no résumé content
 * ever reaches this module.
 */

/** Job boards and aggregators: a link on one of these is not the company speaking. */
const THIRD_PARTY = /zhaopin|51job|liepin|lagou|zhipin|bosszhipin|hunter|51job|jobui|kanzhun|maimai|linkedin|glassdoor|indeed|tianyancha|qichacha|baike|baidu|zhihu|so\.com|sogou|bing\.com|google|dajie|yunzhan|jobx|career|51hunt|lagou|nowcoder|pull|v2ex|weixin\.qq|mp\.weixin/i;

const PRODUCT_WORDS = /产品|业务|服务|解决方案|平台|系统|专注|致力于|提供|打造|研发|技术|客户|行业|场景|机器人|智能/;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function readTitle(html: string): string {
  return (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function readDescription(html: string): string {
  const meta = /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*>/i.exec(html)?.[0] ?? '';
  return (/content=["']([^"']+)["']/i.exec(meta)?.[1] ?? '').trim();
}

/** The sentences on a page that say what the company makes or does. */
function businessExcerpt(text: string, limit = 600): string {
  const relevant: string[] = [];
  for (const raw of text.split(/(?<=[。！？!?；;])\s*/)) {
    // Only a whole sentence says what a company does. A menu or a slogan is
    // written without a full stop, and so is the menu that precedes the first
    // sentence on a page: the short pieces in front of it are cut away.
    let sentence = raw.trim();
    if (!/[。！？!?；;][”」）)]?$/.test(sentence)) continue;
    const pieces = sentence.split(/\s+/);
    while (pieces.length > 1 && pieces[0].length < 20) pieces.shift();
    sentence = pieces.join(' ');
    if (sentence.length >= 12 && PRODUCT_WORDS.test(sentence)) relevant.push(sentence);
  }
  const chosen: string[] = [];
  let length = 0;
  for (const sentence of relevant) {
    if (length + sentence.length > limit) break;
    chosen.push(sentence);
    length += sentence.length;
  }
  return chosen.join('');
}

async function fetchPage(url: string, timeoutMs: number): Promise<{ url: string; html: string } | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    });
    if (!response.ok) return null;
    const type = response.headers.get('content-type') ?? '';
    if (!/html|xml|text/i.test(type)) return null;
    return { url: response.url || url, html: await response.text() };
  } catch {
    return null;
  }
}

/** Result links from a search page: only the destination and its title are kept. */
export function parseSearchResults(html: string): { url: string; title: string }[] {
  const out: { url: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let url = match[1].replace(/&amp;/g, '&');
    // Bing wraps destinations in a redirect; the real address is in its query.
    const redirect = /[?&]u=a1([^&]+)/.exec(url);
    if (redirect) {
      try {
        const encoded = redirect[1].replace(/-/g, '+').replace(/_/g, '/');
        url = Buffer.from(encoded + '='.repeat((4 - (encoded.length % 4)) % 4), 'base64').toString('utf8');
      } catch {
        continue;
      }
    }
    const host = hostOf(url);
    if (!host.startsWith('http') && !url.startsWith('http')) url = `https://${url}`;
    if (!host || seen.has(host) || THIRD_PARTY.test(host) || /bing\.com|microsoft|msn\.com/.test(host)) continue;
    seen.add(host);
    out.push({ url: url.startsWith('http') ? url : `https://${url}`, title: stripHtml(match[2]) });
    if (out.length >= 5) break;
  }
  return out;
}

const normalizeName = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/**
 * Whether a page names the company. Only the name before any bracket counts:
 * what stands in brackets (a parent group, a team) is also found on pages that
 * are not about the company.
 */
function mentionsCompany(text: string, company: string): boolean {
  const name = normalizeName(company.split(/[（(][^）)]*[）)]/)[0] ?? '');
  return name.length < 2 || normalizeName(text).includes(name);
}

export interface ResearchInput {
  company: string;
  /** The job posting link, if the user gave one. */
  link?: string;
  /** An official link the user supplied after an earlier attempt came back empty. */
  officialLink?: string;
}

export async function researchCompany(input: ResearchInput): Promise<CompanyResearch> {
  const readAt = new Date().toISOString().slice(0, 10);
  // The search query carries the name on its own, without the part in brackets.
  const queryName = (input.company.split(/[（(]/)[0] ?? input.company).trim() || input.company;
  const name = normalizeName(queryName);
  const result: CompanyResearch = { status: 'skipped', background: '', sources: [], candidates: [], message: '' };
  const readText: string[] = [];
  const remember = (page: { url: string; html: string }, official: boolean): string => {
    const text = stripHtml(page.html);
    readText.push(text);
    const excerpt = businessExcerpt(text) || readDescription(page.html) || text.slice(0, 300);
    result.sources.push({ url: page.url, title: readTitle(page.html), readAt, excerpt: excerpt.slice(0, 1200), official });
    return excerpt;
  };

  try {
    // 1. The page the job link points at. On the company's own domain it is the company speaking.
    if (input.officialLink || input.link) {
      const page = await fetchPage((input.officialLink || input.link)!, 12000);
      if (page) {
        const host = hostOf(page.url);
        const official = Boolean(input.officialLink) || !THIRD_PARTY.test(host);
        if (official) {
          const pageNames = mentionsCompany(stripHtml(page.html), input.company);
          remember(page, pageNames);
          result.status = 'official';
          // 2. The site's home page says more about the business than a job posting does.
          let homeNames = false;
          if (host) {
            const home = await fetchPage(`https://${host}/`, 12000);
            if (home) {
              homeNames = mentionsCompany(stripHtml(home.html), input.company);
              const excerpt = remember(home, homeNames);
              if (homeNames) result.background = businessExcerpt(excerpt) || excerpt.slice(0, 600);
            }
          }
          // The site is the company's own only when its home page is about the
          // company. A posting on a parent group's recruiting site may name the
          // company, but what that site says about itself is not the company's
          // background; the company's own site is looked for below instead.
          if (input.officialLink || homeNames || (pageNames && readText.length === 1)) {
            if (!result.background) result.background = result.sources[0].excerpt.slice(0, 600);
            result.message = '已读取公司官方页面';
            return result;
          }
          if (!pageNames) result.sources = [];
          result.background = '';
          result.status = 'skipped';
        }
      }
    }

    // 3. Find the company's own domain. A search engine only locates it.
    const query = encodeURIComponent(`${queryName} 官网`);
    const search = (await fetchPage(`https://cn.bing.com/search?q=${query}`, 12000)) ?? (await fetchPage(`https://www.bing.com/search?q=${query}`, 12000));
    if (!search) {
      result.status = 'failed';
      result.message = '联网查询公司背景失败。可以直接补一个官网链接，或只用岗位描述生成。';
      return result;
    }
    const found = parseSearchResults(search.html);
    const named = found.filter((item) => normalizeName(item.title).includes(name) || normalizeName(item.url).includes(name));
    const confident = named.length >= 1 && named.slice(0, 2).every((item) => hostOf(item.url) === hostOf(named[0].url)) && named.length < 3;
    const candidates = (named.length > 0 ? named : found).slice(0, 4);
    if (candidates.length === 0) {
      result.status = 'unverified';
      result.message = '没有找到可确认的官方来源，按岗位描述生成；你可以补一个官网链接。';
      return result;
    }
    result.candidates = candidates.map((item) => ({ url: item.url, title: item.title }));
    if (!confident) {
      // Only a name match: let the user say which site is the company's.
      result.status = candidates.length > 1 ? 'candidates' : 'unverified';
      result.message = result.status === 'candidates'
        ? '找到多个同名或来源不明的网站，请选择官网，或跳过公司背景。'
        : '未能确认官网来源，按岗位描述生成；你可以补一个官网链接。';
      return result;
    }
    const home = await fetchPage(candidates[0].url, 12000);
    const root = await fetchPage(`https://${hostOf(candidates[0].url)}/`, 12000);
    if (!home && !root) {
      result.status = 'failed';
      result.message = '官网无法访问，按岗位描述生成；你可以补一个官网链接。';
      return result;
    }
    const excerpt = root ? remember(root, true) : '';
    if (home) remember(home, true);
    result.background = businessExcerpt(excerpt) || excerpt.slice(0, 600);
    result.status = 'official';
    result.message = '已按公司名找到官网并读取';
    return result;
  } catch {
    result.status = 'failed';
    result.message = '联网查询公司背景失败。可以直接补一个官网链接，或只用岗位描述生成。';
    return result;
  }
}
