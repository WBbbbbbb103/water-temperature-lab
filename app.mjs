import { combineReports, deviation, getText, parseSerialLine, parseTemperature, resources } from './data.mjs';
import { formatTime, series, setupChart } from './chart.mjs';
import builds from './builds.mjs';
import { connectTerminal } from './terminal.mjs?v=2';
import { findVivadoReports } from './vivado-browser.mjs';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const number = new Intl.NumberFormat('zh-CN');
const minus = value => String(value).replace('-', '−');
const slack = value => value == null ? '—' : (value > 0 ? '+' : '') + minus(value.toFixed(3));
const pct = ({ used, total }) => total > 0 ? used * 100 / total : null;
const demo = {
  name: '模拟升温曲线', absolute: false, demo: true, points: Array.from({ length: 121 }, (_, i) => {
    const anchors = [[0, 23.6], [6, 24.3], [18, 37.8], [32, 54.1], [50, 68.6], [64, 72.7], [74, 73.3], [86, 71.9], [101, 72.3], [120, 72.1]];
    const end = anchors.findIndex(anchor => anchor[0] >= i && anchor[0] > 0);
    const [before, after] = [anchors[end - 1], anchors[end]];
    const progress = (i - before[0]) / (after[0] - before[0]);
    const value = before[1] + (after[1] - before[1]) * progress + Math.sin(i * 1.72) * .17;
    return [i * 30000, Math.round(value * 100) / 100, 72, null];
  }),
};
const paths = {
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M5 14v5h14v-5"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M5 17v3h14v-3"/>',
  trend: '<path d="M4 18h16M5 14l4-4 3 2 6-7"/>',
  thermometer: '<path d="M9 13.5V5a3 3 0 0 1 6 0v8.5a5 5 0 1 1-6 0ZM12 8v8"/><circle cx="12" cy="17" r="1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  table: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16m-16 4h16M10 5v14"/>',
};
for (const element of $$('[data-icon]')) {
  element.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + paths[element.dataset.icon] + '</svg>';
}

let customBuilds = [], temperature = demo, buildId = builds[0].id, minutes = 0;
let temperatureWatch = null, reportWatch = null, serialSession = null;
let bridge = null;
let preferDeviation = false;
let toastTimer, saveTimer, drawTimer;
const draw = setupChart($('#chart'), $('#tooltip'));
const ingest = $('#ingest');

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ai-chip-thermal-lab', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('dashboard');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
let db;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!db) return;
    const transaction = db.transaction('dashboard', 'readwrite');
    transaction.objectStore('dashboard').put({ customBuilds, temperature: temperature.demo ? null : temperature, buildId }, 'workspace');
    transaction.onerror = () => notify('当前浏览器无法保存此次数据，可以导出 CSV。', true);
  }, 400);
}

function notify(message, error = false) {
  const feedback = $('#ingest-status');
  if (ingest.open) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = false;
    return;
  }
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}

function metric(id, value, unit = '') {
  const node = $('#' + id);
  node.textContent = value;
  if (unit && value !== '—') {
    const label = document.createElement('small');
    label.textContent = unit;
    node.append(label);
  }
}

function shownPoints() {
  const { points } = temperature;
  const last = points.at(-1)?.[0];
  return minutes ? points.filter(point => point[0] >= last - minutes * 60000) : points;
}

