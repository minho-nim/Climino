import * as THREE from 'three';
import type { Pose, Vec2 } from '../logic/climb';

const UP = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();
const tmpMid = new THREE.Vector3();

/** 두 점 사이에 원기둥(팔·다리 한 마디)을 놓는다. 관절은 공으로 덮어 이음새를 숨긴다. */
function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
  tmpDir.subVectors(b, a);
  const len = tmpDir.length();
  tmpMid.addVectors(a, b).multiplyScalar(0.5);
  mesh.position.copy(tmpMid);
  mesh.scale.set(1, Math.max(0.001, len), 1);
  if (len > 1e-5) mesh.quaternion.setFromUnitVectors(UP, tmpDir.normalize());
}

/** 두 마디 팔다리: 시작 a → 끝 c. 관절 b는 bend 방향으로 꺾인다(벽 면 안에서). */
function solveLimb(a: THREE.Vector3, c: THREE.Vector3, l1: number, l2: number, bend: number, out: THREE.Vector3): void {
  const dx = c.x - a.x;
  const dy = c.y - a.y;
  const dist = Math.min(Math.hypot(dx, dy), l1 + l2 - 0.001);
  const ang = Math.atan2(dy, dx);
  const cos = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * Math.max(dist, 0.001));
  const off = Math.acos(Math.max(-1, Math.min(1, cos))) * bend;
  out.set(a.x + Math.cos(ang + off) * l1, a.y + Math.sin(ang + off) * l1, (a.z + c.z) / 2 + 0.12);
}

interface Limb {
  upper: THREE.Mesh;
  lower: THREE.Mesh;
  joint: THREE.Mesh;
  end: THREE.Object3D;
}

/** 코드로 만든 2등신 꼬마 등반가. 툰 재질 + 외곽선(OutlineEffect가 그림). */
export class Climber {
  readonly group = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly arms: Limb[] = [];
  private readonly legs: Limb[] = [];
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private sway = 0;
  private blink = 0;
  private readonly eyes: THREE.Mesh[] = [];

