import { isTauri, invoke } from '@tauri-apps/api/core';
import type { DecisionPhase, Task, TaskState } from '../types';

export interface TransitionPlan {
  todayDate: string | null;
  todayOrder: number | null;
  markCompleted: boolean;
  markDeleted: boolean;
}

const allowed = (from: TaskState, to: TaskState, phase: DecisionPhase) => {
  if (phase === 'morning') return from === 'later' && ['today', 'later', 'deleted'].includes(to);
  if (phase === 'midday') return from === 'parking' && to === 'today';
  if (phase === 'evening' || phase === 'recovery') return ['today', 'parking'].includes(from) && ['done', 'later', 'deleted'].includes(to);
  if (phase === 'manual' && from === 'today') return ['done', 'later', 'deleted'].includes(to);
  if (phase === 'manual' && from === 'parking') return ['later', 'deleted'].includes(to);
  if (phase === 'manual' && from === 'later') return to === 'deleted';
  return phase === 'undo' || phase === 'onboarding';
};

export const planTaskTransition = async ({ task, toState, phase, localDate, todayOrder }: { task: Task; toState: TaskState; phase: DecisionPhase; localDate: string; todayOrder?: number }): Promise<TransitionPlan> => {
  const input = {
    fromState: task.state,
    toState,
    phase,
    currentTodayDate: task.todayDate,
    currentTodayOrder: task.todayOrder,
    localDate,
    requestedTodayOrder: todayOrder ?? null,
  };
  if (isTauri()) return invoke<TransitionPlan>('plan_task_transition', { input });
  if (!allowed(task.state, toState, phase)) throw new Error(`Invalid ${phase} transition`);
  const [nextDate, nextOrder] = toState === 'today'
    ? [localDate, todayOrder ?? task.todayOrder]
    : task.state === 'today' && toState !== 'done'
      ? [null, null]
      : [task.todayDate, task.todayOrder];
  return { todayDate: nextDate, todayOrder: nextOrder, markCompleted: toState === 'done', markDeleted: toState === 'deleted' };
};
