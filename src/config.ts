// Climino 수치 표. 근거·날짜는 docs/game-design.md "5. 수치 표"와 같이 고친다.

export const GRAVITY = 9.8; // 지구 중력(m/s²)

export const WALL = {
  halfWidth: 4, // 벽 폭 8m: 휴대폰 세로 화면에 다 보이는 폭(추정)
  chunkHeight: 6, // 벽을 만드는 덩어리 높이(추정)
  spineGapMin: 0.65, // 시작 높이에서 등뼈 세로 간격 최소
  spineGapMax: 0.95, // 시작 높이에서 등뼈 세로 간격 최대
  spineGapGrowth: 0.3, // 어려워질 때 간격이 더 벌어지는 양(hardHeight에서 최대)
  spineShiftMax: 1.0, // 등뼈 가로 이동 최대: √(1.0²+1.25²)=1.60 < 손 닿는 거리 1.7(PHYS.staticReach)
  hardHeight: 90, // 이 높이에서 난이도 최대. 2026-12-23 120 → 90: 소유자 "쉬워"(봇 무한 평균 34 → 28m)
  decoysPerChunk: 5, // 곁가지 홀드 수(추정)
  decoyOffsetMax: 2.0, // 곁가지가 등뼈에서 벗어나는 가로 거리 최대(점프 봇이 벽 끝에 갇혀서 줄임)
  crimpChanceStart: 0.1, // 시작 때 작은 홀드 비율
  crimpChanceEnd: 0.75, // 최대 난이도 때 작은 홀드 비율
  footChanceStart: 0.9, // 등뼈 홀드마다 발 홀드를 붙일 확률(시작)
  footChanceEnd: 0.25, // 최대 난이도 때
  startHoldY: 2.2, // 시작 홀드 높이: 매달렸을 때 발이 땅에 닿지 않는 높이(화면 확인)
} as const;

