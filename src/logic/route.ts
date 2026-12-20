import { ROUTE, WALL } from '../config.ts';
import { MODE_IDS, type ModeId } from './modes.ts';
import type { Hold, HoldKind } from './wall.ts';

/** 친구에게 보내는 루트. 주소 뒤 #r= 에 담긴다(서버 없음). */
export interface Route {
  mode: ModeId;
  holds: Hold[];
  /** 만든 사람이 꼭대기까지 오른 시간(ms). 직접 올라야 링크가 생긴다. */
  creatorMs: number;
}

const KINDS: readonly HoldKind[] = ['jug', 'crimp', 'top'];

/** 가장 높은 홀드를 꼭대기로 표시한다(편집 중 매번 다시 계산). */
export function markTop(holds: Hold[]): Hold[] {
  if (holds.length === 0) return holds;
  let topIndex = 0;
  holds.forEach((h, i) => {
    if (h.kind === 'top') h.kind = 'jug';
    if (h.y > holds[topIndex].y) topIndex = i;
  });
  holds[topIndex].kind = 'top';
  return holds;
}

export function clampHoldPosition(x: number, y: number): { x: number; y: number } {
  const limit = WALL.halfWidth - 0.3;
  return {
    x: Math.round(Math.max(-limit, Math.min(limit, x)) * 10) / 10,
    y: Math.round(Math.max(0.5, Math.min(ROUTE.maxHeight, y)) * 10) / 10,
  };
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(code: string): string {
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeRoute(route: Route): string {
  const data = {
    v: 1,
    m: route.mode,
    t: Math.round(route.creatorMs),
    h: route.holds.map((h) => [Math.round(h.x * 10), Math.round(h.y * 10), KINDS.indexOf(h.kind)]),
  };
  return toBase64Url(JSON.stringify(data));
}

/** 링크 안 데이터는 믿지 않는다: 형식·개수·범위를 모두 검사하고, 틀리면 null. */
export function decodeRoute(code: string): Route | null {
  if (typeof code !== 'string' || code.length === 0 || code.length > 4000) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(code)) return null;
  let data: unknown;
  try {
    data = JSON.parse(fromBase64Url(code));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as { v?: unknown; m?: unknown; t?: unknown; h?: unknown };
  if (d.v !== 1) return null;
  if (!MODE_IDS.includes(d.m as ModeId)) return null;
  if (typeof d.t !== 'number' || !Number.isFinite(d.t) || d.t <= 0 || d.t > ROUTE.maxTimeMs) return null;
  if (!Array.isArray(d.h) || d.h.length < ROUTE.minHolds || d.h.length > ROUTE.maxHolds) return null;
  const limit = (WALL.halfWidth - 0.3) * 10;
  const holds: Hold[] = [];
  for (const [i, raw] of d.h.entries()) {
    if (!Array.isArray(raw) || raw.length !== 3) return null;
    const [x, y, k] = raw as unknown[];
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(k)) return null;
    if (Math.abs(x as number) > limit || (y as number) < 5 || (y as number) > ROUTE.maxHeight * 10) return null;
    if ((k as number) < 0 || (k as number) >= KINDS.length) return null;
    holds.push({ id: i, x: (x as number) / 10, y: (y as number) / 10, kind: KINDS[k as number] });
  }
  markTop(holds);
  return { mode: d.m as ModeId, holds, creatorMs: d.t };
}

export function routeLink(route: Route, base: string): string {
  return `${base.split('#')[0]}#r=${encodeRoute(route)}`;
}

/** 주소의 #r= 부분을 읽는다. 없으면 undefined, 깨졌으면 null. */
export function readRouteFromHash(hash: string): Route | null | undefined {
  const match = /^#r=(.*)$/.exec(hash);
  if (!match) return undefined;
  return decodeRoute(match[1]);
}