function renderTemperature() {
  const points = shownPoints();
  const last = temperature.points.at(-1);
  const mode = temperature.demo ? '演示数据' : temperature.live ? (bridge?.fresh ? '实时采集' : '采样中断') : serialSession ? '串口采集' : temperatureWatch ? '文件监听' : '导入记录';
  $('#temp-badge').textContent = mode;
  $('#temp-badge').className = 'badge ' + (temperature.demo ? 'warm' : 'cool');
  metric('metric-temp', last ? last[1].toFixed(2) : '—', '°C');
  metric('metric-count', number.format(temperature.points.length), '点');
  $('#metric-temp-note').textContent = last
    ? mode + ' / ' + formatTime(last[0], temperature.absolute)
    : '等待串口温度';
  $('#metric-count-note').textContent = points.length === temperature.points.length ? temperature.name : '当前范围 ' + number.format(points.length) + ' 点';
  $('#temp-source').textContent = temperature.live ? (bridge?.source || 'YET‑610X · MChar 实时数据库')
    : serialSession ? '串口正在读取 · ' + serialSession.baud + ' 波特'
    : temperatureWatch ? '正在监听 · ' + temperature.name
      : temperature.demo ? (bridge?.source || '导入温度记录，或接收串口数据。') : '已导入 · ' + temperature.name;
  const canShowDeviation = points.some(point => Number.isFinite(point[2]));
  const showDeviation = preferDeviation && canShowDeviation;
  const plotted = showDeviation ? points.map(([time, value, target]) => [time, deviation(value, target), 0, null]) : points;
  $('#mode-temp').setAttribute('aria-pressed', String(!showDeviation));
  $('#mode-deviation').setAttribute('aria-pressed', String(showDeviation));
  $('#mode-deviation').disabled = !canShowDeviation;
  $('#legend').replaceChildren(...series(plotted, showDeviation).map(({ color, name, dash }) => {
    const label = document.createElement('span'), swatch = document.createElement('i');
    if (dash.length) swatch.classList.add('reference');
    swatch.style.borderColor = color;
    label.append(swatch, name);
    return label;
  }));
  let min = Infinity, max = -Infinity, sum = 0, count = 0;
  for (const point of plotted) {
    if (point[1] === null) continue;
    min = Math.min(min, point[1]);
    max = Math.max(max, point[1]);
    sum += point[1];
    count++;
  }
  $('#temperature-summary').textContent = count
    ? '最低 ' + min.toFixed(2) + ' °C　最高 ' + max.toFixed(2) + ' °C　平均 ' + (sum / count).toFixed(2) + ' °C'
    : '等待温度数据';
  $('#chart').setAttribute('aria-label', (showDeviation ? '温差' : '温度') + '折线图，' + count + ' 个点。' + $('#temperature-summary').textContent);
  $('#export').disabled = !points.length;
  draw(plotted, temperature.absolute, showDeviation);
}

function renderBuilds() {
  const all = [...builds, ...customBuilds];
  const selected = all.find(item => item.id === buildId) ?? all[0];
  const lut = selected.usage.lut;
  const utilization = lut ? pct(lut) : null;
  $('#profile').replaceChildren(...all.map(item => new Option(item.name, item.id, false, item.id === selected.id)));
  metric('metric-wns', slack(selected.timing?.wns), 'ns');
  metric('metric-lut', utilization === null ? '—' : utilization.toFixed(2), '%');
  const timings = ['wns', 'whs', 'wpws'].map(key => selected.timing?.[key]);
  const failed = timings.some(value => value != null && value < 0);
  const complete = timings[0] != null && timings[1] != null;
  $('#timing-badge').textContent = failed ? '存在负裕量' : complete ? '时序满足' : '时序数据不足';
  $('#timing-badge').className = 'badge ' + (failed ? 'warm' : complete ? 'mint' : 'cool');
  $('#metric-wns-note').textContent = selected.name;
  $('#metric-lut-note').textContent = lut ? number.format(lut.used) + ' / ' + number.format(lut.total) + ' LUT' : '资源报告缺失';
  for (const key of ['wns', 'whs']) {
    metric(key, slack(selected.timing?.[key]), 'ns');
    $('#' + key).classList.toggle('negative', (selected.timing?.[key] ?? 0) < 0);
  }
  $('#resources').replaceChildren(...resources.map(([key, label]) => {
    const resource = selected.usage[key];
    const row = document.createElement('div'), title = document.createElement('span');
    const rail = document.createElement('span'), fill = document.createElement('i'), value = document.createElement('span');
    row.className = 'resource';
    rail.className = 'rail';
    rail.setAttribute('aria-hidden', 'true');
    title.textContent = label;
    value.textContent = resource ? number.format(resource.used) + ' / ' + number.format(resource.total) : '—';
    fill.style.width = (resource ? Math.max(0, Math.min(100, pct(resource) ?? 0)) : 0) + '%';
    if (resource?.used > 0) fill.style.minWidth = '2px';
    rail.append(fill);
    row.append(title, rail, value);
    return row;
  }));
  $('#build-meta').textContent = selected.archived ? '归档报告 / ' + selected.part : (selected.part || '已导入') + ' / ' + selected.files.join(' + ');
  $('#build-source').textContent = reportWatch ? reportWatch.detail
    : customBuilds.length ? '已导入 ' + customBuilds.length + ' 组构建'
      : '终端版与两组项目归档可对照，支持导入或监听。';
  $('#build-table').replaceChildren(...all.map(item => {
    const row = document.createElement('tr');
    const values = [item.name, slack(item.timing?.wns), slack(item.timing?.whs), ...['lut', 'ff', 'dsp'].map(k => item.usage[k]?.used ?? '—')];
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  }));
}

