import { GRADES } from '../config.ts';

/** 최고 기록: 무한 모드는 높이(m), 도전 루트는 등급별 가장 빠른 시간(ms). */
export interface Records {
  endless: number;
  grades: Record<string, number>;
}

const KEY = 'climino.best.v2';
/** 예전 기록(모드 셋). 홀드 잡기 높이만 무한 모드 기록으로 옮긴다. */
const OLD_KEY = 'climino.best.v1';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const validHeight = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100000;
const validMs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 24 * 3600 * 1000;

/** 기록을 읽는다. 저장이 없거나 깨졌으면 빈 기록. */
export function loadRecords(storage: StorageLike | null): Records {
  const rec: Records = { endless: 0, grades: {} };
  if (!storage) return rec;
  try {
    const raw = storage.getItem(KEY);
    if (raw === null) {
      const old = JSON.parse(storage.getItem(OLD_KEY) ?? '{}') as Record<string, unknown>;
      if (validHeight(old.reach)) rec.endless = old.reach;
      return rec;
    }
    const parsed = JSON.parse(raw) as { endless?: unknown; grades?: unknown };
    if (validHeight(parsed.endless)) rec.endless = parsed.endless;
    if (parsed.grades && typeof parsed.grades === 'object') {
      for (const g of GRADES) {
        const ms = (parsed.grades as Record<string, unknown>)[g.id];
        if (validMs(ms)) rec.grades[g.id] = ms;
      }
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
