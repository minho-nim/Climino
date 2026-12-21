import { applyPalette, GIFEncoder, quantize } from 'gifenc';

/** 다시보기: 게임 화면의 마지막 몇 초를 작게 모아 두었다가 GIF로 만든다(서버로 보내지 않음). */
const FPS = 8;
const SECONDS = 8;
const LONG_SIDE = 320;

export class Replay {
  private frames: ImageData[] = [];
  private readonly surface = document.createElement('canvas');
  private readonly ctx = this.surface.getContext('2d', { willReadFrequently: true })!;
  private wait = 0;

  get length(): number {
    return this.frames.length;
  }

  clear(): void {
    this.frames = [];
    this.wait = 0;
  }

  /** 1초에 FPS장만 모은다. bottomCut: 아래에서 잘라 낼 비율(휴대폰 조종판·알림 줄은 빼고 벽만) */
  capture(source: HTMLCanvasElement, dt: number, bottomCut: number): void {
    this.wait -= dt;
    if (this.wait > 0 || source.width < 2 || source.height < 2) return;
    this.wait = 1 / FPS;
    const sh = Math.max(1, Math.round(source.height * (1 - bottomCut)));
    const ratio = Math.min(1, LONG_SIDE / Math.max(source.width, sh));
    const w = Math.max(1, Math.round(source.width * ratio));
    const h = Math.max(1, Math.round(sh * ratio));
    if (this.surface.width !== w || this.surface.height !== h) {
      // 화면 크기가 바뀌면 크기가 다른 앞 장면은 버린다(GIF는 한 크기)
      this.surface.width = w;
      this.surface.height = h;
      this.frames = [];
    }
    this.ctx.drawImage(source, 0, 0, source.width, sh, 0, 0, w, h);
    this.frames.push(this.ctx.getImageData(0, 0, w, h));
    if (this.frames.length > FPS * SECONDS) this.frames.shift();
  }

  /** 모은 장면을 GIF로. 자막은 GIF 안에 직접 그린다(첫 장 미리보기에도 보이게). 몇 장마다 쉬어 화면이 멈추지 않게 한다. */
  async toGif(caption: string): Promise<Blob | null> {
    const frames = this.frames.slice();
    if (frames.length === 0) return null;
    const { width: w, height: h } = frames[0];
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const gif = GIFEncoder();
    for (let i = 0; i < frames.length; i += 1) {
      ctx.putImageData(frames[i], 0, 0);
      drawCaption(ctx, w, caption);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const palette = quantize(pixels, 128, { format: 'rgb444' });
      const index = applyPalette(pixels, palette, 'rgb444');
      // 마지막 장면은 잠깐 멈춰 보여 준다
      gif.writeFrame(index, w, h, { palette, delay: i === frames.length - 1 ? 1200 : 1000 / FPS, repeat: 0 });
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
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
