import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { register, unregister } from '@tauri-apps/plugin-global-shortcut';
import { humanDate, isTodayIso, relativeTouch, todayKey } from './date';
import { oldestActiveTrickle, recoveryTasks, resolveLaunchDestination } from './domain/dailyFlow';
import { getRepository, type Repository } from './storage';
import type { DailySession, Decision, Task, TaskState, Trickle, TrickleTouch } from './types';

type View = 'onboarding' | 'today' | 'morning' | 'later' | 'parking' | 'trickles' | 'evening' | 'recovery';

const nav: Array<{ id: View; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'morning', label: 'Morning' },
  { id: 'later', label: 'Later' },
  { id: 'parking', label: 'Parking' },
  { id: 'trickles', label: 'Trickles' },
  { id: 'evening', label: 'Evening' },
];

function App() {
  const [repo, setRepo] = useState<Repository | null>(null);
  const [view, setView] = useState<View>('today');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [trickles, setTrickles] = useState<Trickle[]>([]);
  const [session, setSession] = useState<DailySession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shortcutWarning, setShortcutWarning] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [captureNonce, setCaptureNonce] = useState(0);

  const refresh = useCallback(async (current?: Repository) => {
    const active = current ?? repo;
    if (!active) return;
    const [nextTasks, nextTrickles, nextSession] = await Promise.all([
      active.listTasks(), active.listTrickles(), active.getSession(todayKey()),
    ]);
    setTasks(nextTasks); setTrickles(nextTrickles); setSession(nextSession);
  }, [repo]);

  const boot = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const active = await getRepository();
      const localDate = todayKey();
      const [nextTasks, nextTrickles, nextSession, onboarded] = await Promise.all([
        active.listTasks(), active.listTrickles(), active.getSession(localDate), active.getSetting('onboarding_complete'),
      ]);
      const destination = await resolveLaunchDestination({ onboardingComplete: onboarded === 'true', tasks: nextTasks, session: nextSession, localDate });
      setRepo(active); setTasks(nextTasks); setTrickles(nextTrickles); setSession(nextSession);
      setView(destination);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void boot(); }, [boot]);

  useEffect(() => {
    let localDate = todayKey();
    const checkDate = () => {
      const nextDate = todayKey();
      if (nextDate === localDate) return;
      localDate = nextDate;
      void boot();
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') checkDate(); };
    const timer = window.setInterval(checkDate, 60_000);
    window.addEventListener('focus', checkDate);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkDate);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [boot]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    void (async () => {
      try {
        await register('Alt+Space', async (event) => {
          if (event.state !== 'Pressed') return;
          const win = getCurrentWindow();
          await win.show(); await win.setFocus();
          setView('parking'); setCaptureNonce((value) => value + 1);
        });
        if (disposed) await unregister('Alt+Space');
      } catch {
        setShortcutWarning('⌥ Space を登録できませんでした。Parking はナビゲーションから利用できます。');
      }
    })();
    return () => { disposed = true; void unregister('Alt+Space').catch(() => undefined); };
  }, []);

  const counts = useMemo(() => ({
    today: tasks.filter((task) => task.state === 'today').length,
    later: tasks.filter((task) => task.state === 'later').length,
    parking: tasks.filter((task) => task.state === 'parking').length,
  }), [tasks]);
  const reportedRepo = useMemo(() => repo ? reportRepositoryErrors(repo, setOperationError) : null, [repo]);

  if (loading) return <div className="boot">SCRUB</div>;
  if (error || !repo || !reportedRepo) return <FatalError message={error ?? 'データベースを開けませんでした。'} retry={boot} />;
  if (view === 'onboarding') return <Onboarding repo={reportedRepo} refresh={refresh} finish={() => setView('morning')} />;

  const stale = recoveryTasks(tasks, todayKey());
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div>
          <div className="brand">SCRUB</div>
          <div className="date">{humanDate()}</div>
          <nav>
            {nav.map((item) => (
              <button key={item.id} className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => setView(item.id)}>
                <span>{item.label}</span>
                <span className="nav-meta">
                  {item.id === 'today' && counts.today}
                  {item.id === 'later' && counts.later}
                  {item.id === 'parking' && counts.parking}
                  {item.id === 'trickles' && trickles.length}
                  {item.id === 'morning' && (session?.morningCompletedAt ? '✓' : '•')}
                  {item.id === 'evening' && (session?.eveningCompletedAt ? '✓' : '')}
                </span>
              </button>
            ))}
          </nav>
        </div>
        <div className="sidebar-footer">
          <div className="shortcut"><kbd>⌥</kbd><kbd>Space</kbd><span>Parking</span></div>
          <div className="principle">Keep what matters.<br/>Scrub the rest.</div>
        </div>
      </aside>

      <main className="main">
        {shortcutWarning && <div className="warning-banner">{shortcutWarning}<button onClick={() => setShortcutWarning(null)}>閉じる</button></div>}
        <MutationError message={operationError} clear={() => setOperationError(null)}/>
        {stale.length > 0 && view !== 'recovery' && <button className="recovery-banner" onClick={() => setView('recovery')}>前日以前の未整理が {stale.length} 件あります。Recovery Review を先に行う →</button>}
        {view === 'today' && <TodayView repo={reportedRepo} tasks={tasks} trickles={trickles} session={session} refresh={refresh} navigate={setView} />}
        {view === 'morning' && <MorningView repo={reportedRepo} session={session} refresh={refresh} goToday={() => setView('today')} />}
        {view === 'later' && <LaterView repo={reportedRepo} tasks={tasks} refresh={refresh} />}
        {view === 'parking' && <ParkingView key={captureNonce} repo={reportedRepo} tasks={tasks} refresh={refresh} />}
        {view === 'trickles' && <TricklesView repo={reportedRepo} trickles={trickles} refresh={refresh} />}
        {view === 'evening' && <ReviewView phase="evening" repo={reportedRepo} tasks={tasks} refresh={refresh} done={() => setView('today')} />}
        {view === 'recovery' && <ReviewView phase="recovery" repo={reportedRepo} tasks={stale} refresh={refresh} done={() => setView(session?.morningCompletedAt ? 'today' : 'morning')} />}
      </main>
    </div>
  );
}

