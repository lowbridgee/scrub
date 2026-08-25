export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export const localDateKey = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const todayKey = (clock: Clock = systemClock) => localDateKey(clock.now());
export const nowIso = (clock: Clock = systemClock) => clock.now().toISOString();
export const localDateFromIso = (iso: string) => localDateKey(new Date(iso));

export const humanDate = (clock: Clock = systemClock) =>
  new Intl.DateTimeFormat('ja-JP', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(clock.now());

export const relativeTouch = (iso: string | null, clock: Clock = systemClock) => {
  if (!iso) return 'まだ触れていません';
  const touched = new Date(iso);
  const diff = Math.floor((clock.now().getTime() - touched.getTime()) / 86_400_000);
  if (diff <= 0) return '今日触れました';
  if (diff === 1) return '1日前';
  return `${diff}日前`;
};

export const isTodayIso = (iso: string | null, clock: Clock = systemClock) =>
  Boolean(iso && localDateFromIso(iso) === todayKey(clock));