function openTab(tab) {
  if (!ingest.open) ingest.showModal();
  for (const button of $$('[data-tab]')) button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
  $('#ingest-temperature').hidden = tab !== 'temperature';
  $('#ingest-vivado').hidden = tab !== 'vivado';
  $('#ingest-status').hidden = true;
}
for (const button of $$('[data-open], [data-tab]')) button.onclick = () => openTab(button.dataset.open || button.dataset.tab);
for (const button of $$('[data-close]')) button.onclick = () => button.closest('dialog').close();

for (const link of $$('.bar nav a')) link.onclick = () => {
  for (const item of $$('.bar nav a')) item.removeAttribute('aria-current');
  link.setAttribute('aria-current', 'location');
};
for (const button of $$('#ranges button')) button.onclick = () => {
  minutes = Number(button.dataset.minutes);
  for (const range of $$('#ranges button')) range.setAttribute('aria-pressed', String(range === button));
  renderTemperature();
};
$('#profile').onchange = event => { buildId = event.target.value; renderBuilds(); persist(); };
$('#mode-temp').onclick = () => { preferDeviation = false; renderTemperature(); };
$('#mode-deviation').onclick = () => { preferDeviation = true; renderTemperature(); };
$('#compare').onclick = () => $('#build-dialog').showModal();

function download(text, filename) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('#export').onclick = () => {
  const stamp = temperature.absolute ? 'timestamp' : 'elapsed_s';
  const rows = shownPoints().map(([t, temp, target, reference]) =>
    [temperature.absolute ? new Date(t).toISOString() : t / 1000, temp, target, reference].join(','));
  download([stamp + ',temp_c,setpoint_c,reference_c', ...rows].join('\r\n'), temperature.demo ? 'temperature-demo.csv' : 'temperature-record.csv');
};
$('#template').onclick = () => download('timestamp,temp_c,setpoint_c,reference_c\r\n2026-12-08T10:00:00+08:00,23.5,72,\r\n2026-12-08T10:00:01+08:00,23.7,72,\r\n', 'mychar-template.csv');

function temperatureOptions() {
  return { time: $('#time-column').value, temp: $('#temp-column').value };
}
async function readTemperature(file, options) {
  const parsed = parseTemperature(await getText(file), options);
  return { ...parsed, name: file.name };
}
function acceptTemperature(record, announce = true) {
  temperature = record;
  renderTemperature();
  persist();
  if (announce) notify('已读取 ' + number.format(record.points.length) + ' 个温度点' + (record.missing ? '，跳过 ' + record.missing + ' 行无法解析的记录。' : '。'));
}

