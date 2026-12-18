const lineStyles = [
  { column: 1, color: '#2867db', name: '记录温度', dash: [] },
  { column: 2, color: '#a06b28', name: '目标温度', dash: [5, 5] },
  { column: 3, color: '#00816e', name: '参考温度', dash: [2, 4] },
];
export const series = (points, showDeviation = false) => lineStyles
  .filter(({ column }) => points.some(point => point[column] !== null))
  .map(line => showDeviation ? { ...line, name: line.column === 1 ? '实测 − 目标' : '零偏差' } : line);

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dateTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function formatTime(time, absolute, full = false) {
  if (absolute) return (full ? dateTime : clock).format(time);
  const sign = time < 0 ? '−' : '';
  const seconds = Math.round(Math.abs(time) / 1000);
  return sign + [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function setupChart(canvas, tooltip) {
  const ctx = canvas.getContext('2d');
  let points = [], active = -1, absolute = false, showDeviation = false, showDuty = false, view;
  function draw() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!points.length) { tooltip.hidden = true; return; }
    const top = 29, right = width - 18, left = showDeviation ? 54 : 40, bottom = height - 32;
    const first = points[0][0], last = points.at(-1)[0];
    const timeSpan = last - first || 1000;
    const lines = series(points, showDeviation);
    let min = Infinity, max = -Infinity;
    for (const point of points) {
      for (const { column } of lines) {
        if (point[column] === null) continue;
        min = Math.min(min, point[column]);
        max = Math.max(max, point[column]);
      }
    }
    const range = Math.max(max - min, showDeviation ? .04 : 1);
    const rough = range / 4;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = ([1, 2, 2.5, 5, 10].find(tick => tick >= rough / power) ?? 10) * power;
    const low = Math.floor((min - range * .07) / step) * step;
    const high = Math.ceil((max + range * .07) / step) * step;
    const x = t => last === first ? (left + right) / 2 : left + (t - first) * (right - left) / timeSpan;
    const y = v => bottom - (v - low) * (bottom - top) / (high - low);
    view = { left, right, first, last };
    ctx.font = '12px "IBM Plex Mono", Consolas, monospace';
    ctx.fillStyle = '#586a81';
    ctx.textAlign = 'left';
    ctx.fillText(showDuty ? '%' : showDeviation ? 'Δ°C' : '°C', 12, 15);
    for (let v = low; v <= high + step * .001; v += step) {
      const py = y(v);
      ctx.strokeStyle = '#e8edf5'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(Number(v.toFixed(3)), left - 7, py + 4);
    }
    const ticks = first === last ? 0 : width > 480 ? 5 : 3;
    for (let i = 0; i <= ticks; i++) {
      const t = first + (ticks ? timeSpan * i / ticks : 0), px = x(t);
      ctx.strokeStyle = '#eef2f8';
      ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bottom); ctx.stroke();
      ctx.textAlign = i === 0 && ticks ? 'left' : i === ticks && ticks ? 'right' : 'center';
      ctx.fillText(formatTime(t, absolute, absolute && timeSpan > 86400000), px, bottom + 21);
    }
    if (!showDeviation && !points.some(p => p[1] == null)) {
      const tempFill = ctx.createLinearGradient(0, top, 0, bottom);
      tempFill.addColorStop(0, '#3277ee30'); tempFill.addColorStop(1, '#3277ee03');
      ctx.beginPath();
      points.forEach((point, i) => i ? ctx.lineTo(x(point[0]), y(point[1])) : ctx.moveTo(x(point[0]), y(point[1])));
      ctx.lineTo(x(last), bottom); ctx.lineTo(x(first), bottom); ctx.closePath();
      ctx.fillStyle = tempFill; ctx.fill();
    }
    for (const { column, color, dash } of lines) {
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = column === 1 ? 2.5 : 1.6; ctx.setLineDash(dash);
      ctx.beginPath();
      let connected = false;
      for (const point of points) {
        const value = point[column];
        if (value === null) { connected = false; continue; }
        if (connected) ctx.lineTo(x(point[0]), y(value));
        else {
          ctx.moveTo(x(point[0]), y(value));
          if ((showDeviation || showDuty) && column === 1) ctx.fillRect(x(point[0]) - 1.5, y(value) - 1.5, 3, 3);
        }
        connected = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const point = points[active]?.[1] != null ? points[active] : null;
    if (point || points.length === 1) {
      const sample = point ?? points[0];
      const px = x(sample[0]), py = y(sample[1]);
      if (point) {
        ctx.strokeStyle = '#8ba7d0'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bottom); ctx.stroke();
      }
      ctx.fillStyle = '#2867db'; ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
      if (point) {
        tooltip.textContent = formatTime(sample[0], absolute, true) + '　' + sample[1].toFixed(2) +
          (showDuty ? ' %' : ' °C') + (!showDuty && Number.isFinite(sample[4]) ? '　PWM ' + sample[4].toFixed(2) + '%' : '');
        tooltip.hidden = false;
        tooltip.style.left = Math.max(0, Math.min(px + 10, width - tooltip.offsetWidth - 4)) + 'px';
        tooltip.style.top = Math.max(0, py - tooltip.offsetHeight - 8) + 'px';
      }
    }
    if (!point) tooltip.hidden = true;
  }
  new ResizeObserver(draw).observe(canvas);
  canvas.addEventListener('pointermove', event => {
    if (!points.length || !view) return;
    const { left, right, first, last } = view;
    const position = (event.clientX - canvas.getBoundingClientRect().left - left) / (right - left);
    const time = first + position * (last - first);
    let a = 0, b = points.length - 1;
    while (a < b) {
      const middle = Math.floor((a + b) / 2);
      if (points[middle][0] < time) a = middle + 1;
      else b = middle;
    }
    active = a > 0 && Math.abs(points[a - 1][0] - time) < Math.abs(points[a][0] - time) ? a - 1 : a;
    draw();
  });
  function clear() { active = -1; draw(); }
  canvas.addEventListener('pointerleave', clear);
  canvas.addEventListener('blur', clear);
  canvas.addEventListener('keydown', event => {
    if (!points.length || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    active = Math.max(0, Math.min(points.length - 1, active + (event.key === 'ArrowRight' ? 1 : -1)));
    draw();
  });
  return (next, useAbsolute, useDeviation = false, useDuty = false) => {
    points = next;
    absolute = useAbsolute;
    showDeviation = useDeviation;
    showDuty = useDuty;
    active = -1;
    draw();
  };
}
