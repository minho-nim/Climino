import { applyPalette, GIFEncoder, quantize } from 'gifenc';

/**
 * 다시보기: 이번 등반 전체(첫 손을 뻗기 조금 전부터 끝까지)를 작게 모았다가 GIF로 만든다(서버로 보내지 않음).
 * 장면은 작은 JPEG로 모아 휴대폰 메모리를 아끼고, 너무 많아지면 한 장씩 건너뛰어 줄인다(빨리 감기).
 */
const FPS = 8;
const LONG_SIDE = 320;
/** 모아 두는 장면 수 상한. 넘으면 반으로 줄이고 모으는 간격을 두 배로 */
const MAX_FRAMES = 200;
/** 첫 손을 뻗기 전에 남겨 두는 장면(약 1초) */
const PRE_ROLL = FPS;
/** GIF 길이 상한(초). 더 길면 빨리 감기로 줄인다 */
const MAX_SECONDS = 20;

export class Replay {
  private frames: Promise<Blob | null>[] = [];
  private readonly surface = document.createElement('canvas');
  private readonly ctx = this.surface.getContext('2d')!;
  private wait = 0;
  /** 한 장을 모으는 간격(초) */
  private step = 1 / FPS;
  /** 첫 손을 뻗었는가: 그 전에는 마지막 PRE_ROLL장만 남긴다 */
  private armed = false;
  /** 이번 판에서 아래를 잘라 내는 비율(첫 장면에서 정함) */
  private cut: number | null = null;

  get length(): number {
    return this.frames.length;
  }

  /** 담긴 실제 시간(초) */
  get seconds(): number {
    return this.frames.length * this.step;
  }

  clear(): void {
    this.frames = [];
    this.wait = 0;
    this.step = 1 / FPS;
    this.armed = false;
    this.cut = null;
  }

  /** 첫 손을 뻗었다: 여기부터 끝까지 모두 담는다 */
  arm(): void {
    this.armed = true;
  }

  /** bottomCut: 아래에서 잘라 낼 비율(휴대폰 조종판·알림 줄은 빼고 벽만) */
  capture(source: HTMLCanvasElement, dt: number, bottomCut: number): void {
    this.wait -= dt;
    if (this.wait > 0 || source.width < 2 || source.height < 2) return;
    this.wait = this.step;
    // 크기와 잘라 낼 비율은 한 판 동안 처음 것 그대로(끝나며 조종판이 사라져도 앞 장면을 버리지 않게. GIF는 한 크기)
    if (this.cut === null) {
      this.cut = bottomCut;
      const sh0 = Math.max(1, Math.round(source.height * (1 - bottomCut)));
      const ratio = Math.min(1, LONG_SIDE / Math.max(source.width, sh0));
      this.surface.width = Math.max(1, Math.round(source.width * ratio));
      this.surface.height = Math.max(1, Math.round(sh0 * ratio));
    }
    const sh = Math.max(1, Math.round(source.height * (1 - this.cut)));
    this.ctx.drawImage(source, 0, 0, source.width, sh, 0, 0, this.surface.width, this.surface.height);
    this.frames.push(new Promise((resolve) => this.surface.toBlob(resolve, 'image/jpeg', 0.85)));
    if (!this.armed) {
      if (this.frames.length > PRE_ROLL) this.frames.shift();
    } else if (this.frames.length > MAX_FRAMES) {
      // 너무 길면 한 장 건너 하나만 남기고, 앞으로는 두 배 간격으로 모은다
      this.frames = this.frames.filter((_, i) => i % 2 === 0);
      this.step *= 2;
    }
  }

  /** 빨리 감기 배율(1이면 실제 속도) */
  get speed(): number {
    const real = this.seconds;
    return real > MAX_SECONDS ? real / MAX_SECONDS : 1;
  }

  /**
   * 모은 장면을 GIF로. 자막은 GIF 안에 직접 그린다(첫 장 미리보기에도 보이게).
   * 몇 장마다 쉬어 화면이 멈추지 않게 하고, progress(0~1)로 진행을 알린다.
   */
  async toGif(caption: string, progress?: (done: number) => void): Promise<Blob | null> {
    const blobs = (await Promise.all(this.frames.slice())).filter((b): b is Blob => !!b);
    if (blobs.length === 0) return null;
    const w = this.surface.width;
    const h = this.surface.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    // 실제 간격으로 보여 주되, 길면 MAX_SECONDS 안에 끝나게 빨리 감는다(GIF 간격은 10ms 단위, 40ms 아래는 느려지는 기기가 있음)
    const delay = Math.max(40, Math.round((this.step * 1000) / this.speed / 10) * 10);
    const gif = GIFEncoder();
    for (let i = 0; i < blobs.length; i += 1) {
      const bmp = await createImageBitmap(blobs[i]);
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      drawCaption(ctx, w, caption);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const palette = quantize(pixels, 128, { format: 'rgb444' });
      const index = applyPalette(pixels, palette, 'rgb444');
      // 마지막 장면은 잠깐 멈춰 보여 준다
      gif.writeFrame(index, w, h, { palette, delay: i === blobs.length - 1 ? 1200 : delay, repeat: 0 });
      if (i % 4 === 3) {
        progress?.((i + 1) / blobs.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    gif.finish();
    return new Blob([gif.bytes() as Uint8Array<ArrayBuffer>], { type: 'image/gif' });
  }
}

function drawCaption(ctx: CanvasRenderingContext2D, w: number, text: string): void {
  if (!text) return;
  ctx.save();
  const size = Math.max(11, Math.min(16, Math.round(w / 20)));
  ctx.font = `${size}px Jua, system-ui, sans-serif`;
  const width = Math.min(w - 12, Math.ceil(ctx.measureText(text).width) + 24);
  const left = (w - width) / 2;
  ctx.fillStyle = 'rgba(255,246,230,0.95)';
  ctx.strokeStyle = '#241a3a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(left, 8, width, size + 14, 12);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#241a3a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 8 + (size + 14) / 2 + 1, width - 12);
  ctx.restore();
}
