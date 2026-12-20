import * as THREE from 'three';
import { WALL } from '../config';
import { difficultyAt, type Hold } from '../logic/wall';
import { createSeededRandom } from '../utils/random';
import { createLabelTexture, createRockTexture, createSoftDotTexture } from './textures';

const TILE_H = 12; // 첨탑 한 조각 높이(바위 결 주기와 같아야 이어진다)
const SPIRE_W = 9.6;
const HOLD_Z = 0.12;

const SKY = {
  duskTop: new THREE.Color('#3b2a6b'),
  duskBottom: new THREE.Color('#ff9a62'),
  nightTop: new THREE.Color('#05061a'),
  nightBottom: new THREE.Color('#2b2160'),
};

function spireDepth(x: number, y: number): number {
  // 세로 주기 TILE_H로 이어지는 바위 굴곡 + 가장자리는 뒤로 둥글게 말림
  const k = (Math.PI * 2) / TILE_H;
  let z = Math.sin(y * k * 3 + x * 1.7) * 0.05 + Math.sin(y * k * 7 - x * 2.3) * 0.03 + Math.sin(x * 4.1 + y * k * 2) * 0.03;
  const edge = Math.abs(x) - (WALL.halfWidth + 0.2);
  if (edge > 0) z -= edge * edge * 1.6;
  return z - 0.05;
}