  constructor(gradientMap: THREE.Texture) {
    const toon = (color: string) => new THREE.MeshToonMaterial({ color, gradientMap });
    const shirt = toon('#ffd23f');
    const pants = toon('#3f62e0');
    const skin = toon('#ffc9a0');
    const beanie = toon('#ff4f5e');
    const chalkHand = toon('#fff6e6');
    const shoe = toon('#ff7a2e');
    const sole = toon('#fff6e6');
    const bag = toon('#ff4f9a');
    const ink = new THREE.MeshBasicMaterial({ color: '#241a3a' });
    ink.userData.outlineParameters = { visible: false };
    const white = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    white.userData.outlineParameters = { visible: false };
    const blush = new THREE.MeshBasicMaterial({ color: '#ff8fa8', transparent: true, opacity: 0.75 });
    blush.userData.outlineParameters = { visible: false };

    // 몸통: 노랑 티셔츠 + 파랑 엉덩이 + 등 뒤 분필 주머니
    const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.16, 6, 14), shirt);
    chest.position.y = 0.05;
    const hips = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), pants);
    hips.scale.set(1.05, 0.8, 0.9);
    hips.position.y = -0.2;
    const chalkBag = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.07, 0.14, 12), bag);
    chalkBag.position.set(0.05, -0.2, -0.2);
    this.torso.add(chest, hips, chalkBag);
    this.group.add(this.torso);

    // 머리: 큰 얼굴 + 비니 + 방울 + 큰 눈 + 볼터치
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.27, 20, 16), skin);
    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.285, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.48), beanie);
    hat.position.y = 0.03;
    hat.rotation.x = -0.18;
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.045, 8, 24), beanie);
    band.rotation.x = Math.PI / 2 - 0.18;
    band.position.set(0, 0.06, 0.01);
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 10), chalkHand);
    pom.position.set(0, 0.32, -0.06);
    this.head.add(face, hat, band, pom);
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), ink);
      eye.scale.set(0.8, 1.15, 0.5);
      eye.position.set(side * 0.1, -0.02, 0.245);
      const shine = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), white);
      shine.position.set(0.012, 0.018, 0.03);
      eye.add(shine);
      this.eyes.push(eye);
      const cheek = new THREE.Mesh(new THREE.CircleGeometry(0.045, 16), blush);
      cheek.position.set(side * 0.17, -0.1, 0.235);
      cheek.rotation.y = side * 0.5;
      this.head.add(eye, cheek);
    }
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.009, 6, 12, Math.PI), ink);
    mouth.rotation.z = Math.PI;
    mouth.position.set(0, -0.1, 0.262);
    this.head.add(mouth);
    this.group.add(this.head);

    // 팔·다리: 원기둥 두 마디 + 관절 공 + 끝(손·신발)
    const armGeo = new THREE.CylinderGeometry(0.07, 0.065, 1, 10);
    const legGeo = new THREE.CylinderGeometry(0.09, 0.08, 1, 10);
    const jointArm = new THREE.SphereGeometry(0.068, 10, 8);
    const jointLeg = new THREE.SphereGeometry(0.086, 10, 8);
    for (let i = 0; i < 2; i += 1) {
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), chalkHand);
      const arm: Limb = {
        upper: new THREE.Mesh(armGeo, shirt),
        lower: new THREE.Mesh(armGeo, skin),
        joint: new THREE.Mesh(jointArm, skin),
        end: hand,
      };
      this.arms.push(arm);
      this.group.add(arm.upper, arm.lower, arm.joint, hand);

      const foot = new THREE.Group();
      const boot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), shoe);
      boot.scale.set(0.9, 0.7, 1.35);
      boot.position.z = 0.05;
      const soleMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.04, 0.3), sole);
      soleMesh.position.set(0, -0.07, 0.05);
      foot.add(boot, soleMesh);
      const leg: Limb = {
        upper: new THREE.Mesh(legGeo, pants),
        lower: new THREE.Mesh(legGeo, pants),
        joint: new THREE.Mesh(jointLeg, pants),
        end: foot,
      };
      this.legs.push(leg);
      this.group.add(leg.upper, leg.lower, leg.joint, foot);
    }

    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshToonMaterial) o.castShadow = true;
    });
  }

  /** feet: 발을 올릴 홀드 위치(없으면 늘어뜨림). */
  update(pose: Pose, feet: [Vec2 | null, Vec2 | null], dt: number, fallen: boolean): void {
    const bodyZ = 0.5;
    this.sway += dt * (pose.airborne ? 7 : 2);
    this.blink -= dt;
    if (this.blink < -3.2) this.blink = 0.12;
    const eyeScale = this.blink > 0 ? 0.15 : 1.15;
    for (const e of this.eyes) e.scale.y = fallen ? 0.3 : eyeScale;

    const lean = fallen
      ? Math.sin(this.sway * 3) * 0.6
      : Math.atan2(
          (pose.handL.x + pose.handR.x) / 2 - pose.body.x,
          Math.max(0.2, (pose.handL.y + pose.handR.y) / 2 - pose.body.y),
        ) * 0.5;

    this.torso.position.set(pose.body.x, pose.body.y, bodyZ);
    this.torso.rotation.set(0.12, 0, -lean);
    // 큰 머리는 살짝 카메라 쪽으로 돌려 얼굴이 보이게(벽을 보는 등반가지만 만화처럼)
    this.head.position.set(pose.body.x - Math.sin(lean) * 0.52, pose.body.y + Math.cos(lean) * 0.52, bodyZ + 0.06);
    this.head.rotation.set(pose.airborne ? -0.15 : 0.05, Math.sin(this.sway * 0.7) * 0.15, -lean * 0.6);

    const hands = [pose.handL, pose.handR];
    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? -1 : 1;
      const arm = this.arms[i];
      this.a.set(pose.body.x + side * 0.2 * Math.cos(lean) - Math.sin(lean) * 0.18, pose.body.y + 0.18 * Math.cos(lean), bodyZ);
      this.c.set(hands[i].x, hands[i].y, 0.24);
      solveLimb(this.a, this.c, 0.38, 0.38, -side, this.b);
      placeSegment(arm.upper, this.a, this.b);
      placeSegment(arm.lower, this.b, this.c);
      arm.joint.position.copy(this.b);
      arm.end.position.copy(this.c);
    }

    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? -1 : 1;
      const leg = this.legs[i];
      this.a.set(pose.body.x + side * 0.1, pose.body.y - 0.26, bodyZ - 0.02);
      const f = feet[i];
      if (f && !pose.airborne) {
        this.c.set(f.x, f.y + 0.09, 0.26);
      } else {
        const kick = pose.airborne ? Math.sin(this.sway + i * Math.PI) * 0.2 : Math.sin(this.sway + i) * 0.03;
        this.c.set(pose.body.x + side * 0.2 + kick, pose.body.y - 0.95 + Math.abs(kick) * 0.4, bodyZ + 0.08);
      }
      solveLimb(this.a, this.c, 0.4, 0.4, side, this.b);
      this.b.z += 0.12;
      placeSegment(leg.upper, this.a, this.b);
      placeSegment(leg.lower, this.b, this.c);
      leg.joint.position.copy(this.b);
      leg.end.position.copy(this.c);
      leg.end.rotation.set(-0.3, 0, side * 0.15);
    }
  }
}