function reportRepositoryErrors(repo: Repository, report: (message: string) => void): Repository {
  return new Proxy(repo, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        try {
          return await value.apply(target, args);
        } catch (cause) {
          report(cause instanceof Error ? cause.message : String(cause));
          throw cause;
        }
      };
    },
  });
}

function Header({ eyebrow, title, note }: { eyebrow: string; title: string; note?: string }) {
  return <header className="page-header"><div className="eyebrow">{eyebrow}</div><h1>{title}</h1>{note && <p>{note}</p>}</header>;
}

function useMutationGuard() {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const run = useCallback(async (operation: () => Promise<void>) => {
    if (locked.current) return false;
    locked.current = true;
    setPending(true);
    setMutationError(null);
    try {
      await operation();
      return true;
    } catch (cause) {
      setMutationError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }, []);
  return { pending, mutationError, clearMutationError: () => setMutationError(null), run };
}

function MutationError({ message, clear }: { message: string | null; clear: () => void }) {
  if (!message) return null;
  return <div className="mutation-error" role="alert"><span>保存できませんでした: {message}</span><button onClick={clear}>閉じる</button></div>;
}

function Onboarding({ repo, refresh, finish }: { repo: Repository; refresh: () => Promise<void>; finish: () => void }) {
  const [step, setStep] = useState(1);
  const [later, setLater] = useState(['', '', '']);
  const [direction, setDirection] = useState('');
  const [tinyStep, setTinyStep] = useState('');
  const { pending, mutationError, clearMutationError, run } = useMutationGuard();
  const canContinue = later.some((value) => value.trim());
  const complete = async (event: FormEvent) => {
    event.preventDefault();
    await run(async () => {
      await repo.completeOnboarding(later.map((value) => value.trim()).filter(Boolean), direction.trim(), tinyStep.trim());
      await refresh();
      finish();
    });
  };
  return <div className="onboarding-shell"><div className="onboarding-brand">SCRUB</div><div className="onboarding-card">
    <div className="step-indicator">{step} / 3</div><MutationError message={mutationError} clear={clearMutationError}/>
    {step === 1 && <><div className="eyebrow">A QUIET DAILY LOOP</div><h1>抱えた仕事を、毎日選び直す。</h1><div className="principle-list">
      <p><strong>朝</strong><span>Later から今日やるものだけを選ぶ</span></p>
      <p><strong>日中</strong><span>思いつきは Parking へ退避する</span></p>
      <p><strong>夜</strong><span>未完了を自動で明日へ送らず、残す価値を再判断する</span></p>
      <p><strong>少しずつ</strong><span>Trickle で長期的な方向へ小さく進む</span></p>
    </div><button className="primary wide" onClick={() => setStep(2)}>はじめる</button></>}
    {step === 2 && <><div className="eyebrow">LATER — 朝に見直す候補</div><h1>いま抱えていることは？</h1><p className="form-note">最低1件。今日やると決めるのは、次の Morning Scrub です。</p><div className="stacked-fields">
      {later.map((value, index) => <input key={index} autoFocus={index === 0} value={value} onChange={(event) => setLater((items) => items.map((item, i) => i === index ? event.target.value : item))} placeholder={['設計メモを見直す', '本を10ページ読む', '申請を提出する'][index]} />)}
    </div><div className="onboarding-actions"><button className="text-button" onClick={() => setStep(1)}>戻る</button><button className="primary" disabled={!canContinue} onClick={() => setStep(3)}>次へ</button></div></>}
    {step === 3 && <form onSubmit={complete}><div className="eyebrow">TRICKLE — 長期的な方向</div><h1>育てたい方向は？</h1><p className="form-note">数分でできる小さな一手を1つ。毎日できなくても大丈夫です。</p><div className="stacked-fields"><input autoFocus value={direction} onChange={(event) => setDirection(event.target.value)} placeholder="方向 — 例: 技術文章を書く"/><input value={tinyStep} onChange={(event) => setTinyStep(event.target.value)} placeholder="小さな一手 — 題材を3行メモする"/></div><div className="onboarding-actions"><button type="button" className="text-button" onClick={() => setStep(2)}>戻る</button><button className="primary" disabled={pending || !direction.trim() || !tinyStep.trim()}>Morning Scrub へ</button></div></form>}
  </div></div>;
}

function TodayView({ repo, tasks, trickles, session, refresh, navigate }: { repo: Repository; tasks: Task[]; trickles: Trickle[]; session: DailySession | null; refresh: () => Promise<void>; navigate: (view: View) => void }) {
  const { pending, run } = useMutationGuard();
  const today = tasks.filter((task) => task.state === 'today' && task.todayDate === todayKey());
  const doneToday = tasks.filter((task) => task.state === 'done' && isTodayIso(task.completedAt));
  const suggestion = oldestActiveTrickle(trickles);
  const act = async (task: Task, state: TaskState) => { await run(async () => { await repo.transitionTask(task.id, state, { phase: 'manual', localDate: todayKey() }); await refresh(); }); };
  return <section className="page"><Header eyebrow="EXECUTION" title="Today" note="朝に選んだものだけを見る。新しい思いつきは Parking へ。" />
    {!session?.morningCompletedAt ? <Empty title="まず Morning Scrub を" body="Today は、朝に明示的に引き受けた仕事だけを置く場所です。" action="Morning Scrub を始める" onAction={() => navigate('morning')} /> : <>
      <div className="today-score"><strong>{doneToday.length}</strong><span>完了</span><i>/</i><strong>{today.length + doneToday.length}</strong><span>選択</span></div>
      {today.length === 0 ? <Empty title="今日の約束は片付きました" body="新しい割り込みは Parking へ。余力があるなら、長期的な方向へ小さく進めます。" /> : <div className="task-list">{today.map((task) => <div className="task-row" key={task.id}><button disabled={pending} className="check" aria-label={`${task.title}を完了`} onClick={() => act(task, 'done')}>✓</button><div className="task-title">{task.title}</div><div className="row-actions"><button disabled={pending} className="text-button" onClick={() => act(task, 'later')}>Later</button><button disabled={pending} className="text-button danger" onClick={() => act(task, 'deleted')}>Delete</button></div></div>)}</div>}
      <div className="today-paths"><button onClick={() => navigate('parking')}><span>思いつきを退避</span><strong>Parking へ追加 →</strong></button><button disabled={!suggestion} onClick={() => navigate('trickles')}><span>低い気力でも</span><strong>{suggestion ? `${suggestion.title}を少し進める →` : 'Trickle を作る →'}</strong></button></div>
      <div className="end-day"><button className="primary-quiet" onClick={() => navigate('evening')}>Evening Review を開始</button></div>
    </>}
  </section>;
}

function MorningView({ repo, session, refresh, goToday }: { repo: Repository; session: DailySession | null; refresh: () => Promise<void>; goToday: () => void }) {
  const [queue, setQueue] = useState<Task[]>([]);
  const [total, setTotal] = useState(0);
  const [ready, setReady] = useState(false);
  const [undo, setUndo] = useState<{ decision: Decision; task: Task } | null>(null);
  const [summary, setSummary] = useState({ today: 0, later: 0, deleted: 0 });
  const { pending, mutationError, clearMutationError, run } = useMutationGuard();
  const load = useCallback(async () => { const items = await repo.listMorningQueue(todayKey()); setQueue(items); setTotal(items.length); setReady(true); await repo.startSession(todayKey(), 'morning'); }, [repo]);
  useEffect(() => { void load(); }, [load]);
  const current = queue[0];
  const decide = useCallback(async (state: TaskState) => {
    if (!current) return;
    await run(async () => {
      const decision = await repo.transitionTask(current.id, state, { phase: 'morning', localDate: todayKey(), todayOrder: total - queue.length });
      setUndo({ decision, task: current });
      setSummary((value) => ({ ...value, [state === 'today' ? 'today' : state === 'later' ? 'later' : 'deleted']: value[state === 'today' ? 'today' : state === 'later' ? 'later' : 'deleted'] + 1 }));
      setQueue((items) => items.slice(1)); await refresh();
    });
  }, [current, queue.length, refresh, repo, run, total]);
  const undoLast = useCallback(async () => {
    if (!undo) return;
    await run(async () => {
      await repo.undoDecision(undo.decision.id, todayKey());
      const key = undo.decision.toState === 'today' ? 'today' : undo.decision.toState === 'later' ? 'later' : 'deleted';
      setSummary((value) => ({ ...value, [key]: Math.max(0, value[key] - 1) }));
      setQueue((items) => [{ ...undo.task, state: 'later' }, ...items]); setUndo(null); await refresh();
    });
  }, [refresh, repo, run, undo]);
  useDecisionKeys(Boolean(current) && !pending, decide, undoLast);
  const complete = async () => { await run(async () => { await repo.completeSession(todayKey(), 'morning'); await refresh(); goToday(); }); };
  if (session?.morningCompletedAt && ready && total === 0) return <section className="page"><Header eyebrow="SELECTION" title="Morning Scrub" note="今日の選別は完了しています。新しく追加した Later は明日の候補です。"/><Empty title="Morning は完了済みです" body="Today に選んだ仕事へ戻りましょう。" action="Today を見る" onAction={goToday}/></section>;
  return <section className="page"><Header eyebrow="SELECTION" title="Morning Scrub" note="作業はしない。1件ずつ、今日に値するかだけ決めます。" />
    <MutationError message={mutationError} clear={clearMutationError}/>
    {!ready ? <div className="quiet-empty">候補を読み込んでいます…</div> : current ? <div className="decision-stage"><div className="decision-progress">{total - queue.length + 1} / {total}</div><div className="decision-card"><div className="decision-title">{current.title}</div></div><DecisionActions onDecide={decide} disabled={pending}/>{undo && <button className="undo-button" disabled={pending} onClick={undoLast}>⌘ Z　直前の判断を戻す</button>}</div> : <div className="completion"><div className="completion-stats"><span><strong>{summary.today}</strong>Today</span><span><strong>{summary.later}</strong>Later</span><span><strong>{summary.deleted}</strong>Delete</span></div><Empty title={total === 0 ? '今朝の候補はありません' : 'Scrub complete'} body="Later に残したものは、明日の自分がまた判断します。" action="Today を始める" onAction={complete}/></div>}
  </section>;
}

function LaterView({ repo, tasks, refresh }: { repo: Repository; tasks: Task[]; refresh: () => Promise<void> }) {
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const { pending, run } = useMutationGuard();
  const later = tasks.filter((task) => task.state === 'later');
  const add = async (event: FormEvent) => { event.preventDefault(); if (!value.trim()) return; await run(async () => { await repo.addTask(value.trim(), 'later', 'later'); setValue(''); await refresh(); }); };
  const save = async (task: Task, title: string) => { await run(async () => { if (title.trim()) await repo.updateTaskTitle(task.id, title.trim()); setEditing(null); await refresh(); }); };
  const remove = async (task: Task) => { await run(async () => { await repo.transitionTask(task.id, 'deleted', { phase: 'manual', localDate: todayKey() }); await refresh(); }); };
  return <section className="page"><Header eyebrow="CANDIDATES" title="Later" note="朝に見直す候補。ここにあることは、いつか必ずやるという約束ではありません。"/>
    <form className="inline-capture" onSubmit={add}><input disabled={pending} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Later に候補を追加…"/><button disabled={pending}>追加</button></form>
    <div className="later-list">{later.length === 0 ? <Empty title="候補はありません" body="気になる仕事が生まれたらここへ置き、次の朝に判断します。"/> : later.map((task) => <EditableTask key={task.id} task={task} editing={editing === task.id} disabled={pending} start={() => setEditing(task.id)} save={save} remove={remove}/>)}</div>
  </section>;
}

function EditableTask({ task, editing, disabled, start, save, remove }: { task: Task; editing: boolean; disabled: boolean; start: () => void; save: (task: Task, title: string) => void; remove: (task: Task) => void }) {
  const [title, setTitle] = useState(task.title);
  return <div className="later-row">{editing ? <form onSubmit={(event) => { event.preventDefault(); void save(task, title); }}><input disabled={disabled} autoFocus value={title} onChange={(event) => setTitle(event.target.value)}/><button disabled={disabled}>保存</button></form> : <><span>{task.title}</span><div><button disabled={disabled} className="text-button" onClick={start}>編集</button><button disabled={disabled} className="text-button danger" onClick={() => remove(task)}>Delete</button></div></>}</div>;
}

function ParkingView({ repo, tasks, refresh }: { repo: Repository; tasks: Task[]; refresh: () => Promise<void> }) {
  const [value, setValue] = useState(''); const input = useRef<HTMLInputElement>(null);
  const { pending, run } = useMutationGuard();
  const parking = tasks.filter((task) => task.state === 'parking');
  useEffect(() => { input.current?.focus(); }, []);
  const add = async (event: FormEvent) => { event.preventDefault(); if (!value.trim()) return; await run(async () => { await repo.addTask(value.trim(), 'parking', 'parking'); setValue(''); await refresh(); requestAnimationFrame(() => input.current?.focus()); }); };
  const act = async (task: Task, state: TaskState, phase: 'manual' | 'midday' = 'manual') => { await run(async () => { const order = tasks.filter((item) => item.state === 'today').length; await repo.transitionTask(task.id, state, { phase, localDate: todayKey(), todayOrder: order }); await refresh(); input.current?.focus(); }); };
  return <section className="page parking-page"><Header eyebrow="CAPTURE" title="Parking" note="思いつきを頭から追い出す。ここでは分類しません。"/><form className="parking-capture" onSubmit={add}><input disabled={pending} ref={input} value={value} onChange={(event) => setValue(event.target.value)} placeholder="今はやらない。でも忘れたくないこと…"/><span>Enter ↵</span></form>
    <div className="parking-list">{parking.length === 0 ? <div className="quiet-empty">Parking は空です。現在の作業へ戻れます。</div> : parking.map((task) => <div className="parking-row" key={task.id}><span>{task.title}</span><div><button disabled={pending} className="text-button override" onClick={() => act(task, 'today', 'midday')}>今日扱う</button><button disabled={pending} className="text-button" onClick={() => act(task, 'later')}>Later</button><button disabled={pending} className="text-button danger" onClick={() => act(task, 'deleted')}>Delete</button></div></div>)}</div>
  </section>;
}

function TricklesView({ repo, trickles, refresh }: { repo: Repository; trickles: Trickle[]; refresh: () => Promise<void> }) {
  const [adding, setAdding] = useState(false); const [title, setTitle] = useState(''); const [step, setStep] = useState('');
  const [active, setActive] = useState<Trickle | null>(null); const [touches, setTouches] = useState<TrickleTouch[]>([]); const [nextStep, setNextStep] = useState(''); const [editing, setEditing] = useState(false);
  const { pending, run } = useMutationGuard();
  const add = async (event: FormEvent) => { event.preventDefault(); if (!title.trim() || !step.trim()) return; await run(async () => { await repo.addTrickle(title.trim(), step.trim()); setTitle(''); setStep(''); setAdding(false); await refresh(); }); };
  const open = async (trickle: Trickle) => { setActive(trickle); setTitle(trickle.title); setNextStep(trickle.nextStep ?? ''); setTouches(await repo.listTouches(trickle.id)); };
  const progress = async () => { if (!active) return; await run(async () => { await repo.touchTrickle(active.id, 'progress'); await refresh(); setActive(null); }); };
  const completed = async () => { if (!active) return; await run(async () => { await repo.touchTrickle(active.id, 'step_completed', nextStep.trim() || null); await refresh(); setActive(null); }); };
  const save = async () => { if (!active || !title.trim()) return; await run(async () => { await repo.updateTrickle(active.id, title.trim(), nextStep.trim() || null); await refresh(); setEditing(false); setActive(null); }); };
  const archive = async () => { if (!active) return; await run(async () => { await repo.setTrickleStatus(active.id, 'archived'); await refresh(); setActive(null); }); };
  return <section className="page"><Header eyebrow="DIRECTION" title="Trickles" note="完了するプロジェクトではなく、長期的に進みたい方向です。触れていないものから並びます。"/><div className="toolbar"><button className="primary-quiet" onClick={() => setAdding((value) => !value)}>+ Trickle を作る</button></div>
    {adding && <form className="trickle-form" onSubmit={add}><input disabled={pending} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="方向 — 例: AWSインフラに強くなる"/><input disabled={pending} value={step} onChange={(event) => setStep(event.target.value)} placeholder="次の小さな一手"/><button disabled={pending} className="primary">作成</button></form>}
    {trickles.length === 0 ? <Empty title="方向を1つだけ置きましょう" body="目標や期限ではありません。数週間〜数年かけて、少しずつ進みたい方向です。"/> : <div className="trickle-grid">{trickles.map((trickle) => <button className={`trickle-card ${!trickle.nextStep ? 'needs-step' : ''}`} key={trickle.id} onClick={() => open(trickle)}><div className="trickle-meta">{relativeTouch(trickle.lastTouchedAt)}</div><h2>{trickle.title}</h2><div className="next-label">NEXT TINY STEP</div><p>{trickle.nextStep ?? '次の一手が未設定です'}</p><span className="open-mark">→</span></button>)}</div>}
    {active && <div className="modal-backdrop" onMouseDown={() => { if (!pending) setActive(null); }}><div className="modal" onMouseDown={(event) => event.stopPropagation()}><button disabled={pending} className="modal-close" onClick={() => setActive(null)}>×</button><div className="eyebrow">TRICKLE</div>{editing ? <><label className="next-step-edit"><span>方向</span><input disabled={pending} value={title} onChange={(event) => setTitle(event.target.value)}/></label><label className="next-step-edit"><span>次の小さな一手</span><input disabled={pending} value={nextStep} onChange={(event) => setNextStep(event.target.value)}/></label><button disabled={pending} className="primary wide" onClick={save}>保存</button></> : <><h2>{active.title}</h2><div className="tiny-step-box"><div className="section-label">DO THIS NOW</div><strong>{active.nextStep ?? '次の一手が未設定です'}</strong></div><button className="primary wide" disabled={pending || !active.nextStep} onClick={progress}>少し進めた</button><div className="step-complete"><label><span>この一手を完了した後の、次の一手</span><input disabled={pending} value={nextStep} onChange={(event) => setNextStep(event.target.value)} placeholder="未設定のままでも保存できます"/></label><button className="primary-quiet" disabled={pending || !active.nextStep} onClick={completed}>この一手を完了した</button></div><div className="modal-tools"><button disabled={pending} className="text-button" onClick={() => setEditing(true)}>編集</button><button disabled={pending} className="text-button danger" onClick={archive}>Archive</button></div>{touches.length > 0 && <div className="touch-history"><div className="section-label">RECENT TOUCHES</div>{touches.slice(0, 5).map((touch) => <div key={touch.id}><span>{new Date(touch.touchedAt).toLocaleDateString('ja-JP')}</span>{touch.mode === 'progress' ? '少し進めた' : `完了: ${touch.previousNextStep}`}</div>)}</div>}</>}</div></div>}
  </section>;
}

function ReviewView({ phase, repo, tasks, refresh, done }: { phase: 'evening' | 'recovery'; repo: Repository; tasks: Task[]; refresh: () => Promise<void>; done: () => void }) {
  const [queue, setQueue] = useState<Task[]>(tasks.filter((task) => task.state === 'today' || task.state === 'parking'));
  const [undo, setUndo] = useState<{ decision: Decision; task: Task } | null>(null);
  const { pending, mutationError, clearMutationError, run } = useMutationGuard();
  const current = queue[0];
  useEffect(() => { if (phase === 'evening') void repo.startSession(todayKey(), 'evening'); }, [phase, repo]);
  const decide = useCallback(async (state: TaskState) => {
    if (!current) return;
    await run(async () => {
      const decision = await repo.transitionTask(current.id, state, { phase, localDate: todayKey() });
      setUndo({ decision, task: current }); setQueue((items) => items.slice(1)); await refresh();
    });
  }, [current, phase, refresh, repo, run]);
  const undoLast = useCallback(async () => { if (!undo) return; await run(async () => { await repo.undoDecision(undo.decision.id, todayKey()); setQueue((items) => [undo.task, ...items]); setUndo(null); await refresh(); }); }, [refresh, repo, run, undo]);
  useDecisionKeys(Boolean(current) && !pending, decide, undoLast, true);
  const finish = async () => { await run(async () => { if (phase === 'evening') await repo.completeSession(todayKey(), 'evening'); await refresh(); done(); }); };
  const title = phase === 'recovery' ? 'Recovery Review' : 'Evening Review';
  return <section className="page"><Header eyebrow={phase === 'recovery' ? 'RECOVERY' : 'CLOSURE'} title={title} note={phase === 'recovery' ? '前日以前の未整理です。Morning より先に、残す価値を判断します。' : '未完了と割り込みを明日へ自動繰越しせず、もう一度判断します。'}/>
    <MutationError message={mutationError} clear={clearMutationError}/>
    {current
      ? <div className="decision-stage"><div className="decision-progress">{queue.length} 件 · {current.state === 'today' ? '未完了 Today' : 'Parking'}</div><div className="decision-card"><div className="decision-title">{current.title}</div></div><DecisionActions onDecide={decide} review disabled={pending}/>{undo && <button className="undo-button" disabled={pending} onClick={undoLast}>⌘ Z　直前の判断を戻す</button>}</div>
      : <Empty title={phase === 'recovery' ? 'Recovery complete' : 'Day closed'} body="Today と Parking は空です。翌日の Today は、翌朝に改めて選びます。" action={phase === 'recovery' ? '次へ' : '閉じる'} onAction={finish}/>}
  </section>;
}

function DecisionActions({ onDecide, review = false, disabled = false }: { onDecide: (state: TaskState) => void; review?: boolean; disabled?: boolean }) {
  return <div className="decision-actions"><button disabled={disabled} onClick={() => onDecide(review ? 'done' : 'today')} className="primary"><kbd>1</kbd>{review ? 'Done' : 'Today'}</button><button disabled={disabled} onClick={() => onDecide('later')}><kbd>2</kbd>Later</button><button disabled={disabled} onClick={() => onDecide('deleted')} className="danger-quiet"><kbd>3</kbd>Delete</button></div>;
}

function useDecisionKeys(active: boolean, decide: (state: TaskState) => void, undo: () => void, review = false) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
      if (!active || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '1') decide(review ? 'done' : 'today');
      if (event.key === '2') decide('later');
      if (event.key === '3') decide('deleted');
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [active, decide, review, undo]);
}

function Empty({ title, body, action, onAction }: { title: string; body: string; action?: string; onAction?: () => void }) {
  return <div className="empty"><div className="empty-symbol">○</div><h2>{title}</h2><p>{body}</p>{action && onAction && <button className="primary" onClick={onAction}>{action}</button>}</div>;
}

function FatalError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="fatal"><div><div className="eyebrow">LOCAL DATABASE ERROR</div><h1>Scrub を開けませんでした</h1><p>{message}</p><button className="primary" onClick={retry}>もう一度試す</button></div></div>;
}

export default App;
