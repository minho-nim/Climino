import * as THREE from 'three';
import type { Climber } from './Climber';
import type { World } from './World';
import { installFlat2d } from './flat2d';

/**
 * 그림체 시안(임시). 주소에 ?look=real|clay|neon 을 붙이면 재질·조명·등반가 비율·화면 글자를 바꿔 끼운다.
 * shortcut: 시안 비교용으로 매 프레임 재질을 바꿔 끼운다, 소유자가 하나를 고르면 World·Climber에 바로 넣고 이 파일은 지운다.
 */
export type Look = 'real' | 'clay' | 'neon' | 'flat2d';

interface LookDef {
  tone: THREE.ToneMapping;
  exposure: number;
  flat: boolean;
  wall: string;
  wallMap: boolean;
  world: Record<string, string>;
  climber: Record<string, string>;
  holdFade: number; // 홀드 색을 회색 쪽으로 빼는 정도
  holdGlow: number; // 홀드 스스로 빛나는 정도(네온)
  rough: number;
  sun: [string, number];
  hemi: [string, string, number];
  background?: string;
  fog?: [string, number, number];
  windows: [string, string, string, number]; // 하늘 위·아래·건물·밤
  headScale: number;
}

// 원래 색 → 시안 색
const LOOKS: Record<Exclude<Look, 'flat2d'>, LookDef> = {
  real: {
    tone: THREE.ACESFilmicToneMapping,
    exposure: 1.05,
    flat: false,
    wall: '#a7a49f',
    wallMap: true,
    world: { '#3f7fe0': '#2c2e33', '#d9d0f0': '#e6e5e1', '#5b5f99': '#3b3d43', '#fff6e6': '#f1f0ec', '#8f88b8': '#77797f', '#ffd23f': '#e0b53a' },
    climber: { '#ffd23f': '#d9653b', '#3f62e0': '#3a3f4a', '#ffc9a0': '#d9a585', '#ff4f5e': '#2b2d31', '#fff6e6': '#ecebe6', '#ff7a2e': '#c23b2a', '#ff4f9a': '#3f6d8f' },
    holdFade: 0.1,
    holdGlow: 0,
    rough: 0.85,
    sun: ['#ffffff', 2.6],
    hemi: ['#f3f5f8', '#5d5f66', 1.1],
    windows: ['#5d7697', '#d8c3ad', '#3a404c', 0.15],
    headScale: 0.6,
  },
  clay: {
    tone: THREE.NeutralToneMapping,
    exposure: 1.0,
    flat: true,
    wall: '#efe8dc',
    wallMap: false,
    world: { '#3f7fe0': '#bdb4a6', '#d9d0f0': '#e4ddd1', '#5b5f99': '#cbc2b4', '#fff6e6': '#f6f1e8', '#8f88b8': '#c5bcae', '#ffd23f': '#c9a46b' },
    climber: { '#ffd23f': '#c4694c', '#3f62e0': '#5f6b78', '#ffc9a0': '#e6c9ae', '#ff4f5e': '#c4694c', '#fff6e6': '#f3eee6', '#ff7a2e': '#3d3a38', '#ff4f9a': '#8a9a7b' },
    holdFade: 0.25,
    holdGlow: 0,
    rough: 1,
    sun: ['#fff4e2', 2.8],
    hemi: ['#fffaf2', '#a89f92', 1.3],
    background: '#e9e2d6',
    fog: ['#e9e2d6', 10, 34],
    windows: ['#e4ddd2', '#f2ede4', '#cfc6b8', 0],
    headScale: 0.6,
  },
  neon: {
    tone: THREE.ACESFilmicToneMapping,
    exposure: 1.25,
    flat: false,
    wall: '#4b4d60',
    wallMap: true,
    world: { '#3f7fe0': '#15161f', '#d9d0f0': '#1b1c27', '#5b5f99': '#0f1017', '#fff6e6': '#262838', '#8f88b8': '#2a2b3a', '#ffd23f': '#ff3fa4' },
    climber: { '#ffd23f': '#e8e8ee', '#3f62e0': '#23252f', '#ffc9a0': '#c99a7d', '#ff4f5e': '#18e0c8', '#fff6e6': '#dcdce6', '#ff7a2e': '#18e0c8', '#ff4f9a': '#18e0c8' },
    holdFade: 0,
    holdGlow: 0.9,
    rough: 0.55,
    sun: ['#9fb0ff', 1.1],
    hemi: ['#6f7cff', '#1a1020', 0.55],
    background: '#090a12',
    windows: ['#05050c', '#1a1030', '#0c0c16', 1],
    headScale: 0.6,
  },
};

const hex = (c: THREE.Color) => `#${c.getHexString()}`;
const GREY = new THREE.Color('#bdbab4');

export function readLook(): Look | null {
  const v = new URLSearchParams(window.location.search).get('look');
  return v === 'real' || v === 'clay' || v === 'neon' || v === 'flat2d' ? v : null;
}

