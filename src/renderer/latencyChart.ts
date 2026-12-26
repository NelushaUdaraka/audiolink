import './styles/latency.css';

/** One sample a second, so the chart covers a minute. */
const HISTORY_MAX = 60;

export function addLatency(history: number[], milliseconds: number): void {
  history.push(milliseconds);
  if (history.length > HISTORY_MAX) history.shift();
}

export function latencyLevel(milliseconds: number): 'good' | 'fair' | 'poor' {
  return milliseconds >= 150 ? 'poor' : milliseconds >= 80 ? 'fair' : 'good';
}

export function latencySummary(history: number[]): string {
  const average = Math.round(history.reduce((a, b) => a + b, 0) / history.length);
  return `avg ${average} ms, max ${Math.max(...history)} ms`;
}

/** Draws again when the chart changes size or appears, and when the theme changes its colors. */
export function redrawLatencyChart(canvas: HTMLElement, draw: () => void): void {
  new ResizeObserver(draw).observe(canvas);
  new MutationObserver(draw).observe(document.body, { attributeFilter: ['class'] });
}

export function drawLatencyChart(canvas: HTMLCanvasElement, history: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.offsetWidth === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth;
  const H = canvas.offsetHeight;
  canvas.width  = W * dpr;
  canvas.height = H * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const PAD = { top: 6, right: 5, bottom: 24, left: 30 };
  const chartW = W - PAD.left - PAD.right;
  const chartH = H - PAD.top  - PAD.bottom;

  // Scale: round max up to nearest nice value
  const rawMax = Math.max(0, ...history);
  const niceMax = Math.ceil(Math.max(rawMax, 60) / 60) * 60;
  const range = niceMax;

  // Colors come from the theme tokens so the chart always matches the UI
  const css      = getComputedStyle(document.body);
  const token    = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const accent   = token('--chart-line', '#818cf8');
  const gridCol  = token('--chart-grid', 'rgba(255,255,255,0.07)');
  const labelCol = token('--chart-label', '#8690a6');

  // Grid lines + Y labels (0, a third, two thirds and the top)
  ctx.font = '400 11px Inter, "Segoe UI", system-ui, sans-serif';
  ctx.textAlign    = 'right';
  ctx.textBaseline = 'middle';
  const gridCount = 3;
  for (let i = 0; i <= gridCount; i++) {
    const val = (niceMax * i) / gridCount;
    const y   = PAD.top + chartH - (chartH * i) / gridCount;
    ctx.strokeStyle = gridCol;
    ctx.lineWidth   = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(W, y);
    ctx.stroke();
    ctx.fillStyle = labelCol;
    ctx.fillText(String(Math.round(val)), PAD.left - 8, y);
  }

  // Newest sample is pinned to the right edge ("now"); history scrolls left
  const xOf = (i: number) =>
    PAD.left + ((i + HISTORY_MAX - history.length) / (HISTORY_MAX - 1)) * chartW;
  const yOf = (v: number) => PAD.top  + chartH - (v / range) * chartH;

  // X-axis labels
  ctx.textBaseline = 'top';
  for (const age of [60, 40, 20, 0]) {
    ctx.textAlign = age === 60 ? 'left' : age === 0 ? 'right' : 'center';
    const label = age === 0 ? 'now' : age === 60 ? '60 s ago' : `${age} s`;
    ctx.fillText(label, PAD.left + (1 - age / 60) * chartW, PAD.top + chartH + 9);
  }

  if (history.length === 0) return;

  // Clip drawing to chart area
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.left, PAD.top, chartW, chartH);
  ctx.clip();

  // Gradient fill under curve
  const grad = ctx.createLinearGradient(0, PAD.top, 0, PAD.top + chartH);
  grad.addColorStop(0, token('--chart-fill-top', 'rgba(129,140,248,0.32)'));
  grad.addColorStop(1, token('--chart-fill-bottom', 'rgba(129,140,248,0)'));

  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(history[0]));
  for (let i = 1; i < history.length; i++) {
    const cpx = (xOf(i - 1) + xOf(i)) / 2;
    ctx.bezierCurveTo(cpx, yOf(history[i - 1]), cpx, yOf(history[i]), xOf(i), yOf(history[i]));
  }
  ctx.lineTo(xOf(history.length - 1), PAD.top + chartH);
  ctx.lineTo(xOf(0), PAD.top + chartH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Stroke line
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(history[0]));
  for (let i = 1; i < history.length; i++) {
    const cpx = (xOf(i - 1) + xOf(i)) / 2;
    ctx.bezierCurveTo(cpx, yOf(history[i - 1]), cpx, yOf(history[i]), xOf(i), yOf(history[i]));
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth   = 2;
  ctx.lineJoin    = 'round';
  ctx.lineCap     = 'round';
  ctx.stroke();

  ctx.restore();

  // Dot at latest point (drawn outside clip region so it isn't cut)
  const lx = xOf(history.length - 1);
  const ly = Math.max(PAD.top + 4, Math.min(PAD.top + chartH - 4, yOf(history[history.length - 1])));
  ctx.beginPath();
  ctx.arc(lx, ly, 4, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth   = 2;
  ctx.strokeStyle = token('--surface', '#1b1b30');
  ctx.stroke();
}
