import { GRADES } from '../config.ts';

/** 처음 완등한 방식: 첫 시도에 완등(플래시) · 떨어진 뒤 다시 와서 완등(레드포인트, 몇 번째 시도인지) */
export interface Send {
  style: 'flash' | 'redpoint';
  attempt: number;
}

/** 최고 기록: 무한 모드는 높이(m), 도전 루트는 등급별 가장 빠른 시간(ms)·처음 완등 전까지 떨어진 횟수·처음 완등 방식. */
export interface Records {
  endless: number;
  grades: Record<string, number>;
  tries: Record<string, number>;
  sends: Record<string, Send>;
}

const KEY = 'climino.best.v2';
/** 예전 기록(모드 셋). 홀드 잡기 높이만 무한 모드 기록으로 옮긴다. */
const OLD_KEY = 'climino.best.v1';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const validHeight = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100000;
const validCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000000;
const validMs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 24 * 3600 * 1000;

/** 기록을 읽는다. 저장이 없거나 깨졌으면 빈 기록. */
export function loadRecords(storage: StorageLike | null): Records {
  const rec: Records = { endless: 0, grades: {}, tries: {}, sends: {} };
  if (!storage) return rec;
  try {
    const raw = storage.getItem(KEY);
    if (raw === null) {
      const old = JSON.parse(storage.getItem(OLD_KEY) ?? '{}') as Record<string, unknown>;
      if (validHeight(old.reach)) rec.endless = old.reach;
      return rec;
    }
    const parsed = JSON.parse(raw) as { endless?: unknown; grades?: unknown; tries?: unknown; sends?: unknown };
    if (validHeight(parsed.endless)) rec.endless = parsed.endless;
    const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
    for (const g of GRADES) {
      const ms = obj(parsed.grades)[g.id];
      if (validMs(ms)) rec.grades[g.id] = ms;
      const n = obj(parsed.tries)[g.id];
      if (validCount(n)) rec.tries[g.id] = n;
      const s = obj(obj(parsed.sends)[g.id]);
      if ((s.style === 'flash' || s.style === 'redpoint') && validCount(s.attempt) && s.attempt >= 1) rec.sends[g.id] = { style: s.style, attempt: s.attempt };
    }
  } catch {
    // 깨진 저장은 무시하고 처음부터.
  }
  return rec;
}

function write(storage: StorageLike | null, rec: Records): void {
  try {
    storage?.setItem(KEY, JSON.stringify(rec));
  } catch {
    // 저장 공간이 막혀도 게임은 계속.
  }
}

/** 무한 모드: 더 높이 올랐으면 저장하고 true. */
export function saveEndless(storage: StorageLike | null, rec: Records, height: number): boolean {
  if (!(height > rec.endless)) return false;
  rec.endless = Math.round(height * 10) / 10;
  write(storage, rec);
  return true;
}

/** 도전 루트: 더 빨리 완등했으면 저장하고 true. */
export function saveGradeTime(storage: StorageLike | null, rec: Records, gradeId: string, ms: number): boolean {
  if (!validMs(ms) || !GRADES.some((g) => g.id === gradeId)) return false;
  const best = rec.grades[gradeId];
  if (best !== undefined && ms >= best) return false;
  rec.grades[gradeId] = Math.round(ms);
  write(storage, rec);
  return true;
}

/** 도전 루트에서 떨어지거나 중간에 그만둠: 아직 완등 전이면 시도 수를 센다. 지금까지 시도 수를 돌려준다. */
export function recordFall(storage: StorageLike | null, rec: Records, gradeId: string): number {
  if (!GRADES.some((g) => g.id === gradeId)) return 0;
  if (rec.sends[gradeId] || rec.grades[gradeId] !== undefined) return rec.tries[gradeId] ?? 0;
  rec.tries[gradeId] = (rec.tries[gradeId] ?? 0) + 1;
  write(storage, rec);
  return rec.tries[gradeId];
}

/**
 * 도전 루트 완등: 처음 완등이면 방식(첫 시도 = 플래시, 아니면 레드포인트)을 남기고 돌려준다.
 * 이미 완등한 루트거나 이 기능 전에 완등한 기록만 있으면 null.
 * saveGradeTime보다 먼저 부른다(시간 기록이 있으면 이미 완등한 것으로 본다).
 */
export function recordSend(storage: StorageLike | null, rec: Records, gradeId: string): Send | null {
  if (!GRADES.some((g) => g.id === gradeId) || rec.sends[gradeId] || rec.grades[gradeId] !== undefined) return null;
  const attempt = (rec.tries[gradeId] ?? 0) + 1;
  const send: Send = { style: attempt === 1 ? 'flash' : 'redpoint', attempt };
  rec.sends[gradeId] = send;
  write(storage, rec);
  return send;
}
