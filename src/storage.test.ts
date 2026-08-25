import { describe, expect, it, vi } from 'vitest';
import type Database from '@tauri-apps/plugin-sql';
import { MemoryRepository, SqliteRepository, type AtomicPersistence } from './storage';
import type { Decision } from './types';

const decision = (values: Partial<Decision> = {}): Decision => ({
  id: 'decision', taskId: 'task', localDate: '2026-08-25', phase: 'morning',
  fromState: 'later', toState: 'today', createdAt: '2026-08-25T00:00:00.000Z',
  revertsDecisionId: null, previousTodayDate: null, previousTodayOrder: null, ...values,
});

const atomicBridge = (transitionTask = vi.fn(async () => decision())): AtomicPersistence => ({
  transitionTask,
  undoDecision: vi.fn(async () => decision({ phase: 'undo', revertsDecisionId: 'decision' })),
  touchTrickle: vi.fn(async () => undefined),
  completeOnboarding: vi.fn(async () => undefined),
});

describe('task transitions', () => {
  it('delegates compound writes to one atomic Rust command', async () => {
    const statements: string[] = [];
    const database = {
      select: async () => [{
        id: 'task', title: 'Write notes', state: 'later', today_date: null, today_order: null,
        source: 'later', created_at: '2026-08-25T00:00:00.000Z', updated_at: '2026-08-25T00:00:00.000Z',
        completed_at: null, deleted_at: null,
      }],
      execute: async (query: string) => { statements.push(query); return { rowsAffected: 1, lastInsertId: 0 }; },
    } as unknown as Database;
    const transitionTask = vi.fn(async () => decision());
    const repo = new SqliteRepository(database, atomicBridge(transitionTask));

    await repo.transitionTask('task', 'today', { phase: 'morning', localDate: '2026-08-25', todayOrder: 0 });

    expect(statements).toHaveLength(0);
    expect(transitionTask).toHaveBeenCalledOnce();
    expect(transitionTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task', toState: 'today' }));
  });

  it('moves Later through Morning and does not show a Later decision twice that day', async () => {
    const repo = new MemoryRepository(); const task = await repo.addTask('Write notes', 'later');
    const decision = await repo.transitionTask(task.id, 'later', { phase: 'morning', localDate: '2026-08-25' });
    expect(await repo.listMorningQueue('2026-08-25')).toHaveLength(0);
    await repo.undoDecision(decision.id, '2026-08-25');
    expect(await repo.listMorningQueue('2026-08-25')).toHaveLength(1);
  });

  it('soft deletes in Morning and can undo it', async () => {
    const repo = new MemoryRepository(); const task = await repo.addTask('Old task', 'later');
    const decision = await repo.transitionTask(task.id, 'deleted', { phase: 'morning', localDate: '2026-08-25' });
    expect((await repo.listTasks())[0].deletedAt).not.toBeNull();
    await repo.undoDecision(decision.id, '2026-08-25');
    expect((await repo.listTasks())[0].state).toBe('later');
  });

  it('records Today completion and returning to Later', async () => {
    const repo = new MemoryRepository(); const first = await repo.addTask('Finish', 'later'); const second = await repo.addTask('Return', 'later');
    await repo.transitionTask(first.id, 'today', { phase: 'morning', localDate: '2026-08-25', todayOrder: 0 });
    await repo.transitionTask(first.id, 'done', { phase: 'manual', localDate: '2026-08-25' });
    await repo.transitionTask(second.id, 'today', { phase: 'morning', localDate: '2026-08-25', todayOrder: 1 });
    await repo.transitionTask(second.id, 'later', { phase: 'manual', localDate: '2026-08-25' });
    const states = (await repo.listTasks()).map((item) => item.state);
    expect(states).toContain('done'); expect(states).toContain('later');
  });

  it('restores the original Today date and order when a decision is undone', async () => {
    const repo = new MemoryRepository();
    const task = await repo.addTask('Return', 'later');
    await repo.transitionTask(task.id, 'today', { phase: 'morning', localDate: '2026-08-25', todayOrder: 3 });
    const moved = await repo.transitionTask(task.id, 'later', { phase: 'manual', localDate: '2026-08-25' });
    await repo.undoDecision(moved.id, '2026-08-25');
    expect((await repo.listTasks())[0]).toMatchObject({ state: 'today', todayDate: '2026-08-25', todayOrder: 3 });
  });

  it('completes onboarding only once', async () => {
    const repo = new MemoryRepository();
    await repo.completeOnboarding(['First'], 'Write', 'Draft three lines');
    await repo.completeOnboarding(['First'], 'Write', 'Draft three lines');
    expect(await repo.listTasks()).toHaveLength(1);
    expect(await repo.listTrickles()).toHaveLength(1);
  });

  it('captures Parking and records an explicit midday override', async () => {
    const repo = new MemoryRepository(); const parking = await repo.addTask('Urgent interrupt', 'parking');
    expect(parking.state).toBe('parking');
    await repo.transitionTask(parking.id, 'today', { phase: 'midday', localDate: '2026-08-25' });
    expect((await repo.listDecisions('2026-08-25', 'midday'))[0].toState).toBe('today');
  });

  it('closes Evening without generating tomorrow Today', async () => {
    const repo = new MemoryRepository(); const task = await repo.addTask('Unfinished', 'later');
    await repo.transitionTask(task.id, 'today', { phase: 'morning', localDate: '2026-08-25' });
    await repo.transitionTask(task.id, 'later', { phase: 'evening', localDate: '2026-08-25' });
    await repo.completeSession('2026-08-25', 'evening');
    expect((await repo.listTasks()).filter((item) => item.state === 'today' && item.todayDate === '2026-08-26')).toHaveLength(0);
  });
});

describe('Trickles', () => {
  it('keeps the next step for progress and records a completed step with the next one', async () => {
    const repo = new MemoryRepository(); const trickle = await repo.addTrickle('Write', 'Draft three lines');
    await repo.touchTrickle(trickle.id, 'progress');
    expect((await repo.listTrickles())[0].nextStep).toBe('Draft three lines');
    await repo.touchTrickle(trickle.id, 'step_completed', 'Make an outline');
    expect((await repo.listTrickles())[0].nextStep).toBe('Make an outline');
    expect((await repo.listTouches(trickle.id)).map((touch) => touch.mode)).toContain('step_completed');
  });

  it('excludes archived Trickles', async () => {
    const repo = new MemoryRepository(); const trickle = await repo.addTrickle('Music', 'Open the project');
    await repo.setTrickleStatus(trickle.id, 'archived');
    expect(await repo.listTrickles()).toHaveLength(0);
  });
});
