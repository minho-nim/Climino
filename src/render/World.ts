import * as THREE from 'three';
import { WALL } from '../config';
import type { Hold } from '../logic/wall';
import { createSeededRandom } from '../utils/random';
import {
  CITY_H,
  createCityTexture,
  createPlywoodTexture,
  createSoftDotTexture,
  createStickerTexture,
  createToonGradient,
  INK,
} from './textures';

const TILE_H = 12; // 타워 한 조각 높이(층 2개). 합판 무늬 2.4m의 배수라 이어진다.
const FLOOR_H = 6; // 층 높이: 보·조명·창문 간격
const WALL_W = 9.2; // 합판 벽 폭(플레이 폭 8m + 테두리)
const ROOM_D = 18; // 옆벽 깊이(카메라 쪽으로)
const HOLD_Z = 0.12;

const SKY = {
  duskTop: new THREE.Color('#6a5acd'),
  duskBottom: new THREE.Color('#ffb38a'),
  nightTop: new THREE.Color('#0b0d2b'),
  nightBottom: new THREE.Color('#2e2a6b'),
  buildingDusk: new THREE.Color('#6a4c8f'),
  buildingNight: new THREE.Color('#1a1638'),
};

/** 무한 모드처럼 색이 정해지지 않은 홀드의 종류별 색 */
const HOLD_COLORS: Record<Hold['kind'], string> = {
  jug: '#35d0a5',
  crimp: '#ffc31f',
  foot: '#8f86c0',
  top: '#ff4f9a',
};
/** 다른 루트 홀드는 벽 색(합판)에 이만큼 섞어 흐리게 보인다 */
const OFF_FADE = 0.45;
const PLYWOOD = new THREE.Color('#e9c99a');

const noOutline = (m: THREE.Material): THREE.Material => {
  m.userData.outlineParameters = { visible: false };
  return m;
};

/** 울퉁불퉁한 공(홀드 몸통). 같은 시드면 같은 모양. */
function lumpySphere(radius: number, seed: number, scale: [number, number, number]): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, 14, 10);
  const pos = geo.attributes.position;
  const rng = createSeededRandom(seed);
  const a = rng() * 6;
  const b = rng() * 6;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = 1 + Math.sin(x * 9 + a) * 0.08 + Math.sin(y * 11 + b) * 0.07;
    pos.setXYZ(i, x * k * scale[0], y * k * scale[1], z * k * scale[2]);
  }
  geo.computeVertexNormals();
  return geo;
}

