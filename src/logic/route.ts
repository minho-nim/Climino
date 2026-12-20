import { ROUTE, WALL } from '../config.ts';
import type { Hold, HoldKind } from './wall.ts';

/** 친구에게 보내는 루트. 주소 뒤 #r= 에 담긴다(서버 없음). */
export interface Route {
  holds: Hold[];
  /** 만든 사람이 꼭대기까지 오른 시간(ms). 직접 올라야 링크가 생긴다. */
  creatorMs: number;
}

// 순서를 바꾸지 않는다: 링크에 번호로 담긴다(3 foot은 v2에서 더함).
const KINDS: readonly HoldKind[] = ['jug', 'crimp', 'top', 'foot'];
/** 예전(v1) 링크의 모드 이름. 지금은 모드가 하나라 읽기만 하고 버린다. */
const OLD_MODES = ['reach', 'swing', 'jump'];

/** 손으로 잡는 홀드 중 가장 높은 것을 꼭대기로 표시한다(발 홀드는 꼭대기가 될 수 없음). */
export function markTop(holds: Hold[]): Hold[] {
  let topIndex = -1;
  holds.forEach((h, i) => {
    if (h.kind === 'top') h.kind = 'jug';
    if (h.kind !== 'foot' && (topIndex < 0 || h.y > holds[topIndex].y)) topIndex = i;
  });
  if (topIndex >= 0) holds[topIndex].kind = 'top';
  return holds;
}

/** 손으로 잡을 수 있는 홀드 수(꼭대기 포함). */
export function handHoldCount(holds: readonly Hold[]): number {
  return holds.filter((h) => h.kind !== 'foot').length;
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
    v: 2,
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
  if (d.v === 1) {
    if (!OLD_MODES.includes(d.m as string)) return null;
  } else if (d.v !== 2 || d.m !== undefined) return null;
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
  if (handHoldCount(holds) < ROUTE.minHolds) return null;
  return { holds, creatorMs: d.t };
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
