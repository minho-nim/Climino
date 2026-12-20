import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/** 사암 바위 결: 가로 지층 + 얼룩 + 금. 세로로 이어지게(위아래 끝이 같게) 그린다. */
export function createRockTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = createSeededRandom(7);

  ctx.fillStyle = '#c4916a';
  ctx.fillRect(0, 0, size, size);

  // 지층: 위아래가 이어지도록 주기 함수로
  for (let y = 0; y < size; y += 2) {
    const t = y / size;
    const band = Math.sin(t * Math.PI * 2 * 5) * 0.5 + Math.sin(t * Math.PI * 2 * 13 + 1.3) * 0.3;
    const l = 46 + band * 7;
    ctx.fillStyle = `hsl(${24 + band * 4} 32% ${l + 12}%)`;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(0, y, size, 2);
  }
  ctx.globalAlpha = 1;

  // 얼룩(밝고 어두운 점)
  for (let i = 0; i < 1400; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1 + rng() * 5;
    ctx.fillStyle = rng() < 0.5 ? 'rgba(70,36,20,0.1)' : 'rgba(255,226,190,0.1)';
    for (const oy of [-size, 0, size]) {
      ctx.beginPath();
      ctx.arc(x, y + oy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 금: 짧은 꺾인 선
  ctx.strokeStyle = 'rgba(60,28,16,0.35)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 26; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const pts: [number, number][] = [[x, y]];
    for (let s = 0; s < 6; s += 1) {
      const [px, py] = pts[pts.length - 1];
      pts.push([px + (rng() - 0.5) * 26, py + rng() * 18]);
    }
    // 위아래로 이어지게 같은 금을 세 번 그린다
    for (const oy of [-size, 0, size]) {
      ctx.beginPath();
      pts.forEach(([px, py], k) => (k === 0 ? ctx.moveTo(px, py + oy) : ctx.lineTo(px, py + oy)));
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** 부드러운 원(분필 가루·구름용). */
export function createSoftDotTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 벽에 붙이는 높이 글씨("10m"). */
export function createLabelTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.font = '800 56px "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = 'rgba(30,14,10,0.55)';
  ctx.strokeText(text, 128, 50);
  ctx.fillStyle = color;
  ctx.fillText(text, 128, 50);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
