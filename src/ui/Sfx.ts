/** 짧은 효과음. 소리 파일 없이 Web Audio로 만든다. 첫 입력 뒤에만 켜진다(브라우저 규칙). */
export class Sfx {
  private ctx: AudioContext | null = null;

  constructor() {
    const unlock = () => {
      if (this.ctx) return;
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      void this.ctx.resume();
    };
    window.addEventListener('pointerdown', unlock, { once: true, capture: true });
    window.addEventListener('keydown', unlock, { once: true, capture: true });
  }

  private tone(freq: number, to: number, time: number, type: OscillatorType, volume: number, delay = 0): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(to, now + time);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + time);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + time + 0.02);
  }

  private noise(time: number, volume: number, cutoff: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const len = Math.floor(ctx.sampleRate * time);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
  }

  grab(): void {
    this.noise(0.06, 0.25, 2400);
    this.tone(420, 300, 0.08, 'triangle', 0.08);
  }
  dyno(): void {
    this.tone(220, 660, 0.22, 'sawtooth', 0.05);
    this.noise(0.08, 0.25, 1800);
  }
  release(): void {
    this.tone(300, 520, 0.12, 'triangle', 0.05);
  }
  land(): void {
    this.tone(520, 760, 0.07, 'square', 0.035);
  }
  crumble(): void {
    this.noise(0.25, 0.3, 900);
  }
  denied(): void {
    this.tone(180, 140, 0.12, 'square', 0.04);
  }
  fall(): void {
    this.tone(500, 90, 0.7, 'sawtooth', 0.06);
  }
  top(): void {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.22, 'triangle', 0.09, i * 0.09));
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
