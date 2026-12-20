// Climino 수치 표. 근거·날짜는 docs/game-design.md "5. 수치 표"와 같이 고친다.

export const GRAVITY = 9.8; // 지구 중력(m/s²)

export const WALL = {
  halfWidth: 4, // 벽 폭 8m: 휴대폰 세로 화면에 다 보이는 폭(추정)
  chunkHeight: 6, // 벽을 만드는 덩어리 높이(추정)
  spineGapMin: 0.65, // 시작 높이에서 등뼈 세로 간격 최소
  spineGapMax: 0.95, // 시작 높이에서 등뼈 세로 간격 최대
  spineGapGrowth: 0.3, // 어려워질 때 간격이 더 벌어지는 양(120m에서 최대)
  spineShiftMax: 1.0, // 등뼈 가로 이동 최대: √(1.0²+1.25²)=1.60 < 손 닿는 거리 1.7
  hardHeight: 120, // 이 높이에서 난이도 최대(10분 정도, 추정)
  decoysPerChunk: 5, // 곁가지 홀드 수(추정)
  decoyOffsetMax: 2.0, // 곁가지가 등뼈에서 벗어나는 가로 거리 최대(점프 봇이 벽 끝에 갇혀서 줄임)
  crimpChanceStart: 0.1, // 시작 때 작은 홀드 비율
  crimpChanceEnd: 0.75, // 최대 난이도 때 작은 홀드 비율
  startHoldY: 2.2, // 시작 홀드 높이: 매달렸을 때 발이 땅에 닿지 않는 높이(화면 확인)
} as const;

export const REACH = {
  reach: 1.7, // 남은 손에서 닿는 거리(추정, 사람 팔 감각)
  dynoReach: 2.5, // 뛰어 잡기 최대 거리(추정)
  staminaMax: 100,
  drainBase: 5, // 매달려 있을 때 초당 소모(추정)
  drainCrimp: 4, // 작은 홀드를 잡은 손마다 추가 소모(추정)
  moveCost: 3, // 손 한 번 옮기는 힘(추정)
  dynoCost: 25, // 뛰어 잡기 힘(추정)
  restRegen: 9, // 두 손이 다 큰 홀드일 때 초당 회복(추정)
  restSpread: 1.0, // 쉴 수 있는 두 손 높이 차(m): 등뼈 최소 간격 0.65보다 커야 쉴 곳이 생김
  handMoveTime: 0.18, // 손이 옮겨 가는 연출 시간(초)
} as const;

export const SWING = {
  ropeLength: 1.1, // 손에서 몸 중심까지(추정)
  pumpAccel: 9, // 흔드는 힘(rad/s²), 봇 시험으로 확인
  damping: 0.25, // 공기 저항처럼 줄어드는 비율(1/s)
  kickUp: 3.2, // 놓을 때 벽 차기 위 속도(m/s): 3.2²/(2·9.8)=0.52m
  releaseBoost: 1.25, // 놓을 때 흔들던 속도 배율(추정)
  catchRadius: 0.45, // 날아가는 손에 홀드가 잡히는 거리(추정)
  gripTime: 6, // 한 홀드에 매달릴 수 있는 시간(초, 추정)
  gripTimeHard: 3, // 최대 난이도 높이에서 악력 시간(초, 추정)
  crimpGrip: 0.6, // 작은 홀드는 악력 시간이 이 배율(추정)
  regrabDelay: 0.25, // 놓은 홀드를 바로 다시 잡지 않는 시간(초)
  maxAngle: 1.45, // 흔들림 최대 각도(rad), 벽 뚫림 방지
} as const;

export const JUMP = {
  bounceSpeed: 7.2, // 7.2²/(2·9.8)=2.64m 높이 > 등뼈 최대 간격
  moveSpeed: 4.5, // 좌우 속도(추정)
  moveAccel: 30, // 좌우 가속(추정)
  ledgeHalfWidth: 0.45, // 홀드를 발판으로 볼 때 반 폭(추정)
  fallMargin: 4, // 가장 높이 올랐던 곳보다 이만큼 아래로 떨어지면 끝
  crimpBreaks: true, // 작은 홀드는 한 번 밟으면 부서짐(높을수록 작은 홀드가 많아 어려워짐)
} as const;

export const ROUTE = {
  minHolds: 2,
  maxHolds: 80,
  maxHeight: 60, // 루트 최대 높이(m)
  maxTimeMs: 60 * 60 * 1000,
} as const;
