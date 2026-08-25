import { isTauri, invoke } from '@tauri-apps/api/core';
import { localDateFromIso } from '../date';
import type { DailySession, Task, Trickle } from '../types';

export type LaunchDestination = 'onboarding' | 'recovery' | 'morning' | 'today';

export const recoveryTasks = (tasks: Task[], localDate: string) =>
  tasks.filter((task) => {
    if (task.state === 'today') return !task.todayDate || task.todayDate < localDate;
    if (task.state === 'parking') return localDateFromIso(task.createdAt) < localDate;
    return false;
  });

export const launchDestination = ({
  onboardingComplete,
  tasks,
  session,
  localDate,
}: {
  onboardingComplete: boolean;
  tasks: Task[];
  session: DailySession | null;
  localDate: string;
}): LaunchDestination => {
  if (!onboardingComplete) return 'onboarding';
  if (recoveryTasks(tasks, localDate).length > 0) return 'recovery';
  if (!session?.morningCompletedAt) return 'morning';
  return 'today';
};

export const resolveLaunchDestination = async (input: {
  onboardingComplete: boolean;
  tasks: Task[];
  session: DailySession | null;
  localDate: string;
}): Promise<LaunchDestination> => {
  if (!isTauri()) return launchDestination(input);
  return invoke<LaunchDestination>('resolve_daily_destination', {
    input: {
      onboardingComplete: input.onboardingComplete,
      tasks: input.tasks.map((task) => ({
        state: task.state,
        todayDate: task.todayDate,
        createdLocalDate: localDateFromIso(task.createdAt),
      })),
      morningCompleted: Boolean(input.session?.morningCompletedAt),
      localDate: input.localDate,
    },
  });
};

export const oldestActiveTrickle = (trickles: Trickle[]) =>
  trickles
    .filter((trickle) => trickle.status === 'active' && trickle.nextStep)
    .sort((a, b) => {
      if (!a.lastTouchedAt && b.lastTouchedAt) return -1;
      if (a.lastTouchedAt && !b.lastTouchedAt) return 1;
      return (a.lastTouchedAt ?? a.createdAt).localeCompare(b.lastTouchedAt ?? b.createdAt);
    })[0] ?? null;
