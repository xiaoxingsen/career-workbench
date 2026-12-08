export type VaultUploadRole = 'master_resume' | 'verified_work' | 'domain_study';

const RESUME_NAME_RE = /简历|resume|\bcv\b|个人履历/i;
const RESUME_EXCLUDE_RE = /评估表|面试|手册|问答|调研/i;
const DOMAIN_STUDY_NAME_RE =
  /调研|竞品|论文|解读|行业|面试|手册|问答|参考|蓝本|模板|案例_|对标|学习地图|职责拆解/i;

/**
 * Classifies an incoming vault file into master resume, verified work material,
 * or domain study reference based on filename and optional text preview.
 */
export function classifyVaultFile(filename: string, textSample = ''): VaultUploadRole {
  const name = filename.trim();
  if (RESUME_NAME_RE.test(name) && !RESUME_EXCLUDE_RE.test(name)) {
    return 'master_resume';
  }
  if (textSample.trim()) {
    const sample = textSample.slice(0, 3000);
    const hits = [
      /教育背景|教育经历|学历/.test(sample),
      /工作经历|实习经历|任职经历/.test(sample),
      /专业技能|个人简介|自我评价|核心技能/.test(sample),
      /项目经历|项目经验/.test(sample),
    ].filter(Boolean).length;
    if (hits >= 3 && !DOMAIN_STUDY_NAME_RE.test(name)) {
      return 'master_resume';
    }
  }
  if (DOMAIN_STUDY_NAME_RE.test(name)) {
    return 'domain_study';
  }
  return 'verified_work';
}