async function readReports(files, name, id) {
  const entries = await Promise.all(files.map(async file => ({ name: file.name, text: await getText(file) })));
  return combineReports(entries, name, id);
}
function acceptReport(record, choose = true) {
  const at = customBuilds.findIndex(item => item.id === record.id);
  if (at < 0) customBuilds.push(record);
  else customBuilds[at] = record;
  if (choose) buildId = record.id;
  renderBuilds();
  persist();
  if (choose) notify('已读取构建「' + record.name + '」。');
}
function action(id, fn) {
  $('#' + id).onclick = async () => {
    try { await fn(); }
    catch (error) { if (error.name !== 'AbortError') notify(error.message, true); }
  };
}
$('#temp-upload').onclick = () => $('#temperature-input').click();
$('#rpt-upload').onclick = () => $('#rpt-input').click();
$('#temperature-input').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const record = await readTemperature(file, temperatureOptions());
    stopTemperatureWatch(); await stopSerial(); acceptTemperature(record);
  } catch (error) { notify(error.message, true); }
};
$('#rpt-input').onchange = async event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  try { acceptReport(await readReports(files, $('#build-name').value)); }
  catch (error) { notify(error.message, true); }
};

function signature(file) { return [file.name, file.lastModified, file.size].join(':'); }
function stopTemperatureWatch() {
  temperatureWatch = null;
  $('#temp-watch').textContent = '监听文件';
}
function stopReportWatch() {
  reportWatch = null;
  $('#rpt-watch').textContent = '连接 Vivado 目录';
  $('#vivado-connect').textContent = '连接 Vivado';
}
action('temp-watch', async () => {
  if (temperatureWatch) { stopTemperatureWatch(); renderTemperature(); notify('已停止监听温度文件。'); return; }
  if (!window.showOpenFilePicker) throw new Error('当前浏览器无法监听文件，请用桌面版 Edge 或 Chrome，或选择导入文件。');
  const [handle] = await window.showOpenFilePicker({ types: [{ description: '温度记录', accept: { 'text/plain': ['.csv', '.tsv', '.txt'] } }] });
  const file = await handle.getFile();
  const options = temperatureOptions();
  const record = await readTemperature(file, options);
  await stopSerial();
  temperatureWatch = { handle, options, stamp: signature(file), busy: false };
  $('#temp-watch').textContent = '停止监听';
  acceptTemperature(record);
});
async function connectVivado() {
  if (reportWatch) { stopReportWatch(); renderBuilds(); notify('已停止监听 Vivado 报告目录。'); return; }
  if (!window.showDirectoryPicker) throw new Error('当前浏览器无法监听目录，请用桌面版 Edge 或 Chrome，或选择导入报告。');
  const handle = await window.showDirectoryPicker({ id: 'vivado-project', mode: 'read' });
  reportWatch = { handle, name: $('#build-name').value.trim(), id: crypto.randomUUID(), stamp: '', candidate: '',
    busy: false, detail: '已连接 ' + handle.name + '，等待 Vivado 报告。' };
  $('#rpt-watch').textContent = '停止监听';
  $('#vivado-connect').textContent = '断开 Vivado';
  renderBuilds();
  notify('正在监听「' + handle.name + '」。');
  void pollReports(reportWatch);
}
action('rpt-watch', connectVivado);
action('vivado-connect', connectVivado);
async function pollTemperature(watcher) {
  if (!watcher || watcher.busy) return;
  watcher.busy = true;
  try {
    const file = await watcher.handle.getFile();
    const stamp = signature(file);
    if (stamp !== watcher.stamp) {
      const record = await readTemperature(file, watcher.options);
      if (temperatureWatch === watcher) { watcher.stamp = stamp; acceptTemperature(record, false); }
    }
    watcher.error = '';
  } catch (error) {
    if (temperatureWatch === watcher && watcher.error !== error.message) {
      watcher.error = error.message;
      notify('温度文件：' + error.message, true);
    }
  } finally { watcher.busy = false; }
}
async function pollReports(watcher) {
  if (!watcher || watcher.busy) return;
  watcher.busy = true;
  try {
    const match = await findVivadoReports(watcher.handle);
    if (!match || reportWatch !== watcher) return;
    const { files, path } = match;
    const stamp = path + '|' + files.map(signature).join('|');
    if (stamp && stamp !== watcher.stamp) {
      if (watcher.candidate === stamp) {
        const record = await readReports(files, watcher.name || path, watcher.id);
        if (reportWatch === watcher) {
          const first = !watcher.stamp;
          watcher.stamp = stamp;
          watcher.detail = '正在监听 · ' + path;
          acceptReport(record, first);
        }
      }
      watcher.candidate = stamp;
    }
    watcher.error = '';
  } catch (error) {
    if (reportWatch === watcher && watcher.error !== error.message) {
      watcher.error = error.message;
      notify('Vivado 报告：' + error.message, true);
    }
  } finally { watcher.busy = false; }
}
setInterval(() => { void pollTemperature(temperatureWatch); void pollReports(reportWatch); }, 2000);

