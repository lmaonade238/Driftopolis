// Speedometer HUD: analog-style gauge + digital readout, bottom right.
// Units switchable between km/h and mph (click the gauge or press U).
import { toast } from './ui.js';

const CANVAS = 260;
const A0 = Math.PI * 0.75;   // gauge start angle (135 degrees)
const SWEEP = Math.PI * 1.5; // 270 degree sweep

export class Speedometer {
  constructor(canvas) {
    this.canvas = canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = CANVAS * dpr;
    canvas.height = CANVAS * dpr;
    this.ctx = canvas.getContext('2d');
    this.ctx.scale(dpr, dpr);
    this.units = 'kmh';
    this.max = { kmh: 300, mph: 180 }; // gauge ranges (car tops out at 289.7 km/h / 180 mph)

    canvas.addEventListener('click', () => this.toggle());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyU') this.toggle();
    });
  }

  toggle() {
    this.units = this.units === 'kmh' ? 'mph' : 'kmh';
    toast(this.units === 'kmh' ? 'Speed unit: km/h' : 'Speed unit: mph');
  }

  draw(speedMs, gear = null) {
    const ctx = this.ctx;
    const isKmh = this.units === 'kmh';
    const val = isKmh ? speedMs * 3.6 : speedMs * 2.236936;
    const max = this.max[this.units];
    const frac = Math.min(1, Math.max(0, val / max));

    const cx = CANVAS / 2, cy = CANVAS / 2, R = 122;
    ctx.clearRect(0, 0, CANVAS, CANVAS);

    // dial background
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(12, 16, 24, 0.72)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.stroke();

    // speed arc
    ctx.beginPath();
    ctx.arc(cx, cy, R - 12, A0, A0 + SWEEP * Math.max(frac, 0.002));
    ctx.strokeStyle = frac > 0.85 ? '#ff5d5d' : '#7fd1ff';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.stroke();

    // ticks and labels (10 divisions)
    ctx.font = '12px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 10; i++) {
      const a = A0 + SWEEP * (i / 10);
      const cos = Math.cos(a), sin = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(cx + cos * (R - 22), cy + sin * (R - 22));
      ctx.lineTo(cx + cos * (R - 32), cy + sin * (R - 32));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#aeb8c8';
      ctx.fillText(String(Math.round((max * i) / 10)), cx + cos * (R - 46), cy + sin * (R - 46));
    }

    // needle
    const na = A0 + SWEEP * frac;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(na) * 12, cy - Math.sin(na) * 12);
    ctx.lineTo(cx + Math.cos(na) * (R - 28), cy + Math.sin(na) * (R - 28));
    ctx.strokeStyle = '#ff5d5d';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#ff5d5d';
    ctx.fill();

    // digital readout
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 38px "Segoe UI", sans-serif';
    ctx.fillText(String(Math.round(val)), cx, cy + 46);
    ctx.fillStyle = '#9aa4b5';
    ctx.font = '14px "Segoe UI", sans-serif';
    ctx.fillText(isKmh ? 'km/h' : 'mph', cx, cy + 68);

    // gear indicator (in the dial's bottom gap)
    if (gear !== null) {
      ctx.fillStyle = '#ffd27f';
      ctx.font = 'bold 16px "Segoe UI", sans-serif';
      ctx.fillText(gear === 'R' ? 'R' : 'GEAR ' + gear, cx, cy + 92);
    }
  }
}