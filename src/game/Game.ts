import * as THREE from 'three';
import { OutlineEffect } from 'three/addons/effects/OutlineEffect.js';
import { ROUTE, WALL } from '../config';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import {
  createMode,
  JumpMode,
  ReachMode,
  type ClimbMode,
  type ModeEvent,
  type ModeId,
  type ModeInput,
  type Vec2,
} from '../logic/modes';
import { loadBests, saveBest, type Bests } from '../logic/records';
import { clampHoldPosition, decodeRoute, encodeRoute, markTop, readRouteFromHash, routeLink, type Route } from '../logic/route';
import { EndlessWall, nearestHold, type Hold } from '../logic/wall';
import { Climber } from '../render/Climber';
import { World } from '../render/World';
import { Sfx } from '../ui/Sfx';

type Screen = 'title' | 'play' | 'paused' | 'over' | 'clear' | 'edit';

interface Run {
  modeId: ModeId;
  mode: ClimbMode;
  holds: () => readonly Hold[];
  wall: EndlessWall | null;
  route: Route | null;
  /** 'test' = 내가 만든 루트 시험, 'challenge' = 친구 링크 */
  source: 'endless' | 'test' | 'challenge';
  elapsedMs: number;
  fallenFor: number;
  startY: number;
  /** 이번 판에 일어난 일 횟수(시험·진단용) */
  counts: Partial<Record<ModeEvent, number>>;
}

