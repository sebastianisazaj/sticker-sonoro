// Confeti ligero en un <canvas> fijo. Respeta "reducir movimiento".

const COLORS = ['#16A34A', '#A3E635', '#0F5C36', '#D9A93A', '#34D399', '#E6EFE8'];

export function burst({ x = 0.5, y = 0.3, count = 150 } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.getElementById('confetti');
  if (!c) return;
  const g = c.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = innerWidth * dpr;
  c.height = innerHeight * dpr;
  const parts = Array.from({ length: count }, (_, i) => {
    const a = Math.random() * Math.PI * 2;
    const v = (6 + Math.random() * 12) * dpr;
    return {
      x: x * c.width,
      y: y * c.height,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v - 8 * dpr,
      w: (6 + Math.random() * 8) * dpr,
      h: (4 + Math.random() * 6) * dpr,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      color: COLORS[i % COLORS.length],
      round: Math.random() < 0.35,
    };
  });
  const t0 = performance.now();
  const frame = (now) => {
    const t = now - t0;
    g.clearRect(0, 0, c.width, c.height);
    g.globalAlpha = Math.max(0, 1 - Math.max(0, t - 1500) / 700);
    for (const p of parts) {
      p.vy += 0.45 * dpr;
      p.vx *= 0.985;
      p.vy *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.rot);
      g.fillStyle = p.color;
      if (p.round) {
        g.beginPath();
        g.arc(0, 0, p.h / 1.4, 0, Math.PI * 2);
        g.fill();
      } else {
        g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      g.restore();
    }
    if (t < 2200) requestAnimationFrame(frame);
    else g.clearRect(0, 0, c.width, c.height);
  };
  requestAnimationFrame(frame);
}
