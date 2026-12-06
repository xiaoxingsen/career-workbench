'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Briefcase, CheckCircle2, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/routing';
import { post, request } from '@/lib/career/client';
import { emitSummaryRefresh } from '@/components/career/use-dirty-guard';
import { ReportOverview } from './report-overview';
import { RadarChart } from './radar-chart';
import { RoundEvaluation } from './round-evaluation';
import { ImprovementPlan } from './improvement-plan';
import { HistoryComparison } from './history-comparison';
import { ExportButtons } from './export-buttons';
import type { InterviewReport, InterviewSession, DimensionScore, RoundEvaluation as RoundEvalType, ImprovementItem } from '@/types/interview';

interface InterviewReportViewProps {
  report: InterviewReport;
  session: InterviewSession;
}

interface InterviewCareerContext {
  linked: boolean;
  jobId?: string;
  company?: string;
  title?: string;
  draftId?: string | null;
  finalId?: string | null;
  returnHref?: string;
}

export function InterviewReportView({ report, session }: InterviewReportViewProps) {
  const t = useTranslations('interview.report');
  const [careerCtx, setCareerCtx] = useState<InterviewCareerContext | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    request<InterviewCareerContext>(
      `/api/career/interview-context?sessionId=${encodeURIComponent(session.id)}`,
    )
      .then((res) => setCareerCtx(res))
      .catch(() => setCareerCtx(null));
  }, [session.id]);

  async function syncToWorkbench() {
    if (!careerCtx?.linked || syncing) return;
    setSyncing(true);
    try {
      const weaknessesFromRounds = (report.roundEvaluations as RoundEvalType[])
        .flatMap((r) => r.questions.flatMap((q) => q.weaknesses ?? []))
        .map((s) => s.trim())
        .filter(Boolean);
      const planItems = report.improvementPlan as ImprovementItem[];
      const weakPoints = (
        weaknessesFromRounds.length > 0
          ? weaknessesFromRounds
          : planItems.map((i) => `${i.area}：${i.description}`)
      ).slice(0, 6);
      const missingSkills = planItems
        .map((i) => i.area.trim())
        .filter(Boolean)
        .slice(0, 6);
      const reflections = `模拟面试综合得分 ${report.overallScore} 分。${(report.overallFeedback || '').slice(0, 200)}`;

      await post('/api/career/interview-context', {
        sessionId: session.id,
        weakPoints,
        missingSkills,
        reflections,
      });
      setSynced(true);
      emitSummaryRefresh();
      toast.success('已同步至投递台账复盘与技能成长清单');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步至工作台失败');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/interview">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t('backToLobby')}
            </Button>
          </Link>
          {careerCtx?.linked && (
            <Link href={careerCtx.returnHref || '/career/jobs'}>
              <Button variant="outline" size="sm">
                <Briefcase className="mr-1.5 h-3.5 w-3.5" />
                返回岗位工作台（{careerCtx.company} · {careerCtx.title}）
              </Button>
            </Link>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {careerCtx?.linked && (
            <Button
              size="sm"
              variant={synced ? 'outline' : 'default'}
              disabled={syncing || synced}
              onClick={() => void syncToWorkbench()}
            >
              {synced ? (
                <>
                  <CheckCircle2 className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                  已同步至求职台账 ✓
                </>
              ) : (
                <>
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                  {syncing ? '同步中…' : '一键同步薄弱项至投递复盘 & 技能成长'}
                </>
              )}
            </Button>
          )}
          <div className="hidden sm:flex">
            <ExportButtons report={report} session={session} />
          </div>
        </div>
      </div>

      <ReportOverview report={report} session={session} />
      <RadarChart dimensions={report.dimensionScores as DimensionScore[]} />

      <div className="space-y-4">
        <h3 className="text-lg font-semibold">{t('roundEvaluation')}</h3>
        {(report.roundEvaluations as RoundEvalType[]).map((evaluation, i) => (
          <RoundEvaluation key={i} evaluation={evaluation} />
        ))}
      </div>

      <ImprovementPlan items={report.improvementPlan as ImprovementItem[]} />
      <HistoryComparison currentReport={report} />
    </div>
  );
}
