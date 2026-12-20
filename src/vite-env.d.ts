/// <reference types="vite/client" />

interface ThreeGameDiagnostics {
  frame: number;
  screen: string;
  mode: string | null;
  source: string | null;
  height: number;
  status: string | null;
  meter: number | null;
  elapsedMs: number;
  body: { x: number; y: number } | null;
  airborne: boolean;
  /** 이번 판에 일어난 일 횟수: grab·release·land·fall 등 */
  events: Record<string, number>;
  holdCount: number;
  editHolds: number;
  shareLink: string;
  renderer: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
  };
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
  /** title · edit · play-reach · play-swing · play-jump. 모르는 이름은 오류. */
  setState(name: string): { state: string } | Promise<{ state: string }>;
  setPausedForScreenshot(paused: boolean): void | Promise<void>;
  setReducedMotion(enabled: boolean): void | Promise<void>;
  hideDebugUi(hidden: boolean): void | Promise<void>;
  /** 홀드의 화면 위치(픽셀). 시험에서 진짜 클릭 위치를 구할 때 쓴다. */
  holdScreenPos(id: number): { x: number; y: number } | null;
  wallScreenPos(x: number, y: number): { x: number; y: number };
  /** 잡기 모드에서 지금 손이 닿는 홀드. */
  reachable(): { id: number; x: number; y: number; kind: string }[];
}

interface Window {
  __THREE_GAME_DIAGNOSTICS__?: ThreeGameDiagnostics;
  __THREE_GAME_TEST_HOOKS__?: ThreeGameTestHooks;
}