// 몸 물리: 몸통 중심을 점 하나(질량)로 보고 중력·팔(줄)·다리(용수철)로 움직인다.
// 길이는 그림(Climber.ts) 팔 0.38+0.38, 다리 0.4+0.4와 맞춘다.
export const PHYS = {
  shoulderY: 0.18, // 몸통 중심 → 어깨
  hipY: 0.26, // 몸통 중심 → 엉덩이
  armLen: 0.76, // 어깨 → 손 최대(팔을 다 편 길이)
  legLen: 0.8, // 엉덩이 → 발 최대(다리를 다 편 길이)
  footCutSlack: 0.22, // 다리를 다 펴고 발끝으로 이만큼 더 버틴다. 넘으면 발이 빠진다
  legStiff: 110, // 다리 용수철(1/s²): 두 다리로 몸무게를 버틸 때 4~5cm 굽힘
  legDamp: 21, // 다리 흔들림 줄이기(1/s): 2√legStiff ≈ 21이면 튕기지 않고 멈춘다
  wallDampFeet: 4, // 발이 벽에 있을 때 몸이 벽에 스치는 저항(1/s)
  wallDampHang: 0.55, // 팔로만 매달렸을 때: 그네처럼 오래 흔들린다
  airDrag: 0.05, // 공기 저항(1/s)
  pullSpeed: 2.6, // 팔을 당겨 몸을 끌어올리는 최대 속도(m/s)
  pullK: 9, // 팔이 남은 거리에 비례해 당기는 빠르기(1/s): 가까워질수록 천천히
  driveK: 38, // 손을 뻗는 동안 몸을 목표 자리로 옮기는 힘(1/s²)
  driveD: 12, // 그 움직임 흔들림 줄이기(1/s): 2√driveK ≈ 12
  driveMax: 6, // 몸을 옮기는 가속 최대(m/s², 중력을 이기는 몫 빼고)
  driveEffort: 0.35, // 몸을 옮기는 힘 중 팔이 내는 몫(나머지는 다리·몸통)
  shoulderSpan: 0.3, // 두 어깨 사이(m)
  stretch: 0.2, // 손을 뻗을 때 어깨·몸을 기울여 더 닿는 거리(m): 팔 0.76×2 + 0.2 ≥ 손 닿는 거리 1.7
  moveMaxTime: 1.6, // 이 안에 몸이 홀드 가까이 못 가면 손을 되돌린다(초)
  staticReach: 1.7, // 남은 손에서 손이 닿는 거리(몸을 옮겨 가며 뻗는 거리)
  dynoReach: 2.3, // 뛰어 잡기 최대 거리
  dynoRise: 2.4, // 힘이 가득할 때 몸을 띄우는 최대 높이(m). 힘이 적으면 60%까지 준다
  dynoMaxVx: 3.6, // 뛰어 잡기 가로 속도 최대(m/s)
  catchSpeed: 3.4, // 이보다 빠르게 지나가면 홀드를 못 잡는다(m/s)
  catchWindow: 0.35, // 꼭짓점을 지나고 이 시간 안에 못 잡으면 떨어짐(초)
  handMoveBase: 0.12, // 손 옮기기 시간 = 기본 + 거리 × 아래 값(초)
  handMovePerM: 0.11,
  footEvery: 0.3, // 발 자리를 다시 고르는 간격(초)
  footShare: 0.45, // 발 하나가 받쳐 주는 몸무게 최대 몫
  wallMinLoad: 0.3, // 수직 벽: 발을 디뎌도 팔이 몸무게의 30%는 버틴다
  capJug: 1.0, // 손 하나가 편하게 버티는 몸무게 배율: 큰 홀드
  capCrimp: 0.7, // 작은 홀드
  staminaMax: 100,
  pump: 8, // 힘 소모 = pump × Σ(손마다 부담²) (초당)
  restRegen: 7, // 두 손 모두 큰 홀드 + 부담이 작으면 초당 회복
  restEffort: 0.45, // 쉬기가 되는 손 부담 최대
  moveCost: 1, // 손 한 번 옮길 때
  dynoCost: 18, // 뛰어 잡기
  slipBase: 1.4, // 손 부담이 이 값 + slipStamina × 힘비율을 넘으면 미끄러지기 시작
  slipStamina: 0.9,
  slipTime: 0.35, // 이 시간 동안 계속 넘치면 손이 빠진다(초)
  floorY: 0.9, // 매트에 선 몸통 높이
  // ── 몸으로 오르기(2026-12-21 소유자 요청: 실제 클라이밍 재미를 몸에) ──
  footReach: 0.92, // 엉덩이 → 발을 올려 디딜 수 있는 거리(무릎을 굽혀 높이 올리기 포함)
  footHigh: 0.35, // 엉덩이보다 이만큼 높은 곳까지 발을 올린다(힐훅)
  heelY: 0.15, // 발이 엉덩이 아래 이 거리 안이거나 위면 뒤꿈치 걸기(힐훅): 밀지 않고 몸을 끌어당긴다
  heelShare: 0.35, // 힐훅이 받쳐 주는 몸무게 몫
  smearShare: 0.07, // 홀드 없이 벽을 미는 발(스미어) 하나가 받쳐 주는 몫(엉덩이 바로 아래일 때). 봇 검정 30초·무한 평균 33m대에 맞춤(2026-12-22)
  smearOut: 0.2, // 스미어 발을 디디는 자리: 엉덩이에서 바깥으로(m)
  smearDrop: 0.55, // 스미어 발을 디디는 자리: 엉덩이 아래로(m). 다리 0.8보다 짧아 무릎이 굽는다
  footMoveBase: 0.16, // 발 옮기기 시간 = 기본 + 거리 × 아래 값(초)
  footMovePerM: 0.12,
  bendCost: 1.1, // 팔을 굽히고 버티면 부담이 이만큼까지 커진다(편 팔은 1배)
  straightRest: 1.08, // 쉬기가 되는 팔 굽힘 배율 최대(거의 편 팔)
  shakeRegen: 7, // 한 손을 털면 초당 회복(다른 손이 큰 홀드일 때)
  handSpeed: 6, // 손가락을 따라가는 빈손 빠르기(m/s)
  idlePull: 0.8, // 손을 옮기는 중이 아닐 때 팔이 몸을 끌어올리는 최대 빠르기(m/s)
  footRecover: 0.35, // 발이 빠지면 이만큼 뒤에 닿는 홀드를 저절로 다시 디딘다(초)
  grabRadius: 0.14, // 2026-12-23 0.2 → 0.14: 손이 너무 잘 붙어서(소유자)
  /** 놓은 홀드를 다시 잡기까지(초) */
  regrabDelay: 0.3, // 빈손이 홀드에 이만큼 가까우면 잡는다(m)
  bodyK: 22, // 몸통을 끌어 무게중심을 옮기는 힘(1/s²)
  bodyD: 9.5, // 그 흔들림 줄이기(1/s)
  bodyMax: 4.5, // 무게중심을 옮기는 가속 최대(m/s²)
  bodyEffort: 0.1, // 무게중심을 옮기는 힘 중 팔이 내는 몫
  slingPull: 0.55, // 몸을 이만큼 당겼다 놓으면 가장 세게 뛴다(m)
  deadpoint: 0.08, // 꼭짓점 ±이 시간 안에 잡으면 완벽한 잡기(초): 흔들림이 거의 없다
  deadpointBonus: 6, // 완벽한 잡기 힘 보너스
  planBonus: 3, // 루트 읽기에서 정한 순서대로 다음 홀드를 잡으면 힘 보너스(망설임 없이 잡아 힘을 아낌, 추정. 봇은 계획이 없어 영향 없음)
} as const;

