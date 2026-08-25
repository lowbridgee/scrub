import { invoke, isTauri } from '@tauri-apps/api/core';
import Database from '@tauri-apps/plugin-sql';
import { nowIso } from './date';
import { planTaskTransition } from './services/taskDomain';
import type {
  DailySession,
  Decision,
  DecisionPhase,
  Task,
  TaskSource,
  TaskState,
  TouchMode,
  TransitionOptions,
  Trickle,
  TrickleStatus,
  TrickleTouch,
} from './types';

const uid = () => crypto.randomUUID();

export interface Repository {
  init(): Promise<void>;
  listTasks(): Promise<Task[]>;
  addTask(title: string, state: TaskState, source?: TaskSource): Promise<Task>;
  updateTaskTitle(id: string, title: string): Promise<void>;
  transitionTask(id: string, state: TaskState, options: TransitionOptions): Promise<Decision>;
  undoDecision(decisionId: string, localDate: string): Promise<Decision>;
  listDecisions(localDate?: string, phase?: DecisionPhase): Promise<Decision[]>;
  listMorningQueue(localDate: string): Promise<Task[]>;
  getSession(localDate: string): Promise<DailySession | null>;
  startSession(localDate: string, phase: 'morning' | 'evening'): Promise<void>;
  completeSession(localDate: string, phase: 'morning' | 'evening'): Promise<void>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  completeOnboarding(laterTitles: string[], direction: string, nextStep: string): Promise<void>;
  listTrickles(includeArchived?: boolean): Promise<Trickle[]>;
  addTrickle(title: string, nextStep: string): Promise<Trickle>;
  updateTrickle(id: string, title: string, nextStep: string | null): Promise<void>;
  setTrickleStatus(id: string, status: TrickleStatus): Promise<void>;
  touchTrickle(id: string, mode: TouchMode, nextStep?: string | null): Promise<void>;
  listTouches(trickleId: string): Promise<TrickleTouch[]>;
}

interface MemoryState {
  tasks: Task[];
  decisions: Decision[];
  sessions: DailySession[];
  settings: Record<string, string>;
  trickles: Trickle[];
  touches: TrickleTouch[];
}

const emptyState = (): MemoryState => ({
  tasks: [], decisions: [], sessions: [], settings: {}, trickles: [], touches: [],
});

export class MemoryRepository implements Repository {
  protected state: MemoryState;

  constructor(initial?: Partial<MemoryState>) {
    this.state = { ...emptyState(), ...initial };
  }

  async init() {}
  protected changed() {}

