export type TaskState = 'later' | 'today' | 'parking' | 'done' | 'deleted';
export type TaskSource = 'onboarding' | 'later' | 'parking';
export type DecisionPhase = 'onboarding' | 'morning' | 'midday' | 'evening' | 'recovery' | 'manual' | 'undo';
export type ReviewPhase = 'morning' | 'evening' | 'recovery';
export type TrickleStatus = 'active' | 'archived';
export type TouchMode = 'progress' | 'step_completed';

export interface Task {
  id: string;
  title: string;
  state: TaskState;
  todayDate: string | null;
  todayOrder: number | null;
  source: TaskSource;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  deletedAt: string | null;
}

export interface Decision {
  id: string;
  taskId: string;
  localDate: string;
  phase: DecisionPhase;
  fromState: TaskState;
  toState: TaskState;
  createdAt: string;
  revertsDecisionId: string | null;
  previousTodayDate: string | null;
  previousTodayOrder: number | null;
}

export interface DailySession {
  localDate: string;
  morningStartedAt: string | null;
  morningCompletedAt: string | null;
  eveningStartedAt: string | null;
  eveningCompletedAt: string | null;
}

export interface Trickle {
  id: string;
  title: string;
  nextStep: string | null;
  status: TrickleStatus;
  lastTouchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrickleTouch {
  id: string;
  trickleId: string;
  mode: TouchMode;
  previousNextStep: string | null;
  nextNextStep: string | null;
  note: string | null;
  touchedAt: string;
}

export interface TransitionOptions {
  phase: DecisionPhase;
  localDate: string;
  todayOrder?: number;
}
