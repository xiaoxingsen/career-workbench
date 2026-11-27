import { describe, expect, it } from 'vitest';

import { tailor } from './engine';
import { splitRequirements } from './jd';
import type { Fact, Requirement } from './types';

/**
 * Ticket 04. "Content first" means no page count was asked for, so neither a
 * character budget nor a per-experience cap may quietly delete a paragraph the
 * job description supports.
 */

const JD = `岗位职责
1. 负责数据仓库的分层建模与指标口径统一。
2. 负责离线与实时任务的调度与数据质量监控。
3. 支持业务方的取数需求并沉淀查询模板。

任职要求
1. 熟练使用 SQL 完成复杂查询与性能优化。
2. 熟悉数仓分层、维度建模与指标治理。
3. 了解调度系统与数据质量规则。`;

const fact = (id: string, text: string, group = '数据平台工程师｜某公司', section = '工作经历'): Fact => ({
  id,
  section,
  group,
  kind: 'bullet',
  text,
  block: text,
  tags: [],
  confirmed: true,
  archived: false,
  delivery: 'unknown',
  numbers: [],
  sources: [{ file: '合成材料.md', location: '第 1 段' }],
});

/** Eighteen paragraphs that each answer the SQL requirement in a different way. */
const SQL_FACTS: Fact[] = [
  '用窗口函数重写月活统计，把原来三层嵌套子查询压成一次扫描，查询耗时从 42 秒降到 6 秒。',
  '为订单事实表补建日期维度与门店维度，统一了九个业务口径下的同比与环比算法。',
  '把每日全量重算改成分区增量，重跑成本从八小时降到四十分钟，夜间窗口不再挤占报表时间。',
  '排查慢查询时发现联合索引顺序错误，调整后分页接口的响应时间稳定在 120 毫秒以内。',
  '写了一套数据质量校验规则，覆盖空值率、主键唯一与金额守恒三类问题，每天凌晨自动巡检。',
  '把散落在脚本里的取数逻辑收敛成参数化模板，业务方自助取数比例从三成升到七成。',
  '为促销活动搭建实时看板，用流式聚合替代小时级批处理，活动期间指标延迟控制在两分钟。',
  '梳理会员等级变更的缓慢变化维，用拉链表保留历史归属，回溯类问题不再依赖备份库。',
  '和财务对齐收入确认口径，补齐退款与跨期分摊的关联字段，月结差异从十几笔降到两笔。',
  '把调度任务按依赖拆成四层，关键路径加告警，任务失败的平均发现时间从半天缩短到十分钟。',
  '为仓配场景建立库龄与周转指标，按库区与品类下钻，帮助运营找到压货最久的三类商品。',
  '用散列分桶解决大表关联倾斜，最慢的关联步骤从七十分钟降到九分钟。',
  '把报表结果沉淀成宽表并加缓存，早高峰并发查询不再排队，失败率从百分之二降到零。',
  '为主数据建立一致性校验，供应商编码与合同编号的重复率从百分之五降到千分之三。',
  '编写 SQL 规范与评审清单，新人提交的查询常见问题在评审阶段就能拦下。',
  '重构历史宽表的加工链路，合并重复计算步骤，集群资源占用下降三成。',
  '为客服工单建立分类汇总视图，按渠道与问题类型统计，支撑每周例会的问题归因。',
  '把异常订单的识别规则写成可配置的 SQL 片段，运营可以自己调整阈值而不改代码。',
].map((text, index) => fact(`sql-${index + 1}`, text));

const IRRELEVANT = fact('noise-1', '负责办公室绿植养护与快递代收，每周整理一次公共区域。');
const SHORT_FACTS = SQL_FACTS.slice(0, 6);

const factsOf = (list: Fact[]) => [...list, IRRELEVANT];
const requirements = (): Requirement[] => splitRequirements(JD);

const bullets = (picks: { factId: string }[]) => picks.filter((pick) => pick.factId.startsWith('sql-')).length;

describe('content-first selection (ticket 04)', () => {
  it('keeps all eighteen supported paragraphs in a long master, and never picks the irrelevant one', () => {
    const output = tailor({ facts: factsOf(SQL_FACTS), requirements: requirements(), background: '', pages: 0 });
    expect(bullets(output.picks)).toBe(18);
    expect(output.picks.some((pick) => pick.factId === 'noise-1')).toBe(false);
  });

  it('keeps every paragraph of a short master too', () => {
    const output = tailor({ facts: factsOf(SHORT_FACTS), requirements: requirements(), background: '', pages: 0 });
    expect(bullets(output.picks)).toBe(6);
    expect(output.picks.some((pick) => pick.factId === 'noise-1')).toBe(false);
  });

  it('applies no character budget and no per-experience cap when no page count was asked for', () => {
    const output = tailor({ facts: factsOf(SQL_FACTS), requirements: requirements(), background: '', pages: 0 });
    const onePage = tailor({ facts: factsOf(SQL_FACTS), requirements: requirements(), background: '', pages: 1 });
    const chars = SQL_FACTS.reduce((total, item) => (output.picks.some((pick) => pick.factId === item.id) ? total + item.text.length : total), 0);
    const onePageChars = SQL_FACTS.reduce((total, item) => (onePage.picks.some((pick) => pick.factId === item.id) ? total + item.text.length : total), 0);
    // No page count means no character budget at all: every paragraph is kept even though the
    // same material would be trimmed to fit one page.
    expect(chars).toBeGreaterThan(onePageChars);
    const perGroup = new Map<string, number>();
    for (const pick of output.picks) {
      const group = SQL_FACTS.find((item) => item.id === pick.factId)?.group;
      if (group) perGroup.set(group, (perGroup.get(group) ?? 0) + 1);
    }
    expect(Math.max(...perGroup.values())).toBe(18);
  });

  it('still trims when a page count is asked for, so the old behaviour is unchanged', () => {
    const one = tailor({ facts: factsOf(SQL_FACTS), requirements: requirements(), background: '', pages: 1 });
    const two = tailor({ facts: factsOf(SQL_FACTS), requirements: requirements(), background: '', pages: 2 });
    expect(bullets(one.picks)).toBeLessThan(18);
    expect(bullets(two.picks)).toBeGreaterThan(bullets(one.picks));
    expect(bullets(two.picks)).toBeLessThanOrEqual(18);
  });

  it('lets the company background change which paragraphs are chosen', () => {
    const logistics = tailor({
      facts: factsOf(SQL_FACTS),
      requirements: requirements(),
      background: '本公司主营快递物流、仓储配送与干线运输，网点覆盖华南。',
      pages: 0,
      // A page target would trim both sides to the same size; content first keeps the difference visible.
    });
    const robotics = tailor({
      facts: factsOf(SQL_FACTS),
      requirements: requirements(),
      background: '本公司研发具身智能机器人，产品包括搬运机器人与分拣机械臂。',
      pages: 0,
    });
    const logisticsIds = logistics.picks.map((pick) => pick.factId).join(',');
    const roboticsIds = robotics.picks.map((pick) => pick.factId).join(',');
    expect(logisticsIds).not.toBe(roboticsIds);
  });
});
