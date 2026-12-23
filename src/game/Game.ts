import { GRADES, PHYS, ROUTE, WALL, type Grade } from '../config';
import { Loop } from '../core/Loop';
import { Climb, type ClimbEvent, type Cmd, type FailReason, type Limb, type StaminaWhy, type Vec2 } from '../logic/climb';
import { buildGradeRoute, gradeById } from '../logic/grades';
import { loadRecords, recordFall, recordSend, saveEndless, saveGradeTime, type Records } from '../logic/records';
import { clampHoldPosition, decodeRoute, encodeRoute, handHoldCount, markTop, readRouteFromHash, routeLink, type Route } from '../logic/route';
import { canHand, EndlessWall, nearestHold, type Hold } from '../logic/wall';
import { Wall2D } from '../render/Wall2D';
import { Replay } from './Replay';
import { Sfx } from '../ui/Sfx';

const LIMB_NAMES = ['handL', 'handR', 'footL', 'footR'] as const;
/** 조종판에서 손가락 1px을 밀면 손이 몇 px만큼 뻗는지 */
const PAD_GAIN = 1.6;
/** 손이 가는 길에서 이만큼(m) 옆의 홀드까지 '앞에 있는 홀드'로 보고 막힌다 */
const PATH_WIDTH = 0.14; // 2026-12-23 0.22 → 0.14: 손이 너무 잘 붙어서(소유자)
/** 민 거리의 이만큼 배까지 그 방향 앞의 홀드를 찾는다(덜 밀어도 닿게) */
const PATH_AHEAD = 1.2;

/**
 * 손가락 하나가 조종하는 것.
 * hand: 손(direct = 손을 눌러 끌기, 놓아도 잡은 채 / thumb = 화면 반쪽을 누르고 있기, 떼면 놓음)
 * foot: 발을 끌어 홀드에 놓기 · body: 몸통 끌기·당겨 뛰기
 */
type Ctl =
  /** 아래쪽 조종판: 손가락을 민 만큼 손이 뻗는다(트랙패드처럼). 떼도 잡은 손은 그대로 */
  | { kind: 'pad'; limb: Limb; px: Vec2; moved: boolean; anchor: Vec2; target: Hold | null; reached?: boolean; locked?: boolean; dyno?: boolean }
  | { kind: 'hand'; hand: 0 | 1; thumb: boolean; touch: boolean; px: Vec2; moved: boolean; start: Vec2; bodyStart: Vec2 | null; target?: Hold | null; reached?: boolean; locked?: boolean; dyno?: boolean }
  | { kind: 'foot'; foot: 0 | 1; px: Vec2; moved: boolean; target: Hold | null }
  | { kind: 'body'; px: Vec2; moved: boolean; start: Vec2; bodyStart: Vec2; pull: Vec2 | null };

/** 게임 중 처음 만난 홀드 설명(플레이 방법의 홀드 표와 같은 말) */
const HOLD_TIPS: Record<'crimp' | 'rest' | 'top', string> = {
  crimp: '작은 홀드! 손끝만 걸려 힘이 두 배 빨리 줄어요',
  rest: '쉼 자리! 두 손 모아 팔을 펴고 쉬어요',
  top: 'TOP! 두 손으로 잡으면 끝이에요',
};

type Screen = 'title' | 'grades' | 'howto' | 'play' | 'paused' | 'over' | 'clear' | 'edit';

/** 설정: 플레이 방법을 봤는지, 고급 모드(발 직접·몸 당겨 뛰기)인지 */
const SETTINGS_KEY = 'climino.settings.v1';
interface Settings {
  howtoSeen: boolean;
  advanced: boolean;
}

/** endless 무한(멀리) · grade 도전 루트(빨리) · test 내가 만든 루트 시험 · challenge 친구 링크 */
type RunKind = 'endless' | 'grade' | 'test' | 'challenge';

interface Run {
  kind: RunKind;
  grade: Grade | null;
  climb: Climb;
  holds: () => readonly Hold[];
  wall: EndlessWall | null;
  route: Route | null;
  elapsedMs: number;
  fallenFor: number;
  /** 이번 판에 일어난 일 횟수(시험·진단용) */
  counts: Partial<Record<ClimbEvent, number>>;
  /** 루트 읽기: 출발 전에 카메라가 꼭대기까지 훑고 내려온다(지난 시간, 꼭대기 높이). 시계는 멈춤 */
  preview: { t: number; topY: number; manual: number | null } | null;
  /** 루트 읽기에서 정한 손 순서(홀드 id). planNext = 다음에 잡을 차례, planHits = 순서대로 잡은 수 */
  plan: number[];
  planNext: number;
  planHits: number;
  /** 노란 점선(뛰어 잡기) 홀드 알림을 이번 판에 보여 줬는지 */
  dynoHinted: boolean;
  /** 이번 판에 설명을 띄운 홀드 종류(처음 만날 때 한 번만) */
  tips: Set<string>;
}

/** 루트 읽기 길이(초): 잠깐 멈춤 → 꼭대기로 → 머묾 → 내려옴 */
const PREVIEW = { hold: 0.4, up: 1.8, top: 0.7, down: 1.0 };
const PREVIEW_DUR = PREVIEW.hold + PREVIEW.up + PREVIEW.top + PREVIEW.down;
/** 날아가는 중 헛손질한 뒤 다시 누를 수 있기까지(초): 마구 눌러 잡지 않게 */
const WHIFF_LOCK = 0.25;

const FAIL_TEXT: Record<Exclude<FailReason, null>, string> = {
  stamina: '힘이 다 빠졌어요',
  slip: '손이 미끄러졌어요',
  missed: '뛰어 잡기를 놓쳤어요',
  letGo: '두 손을 다 놓았어요',
};
const DRAFT_KEY = 'climino.draft.v1';
/** 만든 루트를 시험하려면 손으로 잡는 홀드가 이만큼 있어야 한다(시작 두 손 + 꼭대기) */
const MIN_HAND_HOLDS = 3;

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`없는 요소: ${sel}`);
  return el;
};

const STAMINA_WHY: Record<StaminaWhy, string> = {
  rest: '쉬는 중',
  shake: '손 터는 중',
  oneHand: '한 손',
  noFeet: '발 없음',
  crimp: '작은 홀드',
  bent: '팔 굽힘',
  hang: '매달림',
};

/** 힘 막대 글자: 왜 줄거나 차는지 + 빠르기(▲ 참, ▼ 줆, 많을수록 빠름) */
function staminaLabel(c: Climb): string {
  if (c.status !== 'climbing' || c.flight) return '힘';
  const r = c.staminaRate;
  const n = Math.abs(r) < 0.5 ? 0 : Math.abs(r) < 4 ? 1 : Math.abs(r) < 10 ? 2 : 3;
  const arrows = (r > 0 ? '▲' : '▼').repeat(n);
  return `힘 ${arrows} ${STAMINA_WHY[c.staminaWhy]}`.replace(/  +/g, ' ');
}