export const ROUTE = {
  minHolds: 2,
  maxHolds: 80,
  maxHeight: 60, // 루트 최대 높이(m)
  maxTimeMs: 60 * 60 * 1000,
} as const;

/**
 * 도전 모드 루트: 실제 클라이밍장처럼 색깔로 난이도를 나눈다(V 등급은 참고 표기).
 * 같은 색 홀드만 잡고 디딜 수 있다. 다른 색 홀드는 다른 문제(장식).
 */
export interface Grade {
  id: string;
  name: string; // 색 이름
  v: string; // V 등급 표기
  color: string;
  seed: number;
  height: number; // 꼭대기 홀드 높이(m)
  gapMin: number; // 홀드 세로 간격
  gapMax: number;
  shift: number; // 가로 이동 최대
  crimp: number; // 작은 홀드 비율
  feet: number; // 홀드마다 발 홀드가 붙을 확률
  dynos: number; // 꼭 뛰어 잡아야 하는 곳 수
}

export const GRADES: readonly Grade[] = [
  { id: 'white', name: '하양', v: 'VB', color: '#f4efe6', seed: 101, height: 10, gapMin: 0.55, gapMax: 0.8, shift: 0.6, crimp: 0, feet: 1, dynos: 0 },
  { id: 'yellow', name: '노랑', v: 'V0', color: '#ffd23f', seed: 202, height: 12, gapMin: 0.6, gapMax: 0.9, shift: 0.7, crimp: 0.15, feet: 0.9, dynos: 0 },
  { id: 'orange', name: '주황', v: 'V1', color: '#ff8a3d', seed: 303, height: 14, gapMin: 0.65, gapMax: 1.0, shift: 0.8, crimp: 0.3, feet: 0.75, dynos: 0 },
  { id: 'green', name: '초록', v: 'V2', color: '#35d0a5', seed: 404, height: 16, gapMin: 0.75, gapMax: 1.1, shift: 0.9, crimp: 0.4, feet: 0.6, dynos: 1 },
  { id: 'blue', name: '파랑', v: 'V3', color: '#3f7fe0', seed: 510, height: 18, gapMin: 0.75, gapMax: 1.15, shift: 1.0, crimp: 0.45, feet: 0.55, dynos: 1 },
  { id: 'red', name: '빨강', v: 'V4', color: '#ff4f5e', seed: 606, height: 20, gapMin: 0.85, gapMax: 1.3, shift: 1.0, crimp: 0.6, feet: 0.4, dynos: 2 },
  { id: 'purple', name: '보라', v: 'V5', color: '#9b5de5', seed: 712, height: 22, gapMin: 0.85, gapMax: 1.3, shift: 1.05, crimp: 0.6, feet: 0.35, dynos: 2 },
  { id: 'black', name: '검정', v: 'V6', color: '#2b2440', seed: 809, height: 24, gapMin: 0.9, gapMax: 1.35, shift: 1.1, crimp: 0.7, feet: 0.25, dynos: 3 },
];
