/**
 * The concepts local selection reasons with.
 *
 * Chinese text has no word boundaries, so a small curated lexicon stands in
 * for a segmenter: a paragraph "has" a concept when one of its spellings
 * occurs in it. Latin abbreviations are matched as whole words. Nothing here
 * is specific to one résumé or one job; it names the things product job
 * descriptions and product work are written about.
 */

export interface Concept {
  name: string;
  pattern: RegExp;
  /** Wide-ranging skills that almost any product job lists; they alone never make experience "direct". */
  generic?: boolean;
}

const any = (text: string) => new RegExp(text, 'i');

export const CONCEPTS: Concept[] = [
  { name: '客服与工单', pattern: any('客服|坐席|工单|呼叫中心|在线客服|会话|应答|问答|接待') },
  { name: '大模型与提示词', pattern: any('prompt|提示词|大模型|llm|智能体|agent|aigc|生成式|模型输出|ai\\s*应用|ai应用|智能化|领慧') },
  { name: '需求分析', pattern: any('需求分析|需求梳理|需求调研|需求收集|需求的?定义|调研|访谈|痛点'), generic: true },
  { name: 'PRD与原型', pattern: any('prd|需求文档|产品文档|原型|axure|墨刀|figma|交互'), generic: true },
  { name: '产品规划', pattern: any('产品规划|路线图|产品规划|产品战略|产品定义|产品体验'), generic: true },
  { name: '竞品与市场', pattern: any('竞品|市场调研|市场分析|行业分析|对标'), generic: true },
  { name: '数据分析', pattern: any('数据分析|数据监控|指标|报表|看板|可视化|统计分析|数据清洗|sql|数据复盘|复盘'), generic: true },
  { name: '效果评估', pattern: any('效果评估|准确率|可用率|评估|验证|ab\\s*测试|a/b'), generic: true },
  { name: '跨团队协作', pattern: any('跨团队|跨部门|跨职能|协同|协调|沟通|拉通|推动|协作|资源'), generic: true },
  { name: '项目推进', pattern: any('项目管理|排期|里程碑|跟进|推进|推动落地|落地|交付'), generic: true },
  { name: '测试与验收', pattern: any('验收|测试|用例|质量管理|bug|稽查|质检') },
  { name: '用户反馈与迭代', pattern: any('用户反馈|客户反馈|反馈|迭代|体验优化|持续优化'), generic: true },
  { name: '上线与运营', pattern: any('上线|发布|投放|运营|推广|激励机制|活动'), generic: true },
  { name: '机器人', pattern: any('机器人|具身智能|人形|机械臂|灵巧手|智能装备|自动化设备') },
  { name: '工业现场', pattern: any('工业|产线|工厂|车间|上下料|分拣|搬运|装配|工位|一线|现场') },
  { name: '物流与履约', pattern: any('物流|仓储|(?<!数据)仓库|库区|分拨|中转|网点|履约|快递|收派|仓管|库龄|周转') },
  { name: '数据仓库与建模', pattern: any('数据仓库|数仓|维度建模|分层建模|宽表|事实表|维度表|缓慢变化维|拉链表|分桶|分区') },
  { name: '指标与报表', pattern: any('指标|口径|报表|看板|同比|环比|月结|统计|分类汇总|对账差异') },
  { name: '数据质量', pattern: any('数据质量|校验|巡检|一致性|主键|空值|重复率|守恒') },
  { name: '数据调度', pattern: any('调度|依赖|告警|任务失败|增量|重跑|批处理|全量重算') },
  { name: '查询与性能', pattern: any('查询|索引|倾斜|扫描|耗时|毫秒|响应时间|慢查询|窗口函数') },
  { name: '取数与自助', pattern: any('取数|查询模板|自助|参数化|模板化') },
  { name: '采购与供应链', pattern: any('采购|供应链|供应商|寻源|招标|比价|询价|结算|对账') },
  { name: '软硬件架构', pattern: any('软硬件|硬件|架构|嵌入式|传感|控制|系统集成|技术理解') },
  { name: '运筹与调度', pattern: any('运筹|调度|优化模型|路径规划|仿真|milp|算法') },
  { name: '强化学习', pattern: any('强化学习|马尔科夫|决策|\\brl\\b') },
  { name: '机器学习', pattern: any('机器学习|深度学习|图神经网络|神经网络|轨迹预测|时空|聚类') },
  { name: '编程工具', pattern: any('python|sql|excel|vba|脚本') },
  { name: 'ToB与售前', pattern: any('tob|b端|售前|解决方案|标书|投标|方案设计|项目建议书|技术演示|产品讲解') },
  { name: '客户沟通', pattern: any('客户|商户|用户沟通|拜访') },
  { name: '英语', pattern: any('英语|英文|english') },
  { name: '本科学历', pattern: any('本科') },
  { name: '硕士学历', pattern: any('硕士') },
  { name: '博士学历', pattern: any('博士') },
  { name: '计算机相关专业', pattern: any('计算机|电子|自动化|工业设计|智能交通|交通运输|物流工程') },
  { name: '规则与流程', pattern: any('规则|流程|清单|标准化|机制|口径'), generic: true },
  { name: '原型与演示', pattern: any('原型|demo|演示'), generic: true },
  { name: '路试与现场数据', pattern: any('运行数据|现场运行|跟踪|监测') },
  { name: '软性素质', pattern: any('抗压|解决问题|责任心|主动|学习能力|踏实|细心|积极|韧') },
];

/** "终端机器人" in a customer-service résumé is a chatbot, not a robot. */
const CHATBOT = /客服机器人|聊天机器人|对话机器人|终端机器人|问答机器人|智能问答机器人/;
const PHYSICAL_ROBOT = /工业|人形|具身|机械臂|灵巧手|硬件|上下料|搬运|分拣|产线|智能装备|实体|运动控制|导航/;

/** `name` for every concept whose pattern matches. Latin words must stand alone. */
export function conceptsOf(text: string): Set<string> {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const concept of CONCEPTS) {
    if (concept.pattern.test(lower)) found.add(concept.name);
  }
  if (found.has('机器人') && CHATBOT.test(lower) && !PHYSICAL_ROBOT.test(lower)) found.delete('机器人');
  return found;
}

export const GENERIC_CONCEPTS = new Set(CONCEPTS.filter((concept) => concept.generic).map((concept) => concept.name));