/** 시안을 켜고, 매 프레임 부를 함수를 돌려준다. */
export function installLook(look: Look, renderer: THREE.WebGLRenderer, world: World, climber: Climber): () => void {
  const def = LOOKS[look === 'flat2d' ? 'clay' : look];
  // 2D 시안은 지금 메뉴·버튼(만화풍 화면 글자)을 그대로 쓴다
  if (look !== 'flat2d') document.body.dataset.look = look;
  const draw2d = look === 'flat2d' ? installFlat2d(world, climber) : null;
  renderer.toneMapping = def.tone;
  renderer.toneMappingExposure = def.exposure;
  if (def.fog) world.scene.fog = new THREE.Fog(def.fog[0], def.fog[1], def.fog[2]);

  const w = world as unknown as { holdMats: Map<string, THREE.Material>; windowMat: THREE.ShaderMaterial };
  const climberMats = new Set<THREE.Material>();
  climber.group.traverse((o) => {
    if (o instanceof THREE.Mesh) climberMats.add(o.material as THREE.Material);
  });

  // 머리: 사람 비율로 줄이고 만화 얼굴(눈·볼·입)과 방울을 뗀다
  const head = (climber as unknown as { head: THREE.Group }).head;
  head.scale.setScalar(def.headScale);
  for (const c of head.children) {
    if (c instanceof THREE.Mesh && (c.material instanceof THREE.MeshBasicMaterial || c.position.y > 0.3)) c.visible = false;
  }

  const swapped = new WeakMap<THREE.Material, THREE.Material>();
  const make = (m: THREE.MeshToonMaterial): THREE.Material => {
    const holds = new Set(w.holdMats.values());
    const orig = hex(m.color);
    const isClimber = climberMats.has(m);
    const isHold = holds.has(m);
    const color = m.color.clone();
    let emissive = new THREE.Color('#000000');
    let map: THREE.Texture | null = null;
    if (m.map) {
      color.set(def.wall);
      map = def.wallMap ? m.map : null;
    } else if (isClimber) {
      color.set(def.climber[orig] ?? orig);
    } else if (isHold) {
      color.lerp(GREY, def.holdFade);
      if (def.holdGlow > 0) {
        const off = color.getHSL({ h: 0, s: 0, l: 0 }).s < 0.45;
        emissive = color.clone().multiplyScalar(off ? 0.08 : def.holdGlow);
        if (off) color.multiplyScalar(0.35);
      }
    } else {
      color.set(def.world[orig] ?? orig);
    }
    const out = new THREE.MeshStandardMaterial({
      color,
      map,
      emissive,
      roughness: def.rough,
      metalness: 0,
      flatShading: def.flat,
    });
    return out;
  };

  const flat = look === 'flat2d' || new URLSearchParams(window.location.search).get('cam') === 'flat';
  const camTarget = (world as unknown as { camTarget: THREE.Vector3 }).camTarget;
  const cam = world.camera;
  const sky = new THREE.Color(def.background ?? '#000000');
  return () => {
    if (flat) {
      // 정면 평면 카메라: 시야각을 좁히고 멀리서 똑바로 본다(원근이 거의 없어 2D처럼 보인다)
      const tan0 = Math.tan(THREE.MathUtils.degToRad(25));
      const fov = 8;
      const d0 = THREE.MathUtils.clamp(3.6 / (tan0 * cam.aspect), 9.5, 16);
      const d = (d0 * tan0) / Math.tan(THREE.MathUtils.degToRad(fov / 2));
      if (cam.fov !== fov) {
        cam.fov = fov;
        cam.far = 400;
        cam.updateProjectionMatrix();
      }
      cam.position.set(camTarget.x, camTarget.y, d);
      cam.lookAt(camTarget.x, camTarget.y, 0);
      cam.updateMatrixWorld();
      if (world.scene.fog instanceof THREE.Fog && def.fog) {
        world.scene.fog.near = d - 1 + def.fog[1] * 0.3;
        world.scene.fog.far = d + def.fog[2];
      }
    }
    world.scene.traverse((o) => {
      if (o instanceof THREE.Light) {
        if (o instanceof THREE.DirectionalLight) {
          o.color.set(def.sun[0]);
          o.intensity = def.sun[1];
        } else if (o instanceof THREE.HemisphereLight) {
          o.color.set(def.hemi[0]);
          o.groundColor.set(def.hemi[1]);
          o.intensity = def.hemi[2];
        }
        return;
      }
      if (!(o instanceof THREE.Mesh)) return;
      const m = o.material;
      if (m instanceof THREE.MeshToonMaterial) {
        let s = swapped.get(m);
        if (!s) {
          s = make(m);
          swapped.set(m, s);
        }
        o.material = s;
      }
    });
    if (def.background) (world.scene.background as THREE.Color).copy(sky);
    const u = w.windowMat.uniforms;
    (u.skyTop.value as THREE.Color).set(def.windows[0]);
    (u.skyBottom.value as THREE.Color).set(def.windows[1]);
    (u.building.value as THREE.Color).set(def.windows[2]);
    u.night.value = def.windows[3];
    draw2d?.();
  };
}
