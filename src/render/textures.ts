import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

export const INK = '#241a3a';
export const FONT = '"Jua", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';

/** 툰 그늘 3단계. 가까운 값으로 끊어지게(Nearest). */
export function createToonGradient(): THREE.DataTexture {
  const steps = new Uint8Array([90, 175, 255]);
  const tex = new THREE.DataTexture(steps, steps.length, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 합판 벽: 2.4m × 2.4m(패널 2×2). 이음새·나뭇결·20cm 볼트 구멍. 위아래·좌우가 이어진다. */
export function createPlywoodTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = createSeededRandom(11);

  ctx.fillStyle = '#ecd0a4';
  ctx.fillRect(0, 0, size, size);

  // 나뭇결: 패널마다 살짝 다른 결
  for (let panel = 0; panel < 4; panel += 1) {
    const px = (panel % 2) * 256;
    const py = Math.floor(panel / 2) * 256;
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, 256, 256);
    ctx.clip();
    ctx.fillStyle = panel % 3 === 0 ? 'rgba(255,240,215,0.35)' : 'rgba(205,160,110,0.12)';
    ctx.fillRect(px, py, 256, 256);
    for (let i = 0; i < 9; i += 1) {
      const y0 = py + rng() * 256;
      const amp = 4 + rng() * 10;
      const freq = 0.01 + rng() * 0.02;
      ctx.strokeStyle = rng() < 0.5 ? 'rgba(190,140,90,0.28)' : 'rgba(255,236,205,0.5)';
      ctx.lineWidth = 2 + rng() * 5;
      ctx.beginPath();
      for (let x = px; x <= px + 256; x += 8) {
        const y = y0 + Math.sin(x * freq + i) * amp;
        if (x === px) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 패널 이음새
  ctx.fillStyle = '#b98b5a';
  for (const p of [0, 256]) {
    ctx.fillRect(p - 2, 0, 4, size);
    ctx.fillRect(0, p - 2, size, 4);
  }
  ctx.fillRect(size - 2, 0, 2, size);
  ctx.fillRect(0, size - 2, size, 2);

  // 볼트 구멍(T-너트): 20cm = 512/12 px 간격
  const step = size / 12;
  for (let gy = 0; gy < 12; gy += 1) {
    for (let gx = 0; gx < 12; gx += 1) {
      const x = gx * step + step / 2 + (gy % 2 === 0 ? 0 : step / 2) - step / 4;
      const y = gy * step + step / 2;
      ctx.fillStyle = 'rgba(150,110,70,0.22)';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(80,58,42,0.55)';
      ctx.beginPath();
      ctx.arc(x, y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 오래 쓴 벽의 분필 자국
  for (let i = 0; i < 30; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 10 + rng() * 14);
    g.addColorStop(0, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - 30, y - 30, 60, 60);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

/**
 * 창밖 도시 가면: R = 건물 모양, G = 켜진 창문.
 * 세로는 "창문 높이/CITY_H + 창 안 위치"라서, 높이 오를수록 스카이라인이 창 아래로 내려간다.
 */
export const CITY_H = 90;
export function createCityTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rng = createSeededRandom(5);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  let x = 0;
  while (x < w) {
    const bw = 18 + rng() * 40;
    const bh = (0.15 + rng() * 0.6) * h; // 건물 높이(픽셀, 아래에서)
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(x, h - bh, bw - 2, bh);
    // 켜진 창문
    for (let wy = h - bh + 8; wy < h - 6; wy += 12) {
      for (let wx = x + 4; wx < x + bw - 8; wx += 9) {
        if (rng() < 0.45) {
          ctx.fillStyle = '#ffff00';
          ctx.fillRect(wx, wy, 4, 6);
        }
      }
    }
    x += bw;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

/** 부드러운 원(분필 가루용). */
export function createSoftDotTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 스티커 글씨(높이 표시·TOP 테이프): 둥근 사각형 + 굵은 테두리. */
export function createStickerTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 112;
  const ctx = canvas.getContext('2d')!;
  ctx.font = `64px ${FONT}`;
  const tw = Math.min(220, ctx.measureText(text).width + 44);
  const x = (256 - tw) / 2;
  ctx.fillStyle = INK;
  roundRect(ctx, x, 14, tw, 84, 22);
  ctx.fill();
  ctx.fillStyle = bg;
  roundRect(ctx, x + 6, 14, tw - 12, 76, 18);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 54);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