export class World {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 300);
  private readonly gradient = createToonGradient();
  private readonly sun = new THREE.DirectionalLight('#fff1d6', 2.4);
  private readonly hemi = new THREE.HemisphereLight('#fff4e0', '#6b5fa0', 1.25);
  private readonly windowMat: THREE.ShaderMaterial;
  private readonly lampMat: THREE.MeshBasicMaterial;
  private readonly tiles: THREE.Group[] = [];
  private readonly holdMeshes = new Map<number, THREE.Group>();
  private readonly holdGeo: Record<Hold['kind'], THREE.BufferGeometry[]>;
  private readonly holdMats = new Map<string, THREE.Material>();
  private readonly boltGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.04, 8);
  private readonly boltMat = noOutline(new THREE.MeshBasicMaterial({ color: '#3a3550' }));
  private readonly topTape: THREE.Sprite;
  private readonly markers = new Map<number, THREE.Group>();
  private readonly bestLine: THREE.Group;
  private readonly rings: THREE.Mesh[] = [];
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly dynoRingMat: THREE.MeshBasicMaterial;
  private readonly puffs: { sprite: THREE.Sprite; vel: THREE.Vector3; life: number }[] = [];
  private readonly camTarget = new THREE.Vector3(0, 2, 0);
  private shake = 0;
  private time = 0;
  readonly raycaster = new THREE.Raycaster();
  private readonly wallPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -HOLD_Z);

  constructor() {
    this.scene.background = SKY.duskBottom.clone();

    this.sun.position.set(-4, 9, 10);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    sc.left = -7;
    sc.right = 7;
    sc.top = 8;
    sc.bottom = -8;
    sc.near = 1;
    sc.far = 40;
    this.sun.shadow.bias = -0.002;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    // 창문: 창밖 도시와 하늘(낮은 층은 건물, 높을수록 하늘). 밤엔 불빛·별.
    const city = createCityTexture();
    this.windowMat = new THREE.ShaderMaterial({
      uniforms: {
        city: { value: city },
        skyTop: { value: SKY.duskTop.clone() },
        skyBottom: { value: SKY.duskBottom.clone() },
        building: { value: SKY.buildingDusk.clone() },
        night: { value: 0 },
        cityH: { value: CITY_H },
      },
      vertexShader: `
        varying vec2 vUv; varying vec3 vW;
        void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `
        uniform sampler2D city; uniform vec3 skyTop; uniform vec3 skyBottom; uniform vec3 building; uniform float night; uniform float cityH;
        varying vec2 vUv; varying vec3 vW;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        void main(){
          float sky = clamp((vW.y / 160.0) + vUv.y * 0.15, 0.0, 1.0);
          vec3 col = mix(skyBottom, skyTop, sky);
          vec2 cell = floor(vec2(vUv.x * 40.0, vW.y * 6.0));
          col += step(0.985, hash(cell + sign(vW.x) * 17.0)) * night * vec3(1.0, 0.95, 0.8);
          float floorIdx = floor(vW.y / 6.0);
          float u = fract(vUv.x * 0.45 + fract(floorIdx * 0.37) + (vW.x > 0.0 ? 0.5 : 0.0));
          float baseY = floorIdx * 6.0;
          vec4 m = texture2D(city, vec2(u, clamp(baseY / cityH + vUv.y * 0.55, 0.0, 1.0)));
          if (m.r > 0.5) {
            col = building + m.g * (0.2 + 0.8 * night) * vec3(1.0, 0.82, 0.35);
          }
          if (fract((vUv.x + vUv.y) * 1.6) < 0.06) col = mix(col, vec3(1.0), 0.25);
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    noOutline(this.windowMat);
    this.lampMat = new THREE.MeshBasicMaterial({ color: '#fff2b3' });

    this.buildTower();
    this.buildFloor();

    this.holdGeo = {
      jug: [0, 1, 2, 3].map((s) => lumpySphere(0.2, 10 + s, [1.3, 0.95, 0.7])),
      crimp: [0, 1, 2].map((s) => lumpySphere(0.15, 30 + s, [1.75, 0.5, 0.7])),
      top: [lumpySphere(0.25, 50, [1.25, 1.1, 0.8])],
      foot: [0, 1].map((s) => lumpySphere(0.09, 70 + s, [1.4, 0.8, 0.8])),
    };

    this.topTape = new THREE.Sprite(
      noOutline(new THREE.SpriteMaterial({ map: createStickerTexture('TOP', '#ff4f9a', '#fff6e6'), depthWrite: false })) as THREE.SpriteMaterial,
    );
    this.topTape.scale.set(1.0, 0.44, 1);
    this.topTape.visible = false;
    this.scene.add(this.topTape);

    this.ringMat = noOutline(new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthWrite: false })) as THREE.MeshBasicMaterial;
    this.dynoRingMat = noOutline(new THREE.MeshBasicMaterial({ color: '#ffd23f', transparent: true, opacity: 0.8, depthWrite: false })) as THREE.MeshBasicMaterial;
    const ringGeo = new THREE.RingGeometry(0.3, 0.38, 32);
    const ringBack = noOutline(new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.55, depthWrite: false }));
    const ringBackGeo = new THREE.RingGeometry(0.27, 0.41, 32);
    for (let i = 0; i < 40; i += 1) {
      const ring = new THREE.Mesh(ringGeo, this.ringMat);
      const back = new THREE.Mesh(ringBackGeo, ringBack);
      back.position.z = -0.005;
      ring.add(back);
      ring.visible = false;
      this.rings.push(ring);
      this.scene.add(ring);
    }

    // 최고 기록: 분홍 테이프 + "최고" 스티커
    this.bestLine = new THREE.Group();
    const tape = new THREE.Mesh(
      new THREE.PlaneGeometry(WALL_W - 0.6, 0.07),
      noOutline(new THREE.MeshBasicMaterial({ color: '#ff4f9a', transparent: true, opacity: 0.9, depthWrite: false })),
    );
    tape.position.z = 0.03;
    const label = new THREE.Sprite(
      noOutline(new THREE.SpriteMaterial({ map: createStickerTexture('최고', '#ff4f9a', '#fff6e6'), depthWrite: false })) as THREE.SpriteMaterial,
    );
    label.scale.set(1.1, 0.48, 1);
    label.position.set(-WALL.halfWidth + 0.4, 0.3, 0.1);
    this.bestLine.add(tape, label);
    this.bestLine.visible = false;
    this.scene.add(this.bestLine);

    const dot = createSoftDotTexture();
    for (let i = 0; i < 40; i += 1) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: '#ffffff', transparent: true, depthWrite: false, opacity: 0 }));
      sprite.visible = false;
      this.puffs.push({ sprite, vel: new THREE.Vector3(), life: 0 });
      this.scene.add(sprite);
    }
  }

  /** 타워 한 조각(12m): 합판 벽 + 테두리 기둥 + 양옆 벽 + 창문 + 보·조명. 카메라를 따라 돌려 쓴다. */
  private buildTower(): void {
    const g = this.gradient;
    const ply = createPlywoodTexture();
    ply.repeat.set(WALL_W / 2.4, TILE_H / 2.4);
    const wallMat = noOutline(new THREE.MeshToonMaterial({ map: ply, gradientMap: g }));
    const wallGeo = new THREE.PlaneGeometry(WALL_W, TILE_H);
    wallGeo.translate(0, TILE_H / 2, 0);

    const trimMat = new THREE.MeshToonMaterial({ color: '#3f7fe0', gradientMap: g });
    const trimGeo = new THREE.BoxGeometry(0.32, TILE_H, 0.36);
    trimGeo.translate(0, TILE_H / 2, 0);

    const sideMat = noOutline(new THREE.MeshToonMaterial({ color: '#d9d0f0', gradientMap: g }));
    const sideGeo = new THREE.PlaneGeometry(ROOM_D, TILE_H);
    sideGeo.translate(0, TILE_H / 2, 0);

    const beamMat = new THREE.MeshToonMaterial({ color: '#5b5f99', gradientMap: g });
    const beamGeo = new THREE.BoxGeometry(0.35, 0.45, ROOM_D);
    const frameMat = new THREE.MeshToonMaterial({ color: '#fff6e6', gradientMap: g });
    const winW = 4.2;
    const winH = 3.2;
    const glassGeo = new THREE.PlaneGeometry(winW, winH);
    const frameH = new THREE.BoxGeometry(0.16, 0.16, winW + 0.16);
    const frameV = new THREE.BoxGeometry(0.16, winH, 0.16);
    const lampGeo = new THREE.BoxGeometry(0.5, 0.18, 1.6);
    const lampHouseGeo = new THREE.BoxGeometry(0.6, 0.12, 1.8);

    for (let i = 0; i < 4; i += 1) {
      const tile = new THREE.Group();
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.receiveShadow = true;
      tile.add(wall);
      for (const side of [-1, 1]) {
        const trim = new THREE.Mesh(trimGeo, trimMat);
        trim.position.set(side * (WALL_W / 2), 0, 0.1);
        tile.add(trim);

        const sideWall = new THREE.Mesh(sideGeo, sideMat);
        sideWall.rotation.y = -side * (Math.PI / 2);
        sideWall.position.set(side * (WALL_W / 2 + 0.16), 0, ROOM_D / 2);
        sideWall.receiveShadow = true;
        tile.add(sideWall);

        for (let f = 0; f < TILE_H / FLOOR_H; f += 1) {
          const baseY = f * FLOOR_H;
          const x = side * (WALL_W / 2 + 0.15);
          // 창문(유리 + 흰 창틀 + 가운데 창살)
          const glass = new THREE.Mesh(glassGeo, this.windowMat);
          glass.rotation.y = -side * (Math.PI / 2);
          glass.position.set(x, baseY + 3.0, 4.0);
          tile.add(glass);
          for (const dy of [-winH / 2, winH / 2]) {
            const bar = new THREE.Mesh(frameH, frameMat);
            bar.position.set(x, baseY + 3.0 + dy, 4.0);
            tile.add(bar);
          }
          for (const dz of [-winW / 2, 0, winW / 2]) {
            const bar = new THREE.Mesh(frameV, frameMat);
            bar.position.set(x, baseY + 3.0, 4.0 + dz);
            tile.add(bar);
          }
          // 층마다 철골 보 + 벽을 비추는 조명
          const beam = new THREE.Mesh(beamGeo, beamMat);
          beam.position.set(side * (WALL_W / 2 + 0.05), baseY + 0.2, ROOM_D / 2);
          tile.add(beam);
          const house = new THREE.Mesh(lampHouseGeo, beamMat);
          house.position.set(side * (WALL_W / 2 - 0.25), baseY + 5.6, 7.5);
          const lamp = new THREE.Mesh(lampGeo, noOutline(this.lampMat));
          lamp.position.set(side * (WALL_W / 2 - 0.25), baseY + 5.5, 7.5);
          tile.add(house, lamp);
        }
      }
      tile.position.y = (i - 1) * TILE_H;
      this.tiles.push(tile);
      this.scene.add(tile);
    }
  }

  private buildFloor(): void {
    const g = this.gradient;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(WALL_W + 1, ROOM_D + 4),
      noOutline(new THREE.MeshToonMaterial({ color: '#8f88b8', gradientMap: g })),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -0.01, ROOM_D / 2);
    floor.receiveShadow = true;
    this.scene.add(floor);
    // 파랑 매트 3장
    const matMat = new THREE.MeshToonMaterial({ color: '#3f7fe0', gradientMap: g });
    const stripeMat = noOutline(new THREE.MeshToonMaterial({ color: '#ffd23f', gradientMap: g }));
    for (let i = 0; i < 3; i += 1) {
      const w = (WALL_W - 0.3) / 3;
      const mat = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, 0.5, 4.2), matMat);
      mat.position.set(-WALL_W / 2 + 0.15 + w * (i + 0.5), 0.25, 2.3);
      mat.receiveShadow = true;
      mat.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, 0.08, 0.2), stripeMat);
      stripe.position.set(0, 0.0, 2.11);
      mat.add(stripe);
      this.scene.add(mat);
    }
  }

  /** 홀드 메쉬를 홀드 목록과 맞춘다. hidden은 부서진 홀드. */
  syncHolds(holds: readonly Hold[], hidden?: ReadonlySet<number>): void {
    const alive = new Set<number>();
    let top: Hold | null = null;
    for (const h of holds) {
      alive.add(h.id);
      if (h.kind === 'top') top = h;
      let group = this.holdMeshes.get(h.id);
      const look = `${h.kind}|${h.color ?? ''}|${h.off ? 1 : 0}`;
      if (group && group.userData.look !== look) {
        this.scene.remove(group);
        this.holdMeshes.delete(h.id);
        group = undefined;
      }
      if (!group) {
        const variants = this.holdGeo[h.kind];
        const body = new THREE.Mesh(variants[Math.abs(h.id) % variants.length], this.holdMaterial(h));
        body.castShadow = true;
        const bolt = new THREE.Mesh(this.boltGeo, this.boltMat);
        bolt.rotation.x = Math.PI / 2;
        bolt.position.z = h.kind === 'foot' ? 0.07 : h.kind === 'crimp' ? 0.1 : 0.14;
        group = new THREE.Group();
        group.add(body, bolt);
        group.userData.look = look;
        group.rotation.z = ((h.id * 2.399) % 1) * 0.9 - 0.45;
        this.holdMeshes.set(h.id, group);
        this.scene.add(group);
      }
      group.position.set(h.x, h.y, HOLD_Z - 0.02);
      group.visible = !hidden?.has(h.id);
    }
    for (const [id, group] of this.holdMeshes) {
      if (!alive.has(id)) {
        this.scene.remove(group);
        this.holdMeshes.delete(id);
      }
    }
    this.topTape.visible = top !== null;
    if (top) this.topTape.position.set(top.x, top.y - 0.45, 0.2);
  }

  /** 홀드 색 재질(색·흐림별로 하나씩 만들어 같이 쓴다). */
  private holdMaterial(h: Hold): THREE.Material {
    const color = h.color ?? HOLD_COLORS[h.kind];
    const key = `${color}|${h.off ? 1 : 0}|${h.kind === 'top' ? 1 : 0}`;
    let mat = this.holdMats.get(key);
    if (!mat) {
      const c = new THREE.Color(color);
      if (h.off) c.lerp(PLYWOOD, OFF_FADE);
      mat = new THREE.MeshToonMaterial({
        color: c,
        gradientMap: this.gradient,
        emissive: h.kind === 'top' ? c.clone().multiplyScalar(0.25) : '#000000',
      });
      this.holdMats.set(key, mat);
    }
    return mat;
  }

  clearHolds(): void {
    this.syncHolds([]);
  }

  /** 잡기 모드: 닿는 홀드에 흰 고리, 뛰어 잡기만 되는 홀드에 노란 고리. */
  showRings(reach: readonly Hold[], dyno: readonly Hold[]): void {
    let i = 0;
    const pulse = 1 + Math.sin(this.time * 6) * 0.07;
    for (const [list, mat] of [[reach, this.ringMat], [dyno, this.dynoRingMat]] as const) {
      for (const h of list) {
        if (i >= this.rings.length) break;
        const r = this.rings[i++];
        r.visible = true;
        r.material = mat;
        r.position.set(h.x, h.y, HOLD_Z + 0.02);
        r.scale.setScalar(h.kind === 'crimp' ? 0.85 * pulse : pulse);
      }
    }
    for (; i < this.rings.length; i += 1) this.rings[i].visible = false;
  }

  setBest(height: number | null, startY: number): void {
    this.bestLine.visible = height !== null && height > 0.5;
    if (height !== null) this.bestLine.position.y = startY + height;
  }

  /** 글꼴이 늦게 불러와졌으면 높이 스티커를 다시 그린다. */
  resetMarkers(): void {
    for (const [y, g] of this.markers) this.removeMarker(y, g);
  }

  private removeMarker(y: number, g: THREE.Group): void {
    this.scene.remove(g);
    g.traverse((o) => {
      if (o instanceof THREE.Sprite) {
        o.material.map?.dispose();
        o.material.dispose();
      }
    });
    this.markers.delete(y);
  }

  /** 10m마다 높이 스티커 + 분홍 눈금. */
  private updateMarkers(camY: number): void {
    const from = Math.max(10, Math.floor((camY - 12) / 10) * 10);
    const to = camY + 16;
    for (let y = from; y <= to; y += 10) {
      if (this.markers.has(y)) continue;
      const g = new THREE.Group();
      const tick = new THREE.Mesh(
        new THREE.PlaneGeometry(0.7, 0.06),
        noOutline(new THREE.MeshBasicMaterial({ color: '#fff6e6' })),
      );
      tick.position.set(WALL.halfWidth - 0.05, 0, 0.02);
      const label = new THREE.Sprite(
        noOutline(new THREE.SpriteMaterial({ map: createStickerTexture(`${y}m`, '#fff6e6', INK), depthWrite: false })) as THREE.SpriteMaterial,
      );
      label.scale.set(1.0, 0.44, 1);
      label.position.set(WALL.halfWidth - 0.15, 0.32, 0.1);
      g.add(tick, label);
      g.position.y = y + WALL.startHoldY;
      this.markers.set(y, g);
      this.scene.add(g);
    }
    for (const [y, g] of this.markers) {
      if (y < camY - 20 || y > camY + 30) this.removeMarker(y, g);
    }
  }

  puff(x: number, y: number, count = 8, color = '#ffffff'): void {
    let made = 0;
    for (const p of this.puffs) {
      if (p.life > 0) continue;
      p.life = 0.6 + Math.random() * 0.3;
      p.sprite.visible = true;
      p.sprite.position.set(x + (Math.random() - 0.5) * 0.2, y + (Math.random() - 0.5) * 0.2, 0.35);
      p.vel.set((Math.random() - 0.5) * 1.6, Math.random() * 1.2 - 0.2, Math.random() * 0.6);
      (p.sprite.material as THREE.SpriteMaterial).color.set(color);
      if (++made >= count) break;
    }
  }

  addShake(amount: number): void {
    this.shake = Math.min(0.5, this.shake + amount);
  }

  /** 카메라가 따라갈 곳. instant면 바로 옮긴다. */
  update(dt: number, focus: { x: number; y: number }, instant: boolean, reducedMotion: boolean): void {
    this.time += dt;
    const aspect = this.camera.aspect;
    // 좁은 화면(휴대폰 세로)에서도 벽 폭이 거의 다 보이게 거리를 정한다.
    const halfV = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const dist = THREE.MathUtils.clamp(3.6 / (Math.tan(halfV) * aspect), 9.5, 16);
    const target = new THREE.Vector3(focus.x * 0.35, Math.max(2.6, focus.y + 1.0), 0);
    const k = instant ? 1 : 1 - Math.exp(-dt * 4);
    this.camTarget.lerp(target, k);

    const shakeX = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake;
    const shakeY = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake;
    this.shake = Math.max(0, this.shake - dt * 1.6);
    this.camera.position.set(this.camTarget.x + 1.2 + shakeX, this.camTarget.y - 1.0 + shakeY, dist);
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, 0);

    const camY = this.camTarget.y;
    const base = Math.floor(camY / TILE_H) * TILE_H;
    this.tiles.forEach((tile, i) => {
      tile.position.y = Math.max(0, base + (i - 1) * TILE_H);
      tile.visible = base + (i - 1) * TILE_H >= 0 || i === 1;
    });
    this.sun.position.set(-4, camY + 9, 10);
    this.sun.target.position.set(0, camY, 0);

    // 창밖: 높을수록 밤. 실내는 늘 밝게(읽기 쉽게) 두고 조명만 따뜻해진다.
    const night = THREE.MathUtils.smoothstep(camY, 12, 100);
    const u = this.windowMat.uniforms;
    (u.skyTop.value as THREE.Color).copy(SKY.duskTop).lerp(SKY.nightTop, night);
    (u.skyBottom.value as THREE.Color).copy(SKY.duskBottom).lerp(SKY.nightBottom, night);
    (u.building.value as THREE.Color).copy(SKY.buildingDusk).lerp(SKY.buildingNight, night);
    u.night.value = night;
    (this.scene.background as THREE.Color).copy(u.skyBottom.value as THREE.Color);
    this.sun.intensity = 2.4 - night * 0.5;
    this.hemi.intensity = 1.25 - night * 0.2;
    this.lampMat.color.set('#fff2b3').lerp(new THREE.Color('#ffe066'), night);

    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.y -= dt * 0.8;
      const s = 0.2 + (1 - p.life) * 0.4;
      p.sprite.scale.set(s, s, 1);
      (p.sprite.material as THREE.SpriteMaterial).opacity = Math.max(0, p.life) * 0.95;
      if (p.life <= 0) p.sprite.visible = false;
    }

    this.updateMarkers(camY);
  }

  /** 화면 좌표(NDC) → 벽 위 점. */
  pointOnWall(ndcX: number, ndcY: number): { x: number; y: number } | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.wallPlane, hit)) return null;
    return { x: hit.x, y: hit.y };
  }

  /** 벽 위 점 → 화면 좌표(픽셀). 시험에서 진짜 클릭 위치를 구할 때 쓴다. */
  toScreen(x: number, y: number, width: number, height: number): { x: number; y: number } {
    const v = new THREE.Vector3(x, y, HOLD_Z).project(this.camera);
    return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height };
  }

  get toonGradient(): THREE.Texture {
    return this.gradient;
  }
}
