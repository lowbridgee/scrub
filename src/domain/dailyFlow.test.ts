import { describe, expect, it } from 'vitest';
import { localDateKey, todayKey, type Clock } from '../date';
import type { DailySession, Task, Trickle } from '../types';
import { launchDestination, oldestActiveTrickle, recoveryTasks } from './dailyFlow';

const task = (values: Partial<Task> = {}): Task => ({
  id: 'task', title: 'Task', state: 'later', todayDate: null, todayOrder: null,
  source: 'later', createdAt: '2026-08-24T01:00:00.000Z', updatedAt: '2026-08-24T01:00:00.000Z',
  completedAt: null, deletedAt: null, ...values,
});
const session = (values: Partial<DailySession> = {}): DailySession => ({
  localDate: '2026-08-25', morningStartedAt: null, morningCompletedAt: null,
  eveningStartedAt: null, eveningCompletedAt: null, ...values,
});

describe('daily flow', () => {
  it('starts with onboarding and then Morning', () => {
    expect(launchDestination({ onboardingComplete: false, tasks: [], session: null, localDate: '2026-08-25' })).toBe('onboarding');
    expect(launchDestination({ onboardingComplete: true, tasks: [], session: null, localDate: '2026-08-25' })).toBe('morning');
  });

  it('puts Recovery ahead of Morning when old work remains', () => {
    const oldToday = task({ state: 'today', todayDate: '2026-08-24' });
    expect(recoveryTasks([oldToday], '2026-08-25')).toEqual([oldToday]);
    expect(launchDestination({ onboardingComplete: true, tasks: [oldToday], session: null, localDate: '2026-08-25' })).toBe('recovery');
  });

  it('opens Today only after Morning completes', () => {
    expect(launchDestination({ onboardingComplete: true, tasks: [], session: session({ morningCompletedAt: '2026-08-25T00:00:00Z' }), localDate: '2026-08-25' })).toBe('today');
  });

  it('recommends the least recently touched active Trickle', () => {
    const base: Omit<Trickle, 'id' | 'title'> = { nextStep: 'One step', status: 'active', lastTouchedAt: null, createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' };
    const first = { ...base, id: 'a', title: 'Never touched' };
    const newer = { ...base, id: 'b', title: 'Touched', lastTouchedAt: '2026-08-20T00:00:00Z' };
    const archived = { ...base, id: 'c', title: 'Archived', status: 'archived' as const };
    expect(oldestActiveTrickle([newer, archived, first])?.id).toBe('a');
  });

  it('allows local dates to be tested with a replaceable Clock', () => {
    const clock: Clock = { now: () => new Date(2026, 7, 26, 0, 1) };
    expect(todayKey(clock)).toBe(localDateKey(clock.now()));
    expect(todayKey(clock)).toBe('2026-08-26');
  });
});