  async listTasks() {
    return [...this.state.tasks].sort((a, b) => {
      if (a.state === 'today' && b.state === 'today') return (a.todayOrder ?? 0) - (b.todayOrder ?? 0);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  async addTask(title: string, state: TaskState, source: TaskSource = state === 'parking' ? 'parking' : 'later') {
    const at = nowIso();
    const task: Task = {
      id: uid(), title, state, source, todayDate: null, todayOrder: null,
      createdAt: at, updatedAt: at, completedAt: null, deletedAt: null,
    };
    this.state.tasks.push(task); this.changed(); return { ...task };
  }

  async updateTaskTitle(id: string, title: string) {
    const task = this.state.tasks.find((item) => item.id === id);
    if (!task) throw new Error('Task not found');
    task.title = title; task.updatedAt = nowIso(); this.changed();
  }

  async transitionTask(id: string, state: TaskState, options: TransitionOptions) {
    const task = this.state.tasks.find((item) => item.id === id);
    if (!task) throw new Error('Task not found');
    const plan = await planTaskTransition({ task, toState: state, phase: options.phase, localDate: options.localDate, todayOrder: options.todayOrder });
    const fromState = task.state;
    const previousTodayDate = task.todayDate;
    const previousTodayOrder = task.todayOrder;
    const at = nowIso();
    task.state = state;
    task.updatedAt = at;
    task.completedAt = plan.markCompleted ? at : null;
    task.deletedAt = plan.markDeleted ? at : null;
    task.todayDate = plan.todayDate;
    task.todayOrder = plan.todayOrder;
    const decision: Decision = {
      id: uid(), taskId: id, localDate: options.localDate, phase: options.phase,
      fromState, toState: state, createdAt: at, revertsDecisionId: null,
      previousTodayDate, previousTodayOrder,
    };
    this.state.decisions.push(decision); this.changed(); return { ...decision };
  }

  async undoDecision(decisionId: string, localDate: string): Promise<Decision> {
    const original = this.state.decisions.find((item) => item.id === decisionId);
    if (!original) throw new Error('Decision not found');
    if (this.state.decisions.some((item) => item.revertsDecisionId === decisionId)) throw new Error('Decision already undone');
    const task = this.state.tasks.find((item) => item.id === original.taskId);
    if (!task) throw new Error('Task not found');
    const at = nowIso();
    const current = task.state;
    task.state = original.fromState;
    task.updatedAt = at;
    task.completedAt = original.fromState === 'done' ? at : null;
    task.deletedAt = original.fromState === 'deleted' ? at : null;
    task.todayDate = original.previousTodayDate;
    task.todayOrder = original.previousTodayOrder;
    const undo: Decision = {
      id: uid(), taskId: task.id, localDate, phase: 'undo', fromState: current,
      toState: original.fromState, createdAt: at, revertsDecisionId: decisionId,
      previousTodayDate: null, previousTodayOrder: null,
    };
    this.state.decisions.push(undo); this.changed(); return { ...undo };
  }

  async listDecisions(localDate?: string, phase?: DecisionPhase) {
    return this.state.decisions
      .filter((item) => (!localDate || item.localDate === localDate) && (!phase || item.phase === phase))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listMorningQueue(localDate: string) {
    const reverted = new Set(this.state.decisions.filter((item) => item.revertsDecisionId).map((item) => item.revertsDecisionId));
    const decided = new Set(this.state.decisions
      .filter((item) => item.localDate === localDate && item.phase === 'morning' && !reverted.has(item.id))
      .map((item) => item.taskId));
    return this.state.tasks.filter((item) => item.state === 'later' && !decided.has(item.id));
  }

  async getSession(localDate: string) {
    return this.state.sessions.find((item) => item.localDate === localDate) ?? null;
  }

  private ensureSession(localDate: string) {
    let session = this.state.sessions.find((item) => item.localDate === localDate);
    if (!session) {
      session = { localDate, morningStartedAt: null, morningCompletedAt: null, eveningStartedAt: null, eveningCompletedAt: null };
      this.state.sessions.push(session);
    }
    return session;
  }

  async startSession(localDate: string, phase: 'morning' | 'evening') {
    const session = this.ensureSession(localDate);
    const key = phase === 'morning' ? 'morningStartedAt' : 'eveningStartedAt';
    session[key] ??= nowIso(); this.changed();
  }

  async completeSession(localDate: string, phase: 'morning' | 'evening') {
    const session = this.ensureSession(localDate);
    if (phase === 'morning') { session.morningStartedAt ??= nowIso(); session.morningCompletedAt = nowIso(); }
    else { session.eveningStartedAt ??= nowIso(); session.eveningCompletedAt = nowIso(); }
    this.changed();
  }

  async getSetting(key: string) { return this.state.settings[key] ?? null; }
  async setSetting(key: string, value: string) { this.state.settings[key] = value; this.changed(); }

  async completeOnboarding(laterTitles: string[], direction: string, nextStep: string) {
    if (this.state.settings.onboarding_complete === 'true') return;
    const at = nowIso();
    for (const title of laterTitles) {
      this.state.tasks.push({
        id: uid(), title, state: 'later', source: 'onboarding', todayDate: null, todayOrder: null,
        createdAt: at, updatedAt: at, completedAt: null, deletedAt: null,
      });
    }
    this.state.trickles.push({
      id: uid(), title: direction, nextStep, status: 'active', lastTouchedAt: null,
      createdAt: at, updatedAt: at,
    });
    this.state.settings.onboarding_complete = 'true';
    this.changed();
  }

  async listTrickles(includeArchived = false) {
    return this.state.trickles
      .filter((item) => includeArchived || item.status === 'active')
      .sort((a, b) => {
        if (!a.lastTouchedAt && b.lastTouchedAt) return -1;
        if (a.lastTouchedAt && !b.lastTouchedAt) return 1;
        return (a.lastTouchedAt ?? a.createdAt).localeCompare(b.lastTouchedAt ?? b.createdAt);
      });
  }

  async addTrickle(title: string, nextStep: string): Promise<Trickle> {
    const at = nowIso();
    const trickle: Trickle = { id: uid(), title, nextStep, status: 'active', lastTouchedAt: null, createdAt: at, updatedAt: at };
    this.state.trickles.push(trickle); this.changed(); return { ...trickle };
  }

  async updateTrickle(id: string, title: string, nextStep: string | null) {
    const trickle = this.state.trickles.find((item) => item.id === id);
    if (!trickle) throw new Error('Trickle not found');
    trickle.title = title; trickle.nextStep = nextStep; trickle.updatedAt = nowIso(); this.changed();
  }

  async setTrickleStatus(id: string, status: TrickleStatus) {
    const trickle = this.state.trickles.find((item) => item.id === id);
    if (!trickle) throw new Error('Trickle not found');
    trickle.status = status; trickle.updatedAt = nowIso(); this.changed();
  }

  async touchTrickle(id: string, mode: TouchMode, nextStep?: string | null) {
    const trickle = this.state.trickles.find((item) => item.id === id);
    if (!trickle) throw new Error('Trickle not found');
    const at = nowIso();
    const previous = trickle.nextStep;
    if (mode === 'step_completed') trickle.nextStep = nextStep ?? null;
    trickle.lastTouchedAt = at; trickle.updatedAt = at;
    this.state.touches.push({
      id: uid(), trickleId: id, mode, previousNextStep: previous,
      nextNextStep: mode === 'step_completed' ? (nextStep ?? null) : previous,
      note: null, touchedAt: at,
    });
    this.changed();
  }

  async listTouches(trickleId: string) {
    return this.state.touches.filter((item) => item.trickleId === trickleId).sort((a, b) => b.touchedAt.localeCompare(a.touchedAt));
  }
}

class LocalRepository extends MemoryRepository {
  private readonly key = 'scrub-state-v2';
  async init() {
    const raw = localStorage.getItem(this.key);
    if (raw) this.state = { ...emptyState(), ...JSON.parse(raw) };
  }
  protected changed() { localStorage.setItem(this.key, JSON.stringify(this.state)); }
}

type Row = Record<string, string | number | null>;

export interface AtomicPersistence {
  transitionTask(input: {
    taskId: string; toState: TaskState; phase: DecisionPhase; localDate: string;
    requestedTodayOrder: number | null; decisionId: string; at: string;
  }): Promise<Decision>;
  undoDecision(input: { decisionId: string; undoId: string; localDate: string; at: string }): Promise<Decision>;
  touchTrickle(input: { trickleId: string; touchId: string; mode: TouchMode; nextStep: string | null; at: string }): Promise<void>;
  completeOnboarding(input: { tasks: Array<{ id: string; title: string }>; trickleId: string; direction: string; nextStep: string; at: string }): Promise<void>;
}

const tauriAtomicPersistence: AtomicPersistence = {
  transitionTask: (input) => invoke('transition_task_atomic', { input }),
  undoDecision: (input) => invoke('undo_decision_atomic', { input }),
  touchTrickle: (input) => invoke('touch_trickle_atomic', { input }),
  completeOnboarding: (input) => invoke('complete_onboarding_atomic', { input }),
};

export class SqliteRepository implements Repository {
  private db!: Database;
  private readonly atomic: AtomicPersistence;

  constructor(database?: Database, atomic: AtomicPersistence = tauriAtomicPersistence) {
    if (database) this.db = database;
    this.atomic = atomic;
  }

  async init() { if (!this.db) this.db = await Database.load('sqlite:scrub.db'); }

  private mapTask(row: Row): Task {
    return {
      id: String(row.id), title: String(row.title), state: row.state as TaskState,
      todayDate: row.today_date as string | null, todayOrder: row.today_order as number | null,
      source: row.source as TaskSource, createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      completedAt: row.completed_at as string | null, deletedAt: row.deleted_at as string | null,
    };
  }

  private mapDecision(row: Row): Decision {
    return {
      id: String(row.id), taskId: String(row.task_id), localDate: String(row.local_date),
      phase: row.phase as DecisionPhase, fromState: row.from_state as TaskState, toState: row.to_state as TaskState,
      createdAt: String(row.created_at), revertsDecisionId: row.reverts_decision_id as string | null,
      previousTodayDate: row.previous_today_date as string | null,
      previousTodayOrder: row.previous_today_order as number | null,
    };
  }

  async listTasks() {
    const rows = await this.db.select<Row[]>('SELECT * FROM tasks ORDER BY CASE WHEN state = \'today\' THEN 0 ELSE 1 END, today_order, updated_at DESC');
    return rows.map((row) => this.mapTask(row));
  }

  async addTask(title: string, state: TaskState, source: TaskSource = state === 'parking' ? 'parking' : 'later') {
    const id = uid(); const at = nowIso();
    await this.db.execute('INSERT INTO tasks (id,title,state,today_date,today_order,source,created_at,updated_at,completed_at,deleted_at) VALUES (?,?,?,NULL,NULL,?,?,?,NULL,NULL)', [id, title, state, source, at, at]);
    return { id, title, state, todayDate: null, todayOrder: null, source, createdAt: at, updatedAt: at, completedAt: null, deletedAt: null };
  }

  async updateTaskTitle(id: string, title: string) {
    await this.db.execute('UPDATE tasks SET title=?, updated_at=?, revision=revision+1 WHERE id=?', [title, nowIso(), id]);
  }

  async transitionTask(id: string, state: TaskState, options: TransitionOptions) {
    return this.atomic.transitionTask({
      taskId: id, toState: state, phase: options.phase, localDate: options.localDate,
      requestedTodayOrder: options.todayOrder ?? null, decisionId: uid(), at: nowIso(),
    });
  }

  async undoDecision(decisionId: string, localDate: string): Promise<Decision> {
    return this.atomic.undoDecision({ decisionId, undoId: uid(), localDate, at: nowIso() });
  }

  async listDecisions(localDate?: string, phase?: DecisionPhase) {
    const clauses: string[] = []; const args: string[] = [];
    if (localDate) { clauses.push('local_date=?'); args.push(localDate); }
    if (phase) { clauses.push('phase=?'); args.push(phase); }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.db.select<Row[]>(`SELECT * FROM decisions${where} ORDER BY created_at DESC`, args);
    return rows.map((row) => this.mapDecision(row));
  }

  async listMorningQueue(localDate: string) {
    const rows = await this.db.select<Row[]>(`SELECT t.* FROM tasks t WHERE t.state='later' AND NOT EXISTS (
      SELECT 1 FROM decisions d WHERE d.task_id=t.id AND d.local_date=? AND d.phase='morning'
      AND NOT EXISTS (SELECT 1 FROM decisions u WHERE u.reverts_decision_id=d.id)
    ) ORDER BY t.created_at`, [localDate]);
    return rows.map((row) => this.mapTask(row));
  }

  async getSession(localDate: string) {
    const rows = await this.db.select<Row[]>('SELECT * FROM daily_sessions WHERE local_date=?', [localDate]);
    if (!rows[0]) return null;
    const row = rows[0];
    return { localDate: String(row.local_date), morningStartedAt: row.morning_started_at as string | null, morningCompletedAt: row.morning_completed_at as string | null, eveningStartedAt: row.evening_started_at as string | null, eveningCompletedAt: row.evening_completed_at as string | null };
  }

  async startSession(localDate: string, phase: 'morning' | 'evening') {
    await this.db.execute('INSERT OR IGNORE INTO daily_sessions (local_date) VALUES (?)', [localDate]);
    const column = phase === 'morning' ? 'morning_started_at' : 'evening_started_at';
    await this.db.execute(`UPDATE daily_sessions SET ${column}=COALESCE(${column},?) WHERE local_date=?`, [nowIso(), localDate]);
  }

  async completeSession(localDate: string, phase: 'morning' | 'evening') {
    await this.startSession(localDate, phase);
    const column = phase === 'morning' ? 'morning_completed_at' : 'evening_completed_at';
    await this.db.execute(`UPDATE daily_sessions SET ${column}=? WHERE local_date=?`, [nowIso(), localDate]);
  }

  async getSetting(key: string) {
    const rows = await this.db.select<Row[]>('SELECT value FROM app_settings WHERE key=?', [key]);
    return rows[0] ? String(rows[0].value) : null;
  }
  async setSetting(key: string, value: string) {
    await this.db.execute('INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value]);
  }
  async completeOnboarding(laterTitles: string[], direction: string, nextStep: string) {
    await this.atomic.completeOnboarding({
      tasks: laterTitles.map((title) => ({ id: uid(), title })),
      trickleId: uid(), direction, nextStep, at: nowIso(),
    });
  }

  async listTrickles(includeArchived = false) {
    const rows = await this.db.select<Row[]>(`SELECT * FROM trickles ${includeArchived ? '' : "WHERE status='active'"} ORDER BY CASE WHEN last_touched_at IS NULL THEN 0 ELSE 1 END, last_touched_at, created_at`);
    return rows.map((row) => ({ id: String(row.id), title: String(row.title), nextStep: row.next_step as string | null, status: row.status as TrickleStatus, lastTouchedAt: row.last_touched_at as string | null, createdAt: String(row.created_at), updatedAt: String(row.updated_at) }));
  }

  async addTrickle(title: string, nextStep: string): Promise<Trickle> {
    const id = uid(); const at = nowIso();
    await this.db.execute('INSERT INTO trickles (id,title,next_step,status,last_touched_at,created_at,updated_at) VALUES (?,?,?,\'active\',NULL,?,?)', [id, title, nextStep, at, at]);
    return { id, title, nextStep, status: 'active', lastTouchedAt: null, createdAt: at, updatedAt: at };
  }

  async updateTrickle(id: string, title: string, nextStep: string | null) {
    await this.db.execute('UPDATE trickles SET title=?,next_step=?,updated_at=?,revision=revision+1 WHERE id=?', [title, nextStep, nowIso(), id]);
  }
  async setTrickleStatus(id: string, status: TrickleStatus) {
    await this.db.execute('UPDATE trickles SET status=?,updated_at=?,revision=revision+1 WHERE id=?', [status, nowIso(), id]);
  }

  async touchTrickle(id: string, mode: TouchMode, nextStep?: string | null) {
    await this.atomic.touchTrickle({ trickleId: id, touchId: uid(), mode, nextStep: nextStep ?? null, at: nowIso() });
  }

  async listTouches(trickleId: string) {
    const rows = await this.db.select<Row[]>('SELECT * FROM trickle_touches WHERE trickle_id=? ORDER BY touched_at DESC', [trickleId]);
    return rows.map((row) => ({ id: String(row.id), trickleId: String(row.trickle_id), mode: row.mode as TouchMode, previousNextStep: row.previous_next_step as string | null, nextNextStep: row.next_next_step as string | null, note: row.note as string | null, touchedAt: String(row.touched_at) }));
  }
}

let repository: Repository | null = null;
export const resetRepositoryForTests = () => { repository = null; };
export const setRepositoryForTests = (next: Repository) => { repository = next; };
export const getRepository = async () => {
  if (repository) return repository;
  const next = isTauri() ? new SqliteRepository() : new LocalRepository();
  await next.init();
  repository = next;
  return next;
};