function formatTime(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export class Game {
  private readonly world: Wall2D;
  private readonly sfx = new Sfx();
  private readonly loop: Loop;
  private readonly storage = safeStorage();
  private readonly records: Records;
  private screen: Screen = 'title';
  private run: Run | null = null;
  private seedOverride: number | null = null;
  private reducedMotion = false;
  private pausedForScreenshot = false;
  private frame = 0;
  private hintTimer = 0;
  private hintCooldown = 0;
  private toastTimer = 0;
  private snapCamera = true;
  private challenge: Route | null = null;
  private lastShareLink = '';
  /** 플레이 방법을 보여 준 뒤 시작할 판 */
  private pendingStart: [RunKind, Grade | null, Route | null] | null = null;
  /** 손가락을 뗀 뒤에도 노린 홀드까지 손이 마저 가는 남은 시간(초). 못 잡으면 그만 뻗는다 */
  private lateGrab: [number, number] = [0, 0];
  /** 헛손질 뒤 잠깐 못 누르는 남은 시간(초) */
  private whiffLock = 0;
  /** 다시보기 GIF용 장면 모으기, 끝난 뒤 조금 더 담는 시간, 만든 GIF 주소 */
  private readonly replay = new Replay();
  private replayTail = 0;
  private replayUrl = '';
  private replayBlob: Blob | null = null;

  // 입력
  /** 이번 프레임부터 하나씩 몸에 보낼 입력(홀드 누르기·명령) */
  private cmdQueue: (Hold | Cmd)[] = [];
  /** 등반 중 누르고 있는 손가락(포인터)마다 무엇을 조종하는지 */
  private ctls = new Map<number, Ctl>();
  private readonly coarse = window.matchMedia('(pointer: coarse)').matches;

  // 편집
  private editHolds: Hold[] = [];
  private editY = 3;
  private editNextId = 0;
  private drag: { id: number; startY: number; lastY: number; moved: boolean } | null = null;
  /** 루트마다 마지막으로 정한 계획(다시 하기·다시 고를 때 그대로) */
  private readonly plans = new Map<string, number[]>();

  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.world = new Wall2D(canvas);
    this.records = loadRecords(this.storage);
    this.loop = new Loop(
      (dt) => this.update(dt),
      () => this.world.render(),
    );
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.buildGradeList();
    this.bindUi();
    this.bindInput();
    this.loadDraft();

    const fromLink = readRouteFromHash(window.location.hash);
    if (fromLink === null) this.toast('링크가 깨졌어요. 다른 모드부터 올라 보세요.');
    if (fromLink) this.challenge = fromLink;

    this.world.resize();
    this.showTitle();
    this.installTestHooks();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.sfx.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
  }

  // ───────────── 설정 ─────────────

  private settings(): Settings {
    try {
      const raw = JSON.parse(this.storage?.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
      return { howtoSeen: raw.howtoSeen === true, advanced: raw.advanced === true };
    } catch {
      return { howtoSeen: false, advanced: false };
    }
  }

  private saveSettings(patch: Partial<Settings>): void {
    try {
      this.storage?.setItem(SETTINGS_KEY, JSON.stringify({ ...this.settings(), ...patch }));
    } catch {
      // 저장이 안 돼도 게임은 계속한다
    }
  }

  // ───────────── 흐름 ─────────────

  private showTitle(): void {
    // 첫 화면 뒤에는 무한 벽의 시작 지점을 보여 준다(움직이지 않음).
    this.beginRun('endless', null, null);
    this.setScreen('title');
    const cleared = GRADES.filter((g) => this.records.grades[g.id] !== undefined).length;
    $('[data-best="challenge"]').textContent = `완등 ${cleared}/${GRADES.length}`;
    $('[data-best="endless"]').textContent = `최고 ${this.records.endless.toFixed(1)}m`;
    $<HTMLInputElement>('#advanced-toggle').checked = this.settings().advanced;
    $('[data-best="create"]').textContent = this.editHolds.length ? `홀드 ${this.editHolds.length}개` : '새 루트';
    const banner = $('#challenge-banner');
    banner.hidden = !this.challenge;
    if (this.challenge) {
      $('#challenge-text').textContent = `홀드 ${this.challenge.holds.length}개 · 친구 기록 ${formatTime(this.challenge.creatorMs)}. 더 빨리 꼭대기에 올라 보세요!`;
    }
  }

  private showGrades(): void {
    this.refreshGradeList();
    this.setScreen('grades');
    $<HTMLButtonElement>('.grade-btn').focus();
  }

  private beginRun(kind: RunKind, grade: Grade | null, route: Route | null): void {
    let wall: EndlessWall | null = null;
    let holds: () => readonly Hold[];
    if (grade) {
      const gradeHolds = buildGradeRoute(grade);
      holds = () => gradeHolds;
    } else if (route) {
      const routeHolds = route.holds.map((h) => ({ ...h }));
      holds = () => routeHolds;
    } else {
      const seed = this.seedOverride ?? Math.floor(Math.random() * 1e9);
      const w = new EndlessWall(seed);
      w.ensureUpTo(30);
      wall = w;
      holds = () => w.holds;
    }
    // 기본은 발이 저절로 디딘다. 고급 모드에서만 발을 직접 놓는다
    const climb = new Climb(holds, { autoFeet: !this.settings().advanced });
    this.run = { kind, grade, climb, holds, wall, route, elapsedMs: 0, fallenFor: 0, counts: {}, preview: null, dynoHinted: false, tips: new Set(), plan: [], planNext: 0, planHits: 0 };
    this.cmdQueue = [];
    this.endGrip();
    this.snapCamera = true;
    this.world.syncHolds(holds());
    this.replay.clear();
    this.world.setBest(kind === 'endless' ? this.records.endless : null, WALL.startHoldY);
    this.world.setClimber(climb.pose);
  }

  /** 플레이 방법. 처음 시작할 때 저절로, 처음 화면의 버튼으로 언제든. */
  private showHowto(): void {
    const advanced = this.settings().advanced;
    $('[data-howto="reach"]').textContent = this.coarse
      ? '아래 판을 흰 고리 홀드 쪽으로 밀면 그 손이 잡아요. 한 손씩 번갈아요.'
      : '손을 흰 고리 홀드 쪽으로 끌면 잡아요. 한 손씩 번갈아요.';
    $('[data-howto="feet"]').textContent = advanced ? '발도 끌어서 디뎌요.' : '발은 저절로 따라와요.';
    const note = $('#howto-advanced');
    note.hidden = false;
    note.textContent = advanced
      ? '노란 점선 홀드는 밀고 놓으면 뛰어요. 몸통을 아래로 당겼다 놓아도 뛰어요.'
      : '노란 점선 홀드는 밀고 놓으면 뛰어요. 날아가다 고리가 맞을 때 눌러 잡아요.';
    this.drawHoldLegend();
    $('#howto-start').textContent = this.pendingStart ? '시작하기' : '알겠어요';
    $('#howto-back').hidden = !this.pendingStart;
    this.setScreen('howto');
    $('#howto-start').focus();
  }

  /** 플레이 방법의 홀드 표: 벽에 그리는 그림 그대로(화면이 보인 뒤에 크기를 재서 그린다) */
  private drawHoldLegend(): void {
    requestAnimationFrame(() => {
      document.querySelectorAll<HTMLCanvasElement>('canvas[data-hold]').forEach((c, i) => {
        const k = c.dataset.hold;
        const kind = k === 'crimp' || k === 'foot' || k === 'top' ? k : 'jug';
        this.world.holdIcon(c, { id: 7 + i * 13, x: 0, y: 0, kind, rest: k === 'rest', off: k === 'off', color: k === 'off' ? '#4f8fe0' : undefined });
      });
    });
  }

  private closeHowto(): void {
    this.saveSettings({ howtoSeen: true });
    const pending = this.pendingStart;
    this.pendingStart = null;
    if (pending) this.startPlay(...pending);
    else this.showTitle();
  }

  private startPlay(kind: RunKind, grade: Grade | null, route: Route | null, read = true): void {
    if (!this.settings().howtoSeen) {
      // 처음 한 번은 시작 전에 플레이 방법부터
      this.pendingStart = [kind, grade, route];
      this.showHowto();
      return;
    }
    this.beginRun(kind, grade, route);
    this.setScreen('play');
    const run = this.run!;
    if (kind !== 'endless') run.plan = [...(this.plans.get(this.planKey(run)) ?? [])];
    // 루트 읽기: 정해진 루트(도전·만들기)는 출발 전에 직접 훑어보고 손 순서를 정한다. 다시 하기는 건너뜀
    if (read && kind !== 'endless') {
      const topY = Math.max(...run.holds().filter((h) => !h.off).map((h) => h.y));
      // 움직임 줄이기 설정이면 저절로 훑지 않고 끌어서만 본다
      run.preview = { t: 0, topY, manual: this.reducedMotion ? run.climb.pose.body.y : null };
      this.hint('루트 읽기 · 끌어서 훑고, 홀드를 눌러 손 순서를 정해요', 600);
      return;
    }
    this.ruleHint(run);
  }

  /** 이 판의 규칙만 짧게(조작은 플레이 방법 화면에서 알려 줌) */
  private ruleHint(run: Run): void {
    const hints: Record<RunKind, string> = {
      endless: '',
      grade: `${run.grade?.name ?? ''} 홀드만 · TOP은 두 손으로`,
      test: 'TOP을 두 손으로 잡으면 완등',
      challenge: '친구보다 빨리 TOP을 두 손으로',
    };
    if (hints[run.kind]) this.hint(hints[run.kind], 2.5);
    else this.hint('', 0);
  }

  /** 루트 읽기를 끝내고 출발(시계가 간다) */
  private endPreview(run: Run): void {
    if (!run.preview) return;
    run.preview = null;
    this.snapCamera = true;
    this.plans.set(this.planKey(run), [...run.plan]);
    if (run.plan.length) this.hint(`계획 ${run.plan.length}수 · 분홍 번호부터 순서대로 잡으면 힘을 아껴요`, 2.6);
    else this.ruleHint(run);
  }

  private planKey(run: Run): string {
    return run.grade ? `grade:${run.grade.id}` : `route:${run.holds().length}:${run.route?.creatorMs ?? 0}`;
  }

  /** 루트 읽기 중 누른 곳: 손으로 잡는 홀드면 계획에 넣거나 뺀다 */
  private readTap(run: Run, p: Vec2): void {
    const h = nearestHold(run.holds(), p.x, p.y, Math.max(0.3, 24 * this.worldPerPixel()), (x) => canHand(x) && !x.off);
    if (!h) return;
    const i = run.plan.indexOf(h.id);
    if (i >= 0) run.plan.splice(i, 1);
    else run.plan.push(h.id);
    this.sfx.grab();
  }

  /** 홀드를 잡을 때: 계획한 다음 홀드면 '계획대로', 뒤의 계획 홀드로 건너뛰었으면 그 뒤부터 */
  private planGrab(run: Run): void {
    if (run.planNext >= run.plan.length) return;
    const held = new Set([run.climb.hands[0]?.id, run.climb.hands[1]?.id]);
    if (held.has(run.plan[run.planNext])) {
      run.planNext += 1;
      run.planHits += 1;
      run.climb.stamina = Math.min(PHYS.staminaMax, run.climb.stamina + PHYS.planBonus);
      if (run.planHits <= 2 || run.planNext === run.plan.length) this.hint(run.planNext === run.plan.length ? '계획 끝까지 읽은 대로!' : '계획대로! 힘을 조금 아꼈어요', 1.4);
      const p = run.climb.pose;
      this.world.puff((p.handL.x + p.handR.x) / 2, (p.handL.y + p.handR.y) / 2, 8, '#ff9ac8');
      return;
    }
    for (let j = run.planNext + 1; j < run.plan.length; j += 1) if (held.has(run.plan[j])) run.planNext = j + 1;
  }

  private updatePlanMarks(run: Run): void {
    const byId = new Map(run.holds().map((h) => [h.id, h] as const));
    this.world.plan = run.plan.flatMap((id, i) => {
      const h = byId.get(id);
      if (!h) return [];
      const state: 'next' | 'todo' | 'done' = run.preview ? 'todo' : i < run.planNext ? 'done' : i === run.planNext ? 'next' : 'todo';
      return [{ x: h.x, y: h.y, n: i + 1, state }];
    });
  }

  /** 루트 읽기 중 카메라가 볼 높이 */
  private previewY(run: Run): number {
    const p = run.preview!;
    const base = run.climb.pose.body.y;
    if (p.manual !== null) return p.manual;
    const top = Math.max(base, p.topY - 1.4);
    const ease = (k: number) => k * k * (3 - 2 * k);
    let t = p.t - PREVIEW.hold;
    if (t < 0) return base;
    if (t < PREVIEW.up) return base + (top - base) * ease(t / PREVIEW.up);
    t -= PREVIEW.up;
    if (t < PREVIEW.top) return top;
    t -= PREVIEW.top;
    return top + (base - top) * ease(Math.min(1, t / PREVIEW.down));
  }

  private retry(): void {
    if (!this.run) return;
    this.startPlay(this.run.kind, this.run.grade, this.run.route, false);
  }

  private finishFall(): void {
    const run = this.run!;
    this.setScreen('over');
    $('#over-reason').textContent = run.climb.failReason ? FAIL_TEXT[run.climb.failReason] : '';
    $('#over-height').textContent = run.climb.height.toFixed(1);
    if (run.kind === 'endless') {
      const isNew = saveEndless(this.storage, this.records, run.climb.height);
      $('#over-title').textContent = isNew ? '새 기록!' : '떨어졌어요';
      $('#over-best').textContent = isNew ? '무한 모드 최고 기록을 넘었어요' : `무한 모드 최고 ${this.records.endless.toFixed(1)}m`;
    } else {
      $('#over-title').textContent = '떨어졌어요';
      const g = run.grade;
      const sent = g && (this.records.sends[g.id] || this.records.grades[g.id] !== undefined);
      const tries = g && !sent ? recordFall(this.storage, this.records, g.id) : 0;
      $('#over-best').textContent = g
        ? tries > 0
          ? `${g.name} ${g.v} ${tries}번째 시도 · 다시 와서 완등하면 레드포인트!`
          : `${g.name} ${g.v} 루트를 처음부터 다시 올라 보세요`
        : '처음부터 다시 올라 보세요';
    }
    $('#retry-button').focus();
  }

  private finishTop(): void {
    const run = this.run!;
    this.sfx.top();
    this.world.puff(run.climb.pose.body.x, run.climb.pose.body.y + 1, 24, '#f5c542');
    this.setScreen('clear');
    const planEl = $('#clear-plan');
    planEl.hidden = run.plan.length === 0;
    planEl.textContent = run.planHits === run.plan.length ? `읽은 대로 ${run.plan.length}수 모두 성공!` : `계획대로 ${run.planHits}/${run.plan.length}수`;
    $('#clear-time').textContent = formatTime(run.elapsedMs);
    $('#copy-status').textContent = '';
    const shareBox = $('#share-box');
    $('#clear-edit').hidden = run.kind !== 'test';
    $('#clear-next').hidden = true;

    if (run.grade) {
      shareBox.hidden = true;
      const grade = run.grade;
      const prev = this.records.grades[grade.id];
      // 처음 완등이면 방식: 첫 시도 = 플래시, 떨어진 뒤 다시 와서 = 레드포인트
      const send = recordSend(this.storage, this.records, grade.id);
      const isNew = saveGradeTime(this.storage, this.records, grade.id, run.elapsedMs);
      $('#clear-title').textContent = send
        ? send.style === 'flash'
          ? '⚡ 플래시!'
          : '레드포인트!'
        : isNew
          ? prev === undefined
            ? `${grade.name} 완등!`
            : '새 기록!'
          : `${grade.name} 완등!`;
      $('#clear-compare').textContent = send
        ? send.style === 'flash'
          ? `${grade.name} ${grade.v} 루트를 첫 시도에 완등했어요.`
          : `${grade.name} ${grade.v} 루트를 ${send.attempt}번째 시도에 완등했어요.`
        : prev === undefined
          ? `${grade.name} ${grade.v} 루트를 처음으로 올랐어요.`
          : `최고 ${formatTime(this.records.grades[grade.id])}${isNew ? ` (${((run.elapsedMs - prev) / 1000).toFixed(1)}초)` : ''}`;
      const next = GRADES[GRADES.indexOf(grade) + 1];
      if (next) {
        $('#clear-next').hidden = false;
        $('#clear-next').textContent = `다음: ${next.name} ${next.v}`;
      }
      return;
    }

    const route = run.route!;
    shareBox.hidden = false;
    const myRoute: Route = { ...route, creatorMs: Math.max(100, run.elapsedMs) };
    this.lastShareLink = routeLink(myRoute, window.location.href);
    $<HTMLInputElement>('#share-link').value = this.lastShareLink;
    if (run.kind === 'test') {
      $('#clear-title').textContent = '루트 완등';
      $('#clear-compare').textContent = '이 기록으로 도전장 링크가 만들어졌어요. 친구에게 보내 보세요!';
    } else {
      const diff = run.elapsedMs - route.creatorMs;
      $('#clear-title').textContent = diff < 0 ? '친구를 이겼어요!' : '완등!';
      $('#clear-compare').textContent = `친구 ${formatTime(route.creatorMs)} · 나 ${formatTime(run.elapsedMs)} (${diff < 0 ? '' : '+'}${(diff / 1000).toFixed(1)}초). 내 기록으로 다시 도전장을 보낼 수 있어요.`;
    }
  }

  private setScreen(screen: Screen): void {
    if (screen === 'over' || screen === 'clear') this.resetReplayUi();
    this.screen = screen;
    $('#screen-title').hidden = screen !== 'title';
    $('#screen-grades').hidden = screen !== 'grades';
    $('#screen-howto').hidden = screen !== 'howto';
    $('#screen-pause').hidden = screen !== 'paused';
    $('#screen-over').hidden = screen !== 'over';
    $('#screen-clear').hidden = screen !== 'clear';
    $('#editor').hidden = screen !== 'edit';
    $('#hud').hidden = !(screen === 'play' || screen === 'paused');
    if (screen !== 'play') this.hint('', 0);
  }

  // ───────────── 도전 루트 목록 ─────────────

  private buildGradeList(): void {
    const list = $('#grade-list');
    for (const g of GRADES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'grade-btn';
      btn.dataset.grade = g.id;
      btn.style.setProperty('--grade', g.color);
      btn.innerHTML = `<span class="grade-swatch" aria-hidden="true"></span><span class="grade-name"></span><span class="grade-meta"></span><span class="grade-best"></span><span class="grade-style"></span>`;
      btn.querySelector('.grade-name')!.textContent = `${g.name} ${g.v}`;
      btn.querySelector('.grade-meta')!.textContent = `${g.height}m`;
      btn.addEventListener('click', () => this.startPlay('grade', g, null));
      list.append(btn);
    }
  }

  private refreshGradeList(): void {
    for (const g of GRADES) {
      const btn = $(`[data-grade="${g.id}"]`);
      const best = this.records.grades[g.id];
      const send = this.records.sends[g.id];
      const tries = this.records.tries[g.id] ?? 0;
      // 완등 방식 배지: 플래시(첫 시도) · 레드포인트(몇 번째) · 아직이면 시도 수
      const style = send ? (send.style === 'flash' ? '⚡ 플래시' : `레드포인트 ${send.attempt}번째`) : best === undefined && tries > 0 ? `시도 ${tries}번` : '';
      btn.querySelector('.grade-style')!.textContent = style;
      btn.querySelector('.grade-best')!.textContent = best === undefined ? '아직' : formatTime(best);
      btn.classList.toggle('done', best !== undefined);
      btn.classList.toggle('flash', send?.style === 'flash');
      btn.setAttribute('aria-label', `${g.name} ${g.v}, 높이 ${g.height}미터, ${best === undefined ? '아직 못 오름' : `최고 ${formatTime(best)}`}${style ? `, ${style}` : ''}`);
    }
  }

  // ───────────── 매 프레임 ─────────────

  private update(dt: number): void {
    this.frame += 1;
    this.world.resize();
    if (this.pausedForScreenshot) {
      this.publishDiagnostics();
      return;
    }

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) $('#toast').hidden = true;
    }
    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) $('#hud-hint').classList.remove('show');
    }
    this.hintCooldown = Math.max(0, this.hintCooldown - dt);

    const run = this.run;
    if (this.screen === 'play' && run) this.stepRun(run, dt);
    else if (run && (this.screen === 'over' || this.screen === 'clear')) this.simulate(run, dt, null);

    let focus: Vec2 = { x: 0, y: 3 };
    if (this.screen === 'edit') {
      focus = { x: 0, y: this.editY };
      this.world.showRings([], []);
    } else if (run) {
      focus = run.preview && this.screen === 'play' ? { x: 0, y: this.previewY(run) } : run.climb.pose.body;
      this.world.setClimber(run.climb.pose, run.climb.status === 'fallen');
      this.updateRings(run);
      this.updatePlanMarks(run);
    }
    // 휴대폰: 아래쪽에 손 조종판(엄지가 등반가를 가리지 않게)
    // 고급 모드는 발 조종판 줄이 하나 더 있다
    const feetPads = !!run && !run.climb.autoFeet;
    this.world.padFeet = feetPads;
    // 맨 윗줄은 알림 자리(벽·사람·조종판을 가리지 않음). 마우스 화면은 알림 줄만
    const playing = this.screen === 'play' || this.screen === 'paused';
    const pads = this.coarse && playing;
    const padH = !playing ? 0 : Wall2D.LANE + (pads ? Math.round(Math.min(feetPads ? 280 : 170, this.canvas.clientHeight * (feetPads ? 0.32 : 0.22))) : 0);
    this.world.pads = pads;
    if (padH !== this.world.padH) $('#hud').style.setProperty('--pad-h', `${padH}px`);
    this.world.padH = padH;
    this.world.update(dt, focus, this.snapCamera || !!(run?.preview && this.screen === 'play'), this.reducedMotion);
    // 다시보기: 오르는 동안과 떨어지거나 꼭대기에 닿은 뒤 1.5초까지 모은다(조종판·알림 줄은 빼고)
    if (run && this.screen === 'play') this.replayTail = 1.5;
    if (run && (this.screen === 'play' || ((this.screen === 'over' || this.screen === 'clear') && this.replayTail > 0))) {
      if (this.screen !== 'play') this.replayTail -= dt;
      const h = this.canvas.clientHeight || 1;
      this.replay.capture(this.canvas, dt, Math.min(0.6, this.world.padH / h));
    }
    this.snapCamera = false;
    this.publishDiagnostics();
  }

  /** 물리는 1/120초 단위로 나눠 돌린다(프레임이 느려도 같은 결과). */
  private simulate(run: Run, dt: number, tap: Hold | Cmd | null): ClimbEvent[] {
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const sub = dt / steps;
    const events: ClimbEvent[] = [];
    for (let i = 0; i < steps; i += 1) events.push(...run.climb.update(sub, i === 0 ? tap : null));
    return events;
  }

  private stepRun(run: Run, dt: number): void {
    if (run.preview) {
      // 루트 읽기: 몸은 제자리에서 자리 잡고, 시계는 가지 않는다
      // 저절로 한 번 꼭대기까지 훑은 뒤에는 출발을 누를 때까지 기다린다(끌어서 더 볼 수 있음)
      run.preview.t = Math.min(PREVIEW_DUR, run.preview.t + dt);
      this.simulate(run, Math.min(dt, 0.1), null);
      this.updateHud(run);
      return;
    }
    this.whiffLock = Math.max(0, this.whiffLock - dt);
    for (const hand of [0, 1] as const) {
      if (this.lateGrab[hand] <= 0) continue;
      this.lateGrab[hand] = run.climb.hands[hand] || this.handBusy(hand) ? 0 : this.lateGrab[hand] - dt;
      if (this.lateGrab[hand] <= 0 && !run.climb.hands[hand] && !this.handBusy(hand)) this.queue({ kind: 'reach', hand, at: null });
    }
    const tap = this.cmdQueue.shift() ?? null;
    // 다시보기는 첫 조작(첫 홀드로 손을 뻗음) 조금 전부터 끝까지 담는다
    if (tap) this.replay.arm();
    const events = this.simulate(run, Math.min(dt, 0.1), tap);
    if (run.climb.status === 'climbing') run.elapsedMs += dt * 1000;
    this.handleEvents(run, events);

    if (run.wall) {
      const y = run.climb.pose.body.y;
      const added = run.wall.ensureUpTo(y + 25);
      const dropped = run.wall.dropBelow(y - 16);
      if (added.length || dropped.length) this.world.syncHolds(run.holds());
    }

    if (run.climb.status === 'fallen') {
      run.fallenFor += dt;
      if (run.fallenFor > 1.3) this.finishFall();
    } else if (run.climb.status === 'topped') {
      this.finishTop();
    }
    this.updateHud(run);
  }

  private handleEvents(run: Run, events: ClimbEvent[]): void {
    const p = run.climb.pose;
    for (const e of events) {
      run.counts[e] = (run.counts[e] ?? 0) + 1;
      if (e === 'grab' || e === 'match' || e === 'catch') {
        this.planGrab(run);
      }
      if (e === 'grab' || e === 'match') {
        for (const h of run.climb.hands) this.holdTip(h);
        this.sfx.grab();
        this.world.puff(p.handL.x, p.handL.y, 5);
      } else if (e === 'catch') {
        this.sfx.grab();
        this.world.addShake(0.1);
        this.world.puff((p.handL.x + p.handR.x) / 2, (p.handL.y + p.handR.y) / 2, 12);
      } else if (e === 'pop') {
        this.sfx.dyno();
        this.world.puff(p.body.x, p.body.y - 0.6, 8);
        if ((run.counts.pop ?? 0) <= 2) this.hint('튀어 올라요! 꼭대기에서 손을 뻗어요', 1.8);
      } else if (e === 'dyno') {
        this.sfx.dyno();
        this.world.puff(p.body.x, p.body.y - 0.8, 8);
        if ((run.counts.dyno ?? 0) <= 2) this.hint(run.climb.flight?.target ? '날아올라요! 고리가 홀드에 맞을 때 눌러요' : '날아올라요! 꼭대기에서 손을 뻗어요', 1.8);
      } else if (e === 'deadpoint') {
        this.hint('완벽한 잡기! 힘이 조금 찼어요', 1.4);
        this.world.puff((p.handL.x + p.handR.x) / 2, (p.handL.y + p.handR.y) / 2, 16, '#ffe08a');
      } else if (e === 'whiff') {
        this.whiffLock = WHIFF_LOCK;
        if (run.climb.flight?.target) this.hint('아직 멀어요! 고리가 홀드에 맞을 때 눌러요', 1.2);
        else this.softHint('안 닿아요! 더 가까이서 뻗어요');
      } else if (e === 'step') {
        this.world.puff(p.feet[0]?.x ?? p.body.x, (p.feet[0]?.y ?? p.body.y - 1) - 0.05, 3);
      } else if (e === 'heel') {
        this.softHint('뒤꿈치 걸기! 팔 힘을 덜어 줘요');
      } else if (e === 'shake') {
        this.softHint('한 손을 털며 쉬어요');
      } else if (e === 'tooFar') {
        this.sfx.denied();
        this.hint('너무 멀어요. 고리 있는 홀드만 잡아요', 1.6);
      } else if (e === 'offRoute') {
        this.sfx.denied();
        this.hint(`${run.grade?.name ?? '같은 색'} 홀드만 잡아요`, 1.6);
      } else if (e === 'footOnly') {
        this.sfx.denied();
        this.hint(run.climb.autoFeet ? '발 홀드예요. 발이 저절로 디뎌요' : '발 홀드예요. 발로 디뎌요', 1.6);
      } else if (e === 'needMatch') {
        this.hint('꼭대기는 두 손으로! 다른 손도 뻗어요', 2.2);
      } else if (e === 'footCut') {
        if (!run.climb.autoFeet) this.softHint('발이 빠졌어요! 점선 고리 홀드에 발을');
      } else if (e === 'slipping') {
        this.softHint('손이 미끄러져요! 큰 홀드로 옮겨요');
      } else if (e === 'slip') {
        this.sfx.denied();
        this.world.addShake(0.12);
      } else if (e === 'fall') {
        this.sfx.fall();
        this.world.addShake(0.35);
      }
    }
  }

  private updateHud(run: Run): void {
    const bar = $('#read-bar');
    if (bar.hidden !== !run.preview) bar.hidden = !run.preview;
    if (run.preview) {
      $('#read-count').textContent = `손 순서 ${run.plan.length}수`;
      ($('#read-clear') as HTMLButtonElement).disabled = run.plan.length === 0;
    }
    const h = Math.max(0, run.climb.height);
    const timed = run.kind !== 'endless';
    $('#hud-height').innerHTML = timed ? formatTime(run.elapsedMs) : `${h.toFixed(1)}<small>m</small>`;
    let sub = '';
    if (run.kind === 'endless') sub = `최고 ${Math.max(this.records.endless, h).toFixed(1)}m`;
    else if (run.grade) {
      const best = this.records.grades[run.grade.id];
      sub = `${run.grade.name} ${run.grade.v}${best === undefined ? '' : ` · 최고 ${formatTime(best)}`}`;
    } else if (run.kind === 'challenge') sub = `친구 ${formatTime(run.route!.creatorMs)}`;
    else sub = `${h.toFixed(1)}m`;
    $('#hud-sub').textContent = sub;
    const meter = $('#hud-meter');
    const value = run.climb.meter;
    $('#hud-meter-fill').style.transform = `scaleX(${Math.max(0, Math.min(1, value))})`;
    $('#hud-meter-label').textContent = staminaLabel(run.climb);
    meter.setAttribute('aria-valuenow', String(Math.round(value * 100)));
    meter.classList.toggle('low', value < 0.25 && run.climb.status === 'climbing');
    meter.classList.toggle('resting', run.climb.resting);
  }

  /** 닿는 홀드에 흰 고리, 몸을 던져야 닿는 홀드에 노란 고리. */
  private updateRings(run: Run): void {
    const c = run.climb;
    const f = c.flight;
    this.world.timing = this.screen === 'play' && f?.target ? { target: f.target, toApex: f.tApex - f.t, window: PHYS.deadpoint } : null;
    if (this.screen !== 'play' || c.status !== 'climbing') {
      this.world.showRings([], []);
      return;
    }
    if (c.flight) {
      // 날아가는 중: 잡을 홀드(몸을 당겨 뛰었으면 손이 닿을 만한 홀드)만 표시
      const b = c.pose.body;
      const near = c.flight.target
        ? [c.flight.target]
        : run.holds().filter((h) => canHand(h) && !h.off && h.y > b.y && Math.hypot(h.x - b.x, h.y - b.y - 0.2) < 1.3);
      this.world.showRings([], near);
      return;
    }
    const reach: Hold[] = [];
    const dyno: Hold[] = [];
    const feet: Hold[] = [];
    const body = c.pose.body;
    for (const h of run.holds()) {
      if (Math.abs(h.y - body.y) > 3.5) continue;
      if (!h.off && h.y < body.y && c.footPlan(h) !== null && !c.feet.some((f) => f?.id === h.id)) feet.push(h);
      if (!canHand(h)) continue;
      const plan = c.plan(h);
      if (!plan || 'deny' in plan) continue;
      if (plan.dyno && h.y < body.y) continue;
      (plan.dyno ? dyno : reach).push(h);
    }
    this.world.showRings(reach, dyno, c.autoFeet ? [] : feet);
  }

  // ───────────── 입력 ─────────────

  private bindInput(): void {
    window.addEventListener('keydown', (e) => {
      if (this.screen === 'play') {
        if (e.code === 'Escape' || e.code === 'KeyP') this.pause();
        else if (this.run?.preview && (e.code === 'Space' || e.code === 'Enter')) {
          e.preventDefault();
          this.endPreview(this.run);
        }
      } else if (this.screen === 'paused' && (e.code === 'Escape' || e.code === 'KeyP')) {
        this.resume();
      } else if ((this.screen === 'over' || this.screen === 'clear') && e.code === 'KeyR') {
        this.retry();
      } else if (this.screen === 'howto' && e.code === 'Escape') {
        this.pendingStart = null;
        this.showTitle();
      } else if (this.screen === 'grades' && e.code === 'Escape') {
        this.showTitle();
      }
    });
    window.addEventListener('blur', () => {
      if (this.screen === 'play') this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.screen === 'play') this.pause();
    });

    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      const rect = c.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      if (this.screen === 'play' && this.run) {
        const p = this.world.pointOnWall(ndcX, ndcY);
        if (!p) return;
        this.pressPlay(e, p, ndcX);
      } else if (this.screen === 'edit') {
        c.setPointerCapture(e.pointerId);
        this.drag = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, moved: false };
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this.ctls.has(e.pointerId)) this.moveCtl(e);
      if (this.drag && this.drag.id === e.pointerId) {
        const dy = e.clientY - this.drag.lastY;
        if (Math.abs(e.clientY - this.drag.startY) > 10) this.drag.moved = true;
        if (this.drag.moved) {
          const pv = this.screen === 'play' ? this.run?.preview : null;
          if (pv && this.run) {
            const base = this.run.climb.pose.body.y;
            pv.manual = Math.max(base, Math.min(pv.topY, (pv.manual ?? this.previewY(this.run)) + dy * this.worldPerPixel()));
          } else this.editY = Math.max(3, Math.min(ROUTE.maxHeight, this.editY + dy * this.worldPerPixel()));
          this.drag.lastY = e.clientY;
        }
      }
    });
    const end = (e: PointerEvent) => {
      if (this.ctls.has(e.pointerId)) this.releaseCtl(e.pointerId);
      if (this.drag && this.drag.id === e.pointerId) {
        if (!this.drag.moved && e.type === 'pointerup') {
          const rect = c.getBoundingClientRect();
          const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
          if (this.screen === 'play' && this.run?.preview) {
            const p = this.world.pointOnWall(nx, ny);
            if (p) this.readTap(this.run, p);
          } else if (this.screen === 'edit') this.editTap(nx, ny);
        }
        this.drag = null;
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      const pv = this.screen === 'play' ? this.run?.preview : null;
      if (pv && this.run) {
        e.preventDefault();
        pv.manual = Math.max(this.run.climb.pose.body.y, Math.min(pv.topY, (pv.manual ?? this.previewY(this.run)) - e.deltaY * 0.01));
        return;
      }
      if (this.screen !== 'edit') return;
      e.preventDefault();
      this.editY = Math.max(3, Math.min(ROUTE.maxHeight, this.editY - e.deltaY * 0.01));
    }, { passive: false });
  }

  /** 누른 곳에서 가장 가까운 손·발(없으면 몸통). 날거나 떨어지는 중에는 없음. */
  private pickLimb(climb: Climb, p: Vec2): { kind: 'limb' | 'body'; limb: Limb } | null {
    const spots = this.world.spots;
    if (!spots || climb.status !== 'climbing' || climb.flight) return null;
    const advanced = !climb.autoFeet;
    // 몸통 한가운데를 누르면 몸통(가까운 손·발보다 먼저). 기본 모드는 손만 고른다
    if (advanced && Math.hypot(spots.body.x - p.x, spots.body.y - p.y) < 0.16) return { kind: 'body', limb: 0 };
    const r = Math.max(0.2, 26 * this.worldPerPixel());
    let best: Limb | null = null;
    let bestD = r;
    const list: [Limb, Vec2][] = [[0, spots.hands[0]], [1, spots.hands[1]], [2, spots.feet[0]], [3, spots.feet[1]]];
    for (const [limb, at] of list) {
      if (limb >= 2 && !advanced) continue;
      const d = Math.hypot(at.x - p.x, at.y - p.y);
      // 몸통 앞에 늘어뜨린 빈손은 정확히 눌러야 고른다(몸통 끌기를 가리지 않게)
      const hanging = limb < 2 && !climb.hands[limb as 0 | 1] && Math.hypot(at.x - spots.body.x, at.y - spots.body.y) < 0.35;
      if (hanging && d > 0.08) continue;
      if (d < bestD) {
        bestD = d;
        best = limb;
      }
    }
    if (best !== null) return { kind: 'limb', limb: best };
    if (advanced && Math.hypot(spots.body.x - p.x, spots.body.y - p.y) < Math.max(0.32, 34 * this.worldPerPixel())) return { kind: 'body', limb: 0 };
    return null;
  }

  /** 손가락이 이 손을 조종 중인지 */
  private handBusy(hand: 0 | 1): boolean {
    for (const c of this.ctls.values()) if ((c.kind === 'hand' && c.hand === hand) || (c.kind === 'pad' && c.limb === hand)) return true;
    return false;
  }

  private pressPlay(e: PointerEvent, p: Vec2, ndcX: number): void {
    const run = this.run!;
    const climb = run.climb;
    if (climb.status !== 'climbing') return;
    if (run.preview) {
      // 루트 읽기: 끌면 벽을 훑고, 그냥 누르면 그 홀드를 계획에 넣거나 뺀다(뗄 때 판단)
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, moved: false };
      return;
    }
    if (climb.flight?.target) {
      // 뛰어 잡기: 날아가는 중 누르면 그 홀드를 잡는다. 꼭짓점(고리가 홀드에 딱 맞을 때)이면 완벽한 잡기
      if (this.whiffLock <= 0) this.cmdQueue.push({ kind: 'hand', hold: climb.flight.target });
      return;
    }
    const px = { x: e.clientX, y: e.clientY };
    const touch = e.pointerType !== 'mouse';
    const rect = this.canvas.getBoundingClientRect();
    const padI = this.world.padAt(e.clientX - rect.left, e.clientY - rect.top);
    if (padI !== null) {
      // 조종판: 그 손(발)을 민 만큼 뻗는다
      const limb = padI as Limb;
      if ([...this.ctls.values()].some((c) => c.kind === 'pad' && c.limb === limb) || (limb < 2 && this.handBusy(limb as 0 | 1))) return;
      if (limb >= 2 && (climb.flight || climb.autoFeet)) return;
      const at = limb === 0 ? climb.pose.handL : limb === 1 ? climb.pose.handR : (this.world.spots?.feet[limb - 2] ?? climb.pose.feet[limb - 2] ?? climb.pose.body);
      const pad: Ctl = { kind: 'pad', limb, px, moved: false, anchor: { x: at.x, y: at.y }, target: null };
      this.canvas.setPointerCapture(e.pointerId);
      this.ctls.set(e.pointerId, pad);
      this.world.padFinger[limb] = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.world.selected = LIMB_NAMES[limb];
      if (climb.flight && limb < 2) this.queue({ kind: 'reach', hand: limb as 0 | 1, at: pad.anchor });
      return;
    }
    const pick = this.pickLimb(climb, p);
    let ctl: Ctl | null = null;
    if (climb.flight) {
      // 날아가는 중: 누른 쪽 손을 그리로 뻗어 잡는다
      const hand: 0 | 1 = p.x < climb.pose.body.x ? 0 : 1;
      if (this.handBusy(hand)) return;
      ctl = { kind: 'hand', hand, thumb: touch, touch, px, moved: true, start: p, bodyStart: null };
      this.queue({ kind: 'reach', hand, at: p });
    } else if (pick?.kind === 'limb' && pick.limb >= 2) {
      ctl = { kind: 'foot', foot: (pick.limb - 2) as 0 | 1, px, moved: false, target: null };
    } else if (pick?.kind === 'limb') {
      const hand = pick.limb as 0 | 1;
      if (this.handBusy(hand)) return;
      ctl = { kind: 'hand', hand, thumb: false, touch, px, moved: false, start: p, bodyStart: null };
    } else if (pick?.kind === 'body') {
      const b = climb.pose.body;
      ctl = { kind: 'body', px, moved: false, start: p, bodyStart: { x: b.x, y: b.y }, pull: null };
    } else {
      // 빈 곳: 화면 왼쪽 반은 왼손, 오른쪽 반은 오른손. 끌면 그 손이 따라가고, 잡은 손이면 몸을 당긴다
      const hand: 0 | 1 = ndcX < 0 ? 0 : 1;
      if (this.handBusy(hand)) return;
      const b = climb.pose.body;
      ctl = { kind: 'hand', hand, thumb: true, touch, px, moved: false, start: p, bodyStart: climb.hands[hand] ? { x: b.x, y: b.y } : null };
      if (!climb.hands[hand]) this.queue({ kind: 'reach', hand, at: p });
    }
    this.canvas.setPointerCapture(e.pointerId);
    this.ctls.set(e.pointerId, ctl);
    this.world.selected = ctl.kind === 'body' ? 'body' : ctl.kind === 'foot' ? LIMB_NAMES[ctl.foot + 2] : LIMB_NAMES[ctl.hand];
  }

  private moveCtl(e: PointerEvent): void {
    const g = this.ctls.get(e.pointerId);
    const run = this.run;
    if (!g || !run || this.screen !== 'play') return;
    const rect = this.canvas.getBoundingClientRect();
    if (g.kind === 'pad') {
      this.world.padFinger[g.limb] = { x: e.clientX - rect.left, y: Math.max(rect.height - this.world.padH, e.clientY - rect.top) };
    }
    if (!g.moved && Math.hypot(e.clientX - g.px.x, e.clientY - g.px.y) < 6) return;
    g.moved = true;
    if ((g.kind === 'pad' && g.limb < 2) || (g.kind === 'hand' && !g.thumb)) {
      const hand = (g.kind === 'pad' ? g.limb : g.hand) as 0 | 1;
      const c = run.climb;
      if (c.hands[hand] && !c.hands[hand === 0 ? 1 : 0] && !c.flight) this.softHint('다른 손이 먼저 잡아야 이 손을 뗄 수 있어요');
    }
    if (g.kind === 'pad') {
      // 손가락을 민 만큼(2.5배) 손을 뻗는다. 발은 떼면 그 홀드에 디딘다
      const k = PAD_GAIN * this.worldPerPixel();
      const at = { x: g.anchor.x + (e.clientX - g.px.x) * k, y: g.anchor.y - (e.clientY - g.px.y) * k };
      const climb = run.climb;
      if (g.limb >= 2) {
        g.target = nearestHold(run.holds(), at.x, at.y, 0.45, (h) => !h.off);
        this.world.drag = { from: this.world.spots?.feet[g.limb - 2] ?? g.anchor, to: at, kind: 'limb', target: g.target };
        return;
      }
      const hand = g.limb as 0 | 1;
      // 잡으면 그대로 고정: 이 손가락으로 더 밀어도 떼지 않는다(떼고 다시 눌러야 다시 뻗음)
      if (g.locked || this.justGrabbed(g, climb.hands[hand] !== null)) {
        this.world.drag = null;
        return;
      }
      // 조준 보정: 닿는 홀드 가까이 밀면 그 홀드로 붙는다
      const snap = this.snapAim(run, hand, g.anchor, at, 0.32, g.target);
      const from = hand === 0 ? climb.pose.handL : climb.pose.handR;
      if (!snap && this.aimDyno(run, hand, g, from, at, 0.5)) return;
      g.target = snap;
      g.dyno = false;
      this.holdTip(snap);
      const goal = snap ? { x: snap.x, y: snap.y } : at;
      this.queue({ kind: 'reach', hand, at: goal });
      this.world.drag = { from, to: goal, kind: 'limb', target: snap, aim: at };
      return;
    }
    const p = this.world.pointOnWall(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    if (!p) return;
    const climb = run.climb;
    if (g.kind === 'hand') {
      const holding = climb.hands[g.hand] !== null;
      if (holding && g.thumb) {
        // 잡은 손으로 몸 당기기: 손가락을 내리면 몸이 올라간다
        if (!g.bodyStart) {
          const b = climb.pose.body;
          g.bodyStart = { x: b.x, y: b.y };
          g.start = p;
        }
        const at = { x: g.bodyStart.x - (p.x - g.start.x), y: g.bodyStart.y - (p.y - g.start.y) };
        this.world.drag = { from: g.bodyStart, to: at, kind: 'body', target: null };
        this.queue({ kind: 'body', at });
      } else {
        // 손 뻗기: 잡은 손이면 떼고(다른 손이 버틸 때) 손가락을 따라간다
        g.bodyStart = null;
        if (g.locked || this.justGrabbed(g, climb.hands[g.hand] !== null)) {
          this.world.drag = null;
          return;
        }
        const start = g.hand === 0 ? climb.pose.handL : climb.pose.handR;
        const snap = this.snapAim(run, g.hand, start, p, g.touch ? 0.28 : 0.18, g.target ?? null);
        if (!snap && this.aimDyno(run, g.hand, g, start, p, g.touch ? 0.4 : 0.25)) return;
        g.dyno = false;
        g.target = snap;
        this.holdTip(snap);
        const goal = snap ? { x: snap.x, y: snap.y } : p;
        this.queue({ kind: 'reach', hand: g.hand, at: goal });
        const from = g.hand === 0 ? climb.pose.handL : climb.pose.handR;
        this.world.drag = { from, to: goal, kind: 'limb', target: snap, aim: p };
      }
      return;
    }
    if (g.kind === 'foot') {
      const from = this.world.spots?.feet[g.foot];
      g.target = nearestHold(run.holds(), p.x, p.y, 0.45, (h) => !h.off);
      this.world.drag = { from: from ?? p, to: p, kind: 'limb', target: g.target };
      return;
    }
    const d = { x: p.x - g.start.x, y: p.y - g.start.y };
    if (d.y < -0.22) {
      // 아래로 당기기: 놓으면 반대쪽으로 뛴다. 당기는 동안 몸을 웅크린다
      g.pull = d;
      this.world.drag = { from: g.bodyStart, to: { x: g.bodyStart.x + d.x, y: g.bodyStart.y + d.y }, kind: 'charge', target: null };
      this.queue({ kind: 'body', at: { x: g.bodyStart.x + d.x * 0.3, y: g.bodyStart.y + Math.max(-0.25, d.y * 0.4) } });
    } else {
      g.pull = null;
      const at = { x: g.bodyStart.x + d.x, y: g.bodyStart.y + d.y };
      this.world.drag = { from: g.bodyStart, to: at, kind: 'body', target: null };
      this.queue({ kind: 'body', at });
    }
  }

  /**
   * 뛰어 잡기 조준: 걸어서는 안 닿는 노란 점선 홀드를 가리키면, 손은 거두고(몸을 웅크림) 놓으면 뛸 홀드로 표시한다.
   * 가리킨 게 없으면 false(보통 손 뻗기로).
   */
  private aimDyno(run: Run, hand: 0 | 1, g: { target?: Hold | null; dyno?: boolean }, from: Vec2, at: Vec2, radius: number): boolean {
    const c = run.climb;
    const prev = g.dyno && g.target && c.dynoFor(hand, g.target) ? g.target : null;
    const near = nearestHold(run.holds(), at.x, at.y, radius + 0.15, (h) => c.dynoFor(hand, h));
    const pick = prev && (!near || Math.hypot(prev.x - at.x, prev.y - at.y) < radius * 1.25) ? prev : near;
    if (!pick) return false;
    if (!run.dynoHinted) {
      run.dynoHinted = true;
      this.hint('놓으면 뛰어요! 날아가다 고리가 홀드에 맞을 때 눌러 잡아요', 2.4);
    }
    g.target = pick;
    g.dyno = true;
    // 빈손은 늘어뜨린다(몸을 끌어올리지 않게). 잡은 손은 그대로 두고 놓을 때 뛴다
    if (!c.hands[hand]) this.queue({ kind: 'reach', hand, at: null });
    this.world.drag = { from, to: { x: pick.x, y: pick.y }, kind: 'limb', target: pick, aim: at, dyno: true };
    return true;
  }

  /** 이 손가락으로 뻗은 손이 (한 번 홀드에서 떨어졌다가) 홀드를 잡았으면 고정(locked)한다 */
  private justGrabbed(g: { reached?: boolean; locked?: boolean }, holding: boolean): boolean {
    if (!holding) g.reached = true;
    else if (g.reached) g.locked = true;
    return !!g.locked;
  }

  /** 조준 보정: at에서 radius 안의, 그 손이 닿는 홀드(합손할 홀드 포함) 중 가장 가까운 것 */
  private snapAim(run: Run, hand: 0 | 1, from: Vec2, at: Vec2, radius: number, prev: Hold | null = null): Hold | null {
    const c = run.climb;
    const other = c.hands[hand === 0 ? 1 : 0];
    const own = c.hands[hand];
    const ok = (h: Hold) => canHand(h) && !h.off && (!!c.flight || c.handReaches(hand, h));
    // 1) 손이 가는 길 앞에 닿는 홀드가 있으면 거기서 막힌다(멀리 밀어도 첫 홀드를 잡음)
    const dx = at.x - from.x;
    const dy = at.y - from.y;
    const len2 = dx * dx + dy * dy;
    let first: Hold | null = null;
    let firstT = Infinity;
    if (len2 > 0.01) {
      for (const h of run.holds()) {
        // 지금 잡은 홀드·다른 손 홀드는 지나쳐 간다(합손은 그 홀드로 밀었을 때만)
        if (h.id === own?.id || h.id === other?.id || !ok(h)) continue;
        const t = ((h.x - from.x) * dx + (h.y - from.y) * dy) / len2;
        // 민 곳에서 조금 모자라도 그 방향 앞의 홀드까지(닿는 홀드만)
        if (t <= 0 || t > PATH_AHEAD) continue;
        const px = from.x + dx * t;
        const py = from.y + dy * t;
        if (Math.hypot(h.x - px, h.y - py) > PATH_WIDTH || Math.hypot(h.x - from.x, h.y - from.y) < 0.15) continue;
        if (t < firstT) {
          firstT = t;
          first = h;
        }
      }
    }
    if (first) return first;
    // 2) 아니면 민 곳 가까이의 닿는 홀드로 붙는다(합손할 홀드·지금 잡은 홀드 포함)
    // 합손은 그 홀드를 바로 가리킬 때만(밀기 시작할 때 옆 손 홀드로 끌려가지 않게)
    const near = nearestHold(run.holds(), at.x, at.y, radius, (h) =>
      h.id === other?.id ? Math.hypot(h.x - at.x, h.y - at.y) < 0.22 : h.id === own?.id || ok(h),
    );
    // 커서가 홀드 사이에서 떨리지 않게: 방금 가리키던 홀드가 아직 가까우면 그대로 둔다
    if (prev && prev !== near && prev.id !== other?.id && (prev.id === own?.id || ok(prev))) {
      const dp = Math.hypot(prev.x - at.x, prev.y - at.y);
      if (dp < radius * 1.25 && (!near || dp < Math.hypot(near.x - at.x, near.y - at.y) + 0.1)) return prev;
    }
    return near;
  }

  /** 명령을 줄에 넣는다. 몸통 끌기·손 뻗기는 같은 것의 마지막 것만 남긴다. */
  private queue(cmd: Cmd): void {
    if (cmd.kind === 'body') this.cmdQueue = this.cmdQueue.filter((c) => !(!('id' in c) && c.kind === 'body'));
    if (cmd.kind === 'reach') this.cmdQueue = this.cmdQueue.filter((c) => !(!('id' in c) && c.kind === 'reach' && c.hand === cmd.hand));
    this.cmdQueue.push(cmd);
  }

  private releaseCtl(id: number): void {
    const g = this.ctls.get(id);
    this.ctls.delete(id);
    this.world.drag = null;
    this.world.selected = null;
    const run = this.run;
    if (!g || !run || this.screen !== 'play') return;
    const climb = run.climb;
    if (g.kind === 'pad') {
      this.world.padFinger[g.limb] = null;
      if (g.limb >= 2) {
        if (g.moved) this.cmdQueue.push({ kind: 'limb', limb: g.limb, hold: g.target });
        return;
      }
      // 떼도 잡은 손은 그대로. 못 잡았으면 그만 뻗고 늘어뜨린다
      const hand = g.limb as 0 | 1;
      if (g.dyno && g.target) this.launchDyno(climb, hand, g.target);
      else this.releaseHand(climb, hand, g.target);
      return;
    }
    if (g.kind === 'hand') {
      if (g.dyno && g.target) this.launchDyno(climb, g.hand, g.target);
      else if (!g.bodyStart) this.releaseHand(climb, g.hand, g.target ?? null);
      // 몸을 당기던 손가락이 없으면 힘을 뺀다
      if (![...this.ctls.values()].some((c) => c.kind === 'hand' && c.bodyStart)) this.queue({ kind: 'body', at: null });
      return;
    }
    if (g.kind === 'foot') {
      if (g.moved) this.cmdQueue.push({ kind: 'limb', limb: (g.foot + 2) as Limb, hold: g.target });
      return;
    }
    if (!g.moved) {
      this.queue({ kind: 'body', at: null });
    } else if (g.pull) {
      this.queue({ kind: 'body', at: null });
      this.cmdQueue.push({ kind: 'sling', pull: g.pull });
    }
  }

  /** 노란 점선 홀드를 가리키고 뗐을 때: 그 홀드로 몸을 던진다(아직 뛰어야 닿을 때만) */
  private launchDyno(climb: Climb, hand: 0 | 1, target: Hold): void {
    if (!climb.dynoFor(hand, target)) {
      this.releaseHand(climb, hand, null);
      return;
    }
    this.queue({ kind: 'reach', hand, at: null });
    this.cmdQueue.push({ kind: 'limb', limb: hand, hold: target });
  }

  /** 손가락을 뗄 때: 노린 홀드가 있으면 손이 마저 가서 잡고, 없으면 그만 뻗는다 */
  private releaseHand(climb: Climb, hand: 0 | 1, target: Hold | null): void {
    if (climb.hands[hand]) return;
    if (target) {
      this.lateGrab[hand] = 2;
      return;
    }
    this.queue({ kind: 'reach', hand, at: null });
  }

  // ───────────── 다시보기 GIF ─────────────

  private replayCaption(): string {
    const run = this.run;
    if (!run) return 'Climino';
    if (run.climb.status === 'topped') {
      const what = run.grade ? `${run.grade.name} ${run.grade.v} 완등` : '루트 완등';
      return `Climino · ${what} ${formatTime(run.elapsedMs)}`;
    }
    return `Climino · ${run.climb.height.toFixed(1)}m${run.kind === 'endless' ? ' 무한' : ''}`;
  }

  private replayBox(): HTMLElement {
    return $(this.screen === 'clear' ? '#screen-clear .replay-box' : '#screen-over .replay-box');
  }

  private resetReplayUi(): void {
    if (this.replayUrl) URL.revokeObjectURL(this.replayUrl);
    this.replayUrl = '';
    for (const box of document.querySelectorAll<HTMLElement>('.replay-box')) {
      box.querySelector<HTMLImageElement>('.replay-img')!.hidden = true;
      box.querySelector<HTMLElement>('.replay-actions')!.hidden = true;
      const make = box.querySelector<HTMLButtonElement>('.replay-make')!;
      make.hidden = false;
      make.disabled = false;
      box.querySelector('.replay-status')!.textContent = '';
    }
  }

  private async makeReplay(): Promise<void> {
    const box = this.replayBox();
    const make = box.querySelector<HTMLButtonElement>('.replay-make')!;
    const status = box.querySelector('.replay-status')!;
    // 끝난 뒤 장면까지 담기도록 잠깐 기다린다
    while (this.replayTail > 0 && (this.screen === 'over' || this.screen === 'clear')) await new Promise((r) => setTimeout(r, 100));
    if (this.replay.length === 0) {
      status.textContent = '담긴 장면이 없어요';
      return;
    }
    make.disabled = true;
    status.textContent = 'GIF 만드는 중…';
    const blob = await this.replay.toGif(this.replayCaption(), (done) => {
      status.textContent = `GIF 만드는 중… ${Math.round(done * 100)}%`;
    });
    if (!blob) {
      status.textContent = 'GIF를 만들지 못했어요';
      make.disabled = false;
      return;
    }
    this.replayBlob = blob;
    if (this.replayUrl) URL.revokeObjectURL(this.replayUrl);
    this.replayUrl = URL.createObjectURL(blob);
    const img = box.querySelector<HTMLImageElement>('.replay-img')!;
    img.src = this.replayUrl;
    img.hidden = false;
    make.hidden = true;
    const save = box.querySelector<HTMLAnchorElement>('.replay-save')!;
    save.href = this.replayUrl;
    save.download = `climino-${Date.now()}.gif`;
    const file = new File([blob], 'climino.gif', { type: 'image/gif' });
    box.querySelector<HTMLButtonElement>('.replay-share')!.hidden = !(navigator.canShare?.({ files: [file] }) ?? false);
    box.querySelector<HTMLElement>('.replay-actions')!.hidden = false;
    // 아이폰·아이패드는 내려받으면 '파일' 앱으로 가므로, 공유 창의 '이미지 저장'으로 사진 앱(갤러리)에 바로 넣는다
    const toPhotos = isAppleMobile() && (navigator.canShare?.({ files: [file] }) ?? false);
    save.textContent = toPhotos ? '사진에 저장' : '저장하기';
    save.dataset.photos = toPhotos ? '1' : '';
    const size = `${(blob.size / 1024 / 1024).toFixed(1)}MB`;
    const sec = Math.round(this.replay.seconds);
    const speed = this.replay.speed;
    const len = `전체 ${sec >= 60 ? `${Math.floor(sec / 60)}분 ${sec % 60}초` : `${sec}초`}${speed > 1.05 ? ` · ${speed.toFixed(1)}배 빨리` : ''}`;
    status.textContent = toPhotos ? `${size} · ${len} · '사진에 저장' 뒤 '이미지 저장'을 누르면 사진 앱에 들어가요` : `${size} · ${len}`;
  }

  /** 저장 단추: 아이폰은 사진 앱으로, 그 밖에는 파일로 내려받는다(안드로이드는 갤러리의 Download 앨범에 보임) */
  private async saveReplay(e: Event, save: HTMLAnchorElement): Promise<void> {
    if (!save.dataset.photos || !this.replayBlob) return;
    e.preventDefault();
    const file = new File([this.replayBlob], save.download || 'climino.gif', { type: 'image/gif' });
    try {
      // 파일만 넘겨야 공유 창에 '이미지 저장'이 나온다(글을 같이 넘기면 빠질 수 있음)
      await navigator.share({ files: [file] });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      // 공유 창을 못 열면 예전처럼 내려받는다
      save.dataset.photos = '';
      save.click();
    }
  }

  private async shareReplay(): Promise<void> {
    if (!this.replayBlob) return;
    const file = new File([this.replayBlob], 'climino.gif', { type: 'image/gif' });
    try {
      await navigator.share({ files: [file], title: 'Climino 다시보기', text: this.replayCaption() });
    } catch {
      // 사용자가 공유 창을 닫으면 아무것도 하지 않는다
    }
  }

  private endGrip(): void {
    this.lateGrab = [0, 0];
    this.ctls.clear();
    this.world.padFinger = [null, null, null, null];
    this.world.drag = null;
    this.world.selected = null;
  }

  private worldPerPixel(): number {
    return this.world.worldPerPixel;
  }

  private pause(): void {
    if (this.screen !== 'play') return;
    this.setScreen('paused');
    this.drawHoldLegend();
    $('#hud').hidden = false;
    $('#resume-button').focus();
  }

  private resume(): void {
    if (this.screen !== 'paused') return;
    this.setScreen('play');
  }

  // ───────────── 버튼 ─────────────

  private bindUi(): void {
    // 게임 중에도 홀드 설명을 보게: 플레이 방법의 홀드 표를 일시정지 화면에도
    const legend = document.querySelector('#screen-howto .hold-legend');
    if (legend) $('#pause-legend').replaceChildren(legend.cloneNode(true));
    $('[data-mode="challenge"]').addEventListener('click', () => this.showGrades());
    $('[data-mode="endless"]').addEventListener('click', () => this.startPlay('endless', null, null));
    $('[data-mode="create"]').addEventListener('click', () => this.openEditor());
    $('#grades-back').addEventListener('click', () => this.showTitle());
    $('#howto-open').addEventListener('click', () => {
      this.pendingStart = null;
      this.showHowto();
    });
    $('#howto-start').addEventListener('click', () => this.closeHowto());
    for (const b of document.querySelectorAll('.replay-make')) b.addEventListener('click', () => void this.makeReplay());
    for (const b of document.querySelectorAll('.replay-share')) b.addEventListener('click', () => void this.shareReplay());
    for (const b of document.querySelectorAll<HTMLAnchorElement>('.replay-save')) b.addEventListener('click', (e) => void this.saveReplay(e, b));
    $('#howto-back').addEventListener('click', () => {
      this.pendingStart = null;
      this.showTitle();
    });
    $<HTMLInputElement>('#advanced-toggle').addEventListener('change', (e) => {
      this.saveSettings({ advanced: (e.currentTarget as HTMLInputElement).checked });
    });
    $('#challenge-start').addEventListener('click', () => {
      if (this.challenge) this.startPlay('challenge', null, this.challenge);
    });
    $('#pause-button').addEventListener('click', () => this.pause());
    $('#read-go').addEventListener('click', () => {
      if (this.screen === 'play' && this.run?.preview) this.endPreview(this.run);
    });
    $('#read-clear').addEventListener('click', () => {
      if (this.screen === 'play' && this.run?.preview) this.run.plan = [];
    });
    $('#resume-button').addEventListener('click', () => this.resume());
    $('#pause-home').addEventListener('click', () => {
      // 중간에 나가도 그때까지 오른 높이는 기록에 남긴다. 도전 루트는 출발했으면 한 번 시도한 것으로 센다
      if (this.run?.kind === 'endless') saveEndless(this.storage, this.records, this.run.climb.height);
      else if (this.run?.grade && this.run.elapsedMs > 0 && this.run.climb.status === 'climbing') recordFall(this.storage, this.records, this.run.grade.id);
      this.showTitle();
    });
    $('#retry-button').addEventListener('click', () => this.retry());
    $('#over-home').addEventListener('click', () => this.showTitle());
    $('#clear-retry').addEventListener('click', () => this.retry());
    $('#clear-next').addEventListener('click', () => {
      const g = this.run?.grade;
      const next = g ? GRADES[GRADES.indexOf(g) + 1] : undefined;
      if (next) this.startPlay('grade', next, null);
    });
    $('#clear-home').addEventListener('click', () => this.showTitle());
    $('#clear-edit').addEventListener('click', () => this.openEditor());
    $('#copy-link').addEventListener('click', () => void this.copyLink());

    $('#edit-up').addEventListener('click', () => (this.editY = Math.min(ROUTE.maxHeight, this.editY + 3)));
    $('#edit-down').addEventListener('click', () => (this.editY = Math.max(3, this.editY - 3)));
    $('#edit-exit').addEventListener('click', () => this.showTitle());
    $('#edit-clear').addEventListener('click', () => {
      this.editHolds = [];
      this.refreshEditor();
    });
    $('#edit-test').addEventListener('click', () => this.testRoute());
  }

  private async copyLink(): Promise<void> {
    const status = $('#copy-status');
    const input = $<HTMLInputElement>('#share-link');
    try {
      if (navigator.share && this.coarse) {
        await navigator.share({ title: 'Climino 도전장', text: '이 루트, 나보다 빨리 오를 수 있어?', url: this.lastShareLink });
        status.textContent = '보냈어요';
        return;
      }
      await navigator.clipboard.writeText(this.lastShareLink);
      status.textContent = '복사했어요. 친구에게 붙여 넣어 보내세요';
    } catch {
      input.focus();
      input.select();
      status.textContent = '링크를 길게 눌러 복사해 주세요';
    }
  }

  // ───────────── 루트 만들기 ─────────────

  private openEditor(): void {
    this.run = null;
    this.world.setClimber(null);
    this.world.setBest(null, 0);
    this.setScreen('edit');
    this.snapCamera = true;
    this.refreshEditor();
  }

  private editTap(ndcX: number, ndcY: number): void {
    const p = this.world.pointOnWall(ndcX, ndcY);
    if (!p || Math.abs(p.x) > WALL.halfWidth) return;
    const near = nearestHold(this.editHolds, p.x, p.y, 0.35);
    if (near) {
      // 누를 때마다: 큰 홀드 → 작은 홀드 → 발 홀드 → 지우기
      if (near.kind === 'jug') near.kind = 'crimp';
      else if (near.kind === 'crimp') near.kind = 'foot';
      else this.editHolds = this.editHolds.filter((h) => h !== near);
    } else {
      if (this.editHolds.length >= ROUTE.maxHolds) {
        this.toast(`홀드는 ${ROUTE.maxHolds}개까지 놓을 수 있어요`);
        return;
      }
      const pos = clampHoldPosition(p.x, p.y);
      this.editHolds.push({ id: this.editNextId++, x: pos.x, y: pos.y, kind: 'jug' });
    }
    this.sfx.grab();
    this.refreshEditor();
  }

  /** 편집 중 홀드를 화면에 그린다. 손으로 잡는 가장 높은 홀드는 꼭대기(TOP)로 보인다. */
  private refreshEditor(): void {
    const shown = markTop(this.editHolds.map((h) => ({ ...h })));
    this.world.syncHolds(shown);
    const n = this.editHolds.length;
    const hands = handHoldCount(this.editHolds);
    const topY = hands ? Math.max(...this.editHolds.filter((h) => h.kind !== 'foot').map((h) => h.y)) : 0;
    $('#editor-info').textContent =
      n === 0
        ? '벽을 눌러 홀드를 놓아요. 다시 누르면 작은 홀드 → 발 홀드 → 지우기'
        : `홀드 ${n}개 · 높이 ${topY.toFixed(1)}m · 손 홀드 중 가장 높은 곳이 꼭대기`;
    $<HTMLButtonElement>('#edit-test').disabled = hands < MIN_HAND_HOLDS;
    this.saveDraft();
  }

  private testRoute(): void {
    if (handHoldCount(this.editHolds) < MIN_HAND_HOLDS) {
      this.toast(`손으로 잡는 홀드를 ${MIN_HAND_HOLDS}개 이상 놓아 주세요`);
      return;
    }
    const holds = markTop(this.editHolds.map((h, i) => ({ id: i, x: h.x, y: h.y, kind: h.kind })));
    this.startPlay('test', null, { holds, creatorMs: 1 });
  }

  private saveDraft(): void {
    try {
      if (handHoldCount(this.editHolds) < ROUTE.minHolds) {
        this.storage?.removeItem(DRAFT_KEY);
        return;
      }
      const holds = this.editHolds.map((h, i) => ({ id: i, x: h.x, y: h.y, kind: h.kind }));
      this.storage?.setItem(DRAFT_KEY, encodeRoute({ holds, creatorMs: 1 }));
    } catch {
      // 저장 못 해도 편집은 계속
    }
  }

  private loadDraft(): void {
    const code = this.storage?.getItem(DRAFT_KEY);
    const draft = code ? decodeRoute(code) : null;
    if (!draft) return;
    // 꼭대기 표시는 화면에서만 붙인다
    this.editHolds = draft.holds.map((h) => ({ ...h, kind: h.kind === 'top' ? 'jug' : h.kind }));
    this.editNextId = this.editHolds.length;
  }

  // ───────────── 알림 ─────────────

  private hint(text: string, seconds: number): void {
    const el = $('#hud-hint');
    el.textContent = text;
    el.classList.toggle('show', seconds > 0 && text.length > 0);
    this.hintTimer = seconds;
  }

  /** 홀드를 처음 겨누거나 잡을 때 그 홀드 설명을 한 번 띄운다(한 판에 종류마다 한 번). */
  private holdTip(h: Hold | null): void {
    const run = this.run;
    if (!h || !run || run.preview || h.off) return;
    const key = h.kind === 'top' ? 'top' : h.rest ? 'rest' : h.kind === 'crimp' ? 'crimp' : null;
    if (!key || run.tips.has(key)) return;
    run.tips.add(key);
    this.hint(HOLD_TIPS[key], 2.4);
  }

  /** 자주 일어나는 일(발 빠짐·미끄러짐) 알림은 가끔만. */
  private softHint(text: string): void {
    if (this.hintCooldown > 0 || this.hintTimer > 0) return;
    this.hint(text, 1.4);
    this.hintCooldown = 5;
  }

  private toast(text: string): void {
    const el = $('#toast');
    el.textContent = text;
    el.hidden = false;
    this.toastTimer = 3;
  }

  // ───────────── 시험용 ─────────────

  private installTestHooks(): void {
    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        this.seedOverride = value;
      },
      setState: (name: string) => {
        if (name === 'title') this.showTitle();
        else if (name === 'grades') this.showGrades();
        else if (name === 'edit') this.openEditor();
        else if (name === 'play-endless') this.startPlay('endless', null, null);
        else if (name.startsWith('play-grade-')) {
          const g = gradeById(name.slice('play-grade-'.length));
          if (!g) throw new Error(`모르는 상태: ${name}`);
          this.startPlay('grade', g, null);
        } else throw new Error(`모르는 상태: ${name}`);
        this.hint('', 0);
        return { state: name };
      },
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
      },
      hideDebugUi: () => undefined,
      holdScreenPos: (id: number) => {
        const h = this.run?.holds().find((x) => x.id === id);
        if (!h) return null;
        return this.world.toScreen(h.x, h.y);
      },
      wallScreenPos: (x: number, y: number) => this.world.toScreen(x, y),
      padRect: (i: number) => this.world.padRect(i),
      aimDebug: () => {
        const c = this.run?.climb;
        return c ? JSON.stringify({ aim: c.aim, free: c.freeHand, hands: c.hands.map((h) => h?.id ?? null), late: this.lateGrab, moving: !!c.moving, body: c.pose.body }) : '';
      },
      limbScreenPos: (name: string) => {
        const sp = this.world.spots;
        if (!sp) return null;
        const at = { handL: sp.hands[0], handR: sp.hands[1], footL: sp.feet[0], footR: sp.feet[1], body: sp.body }[name];
        return at ? this.world.toScreen(at.x, at.y) : null;
      },
      heldTop: () => {
        const hs = this.run?.climb.hands ?? [];
        return Math.max(-Infinity, ...hs.map((h) => h?.y ?? -Infinity));
      },
      footReachable: () => {
        const run = this.run;
        if (!run) return [];
        return run
          .holds()
          .filter((h) => !h.off && run.climb.footPlan(h) !== null)
          .map(({ id, x, y, kind }) => ({ id, x, y, kind }));
      },
      reachable: () => {
        const run = this.run;
        if (!run || run.climb.busy) return [];
        const out: { id: number; x: number; y: number; kind: string; hand: 0 | 1 }[] = [];
        for (const h of run.holds()) {
          const plan = run.climb.plan(h);
          if (plan && !('deny' in plan) && !plan.dyno) out.push({ id: h.id, x: h.x, y: h.y, kind: h.kind, hand: plan.hand });
        }
        return out;
      },
      dynoTargets: () => {
        const run = this.run;
        if (!run || run.climb.busy) return [];
        const out: { id: number; x: number; y: number; hand: 0 | 1 }[] = [];
        for (const h of run.holds()) for (const hand of [0, 1] as const) if (run.climb.dynoFor(hand, h)) out.push({ id: h.id, x: h.x, y: h.y, hand });
        return out;
      },
    };
  }

  private publishDiagnostics(): void {
    const c = this.run?.climb;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      screen: this.screen,
      mode: this.run?.kind ?? null,
      grade: this.run?.grade?.id ?? null,
      height: c?.height ?? 0,
      status: c?.status ?? null,
      meter: c?.meter ?? null,
      elapsedMs: this.run?.elapsedMs ?? 0,
      body: c ? { ...c.pose.body } : null,
      speed: c?.speed ?? 0,
      airborne: c?.pose.airborne ?? false,
      busy: c?.busy ?? false,
      preview: !!this.run?.preview,
      planHits: this.run?.planHits ?? 0,
      toApex: c?.flight ? c.flight.tApex - c.flight.t : null,
      feet: c ? c.feet.filter(Boolean).length : 0,
      hands: c ? c.hands.filter(Boolean).length : 0,
      autoFeet: c?.autoFeet ?? true,
      events: { ...(this.run?.counts ?? {}) },
      holdCount: this.run?.holds().length ?? this.editHolds.length,
      editHolds: this.editHolds.length,
      shareLink: this.lastShareLink,
      draw: this.world.stats,
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: window.devicePixelRatio,
      },
    };
  }
}

/** 아이폰·아이패드(데스크톱 모드 아이패드 포함) */
function isAppleMobile(): boolean {
  return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
