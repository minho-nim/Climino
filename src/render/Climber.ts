import * as THREE from 'three';
import type { Pose, Vec2 } from '../logic/modes';

const UP = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();
const tmpMid = new THREE.Vector3();

/** 두 점 사이에 원기둥(팔·다리 한 마디)을 놓는다. */
function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
  tmpDir.subVectors(b, a);
  const len = tmpDir.length();
  tmpMid.addVectors(a, b).multiplyScalar(0.5);
  mesh.position.copy(tmpMid);
  mesh.scale.set(1, Math.max(0.001, len), 1);
  if (len > 1e-5) mesh.quaternion.setFromUnitVectors(UP, tmpDir.normalize());
}

/** 두 마디 팔다리: 어깨 a → 손 c. 관절 b는 bend 방향으로 꺾인다(벽 면 안에서). */
function solveLimb(a: THREE.Vector3, c: THREE.Vector3, l1: number, l2: number, bend: number, out: THREE.Vector3): void {
  const dx = c.x - a.x;
  const dy = c.y - a.y;
  const dist = Math.min(Math.hypot(dx, dy), l1 + l2 - 0.001);
  const ang = Math.atan2(dy, dx);
  const cos = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * Math.max(dist, 0.001));
  const off = Math.acos(Math.max(-1, Math.min(1, cos))) * bend;
  out.set(a.x + Math.cos(ang + off) * l1, a.y + Math.sin(ang + off) * l1, (a.z + c.z) / 2 + 0.12);
}

/** 코드로 만든 등반가: 몸통·머리·헬멧·분필 주머니·팔다리 두 마디씩. */
export class Climber {
  readonly group = new THREE.Group();
  private readonly torso: THREE.Mesh;
  private readonly head: THREE.Group;
  private readonly limbs: THREE.Mesh[] = [];
  private readonly handMeshes: THREE.Mesh[] = [];
  private readonly shoeMeshes: THREE.Mesh[] = [];
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private sway = 0;

  constructor() {
    const shirt = new THREE.MeshStandardMaterial({ color: '#2f6fd6', roughness: 0.7 });
    const pants = new THREE.MeshStandardMaterial({ color: '#2a2440', roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ color: '#f0b38a', roughness: 0.6 });
    const helmet = new THREE.MeshStandardMaterial({ color: '#ff5a3c', roughness: 0.35, metalness: 0.1 });
    const shoe = new THREE.MeshStandardMaterial({ color: '#f5c542', roughness: 0.6 });
    const bag = new THREE.MeshStandardMaterial({ color: '#f4efe6', roughness: 0.9 });

    this.torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.42, 6, 12), shirt);
    this.group.add(this.torso);

    this.head = new THREE.Group();
    const headBall = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), skin);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.165, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), helmet);
    cap.position.y = 0.02;
    this.head.add(headBall, cap);
    this.group.add(this.head);

    const chalk = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.12, 10), bag);
    chalk.position.set(0, -0.3, -0.16);
    this.torso.add(chalk);

    const limbGeo = new THREE.CylinderGeometry(0.06, 0.055, 1, 8);
    const legGeo = new THREE.CylinderGeometry(0.08, 0.065, 1, 8);
    // 팔 4마디(왼 위·아래, 오른 위·아래), 다리 4마디
    for (let i = 0; i < 4; i += 1) this.limbs.push(new THREE.Mesh(limbGeo, i % 2 === 0 ? shirt : skin));
    for (let i = 0; i < 4; i += 1) this.limbs.push(new THREE.Mesh(legGeo, pants));
    for (const m of this.limbs) this.group.add(m);

    const handGeo = new THREE.SphereGeometry(0.075, 10, 8);
    for (let i = 0; i < 2; i += 1) {
      const h = new THREE.Mesh(handGeo, skin);
      this.handMeshes.push(h);
      this.group.add(h);
    }
    const shoeGeo = new THREE.BoxGeometry(0.14, 0.09, 0.24);
    for (let i = 0; i < 2; i += 1) {
      const s = new THREE.Mesh(shoeGeo, shoe);
      this.shoeMeshes.push(s);
      this.group.add(s);
    }

    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
  }

  /** feet: 발을 올릴 홀드 위치(없으면 늘어뜨림). */
  update(pose: Pose, feet: [Vec2 | null, Vec2 | null], dt: number, fallen: boolean): void {
    const bodyZ = 0.5;
    this.sway += dt * (pose.airborne ? 6 : 2);
    const lean = fallen ? Math.sin(this.sway * 3) * 0.6 : Math.atan2(
      (pose.handL.x + pose.handR.x) / 2 - pose.body.x,
      Math.max(0.2, (pose.handL.y + pose.handR.y) / 2 - pose.body.y),
    ) * 0.5;

    this.torso.position.set(pose.body.x, pose.body.y, bodyZ);
    this.torso.rotation.set(0.15, 0, -lean);
    this.head.position.set(pose.body.x - Math.sin(lean) * 0.48, pose.body.y + Math.cos(lean) * 0.48, bodyZ + 0.04);

    const hands = [pose.handL, pose.handR];
    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? -1 : 1;
      this.a.set(pose.body.x + side * 0.22 * Math.cos(lean) - Math.sin(lean) * 0.28, pose.body.y + 0.28 * Math.cos(lean), bodyZ);
      this.c.set(hands[i].x, hands[i].y, 0.22);
      solveLimb(this.a, this.c, 0.36, 0.36, -side, this.b);
      placeSegment(this.limbs[i * 2], this.a, this.b);
      placeSegment(this.limbs[i * 2 + 1], this.b, this.c);
      this.handMeshes[i].position.copy(this.c);
    }

    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? -1 : 1;
      this.a.set(pose.body.x + side * 0.12, pose.body.y - 0.34, bodyZ - 0.02);
      const f = feet[i];
      if (f && !pose.airborne) {
        this.c.set(f.x, f.y + 0.05, 0.25);
      } else {
        const kick = pose.airborne ? Math.sin(this.sway + i * Math.PI) * 0.18 : 0;
        this.c.set(pose.body.x + side * 0.22 + kick, pose.body.y - 1.05 + Math.abs(kick) * 0.4, bodyZ + 0.1);
      }
      solveLimb(this.a, this.c, 0.44, 0.44, side, this.b);
      this.b.z += 0.1;
      placeSegment(this.limbs[4 + i * 2], this.a, this.b);
      placeSegment(this.limbs[4 + i * 2 + 1], this.b, this.c);
      this.shoeMeshes[i].position.copy(this.c);
    }
  }
}
