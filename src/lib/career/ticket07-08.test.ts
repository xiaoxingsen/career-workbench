import { describe, expect, it } from 'vitest';
import { tailor } from './engine';
import { splitRequirements } from './jd';
import { inspectRewriteRisks, suggestBatchProposals } from './model';
import type { Fact, RewriteProposal } from './types';

const fact = (id: string, group: string, text: string, extra: Partial<Fact> = {}): Fact => ({
  id,
  section: '工作经历',
  group,
  block: group,
  kind: 'bullet',
  text,
  tags: [],
  confirmed: true,
  delivery: 'live',
  numbers: [],
  sources: [{ file: '合成母稿.md', location: '第 1 段' }],
  ...extra,
});

describe('Ticket 07: requirement-centric candidate selection', () => {
  const master: Fact[] = [
    fact('h-cs', '智服科技｜产品专员 2023.01-2024.01', '智服科技｜产品专员 2023.01-2024.01', {
      kind: 'header',
      entry: { org: '智服科技', title: '产品专员', start: '2023.01', end: '2024.01', current: false },
    }),
    fact('b-cs-1', '智服科技｜产品专员 2023.01-2024.01', '负责智能客服坐席工作台与工单流转设计，上线后日均处理 320 个会话。'),
    fact('h-robo', '智元设备｜产品经理 2024.02-2025.02', '智元设备｜产品经理 2024.02-2025.02', {
      kind: 'header',
      entry: { org: '智元设备', title: '产品经理', start: '2024.02', end: '2025.02', current: false },
    }),
    fact('b-robo-1', '智元设备｜产品经理 2024.02-2025.02', '负责工业产线视觉分拣机器人调度与产品规划，对接机械臂控制接口与现场运维。'),
  ];

  it('picks different top experiences for customer service PM vs embodied AI PM and exposes gaps', () => {
    const csJd = splitRequirements('岗位职责\n1. 负责在线客服坐席与工单系统的需求设计。\n任职要求\n1. 精通 Kubernetes 集群运维。');
    const roboJd = splitRequirements('岗位职责\n1. 负责具身智能工业机器人与产线调度软件规划。\n任职要求\n1. 精通 PyTorch 强化学习与 CUDA 算子优化。');

    const csOut = tailor({ facts: master, requirements: csJd, background: '', pages: 1 });
    const roboOut = tailor({ facts: master, requirements: roboJd, background: '', pages: 1 });

    const csDirect = csOut.evidence.find((e) => e.type === 'direct');
    const roboDirect = roboOut.evidence.find((e) => e.type === 'direct');
    expect(csDirect?.candidates?.[0]?.factId).toBe('b-cs-1');
    expect(roboDirect?.candidates?.[0]?.factId).toBe('b-robo-1');

    expect(csOut.evidence.some((e) => e.type === 'gap' && e.note.includes('待补经历'))).toBe(true);
    expect(roboOut.evidence.some((e) => e.type === 'gap')).toBe(true);
  });

  it('surfaces company background influence on requirement candidates', () => {
    const jd = splitRequirements('岗位职责\n1. 负责产品规划与跨团队项目交付。');
    const out = tailor({
      facts: master,
      requirements: jd,
      background: '专注工业产线智能装备、机器人分拣搬运及现场自动化集成服务。',
      pages: 0,
    });
    expect(out.evidence.some((e) => e.backgroundInfluenced)).toBe(true);
  });
});

describe('Ticket 08: human-reviewed AI rewrite risk checks', () => {
  it('flags role escalation (参与 -> 主导)', () => {
    const flags = inspectRewriteRisks(
      '参与客服工单系统原型设计，协助跟进 12 名坐席试用。',
      '主导客服工单系统原型设计，统筹跟进 12 名坐席试用。',
    );
    expect(flags.some((f) => f.code === 'role_upgraded')).toBe(true);
  });

  it('flags delivery escalation (试点方案 -> 已上线)', () => {
    const flags = inspectRewriteRisks(
      '完成仓储预警试点方案设计，覆盖 3 个分拨中心。',
      '完成仓储预警系统已上线全面部署，覆盖 3 个分拨中心。',
    );
    expect(flags.some((f) => f.code === 'delivery_upgraded')).toBe(true);
  });

  it('flags ownership escalation (团队指标 -> 个人成绩)', () => {
    const flags = inspectRewriteRisks(
      '团队协同优化配送调度规则，整体效率提升 15%。',
      '个人独立实现配送调度规则优化，个人达成效率提升 15%。',
    );
    expect(flags.some((f) => f.code === 'ownership_upgraded')).toBe(true);
  });

  it('flags cross-time skill fusion when rewriting past experience', () => {
    const flags = inspectRewriteRisks(
      '整理日常运营指标报表。',
      '使用 Python 与 SQL 自动化搭建日常运营指标看板。',
      { isSkillFusion: true },
    );
    expect(flags.some((f) => f.code === 'cross_time_skill_fusion')).toBe(true);
  });

  it('keeps flagged batch proposals as pending cards for human review instead of dropping silently', async () => {
    const mockModel = {
      specificationVersion: 'v3',
      provider: 'mock',
      modelId: 'mock',
      supportedUrls: {},
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              {
                factId: 'f1',
                requirementId: 'r1',
                text: '主导客服工单流转优化，实现 15% 响应提速。',
                reason: '突出主导角色',
              },
            ]),
          },
        ],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        warnings: [],
      }),
      doStream: async () => { throw new Error('unused'); },
    } as never;

    const result = await suggestBatchProposals(
      mockModel,
      [fact('f1', 'g1', '参与客服工单流转优化，实现 15% 响应提速。')],
      [{ id: 'r1', kind: '职责', text: '优化客服工单流转', concepts: ['客服与工单'] }],
    );
    expect(result.proposals).toHaveLength(1);
    const proposal: RewriteProposal = result.proposals[0];
    expect(proposal.status).toBe('pending');
    expect(proposal.riskFlags.some((f) => f.code === 'role_upgraded')).toBe(true);
  });
});
