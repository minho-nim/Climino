/// <reference types="vite/client" />

interface ThreeGameDiagnostics {
  frame: number;
  screen: string;
  /** endless · grade · test · challenge */
  mode: string | null;
  grade: string | null;
  height: number;
  status: string | null;
  meter: number | null;
  elapsedMs: number;
  body: { x: number; y: number } | null;
  speed: number;
  airborne: boolean;
  /** 손을 옮기거나 몸을 던지는 중 */
  busy: boolean;
  /** 루트 읽기 중(출발 전 카메라가 루트를 훑음) */
  preview: boolean;
  planHits: number;
  /** 날아가는 중이면 꼭짓점까지 남은 시간(초, 지나면 음수), 아니면 null */
  toApex: number | null;
  /** 디딘 발 수, 잡은 손 수 */
  feet: number;
  hands: number;
  autoFeet: boolean;
  /** 이번 판에 일어난 일 횟수: grab·dyno·catch·footCut·slip·fall 등 */
  events: Record<string, number>;
  holdCount: number;
  editHolds: number;
  shareLink: string;
  /** 그리는 홀드·분필 가루 수 */
  draw: { holds: number; particles: number };
  canvas: {
    clientWidth: number;
    clientHeight: number;
    width: number;
    height: number;
    dpr: number;
  };
}

interface ThreeGameTestHooks {
  /** 끝없는 벽 시드를 고정한다(시험 재현용). */
  seed(value: number): void | Promise<void>;
  /** title · grades · edit · play-endless · play-grade-<id>. 모르는 이름은 오류. */
  setState(name: string): { state: string } | Promise<{ state: string }>;
  setPausedForScreenshot(paused: boolean): void | Promise<void>;
  setReducedMotion(enabled: boolean): void | Promise<void>;
  hideDebugUi(hidden: boolean): void | Promise<void>;
  /** 홀드의 화면 위치(픽셀). 시험에서 진짜 클릭 위치를 구할 때 쓴다. */
  holdScreenPos(id: number): { x: number; y: number } | null;
  wallScreenPos(x: number, y: number): { x: number; y: number };
  /** 지금 손이 닿는 홀드(뛰어 잡기 말고). 손을 옮기는 중이면 빈 목록. */
  reachable(): { id: number; x: number; y: number; kind: string; hand: 0 | 1 }[];
  /** 뛰어야만 닿는 홀드(노란 점선)와 그 손 */
  dynoTargets(): { id: number; x: number; y: number; hand: 0 | 1 }[];
  /** 잡은 손 홀드 중 가장 높은 곳(m) */
  heldTop(): number;
  /** 지금 발이 닿는 홀드 */
  footReachable(): { id: number; x: number; y: number; kind: string }[];
  /** 그린 손·발·몸통의 화면 위치: handL · handR · footL · footR · body */
  limbScreenPos(name: string): { x: number; y: number } | null;
  aimDebug(): string;
  padRect(i: number): { x: number; y: number; w: number; h: number } | null;
}

interface Window {
  __THREE_GAME_DIAGNOSTICS__?: ThreeGameDiagnostics;
  __THREE_GAME_TEST_HOOKS__?: ThreeGameTestHooks;
}

// gifenc(MIT)는 타입을 함께 주지 않아 쓰는 것만 적는다
declare module 'gifenc' {
  export interface Encoder {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: { palette?: number[][]; delay?: number; repeat?: number }): void;
    finish(): void;
    bytes(): Uint8Array;
  }
  export function GIFEncoder(): Encoder;
  export function quantize(rgba: Uint8ClampedArray | Uint8Array, maxColors: number, opts?: { format?: 'rgb565' | 'rgb444' | 'rgba4444' }): number[][];
  export function applyPalette(rgba: Uint8ClampedArray | Uint8Array, palette: number[][], format?: 'rgb565' | 'rgb444' | 'rgba4444'): Uint8Array;
}
