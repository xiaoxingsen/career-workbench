import { generateText, type LanguageModel } from 'ai';
import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerDiscoveredJobs,
  careerDrafts,
  careerMasterRevisions,
} from '@/lib/db/schema-career';
import { getDiscoverySettings } from './discovery';
import { getCareerProfile } from './matching/profile';
import { eligibleFacts } from './master';
import { DE_AI_WRITING_RULES } from './model';
import { stripMetricPlaceholders } from './optimizer/pm-rubric';
import { conceptsOf } from './lexicon';
import type { Fact, Requirement } from './types';

export interface GreetingResult {
  greeting: string;
  mode: 'model' | 'local';
  platformHint: string | null;
}

function buildLocalGreeting(
  company: string,
  title: string,
  jd: string,
  requirements: Requirement[],
  bullets: Fact[],
): string {
  const jdConcepts = new Set<string>(conceptsOf(jd));
  for (const r of requirements) {
    for (const c of r.concepts) jdConcepts.add(c);
  }

  const ranked = [...bullets]
    .map((b) => {
      const hits = [...conceptsOf(b.text)].filter((c) => jdConcepts.has(c)).length;
      return { text: b.text.replace(/[。；;]+$/, ''), hits };
    })
    .sort((a, b) => b.hits - a.hits);

  const chosen = ranked.slice(0, 2).map((item) => item.text.slice(0, 48));
  if (chosen.length === 0) {
    return `您好，看到贵司「${company}」的${title}岗位很感兴趣，已准备好针对性简历，方便的话期待和您进一步沟通。`;
  }
  const summary = chosen.join('；');
  const raw = `您好，关注到${company}的${title}岗位。我此前${summary}，和岗位要求比较契合，方便的话可以发您简历进一步交流。`;
  return raw.slice(0, 150);
}

export async function generateJobGreeting(
  userId: string,
  discoveredId: string,
  model?: LanguageModel,
  options: { customPrompt?: string } = {},
): Promise<GreetingResult> {
  await dbReady;
  const [jobRow] = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(and(eq(careerDiscoveredJobs.id, discoveredId), eq(careerDiscoveredJobs.userId, userId)))
    .limit(1);
  if (!jobRow) {
    throw Object.assign(new Error('找不到该发现岗位'), { status: 404 });
  }

  const settings = await getDiscoverySettings(userId);
  const profile = await getCareerProfile(userId);
  const platformCfg = settings.platforms.find((p) => p.id === jobRow.platform);
  const platformHint =
    platformCfg?.greetingPolicy === 'app_preset'
      ? '猎聘平台建议优先使用手机 App 预设招呼语；下方文案可用于需要手动发消息的场景。'
      : platformCfg?.note ?? null;

  let bullets: Fact[] = [];
  if (jobRow.linkedJobId) {
    const [latestDraft] = await db
      .select()
      .from(careerDrafts)
      .where(and(eq(careerDrafts.jobId, String(jobRow.linkedJobId)), eq(careerDrafts.userId, userId)))
      .orderBy(desc(careerDrafts.version))
      .limit(1);
    if (latestDraft && Array.isArray(latestDraft.picks)) {
      const picks = latestDraft.picks as Array<{ factId: string; text: string }>;
      const draftFacts = (latestDraft.facts as Fact[] | undefined) ?? [];
      bullets = picks
        .map((p) => {
          const base = draftFacts.find((f) => f.id === p.factId);
          return base ? { ...base, text: stripMetricPlaceholders(p.text) } : null;
        })
        .filter((f): f is Fact => Boolean(f && f.kind === 'bullet'));
    }
  }

  if (bullets.length === 0) {
    const [latestMaster] = await db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1);
    const allFacts = (latestMaster?.facts as Fact[] | undefined) ?? [];
    bullets = eligibleFacts(allFacts).filter((f) => f.kind === 'bullet');
  }

  const company = String(jobRow.company);
  const title = String(jobRow.title);
  const jd = String(jobRow.jd ?? '');
  const requirements = Array.isArray(jobRow.requirements) ? (jobRow.requirements as Requirement[]) : [];
  const customPrompt = (options.customPrompt ?? settings.customGreetingPrompt ?? '').trim();

  let greeting = '';
  let mode: 'model' | 'local' = 'local';

  if (model && bullets.length > 0) {
    try {
      const evidenceLines = bullets.slice(0, 8).map((b, idx) => `${idx + 1}. [${b.group}] ${b.text}`);
      const prompt = [
        `你在帮一位求职者写一段发给招聘方/HR 的开场打招呼语。目标岗位：${company} · ${title}。`,
        DE_AI_WRITING_RULES,
        '打招呼语硬性要求：',
        '1. 字数控制在 80~150 字之间，一段话，口吻自然真诚、不卑不亢、不要喊口号，不要出现任何括号占位符。',
        '2. 只能引用下方“已核实经历”中明确出现过的业务、项目或数据，绝对不能编造新数字或未做过的事。',
        '3. 点出 1~2 个与目标岗位 JD 最贴近的实战经验，结尾礼貌询问是否方便发简历进一步交流。',
        profile.stored.headline ? `候选人确认职业定位（仅供语气参考，不替代事实）：${profile.stored.headline}` : '',
        customPrompt ? `求职者个人偏好要求：${customPrompt}` : '',
        '',
        '目标岗位 JD 摘要：',
        jd.slice(0, 1200) || `${company} ${title}`,
        '',
        '求职者已核实经历：',
        ...evidenceLines,
      ]
        .filter(Boolean)
        .join('\n');

      const res = await generateText({
        model,
        prompt,
        abortSignal: AbortSignal.timeout(30000),
      });
      const text = res.text.trim().replace(/^["'“]+|["'”]+$/g, '');
      if (text.length >= 20) {
        greeting = text;
        mode = 'model';
      }
    } catch {
      // Fall back cleanly to local builder when model fails or times out
    }
  }

  if (!greeting) {
    greeting = buildLocalGreeting(company, title, jd, requirements, bullets);
    mode = 'local';
  }
  greeting = stripMetricPlaceholders(greeting);

  await db
    .update(careerDiscoveredJobs)
    .set({ greetingDraft: greeting, updatedAt: new Date() })
    .where(eq(careerDiscoveredJobs.id, discoveredId));

  return { greeting, mode, platformHint };
}