const MODE_NAME: Record<ModeId, string> = { reach: '홀드 잡기', swing: '흔들기', jump: '점프' };
const FAIL_TEXT = {
  stamina: '힘이 다 빠졌어요',
  grip: '손이 미끄러졌어요',
  missed: '홀드를 놓쳤어요',
} as const;
const DRAFT_KEY = 'climino.draft.v1';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`없는 요소: ${sel}`);
  return el;
};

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
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new World();
  private readonly climber = new Climber(this.world.toonGradient);
  private outline!: OutlineEffect;
  private readonly sfx = new Sfx();
  private readonly loop: Loop;
  private readonly storage = safeStorage();
  private readonly bests: Bests;
  private screen: Screen = 'title';
  private run: Run | null = null;
  private seedOverride: number | null = null;
  private reducedMotion = false;
  private pausedForScreenshot = false;
  private frame = 0;
  private hintTimer = 0;
  private toastTimer = 0;
  private snapCamera = true;
  private challenge: Route | null = null;
  private lastShareLink = '';

  // 입력
  private readonly keys = new Set<string>();
  private releaseQueued = false;
  private tapQueued: Hold | null = null;
  private readonly pointerSides = new Map<number, 'left' | 'right'>();
  private readonly buttonsHeld = { left: false, right: false };
  private readonly coarse = window.matchMedia('(pointer: coarse)').matches;

  // 편집
  private editHolds: Hold[] = [];
  private editMode: ModeId = 'reach';
  private editY = 3;
  private editNextId = 0;
  private drag: { id: number; startY: number; lastY: number; moved: boolean } | null = null;

  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = createRenderer(canvas);
    this.world.scene.add(this.climber.group);
    this.bests = loadBests(this.storage);
    // 만화 외곽선: 남색 잉크, 화면 크기에 비례한 두께
    this.outline = new OutlineEffect(this.renderer, { defaultThickness: 0.009, defaultColor: [0.09, 0.06, 0.17] });
    this.loop = new Loop((dt) => this.update(dt), () => this.outline.render(this.world.scene, this.world.camera));
    // Jua 글꼴이 늦게 오면 벽의 높이 스티커를 다시 그린다
    void document.fonts?.load('64px Jua').then(() => this.world.resetMarkers()).catch(() => undefined);
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.bindUi();
    this.bindInput();
    this.loadDraft();

    const fromLink = readRouteFromHash(window.location.hash);
    if (fromLink === null) this.toast('링크가 깨졌어요. 끝없는 벽부터 올라 보세요.');
    if (fromLink) this.challenge = fromLink;

    resizeRenderer(this.renderer, this.world.camera, 2);
    this.showTitle();
    this.installTestHooks();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.sfx.dispose();
    this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
  }

  // ───────────── 흐름 ─────────────

  private showTitle(): void {
    this.screen = 'title';
    // 첫 화면 뒤에는 시작 지점의 벽을 보여 준다(움직이지 않음).
    this.beginRun('reach', null, 'endless');
    this.setScreen('title');
    for (const id of ['reach', 'swing', 'jump'] as const) {
      $(`[data-best="${id}"]`).textContent = `최고 ${this.bests[id].toFixed(1)}m`;
    }
    const banner = $('#challenge-banner');
    banner.hidden = !this.challenge;
    if (this.challenge) {
      $('#challenge-text').textContent = `${MODE_NAME[this.challenge.mode]} 모드 · 홀드 ${this.challenge.holds.length}개 · 친구 기록 ${formatTime(this.challenge.creatorMs)}. 더 빨리 꼭대기에 올라 보세요!`;
    }
  }

  private beginRun(modeId: ModeId, route: Route | null, source: Run['source']): void {
    let wall: EndlessWall | null = null;
    let holds: () => readonly Hold[];
    if (route) {
      const routeHolds = route.holds.map((h) => ({ ...h }));
      holds = () => routeHolds;
    } else {
      const seed = this.seedOverride ?? Math.floor(Math.random() * 1e9);
      const w = new EndlessWall(seed);
      w.ensureUpTo(30);
      wall = w;
      holds = () => w.holds;
    }
    const mode = createMode(modeId, holds);
    const startY = route ? Math.min(...route.holds.map((h) => h.y)) : WALL.startHoldY;
    this.run = { modeId, mode, holds, wall, route, source, elapsedMs: 0, fallenFor: 0, startY, counts: {} };
    this.keys.clear();
    this.pointerSides.clear();
    this.tapQueued = null;
    this.releaseQueued = false;
    this.snapCamera = true;
    this.world.syncHolds(holds());
    this.world.setBest(route ? null : this.bests[modeId], WALL.startHoldY);
    this.climber.group.visible = true;
  }

  private startPlay(modeId: ModeId, route: Route | null, source: Run['source']): void {
    this.beginRun(modeId, route, source);
    this.setScreen('play');
    const touch = this.coarse;
    const hints: Record<ModeId, string> = {
      reach: '흰 고리가 있는 홀드를 눌러요. 노란 고리는 뛰어 잡기(힘 많이 씀)',
      swing: touch ? '◀ ▶를 눌러 흔들고, 높이 올라갈 때 놓기!' : '←/→로 흔들고, 높이 올라갈 때 스페이스로 놓기!',
      jump: touch ? '◀ ▶로 움직여 홀드를 밟아요' : '←/→로 움직여 홀드를 밟아요',
    };
    this.hint(route ? `${hints[modeId]} · 금색 홀드가 꼭대기` : hints[modeId], 3.5);
  }

  private retry(): void {
    if (!this.run) return;
    this.startPlay(this.run.modeId, this.run.route, this.run.source);
  }

  private finishFall(): void {
    const run = this.run!;
    this.setScreen('over');
    $('#over-reason').textContent = run.mode.failReason ? FAIL_TEXT[run.mode.failReason] : '';
    $('#over-height').textContent = run.mode.height.toFixed(1);
    if (run.source === 'endless') {
      const isNew = saveBest(this.storage, this.bests, run.modeId, run.mode.height);
      $('#over-title').textContent = isNew ? '새 기록!' : '떨어졌어요';
      $('#over-best').textContent = isNew ? `${MODE_NAME[run.modeId]} 최고 기록을 넘었어요` : `${MODE_NAME[run.modeId]} 최고 ${this.bests[run.modeId].toFixed(1)}m`;
    } else {
      $('#over-title').textContent = '떨어졌어요';
      $('#over-best').textContent = '처음부터 다시 올라 보세요';
    }
    $('#retry-button').focus();
  }

  private finishTop(): void {
    const run = this.run!;
    const route = run.route!;
    this.sfx.top();
    this.world.puff(run.mode.pose.body.x, run.mode.pose.body.y + 1, 24, '#f5c542');
    this.setScreen('clear');
    $('#clear-time').textContent = formatTime(run.elapsedMs);
    const shareBox = $('#share-box');
    shareBox.hidden = false;
    $('#copy-status').textContent = '';
    const myRoute: Route = { ...route, creatorMs: Math.max(100, run.elapsedMs) };
    this.lastShareLink = routeLink(myRoute, window.location.href);
    $<HTMLInputElement>('#share-link').value = this.lastShareLink;
    $('#clear-edit').hidden = run.source !== 'test';
    if (run.source === 'test') {
      $('#clear-title').textContent = '루트 완등';
      $('#clear-compare').textContent = '이 기록으로 도전장 링크가 만들어졌어요. 친구에게 보내 보세요!';
    } else {
      const diff = run.elapsedMs - route.creatorMs;
      $('#clear-title').textContent = diff < 0 ? '친구를 이겼어요!' : '완등!';
      $('#clear-compare').textContent = `친구 ${formatTime(route.creatorMs)} · 나 ${formatTime(run.elapsedMs)} (${diff < 0 ? '' : '+'}${(diff / 1000).toFixed(1)}초). 내 기록으로 다시 도전장을 보낼 수 있어요.`;
    }
  }

  private setScreen(screen: Screen): void {
    this.screen = screen;
    $('#screen-title').hidden = screen !== 'title';
    $('#screen-pause').hidden = screen !== 'paused';
    $('#screen-over').hidden = screen !== 'over';
    $('#screen-clear').hidden = screen !== 'clear';
    $('#editor').hidden = screen !== 'edit';
    $('#hud').hidden = !(screen === 'play' || screen === 'paused');
    const modeId = this.run?.modeId;
    const showTouch = screen === 'play' && this.coarse && modeId !== 'reach';
    $('#touch-controls').hidden = !showTouch;
    $('#btn-release').hidden = modeId !== 'swing';
    if (screen !== 'play') this.hint('', 0);
  }

  // ───────────── 매 프레임 ─────────────

  private update(dt: number): void {
    this.frame += 1;
    resizeRenderer(this.renderer, this.world.camera, 2);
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

    const run = this.run;
    if (this.screen === 'play' && run) this.stepRun(run, dt);
    else if (run && (this.screen === 'over' || this.screen === 'clear')) {
      run.mode.update(dt, { left: false, right: false, release: false, tapHold: null });
    }

    let focus: Vec2 = { x: 0, y: 3 };
    if (this.screen === 'edit') {
      focus = { x: 0, y: this.editY };
      this.world.showRings([], []);
    } else if (run) {
      focus = run.mode.pose.body;
      this.updateClimber(run, dt);
      this.updateRings(run);
    }
    this.world.update(dt, focus, this.snapCamera, this.reducedMotion);
    this.snapCamera = false;
    this.publishDiagnostics();
  }

  private stepRun(run: Run, dt: number): void {
    const input: ModeInput = {
      left: this.keys.has('left') || this.buttonsHeld.left || [...this.pointerSides.values()].includes('left'),
      right: this.keys.has('right') || this.buttonsHeld.right || [...this.pointerSides.values()].includes('right'),
      release: this.releaseQueued,
      tapHold: this.tapQueued,
    };
    this.releaseQueued = false;
    this.tapQueued = null;

    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const sub = dt / steps;
    const events: ModeEvent[] = [];
    for (let i = 0; i < steps; i += 1) {
      events.push(...run.mode.update(sub, i === 0 ? input : { ...input, release: false, tapHold: null }));
      if (run.mode.status !== 'climbing') break;
    }
    if (run.mode.status === 'climbing') run.elapsedMs += dt * 1000;
    this.handleEvents(run, events);

    if (run.wall) {
      const added = run.wall.ensureUpTo(run.mode.pose.body.y + 25);
      const dropped = run.wall.dropBelow(run.mode.pose.body.y - 16);
      if (added.length || dropped.length) this.world.syncHolds(run.holds());
    }
    if (run.mode instanceof JumpMode && events.includes('crumble')) {
      this.world.syncHolds(run.holds(), run.mode.broken);
    }

    if (run.mode.status === 'fallen') {
      run.fallenFor += dt;
      if (run.fallenFor > 1.1) this.finishFall();
    } else if (run.mode.status === 'topped') {
      this.finishTop();
    }
    this.updateHud(run);
  }

  private handleEvents(run: Run, events: ModeEvent[]): void {
    const p = run.mode.pose;
    for (const e of events) {
      run.counts[e] = (run.counts[e] ?? 0) + 1;
      if (e === 'grab') {
        this.sfx.grab();
        this.world.puff(run.mode instanceof ReachMode ? p.handL.x : p.handL.x, p.handL.y, 5);
      } else if (e === 'dyno') {
        this.sfx.dyno();
        this.world.addShake(0.12);
        this.world.puff(p.handR.x, p.handR.y, 10);
      } else if (e === 'tooFar') {
        this.sfx.denied();
        this.hint('너무 멀어요. 고리가 있는 홀드만 잡을 수 있어요', 1.6);
      } else if (e === 'release') this.sfx.release();
      else if (e === 'land') this.sfx.land();
      else if (e === 'crumble') {
        this.sfx.crumble();
        this.world.puff(p.body.x, p.body.y - 0.75, 10, '#ff8a3d');
        this.world.addShake(0.08);
      } else if (e === 'slip') {
        this.hint('손이 미끄러져요!', 1.2);
      } else if (e === 'fall') {
        this.sfx.fall();
        this.world.addShake(0.35);
      }
    }
  }

  private updateHud(run: Run): void {
    const h = Math.max(0, run.mode.height);
    $('#hud-height').innerHTML = `${h.toFixed(1)}<small>m</small>`;
    $('#hud-sub').textContent =
      run.source === 'endless'
        ? `최고 ${Math.max(this.bests[run.modeId], h).toFixed(1)}m`
        : `${formatTime(run.elapsedMs)}${run.source === 'challenge' ? ` / 친구 ${formatTime(run.route!.creatorMs)}` : ''}`;
    const meter = $('#hud-meter');
    const value = run.mode.meter;
    meter.hidden = value === null;
    if (value !== null) {
      $('#hud-meter-fill').style.transform = `scaleX(${Math.max(0, Math.min(1, value))})`;
      $('#hud-meter-label').textContent = run.modeId === 'reach' ? '힘' : '악력';
      meter.setAttribute('aria-label', run.modeId === 'reach' ? '힘' : '악력');
      meter.setAttribute('aria-valuenow', String(Math.round(value * 100)));
      meter.classList.toggle('low', value < 0.25 && run.mode.status === 'climbing');
    }
  }

  private updateRings(run: Run): void {
    if (!(run.mode instanceof ReachMode) || this.screen !== 'play' || run.mode.status !== 'climbing') {
      this.world.showRings([], []);
      return;
    }
    const reach: Hold[] = [];
    const dyno: Hold[] = [];
    const body = run.mode.pose.body;
    for (const h of run.holds()) {
      if (Math.abs(h.y - body.y) > 3.5) continue;
      const plan = run.mode.plan(h);
      if (!plan) continue;
      (plan.dyno ? dyno : reach).push(h);
    }
    this.world.showRings(reach, dyno);
  }

  private updateClimber(run: Run, dt: number): void {
    const pose = run.mode.pose;
    const feet: [Vec2 | null, Vec2 | null] = [null, null];
    if (!pose.airborne && run.mode.status === 'climbing') {
      // 발: 몸 아래 가까운 홀드 둘
      const below = run.holds().filter((h) => h.y < pose.body.y - 0.5 && h.y > pose.body.y - 1.4 && Math.abs(h.x - pose.body.x) < 0.9);
      below.sort((a, b) => a.x - b.x);
      if (below.length >= 1) feet[0] = below[0];
      if (below.length >= 2) feet[1] = below[below.length - 1];
    }
    this.climber.update(pose, feet, dt, run.mode.status === 'fallen');
  }

  // ───────────── 입력 ─────────────

  private bindInput(): void {
    const keyMap: Record<string, 'left' | 'right'> = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
    window.addEventListener('keydown', (e) => {
      if (keyMap[e.code]) {
        this.keys.add(keyMap[e.code]);
        if (this.screen === 'play') e.preventDefault();
      }
      if (this.screen === 'play') {
        if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
          if (!e.repeat) this.releaseQueued = true;
          e.preventDefault();
        }
        if (e.code === 'Escape' || e.code === 'KeyP') this.pause();
      } else if (this.screen === 'paused' && (e.code === 'Escape' || e.code === 'KeyP')) {
        this.resume();
      } else if ((this.screen === 'over' || this.screen === 'clear') && e.code === 'KeyR') {
        this.retry();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (keyMap[e.code]) this.keys.delete(keyMap[e.code]);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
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
        if (this.run.mode instanceof ReachMode) {
          const p = this.world.pointOnWall(ndcX, ndcY);
          if (p) {
            const near = nearestHold(this.run.holds(), p.x, p.y, 0.75);
            if (near) this.tapQueued = near;
          }
        } else {
          c.setPointerCapture(e.pointerId);
          this.pointerSides.set(e.pointerId, ndcX < 0 ? 'left' : 'right');
        }
      } else if (this.screen === 'edit') {
        c.setPointerCapture(e.pointerId);
        this.drag = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, moved: false };
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this.drag && this.drag.id === e.pointerId) {
        const dy = e.clientY - this.drag.lastY;
        if (Math.abs(e.clientY - this.drag.startY) > 10) this.drag.moved = true;
        if (this.drag.moved) {
          this.editY = Math.max(3, Math.min(ROUTE.maxHeight, this.editY + dy * this.worldPerPixel()));
          this.drag.lastY = e.clientY;
        }
      }
    });
    const end = (e: PointerEvent) => {
      this.pointerSides.delete(e.pointerId);
      if (this.drag && this.drag.id === e.pointerId) {
        if (!this.drag.moved && e.type === 'pointerup') {
          const rect = c.getBoundingClientRect();
          this.editTap(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        }
        this.drag = null;
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      if (this.screen !== 'edit') return;
      e.preventDefault();
      this.editY = Math.max(3, Math.min(ROUTE.maxHeight, this.editY - e.deltaY * 0.01));
    }, { passive: false });

    const hold = (id: string, side: 'left' | 'right') => {
      const el = $(id);
      const on = (e: PointerEvent) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        this.buttonsHeld[side] = true;
        el.classList.add('pressed');
      };
      const off = () => {
        this.buttonsHeld[side] = false;
        el.classList.remove('pressed');
      };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
      el.addEventListener('lostpointercapture', off);
    };
    hold('#btn-left', 'left');
    hold('#btn-right', 'right');
    $('#btn-release').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.releaseQueued = true;
    });
  }

  private worldPerPixel(): number {
    const cam = this.world.camera;
    const visible = 2 * cam.position.z * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    return visible / Math.max(1, this.canvas.clientHeight);
  }

  private pause(): void {
    if (this.screen !== 'play') return;
    this.setScreen('paused');
    $('#hud').hidden = false;
    $('#resume-button').focus();
  }

  private resume(): void {
    if (this.screen !== 'paused') return;
    this.keys.clear();
    this.setScreen('play');
  }

  // ───────────── 버튼 ─────────────

  private bindUi(): void {
    document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.startPlay(btn.dataset.mode as ModeId, null, 'endless'));
    });
    $('#challenge-start').addEventListener('click', () => {
      if (this.challenge) this.startPlay(this.challenge.mode, this.challenge, 'challenge');
    });
    $('#pause-button').addEventListener('click', () => this.pause());
    $('#resume-button').addEventListener('click', () => this.resume());
    $('#pause-home').addEventListener('click', () => {
      // 중간에 나가도 그때까지 오른 높이는 기록에 남긴다
      if (this.run?.source === 'endless') saveBest(this.storage, this.bests, this.run.modeId, this.run.mode.height);
      this.showTitle();
    });
    $('#retry-button').addEventListener('click', () => this.retry());
    $('#over-home').addEventListener('click', () => this.showTitle());
    $('#clear-retry').addEventListener('click', () => this.retry());
    $('#clear-home').addEventListener('click', () => this.showTitle());
    $('#clear-edit').addEventListener('click', () => this.openEditor());
    $('#open-editor').addEventListener('click', () => this.openEditor());
    $('#copy-link').addEventListener('click', () => void this.copyLink());

    document.querySelectorAll<HTMLButtonElement>('[data-edit-mode]').forEach((chip) => {
      chip.addEventListener('click', () => {
        this.editMode = chip.dataset.editMode as ModeId;
        this.refreshEditor();
      });
    });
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
    this.climber.group.visible = false;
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
      // 누를 때마다: 큰 홀드 → 작은 홀드 → 지우기
      if (near.kind === 'jug') near.kind = 'crimp';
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

  /** 편집 중 홀드를 화면에 그린다. 가장 높은 홀드는 꼭대기(금색)로 보인다. */
  private refreshEditor(): void {
    const shown = markTop(this.editHolds.map((h) => ({ ...h })));
    this.world.syncHolds(shown);
    document.querySelectorAll<HTMLButtonElement>('[data-edit-mode]').forEach((chip) => {
      chip.setAttribute('aria-checked', String(chip.dataset.editMode === this.editMode));
    });
    const n = this.editHolds.length;
    const topY = n ? Math.max(...this.editHolds.map((h) => h.y)) : 0;
    $('#editor-info').textContent =
      n === 0
        ? '벽을 눌러 홀드를 놓아요. 다시 누르면 작은 홀드 → 지우기'
        : `홀드 ${n}개 · 높이 ${topY.toFixed(1)}m · 가장 높은 홀드가 꼭대기`;
    $<HTMLButtonElement>('#edit-test').disabled = n < 3;
    this.saveDraft();
  }

  private testRoute(): void {
    if (this.editHolds.length < 3) {
      this.toast('홀드를 3개 이상 놓아 주세요');
      return;
    }
    const holds = markTop(this.editHolds.map((h, i) => ({ id: i, x: h.x, y: h.y, kind: h.kind })));
    const route: Route = { mode: this.editMode, holds, creatorMs: 1 };
    this.startPlay(this.editMode, route, 'test');
  }

  private saveDraft(): void {
    try {
      if (this.editHolds.length < ROUTE.minHolds) {
        this.storage?.removeItem(DRAFT_KEY);
        return;
      }
      const holds = this.editHolds.map((h, i) => ({ id: i, x: h.x, y: h.y, kind: h.kind }));
      this.storage?.setItem(DRAFT_KEY, encodeRoute({ mode: this.editMode, holds, creatorMs: 1 }));
    } catch {
      // 저장 못 해도 편집은 계속
    }
  }

  private loadDraft(): void {
    const code = this.storage?.getItem(DRAFT_KEY);
    const draft = code ? decodeRoute(code) : null;
    if (!draft) return;
    this.editMode = draft.mode;
    // 꼭대기 표시는 화면에서만 붙인다
    this.editHolds = draft.holds.map((h) => ({ ...h, kind: h.kind === 'crimp' ? 'crimp' : 'jug' }));
    this.editNextId = this.editHolds.length;
  }

  // ───────────── 알림 ─────────────

  private hint(text: string, seconds: number): void {
    const el = $('#hud-hint');
    el.textContent = text;
    el.classList.toggle('show', seconds > 0 && text.length > 0);
    this.hintTimer = seconds;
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
        else if (name === 'edit') this.openEditor();
        else if (name.startsWith('play-')) {
          const id = name.slice(5) as ModeId;
          if (!['reach', 'swing', 'jump'].includes(id)) throw new Error(`모르는 상태: ${name}`);
          this.startPlay(id, null, 'endless');
          this.hint('', 0);
        } else throw new Error(`모르는 상태: ${name}`);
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
        return this.world.toScreen(h.x, h.y, this.canvas.clientWidth, this.canvas.clientHeight);
      },
      wallScreenPos: (x: number, y: number) => this.world.toScreen(x, y, this.canvas.clientWidth, this.canvas.clientHeight),
      reachable: () => {
        const m = this.run?.mode;
        if (!(m instanceof ReachMode)) return [];
        return this.run!.holds()
          .map((h) => ({ id: h.id, x: h.x, y: h.y, kind: h.kind, plan: m.plan(h) }))
          .filter((o) => o.plan && !o.plan.dyno)
          .map(({ id, x, y, kind }) => ({ id, x, y, kind }));
      },
    };
  }

  private publishDiagnostics(): void {
    const info = this.renderer.info;
    const m = this.run?.mode;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      screen: this.screen,
      mode: this.run?.modeId ?? null,
      source: this.run?.source ?? null,
      height: m?.height ?? 0,
      status: m?.status ?? null,
      meter: m?.meter ?? null,
      elapsedMs: this.run?.elapsedMs ?? 0,
      body: m ? { ...m.pose.body } : null,
      airborne: m?.pose.airborne ?? false,
      events: { ...(this.run?.counts ?? {}) },
      holdCount: this.run?.holds().length ?? this.editHolds.length,
      editHolds: this.editHolds.length,
      shareLink: this.lastShareLink,
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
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
