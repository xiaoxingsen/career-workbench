import { TEMPLATES, type Template } from '@/lib/constants';

export interface TemplateMeta {
  id: Template;
  label: string;
  group: '中文紧凑推荐' | '经典通用' | '技术工程' | '商务金融' | '创意设计' | '风格流派';
  compactFriendly?: boolean;
}

const LABELS: Record<Template, { label: string; group: TemplateMeta['group']; compactFriendly?: boolean }> = {
  classic: { label: '经典单栏', group: '中文紧凑推荐', compactFriendly: true },
  compact: { label: '极致紧凑', group: '中文紧凑推荐', compactFriendly: true },
  minimal: { label: '极简留白', group: '中文紧凑推荐', compactFriendly: true },
  modern: { label: '现代双色', group: '中文紧凑推荐', compactFriendly: true },
  clean: { label: '清爽排版', group: '中文紧凑推荐', compactFriendly: true },
  ats: { label: 'ATS 机筛友好', group: '中文紧凑推荐', compactFriendly: true },
  professional: { label: '专业商务', group: '中文紧凑推荐', compactFriendly: true },
  executive: { label: '资深管理', group: '中文紧凑推荐', compactFriendly: true },
  nordic: { label: '北欧极简', group: '中文紧凑推荐', compactFriendly: true },
  swiss: { label: '瑞士网格', group: '中文紧凑推荐', compactFriendly: true },
  'two-column': { label: '经典双栏', group: '经典通用' },
  academic: { label: '学术科研', group: '经典通用' },
  elegant: { label: '雅致衬线', group: '经典通用' },
  formal: { label: '正式公文', group: '经典通用' },
  euro: { label: '欧式标准', group: '经典通用' },
  bold: { label: '醒目标题', group: '经典通用' },
  timeline: { label: '时间轴履历', group: '经典通用' },
  developer: { label: '软件开发', group: '技术工程' },
  coder: { label: '暗夜代码风', group: '技术工程' },
  engineer: { label: '工程师', group: '技术工程' },
  scientist: { label: '算法/科研', group: '技术工程' },
  architect: { label: '系统架构', group: '技术工程' },
  corporate: { label: '大厂标准', group: '商务金融' },
  consultant: { label: '咨询顾问', group: '商务金融' },
  finance: { label: '金融投资', group: '商务金融' },
  legal: { label: '法务合规', group: '商务金融' },
  medical: { label: '医疗健康', group: '商务金融' },
  teacher: { label: '教育教研', group: '商务金融' },
  startup: { label: '创业团队', group: '商务金融' },
  creative: { label: '创意表达', group: '创意设计' },
  designer: { label: '设计师', group: '创意设计' },
  infographic: { label: '信息图表', group: '创意设计' },
  gradient: { label: '渐变视觉', group: '创意设计' },
  magazine: { label: '杂志版式', group: '创意设计' },
  artistic: { label: '艺术风格', group: '创意设计' },
  neon: { label: '霓虹暗色', group: '创意设计' },
  watercolor: { label: '水彩质感', group: '创意设计' },
  metro: { label: 'Metro 磁贴', group: '风格流派' },
  material: { label: 'Material 卡片', group: '风格流派' },
  blocks: { label: '色块分区', group: '风格流派' },
  retro: { label: '复古纸感', group: '风格流派' },
  japanese: { label: '日式精细', group: '风格流派' },
  berlin: { label: '柏林工业', group: '风格流派' },
  luxe: { label: '轻奢质感', group: '风格流派' },
  rose: { label: '柔和玫瑰', group: '风格流派' },
  sidebar: { label: '深色侧边栏', group: '风格流派' },
  card: { label: '模块化卡片', group: '风格流派' },
  zigzag: { label: '交错视觉', group: '风格流派' },
  ribbon: { label: '丝带页眉', group: '风格流派' },
  mosaic: { label: '拼图网格', group: '风格流派' },
};

export const TEMPLATE_GROUPS: TemplateMeta['group'][] = [
  '中文紧凑推荐',
  '经典通用',
  '技术工程',
  '商务金融',
  '创意设计',
  '风格流派',
];

export const ALL_TEMPLATES: TemplateMeta[] = TEMPLATES.map((id) => ({
  id,
  ...(LABELS[id] ?? { label: id, group: '经典通用' as const }),
}));

export function templateLabel(id: string): string {
  return LABELS[id as Template]?.label ?? id;
}