async function stopSerial() {
  const session = serialSession;
  if (!session) return;
  session.stopping = true;
  await session.reader.cancel().catch(() => {});
  await session.done;
}
async function receiveSerial(session) {
  const { reader, port } = session;
  const decoder = new TextDecoder();
  let buffer = '', received = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r\n|[\r\n]/);
      buffer = lines.pop();
      if (buffer.length > 10000) buffer = '';
      for (const line of lines) {
        const point = parseSerialLine(line);
        if (!point) continue;
        if (!received) { temperature = { name: '串口温度记录', absolute: true, points: [] }; received = true; }
        temperature.points.push(point);
      }
      if (received && !drawTimer) drawTimer = setTimeout(() => {
        drawTimer = null;
        temperature.points.sort((a, b) => a[0] - b[0]);
        renderTemperature(); persist();
      }, 500);
    }
    if (!session.stopping) notify('串口连接已结束。');
  } catch (error) {
    if (!session.stopping) notify('读取串口失败：' + error.message, true);
  } finally {
    reader.releaseLock();
    await port.close().catch(() => {});
    serialSession = null;
    $('#serial').textContent = '连接串口';
    renderTemperature(); persist();
  }
}
action('serial', async () => {
  if (serialSession) { await stopSerial(); notify('串口已断开。'); return; }
  if (!navigator.serial) throw new Error('此浏览器不支持串口采集，请用桌面版 Edge 或 Chrome。');
  const input = $('#baud');
  if (!input.reportValidity() || !input.value) return;
  const button = $('#serial');
  button.disabled = true;
  try {
    const port = await navigator.serial.requestPort();
    const baud = Number(input.value);
    await port.open({ baudRate: baud });
    const session = { port, baud, reader: port.readable.getReader() };
    stopTemperatureWatch();
    serialSession = session;
    session.done = receiveSerial(session);
    button.textContent = '断开串口';
    renderTemperature();
    notify('已连接串口，等待设备发送温度。');
  } finally { button.disabled = false; }
});

try {
  db = await database();
  const stored = await new Promise((resolve, reject) => {
    const request = db.transaction('dashboard').objectStore('dashboard').get('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  if (stored) {
    customBuilds = stored.customBuilds;
    temperature = stored.temperature?.live ? demo : stored.temperature ?? demo;
    buildId = stored.buildId;
  }
} catch {
  $('.source-heading>span').textContent = '当前浏览器无法保存导入记录';
}
renderTemperature();
renderBuilds();

const showLive = $('#show-live');
function newLiveRecord() {
  temperature = { name: 'MChar 实时记录', absolute: true, live: true, points: [] };
  showLive.hidden = true;
}
const resetFeed = connectTerminal((state, reset) => {
  const wasFresh = bridge?.fresh;
  bridge = state;
  if (state?.points.length) {
    if (!temperature.demo && !temperature.live) {
      showLive.hidden = false;
      return;
    }
    if (!temperature.live || reset) newLiveRecord();
    temperature.points.push(...state.points.map(([, time, value, target]) => [time, value, target, null]));
    if (temperature.points.length > 7200) temperature.points.splice(0, temperature.points.length - 7200);
    temperature.points.sort((a, b) => a[0] - b[0]);
    renderTemperature();
  } else if ((temperature.live && wasFresh !== state?.fresh) || temperature.demo) renderTemperature();
});
showLive.onclick = async () => {
  stopTemperatureWatch();
  await stopSerial();
  newLiveRecord();
  resetFeed();
  renderTemperature();
};
