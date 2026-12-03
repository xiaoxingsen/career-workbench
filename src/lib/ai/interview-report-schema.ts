import { z } from 'zod/v4';

export const scoreStatusSchema = z.enum([
  'scored',
  'insufficient_evidence',
  'skipped',
  'not_asked',
]);
export type ScoreStatus = z.infer<typeof scoreStatusSchema>;

// Lenient inner schemas — missing scores remain null instead of silently fabricating 3 or 0
const lenientQuestionEvaluationSchema = z.object({
  question: z.string().default(''),
  answerSummary: z.string().default(''),
  score: z.number().min(1).max(5).nullable().default(null),
  scoreStatus: scoreStatusSchema.optional(),
  highlights: z.array(z.string()).default([]),
  weaknesses: z.array(z.string()).default([]),
  referenceTips: z.string().default(''),
  marked: z.boolean().default(false),
  hinted: z.boolean().default(false),
  skipped: z.boolean().default(false),
});

const lenientRoundEvaluationSchema = z.object({
  roundId: z.string().default(''),
  interviewerType: z.string().default(''),
  interviewerName: z.string().default(''),
  score: z.number().min(0).max(100).nullable().default(null),
  scoreStatus: scoreStatusSchema.optional(),
  feedback: z.string().default(''),
  questions: z.array(lenientQuestionEvaluationSchema).default([]),
});

const lenientDimensionScoreSchema = z.object({
  dimension: z.string().default(''),
  score: z.number().min(0).max(100).default(0),
  maxScore: z.number().default(100),
});

const lenientImprovementItemSchema = z.object({
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
  area: z.string().default(''),
  description: z.string().default(''),
  resources: z.array(z.string()).default([]),
});

export const interviewReportSchema = z.object({
  overallScore: z.number().min(0).max(100).nullable().default(null),
  overallScoreStatus: scoreStatusSchema.optional(),
  dimensionScores: z.array(lenientDimensionScoreSchema).default([]),
  roundEvaluations: z.array(lenientRoundEvaluationSchema).default([]),
  overallFeedback: z.string().default(''),
  improvementPlan: z.array(lenientImprovementItemSchema).default([]),
});

export type InterviewReportOutput = z.infer<typeof interviewReportSchema>;

export function normalizeInterviewReport(report: InterviewReportOutput): InterviewReportOutput {
  const roundEvaluations = report.roundEvaluations.map((round) => {
    const questions = round.questions.map((q) => {
      const scoreStatus: ScoreStatus = q.skipped
        ? 'skipped'
        : q.score === null
          ? (q.scoreStatus ?? 'insufficient_evidence')
          : 'scored';
      return { ...q, scoreStatus };
    });
    const roundScoreStatus: ScoreStatus =
      round.score === null ? (round.scoreStatus ?? 'insufficient_evidence') : 'scored';
    return { ...round, scoreStatus: roundScoreStatus, questions };
  });

  const overallScoreStatus: ScoreStatus =
    report.overallScore === null
      ? (report.overallScoreStatus ?? 'insufficient_evidence')
      : 'scored';

  return {
    ...report,
    overallScoreStatus,
    roundEvaluations,
  };
}
