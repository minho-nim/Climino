import type { ModeId } from './modes.ts';

export type Bests = Record<ModeId, number>;

const KEY = 'climino.best.v1';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 최고 기록을 읽는다. 저장이 없거나 깨졌으면 0부터 시작한다. */
export function loadBests(storage: StorageLike | null): Bests {
  const empty: Bests = { reach: 0, swing: 0, jump: 0 };
  if (!storage) return empty;
  try {
    const parsed = JSON.parse(storage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const id of Object.keys(empty) as ModeId[]) {
      const value = parsed[id];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 100000) empty[id] = value;
    }
  } catch {
    // 깨진 저장은 무시하고 0부터.
  }
  return empty;
}

/** 새 기록이면 저장하고 true. */
export function saveBest(storage: StorageLike | null, bests: Bests, mode: ModeId, height: number): boolean {
  if (height <= bests[mode]) return false;
  bests[mode] = Math.round(height * 10) / 10;
  try {
    storage?.setItem(KEY, JSON.stringify(bests));
  } catch {
    // 저장 공간이 막혀도 게임은 계속.
  }
  return true;
}