export class World {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  private readonly sun = new THREE.DirectionalLight('#ffd2a1', 2.6);
  private readonly hemi = new THREE.HemisphereLight('#ffd9b8', '#3a2850', 1.35);
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly stars: THREE.Points;
  private readonly tiles: THREE.Mesh[] = [];
  private readonly holdMeshes = new Map<number, THREE.Mesh>();
  private readonly holdGeo: Record<Hold['kind'], THREE.BufferGeometry>;
  private readonly holdMat: Record<Hold['kind'], THREE.Material>;
  private readonly markers = new Map<number, THREE.Group>();
  private readonly bestLine: THREE.Group;
  private bestLabelMat: THREE.SpriteMaterial;
  private readonly rings: THREE.Mesh[] = [];
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly dynoRingMat: THREE.MeshBasicMaterial;
  private readonly puffs: { sprite: THREE.Sprite; vel: THREE.Vector3; life: number }[] = [];
  private readonly clouds: THREE.Sprite[] = [];
  private readonly camTarget = new THREE.Vector3(0, 2, 0);
  private shake = 0;
  private time = 0;
  readonly raycaster = new THREE.Raycaster();
  private readonly wallPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -HOLD_Z);

  constructor() {
    this.scene.fog = new THREE.Fog('#2b2160', 40, 140);

    this.sun.position.set(-6, 8, 9);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    sc.left = -7;
    sc.right = 7;
    sc.top = 8;
    sc.bottom = -8;
    sc.near = 1;
    sc.far = 40;
    this.sun.shadow.bias = -0.0015;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    // 하늘: 높이에 따라 노을 → 밤
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: SKY.duskTop.clone() },
        bottom: { value: SKY.duskBottom.clone() },
      },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader:
        'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float t = smoothstep(-0.25, 0.7, vP.y); gl_FragColor = vec4(mix(bottom, top, t), 1.0); }',
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), this.skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -1;
    this.scene.add(sky);

    const rng = createSeededRandom(3);
    const starPos: number[] = [];
    for (let i = 0; i < 700; i += 1) {
      const u = rng() * Math.PI * 2;
      const v = rng() * 0.9 + 0.05;
      const r = 280;
      starPos.push(Math.cos(u) * Math.sqrt(1 - v * v) * r, v * r, Math.sin(u) * Math.sqrt(1 - v * v) * r);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: '#fff6d8', size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false }),
    );
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);

    this.buildSpire();
    this.buildGround(rng);
    this.buildClouds(rng);

    // 홀드: 종류마다 모양·색이 다르다(색만이 아니라 크기·모양으로도 구분)
    const jug = new THREE.DodecahedronGeometry(0.2, 0);
    jug.scale(1.35, 0.85, 0.75);
    const crimp = new THREE.DodecahedronGeometry(0.15, 0);
    crimp.scale(1.6, 0.62, 0.7);
    const top = new THREE.OctahedronGeometry(0.24, 0);
    top.scale(1, 1.15, 0.7);
    this.holdGeo = { jug, crimp, top };
    this.holdMat = {
      jug: new THREE.MeshStandardMaterial({ color: '#3fc27e', roughness: 0.55, flatShading: true }),
      crimp: new THREE.MeshStandardMaterial({ color: '#ff8a3d', roughness: 0.5, flatShading: true }),
      top: new THREE.MeshStandardMaterial({ color: '#f5c542', emissive: '#a36d00', emissiveIntensity: 0.6, metalness: 0.4, roughness: 0.3, flatShading: true }),
    };

    this.ringMat = new THREE.MeshBasicMaterial({ color: '#f4efe6', transparent: true, opacity: 0.85, depthWrite: false });
    this.dynoRingMat = new THREE.MeshBasicMaterial({ color: '#ffd166', transparent: true, opacity: 0.55, depthWrite: false });
    const ringGeo = new THREE.RingGeometry(0.3, 0.36, 32);
    for (let i = 0; i < 40; i += 1) {
      const ring = new THREE.Mesh(ringGeo, this.ringMat);
      ring.visible = false;
      ring.position.z = HOLD_Z + 0.02;
      this.rings.push(ring);
      this.scene.add(ring);
    }

    this.bestLabelMat = new THREE.SpriteMaterial({ map: createLabelTexture('최고', '#f5c542'), transparent: true, depthWrite: false });
    this.bestLine = new THREE.Group();
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(SPIRE_W - 1, 0.05),
      new THREE.MeshBasicMaterial({ color: '#f5c542', transparent: true, opacity: 0.8, depthWrite: false }),
    );
    line.position.z = 0.2;
    const label = new THREE.Sprite(this.bestLabelMat);
    label.scale.set(1.6, 0.6, 1);
    label.position.set(-WALL.halfWidth + 0.5, 0.35, 0.3);
    this.bestLine.add(line, label);
    this.bestLine.visible = false;
    this.scene.add(this.bestLine);

    const dot = createSoftDotTexture();
    for (let i = 0; i < 40; i += 1) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: '#f4efe6', transparent: true, depthWrite: false, opacity: 0 }));
      sprite.visible = false;
      this.puffs.push({ sprite, vel: new THREE.Vector3(), life: 0 });
      this.scene.add(sprite);
    }
  }

  private buildSpire(): void {
    const texture = createRockTexture();
    texture.repeat.set(1.5, 2);
    const mat = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.92, color: '#f0d2bc' });
    const geo = new THREE.PlaneGeometry(SPIRE_W + 2, TILE_H, 60, 72);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i) + TILE_H / 2; // 조각 안 높이 0~TILE_H
      pos.setZ(i, spireDepth(x, y));
    }
    geo.translate(0, TILE_H / 2, 0);
    geo.computeVertexNormals();
    for (let i = 0; i < 4; i += 1) {
      const tile = new THREE.Mesh(geo, mat);
      tile.receiveShadow = true;
      tile.position.y = (i - 1) * TILE_H;
      this.tiles.push(tile);
      this.scene.add(tile);
    }
  }

  private buildGround(rng: () => number): void {
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(80, 48),
      new THREE.MeshStandardMaterial({ color: '#4d4a33', roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const rockMat = new THREE.MeshStandardMaterial({ color: '#8a5a43', roughness: 0.95, flatShading: true });
    for (let i = 0; i < 14; i += 1) {
      const r = 0.3 + rng() * 0.9;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), rockMat);
      const side = rng() < 0.5 ? -1 : 1;
      rock.position.set(side * (2 + rng() * 9), r * 0.4, 1 + rng() * 6);
      rock.rotation.set(rng() * 3, rng() * 3, rng() * 3);
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.scene.add(rock);
    }

    // 먼 산: 오를수록 아래로 가라앉아 높이감을 준다
    const mountMat = new THREE.MeshBasicMaterial({ color: '#4b2f5e', fog: false });
    const farMat = new THREE.MeshBasicMaterial({ color: '#6b3d63', fog: false });
    for (const [mat, z, count, hScale] of [[farMat, -150, 9, 34], [mountMat, -95, 12, 22]] as const) {
      const shape = new THREE.Shape();
      shape.moveTo(-220, -60);
      for (let i = 0; i <= count; i += 1) {
        const x = -220 + (440 * i) / count;
        shape.lineTo(x, (rng() * 0.7 + 0.3) * hScale);
        shape.lineTo(x + 440 / count / 2, (rng() * 0.3) * hScale);
      }
      shape.lineTo(220, -60);
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
      m.position.z = z;
      this.scene.add(m);
    }
  }

  private buildClouds(rng: () => number): void {
    const dot = createSoftDotTexture();
    for (let i = 0; i < 18; i += 1) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: '#ffd7c2', transparent: true, opacity: 0.35, depthWrite: false }));
      const w = 10 + rng() * 14;
      s.scale.set(w, w * 0.35, 1);
      const side = i % 2 === 0 ? -1 : 1;
      s.position.set(side * (9 + rng() * 18), 8 + i * 9 + rng() * 4, -14 - rng() * 22);
      this.clouds.push(s);
      this.scene.add(s);
    }
  }

  /** 홀드 메쉬를 홀드 목록과 맞춘다. hidden은 부서진 홀드. */
  syncHolds(holds: readonly Hold[], hidden?: ReadonlySet<number>): void {
    const alive = new Set<number>();
    for (const h of holds) {
      alive.add(h.id);
      let mesh = this.holdMeshes.get(h.id);
      if (mesh && mesh.geometry !== this.holdGeo[h.kind]) {
        this.scene.remove(mesh);
        this.holdMeshes.delete(h.id);
        mesh = undefined;
      }
      if (!mesh) {
        mesh = new THREE.Mesh(this.holdGeo[h.kind], this.holdMat[h.kind]);
        mesh.castShadow = true;
        mesh.rotation.z = ((h.id * 2.399) % 1) * 0.8 - 0.4;
        this.holdMeshes.set(h.id, mesh);
        this.scene.add(mesh);
      }
      mesh.position.set(h.x, h.y, HOLD_Z + spireDepth(h.x, ((h.y % TILE_H) + TILE_H) % TILE_H) * 0.5);
      mesh.visible = !hidden?.has(h.id);
    }
    for (const [id, mesh] of this.holdMeshes) {
      if (!alive.has(id)) {
        this.scene.remove(mesh);
        this.holdMeshes.delete(id);
      }
    }
  }

  clearHolds(): void {
    this.syncHolds([]);
  }

  /** 잡기 모드: 닿는 홀드에 흰 고리, 뛰어 잡기만 되는 홀드에 노란 고리. */
  showRings(reach: readonly Hold[], dyno: readonly Hold[]): void {
    let i = 0;
    const pulse = 1 + Math.sin(this.time * 6) * 0.06;
    for (const [list, mat] of [[reach, this.ringMat], [dyno, this.dynoRingMat]] as const) {
      for (const h of list) {
        if (i >= this.rings.length) break;
        const r = this.rings[i++];
        r.visible = true;
        r.material = mat;
        r.position.set(h.x, h.y, HOLD_Z + 0.06);
        r.scale.setScalar(h.kind === 'crimp' ? 0.8 * pulse : pulse);
      }
    }
    for (; i < this.rings.length; i += 1) this.rings[i].visible = false;
  }

  setBest(height: number | null, startY: number): void {
    this.bestLine.visible = height !== null && height > 0.5;
    if (height !== null) this.bestLine.position.y = startY + height;
  }

  /** 10m마다 높이 표시. */
  private updateMarkers(camY: number): void {
    const from = Math.max(10, Math.floor((camY - 12) / 10) * 10);
    const to = camY + 16;
    for (let y = from; y <= to; y += 10) {
      if (this.markers.has(y)) continue;
      const g = new THREE.Group();
      const tick = new THREE.Mesh(
        new THREE.PlaneGeometry(0.9, 0.04),
        new THREE.MeshBasicMaterial({ color: '#f4efe6', transparent: true, opacity: 0.55, depthWrite: false }),
      );
      tick.position.set(WALL.halfWidth - 0.1, 0, 0.18);
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: createLabelTexture(`${y}m`, '#f4efe6'), transparent: true, depthWrite: false }));
      label.scale.set(1.2, 0.45, 1);
      label.position.set(WALL.halfWidth - 0.2, 0.3, 0.25);
      g.add(tick, label);
      g.position.y = y + WALL.startHoldY;
      this.markers.set(y, g);
      this.scene.add(g);
    }
    for (const [y, g] of this.markers) {
      if (y < camY - 20 || y > camY + 30) {
        this.scene.remove(g);
        g.traverse((o) => {
          if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
            const mat = o.material as THREE.MeshBasicMaterial;
            mat.map?.dispose();
            mat.dispose();
          }
        });
        this.markers.delete(y);
      }
    }
  }

  puff(x: number, y: number, count = 8, color = '#f4efe6'): void {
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
    const needHalfW = 3.6;
    const dist = THREE.MathUtils.clamp(needHalfW / (Math.tan(halfV) * aspect), 9.5, 17);
    const target = new THREE.Vector3(focus.x * 0.35, Math.max(2.4, focus.y + 1.0), 0);
    const k = instant ? 1 : 1 - Math.exp(-dt * 4);
    this.camTarget.lerp(target, k);

    const shakeX = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake;
    const shakeY = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake;
    this.shake = Math.max(0, this.shake - dt * 1.6);
    this.camera.position.set(this.camTarget.x + 1.6 + shakeX, this.camTarget.y - 1.1 + shakeY, dist);
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, 0);

    const camY = this.camTarget.y;
    // 첨탑 조각을 카메라 주변으로 옮겨 끝없이 이어지게
    const base = Math.floor(camY / TILE_H) * TILE_H;
    this.tiles.forEach((tile, i) => {
      tile.position.y = Math.max(-TILE_H, base + (i - 1) * TILE_H);
    });
    this.sun.position.set(camY * 0 - 6, camY + 8, 9);
    this.sun.target.position.set(0, camY, 0);

    // 하늘: 높을수록 밤
    const night = THREE.MathUtils.smoothstep(camY, 15, 110);
    (this.skyMat.uniforms.top.value as THREE.Color).copy(SKY.duskTop).lerp(SKY.nightTop, night);
    (this.skyMat.uniforms.bottom.value as THREE.Color).copy(SKY.duskBottom).lerp(SKY.nightBottom, night);
    (this.stars.material as THREE.PointsMaterial).opacity = THREE.MathUtils.smoothstep(camY, 40, 120);
    this.stars.position.y = camY;
    this.sun.intensity = 2.6 - night * 1.5;
    this.sun.color.set('#ffd2a1').lerp(new THREE.Color('#9fb4ff'), night);
    this.hemi.intensity = 1.35 - night * 0.55;
    (this.scene.fog as THREE.Fog).color.copy(this.skyMat.uniforms.bottom.value as THREE.Color);

    for (const c of this.clouds) {
      c.position.x += dt * 0.25 * Math.sign(c.position.x);
      if (Math.abs(c.position.x) > 34) c.position.x = Math.sign(c.position.x) * 9;
      if (c.position.y < camY - 30) c.position.y += 18 * 9;
      (c.material as THREE.SpriteMaterial).color.set('#ffd7c2').lerp(new THREE.Color('#5d5aa0'), night);
    }

    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.y -= dt * 0.8;
      const s = 0.18 + (1 - p.life) * 0.35;
      p.sprite.scale.set(s, s, 1);
      (p.sprite.material as THREE.SpriteMaterial).opacity = Math.max(0, p.life) * 0.9;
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

  difficulty(y: number): number {
    return difficultyAt(y);
  }
}
