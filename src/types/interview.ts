export interface StretchInterviewItem {
  factId: string;
  section: string;
  group: string;
  depth: 'enrich' | 'elevate';
  original: string;
  finalText: string;
  elaboratedPoints: string[];
  defenseTip?: string;
  materialSnippets?: Array<{ id: string; title: string; positioning: string; snippet: string }>;
}

export interface InterviewerConfig {
  type: string;
  name: string;
  title: string;
  avatar: string;
  bio: string;
  style: string;
  focusAreas: string[];
  systemPrompt: string;
  personality: string;
  focusBullet?: { section?: string; group?: string; text: string };
  stretchFocus?: StretchInterviewItem[];
}

export type InterviewSessionStatus = 'preparing' | 'in_progress' | 'paused' | 'completed';
export type InterviewRoundStatus = 'pending' | 'in_progress' | 'completed' | 'skipped';
export type InterviewMessageRole = 'interviewer' | 'candidate' | 'system';

export interface InterviewSession {
  id: string;
  userId: string;
  resumeId: string | null;
  jobDescription: string;
  jobTitle: string;
  selectedInterviewers: InterviewerConfig[];
  currentRound: number;
  status: InterviewSessionStatus;
  rounds?: InterviewRound[];
  report?: InterviewReport | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface InterviewRound {
  id: string;
  sessionId: string;
  interviewerType: string;
  interviewerConfig: InterviewerConfig;
  sortOrder: number;
  status: InterviewRoundStatus;
  questionCount: number;
  maxQuestions: number;
  summary: RoundSummary | null;
  messages?: InterviewMessage[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface RoundSummary {
  score: number;
  feedback: string;
}

export interface InterviewMessageMetadata {
  marked?: boolean;
  hinted?: boolean;
  skipped?: boolean;
}

export interface InterviewMessage {
  id: string;
  roundId: string;
  role: InterviewMessageRole;
  content: string;
  metadata: InterviewMessageMetadata;
  createdAt: Date | string;
}

export interface DimensionScore {
  dimension: string;
  score: number;
  maxScore: number;
}

export type ScoreStatus = 'scored' | 'insufficient_evidence' | 'skipped' | 'not_asked';

export interface QuestionEvaluation {
  question: string;
  answerSummary: string;
  score: number | null;
  scoreStatus?: ScoreStatus;
  highlights: string[];
  weaknesses: string[];
  referenceTips: string;
  marked: boolean;
  hinted: boolean;
  skipped: boolean;
}

export interface RoundEvaluation {
  roundId: string;
  interviewerType: string;
  interviewerName: string;
  score: number | null;
  scoreStatus?: ScoreStatus;
  feedback: string;
  questions: QuestionEvaluation[];
}

export interface ImprovementItem {
  priority: 'high' | 'medium' | 'low';
  area: string;
  description: string;
  resources: string[];
}

export interface InterviewReport {
  id: string;
  sessionId: string;
  overallScore: number;
  dimensionScores: DimensionScore[];
  roundEvaluations: RoundEvaluation[];
  overallFeedback: string;
  improvementPlan: ImprovementItem[];
  createdAt: Date | string;
}

export interface CreateInterviewInput {
  jobDescription: string;
  jobTitle: string;
  resumeId?: string;
  interviewers: InterviewerConfig[];
}

export interface HistoryStats {
  sessions: {
    id: string;
    jobTitle: string;
    overallScore: number;
    dimensionScores: DimensionScore[];
    createdAt: string;
  }[];
}
