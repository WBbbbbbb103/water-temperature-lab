export const resources = [
  ['lut', 'LUT', /^(?:slice|clb) luts(?:\*)?$/i],
  ['ff', 'FF', /^(?:slice|clb) registers$/i],
  ['bram', 'BRAM', /^block ram tile$/i],
  ['dsp', 'DSP', /^(?:dsps|dsp blocks)$/i],
];

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const textNumber = value => {
  const text = String(value ?? '').trim().replace(/\s*°?\s*(?:℃|°C)$/i, '');
  if (!NUMBER.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
};
const head = value => String(value ?? '').toLowerCase().replace(/[\s_()（）°℃°·-]/g, '');
export const deviation = (measured, target) => Number.isFinite(measured) && Number.isFinite(target)
  ? Number((measured - target).toFixed(2)) : null;

function delimited(text, separator) {
  const rows = [];
  let row = [], value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else if (quoted || value === '') quoted = !quoted;
      else value += ch;
    } else if (!quoted && ch === separator) {
      row.push(value.trim()); value = '';
    } else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(value.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; value = '';
    } else value += ch;
  }
  if (row.length || value) rows.push([...row, value.trim()]);
  return rows;
}

const timeColumn = /^(?:timestamp(?:s|ms)?|datetime|dateandtime|recordtime|time(?:s|ms)?|elapsed(?:time)?(?:s|ms)?|seconds|时间(?:戳|s|ms|秒|毫秒)?|记录时间|采样时间|测量时间|相对时间(?:s|ms|秒|毫秒)?)$/;
const tempColumn = /^(?:temp(?:erature)?(?:c|celsius)?|watertemp(?:erature)?c?|mychar|(?:温度|水温|实测温度|测量值|测量温度)(?:c|摄氏度)?)$/;
const targetColumn = /^(?:setpoint(?:c)?|target(?:c)?|目标温度(?:c)?|设定温度(?:c)?)$/;
const referenceColumn = /^(?:reference(?:c)?|ref(?:c)?|参考温度(?:c)?)$/;
const explicitIndex = name => /^\d+$/.test(name || '') ? Number(name) - 1 : null;

function timeValue(value, label) {
  const number = textNumber(value);
  if (number !== null) {
    if (Math.abs(number) >= 1e11) return { t: number, absolute: true };
    if (Math.abs(number) >= 1e9) return { t: number * 1000, absolute: true };
    const scale = /(?:ms|毫秒)$/.test(label) ? 1 : 1000;
    return { t: number * scale, absolute: false };
  }
  if (/^\d{1,2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value || '')) {
    const [hours, minutes, seconds] = value.split(':').map(Number);
    return hours < 24 && minutes < 60 && seconds < 60
      ? { t: (hours * 3600 + minutes * 60 + seconds) * 1000, absolute: false }
      : null;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? { t: date, absolute: true } : null;
}

function parseTerminalLog(rows, header, firstRow) {
  const columns = ['event', 'hostunixms', 'mcharunixms', 'temperaturecenti', 'targetcenti']
    .map(name => header.indexOf(name));
  if (columns.includes(-1)) return null;
  const [event, host, stamp, measured, setpoint] = columns;
  const points = [];
  let missing = 0, boardTarget = null, boardTime = null;
  for (const row of rows.slice(firstRow)) {
    const hostTime = textNumber(row[host]);
    if (row[event] === 'board_status') {
      boardTarget = textNumber(row[setpoint]);
      boardTime = hostTime;
    } else if (row[event] === 'sample_sent') {
      const time = textNumber(row[stamp]);
      const temperature = textNumber(row[measured]);
      if (time === null || temperature === null || Math.abs(time) > 8.64e15) { missing++; continue; }
      const freshTarget = boardTarget !== null && boardTime !== null && hostTime !== null &&
        hostTime >= boardTime && hostTime - boardTime < 800;
      points.push([time, temperature / 100, freshTarget ? boardTarget / 100 : null, null]);
    }
  }
  if (!points.length) throw new Error('实验日志中没有已转发的温度记录。');
  points.sort((a, b) => a[0] - b[0]);
  return { points, absolute: true, missing };
}

// JTAG/VIO bridge logs contain one build, temperatures in 0.01 °C and
// previous-cycle PWM in ticks. Do not substitute zero for missing feedback.
export function parseBridge(text) {
  if (!/sample_epoch_ms/i.test(text.split(/\r?\n/, 1)[0])) return null;
  const [head, ...lines] = delimited(text.replace(/^\uFEFF/, ''), ',');
  const fields = ['sample_epoch_ms','temp_centi','delivered','build','target_centi',
    'duty_ticks_before','ambient_centi','run_request','fault_reason'].map(key => head.indexOf(key));
  if (fields.includes(-1)) return null;
  const byTime = new Map();
  let id, target, missing = 0;
  for (const row of lines) {
    const [ts, raw, ok, build, set, pwm, ambient, run, fault] = fields.map(i => row[i]);
    if (ok !== '1' || !/^\d{13}$/.test(ts) || !/^-?\d+$/.test(raw) ||
        !/^\d+$/.test(set) || !/^[0-9a-f]{8}$/i.test(build)) { missing++; continue; }
    if (id && (id !== build || target !== +set / 100)) throw Error('请分别导入不同构建或目标的记录。');
    id = build; target = +set / 100;
    const duty = /^\d+$/.test(pwm) && +pwm <= 10000 ? +pwm / 100 : null;
    const room = /^-?\d+$/.test(ambient) && +ambient ? +ambient / 100 : null;
    byTime.set(+ts, [+ts, +raw / 100, duty, room, /^[01]$/.test(run) ? +run : null,
      /^\d+$/.test(fault) ? +fault : null]);
  }
  if (!byTime.size) throw Error('没有可用的桥接记录。');
  return {id, target, points:[...byTime.values()].sort((a,b) => a[0] - b[0]), missing};
}

export function parseTemperature(text, options = {}) {
  text = text.replace(/^\uFEFF/, '');
  const bridge = parseBridge(text);
  if (bridge) return {points:bridge.points.map(([time,c]) => [time,c,bridge.target,null]), absolute:true, missing:bridge.missing};
  const timeName = options.time?.trim() || '';
  const tempName = options.temp?.trim() || '';
  const ti = explicitIndex(timeName), vi = explicitIndex(tempName);
  const find = (fields, index, name, pattern) => index === null
    ? fields.findIndex(field => name ? field === head(name) : pattern.test(field))
    : index < fields.length ? index : -1;
  let parsed;
  for (const separator of [',', '\t', ';']) {
    const rows = delimited(text, separator);
    for (let row = 0; row < Math.min(rows.length, 25); row++) {
      const fields = rows[row].map(head);
      const terminal = parseTerminalLog(rows, fields, row + 1);
      if (terminal) return terminal;
      const time = find(fields, ti, timeName, timeColumn);
      const temp = find(fields, vi, tempName, tempColumn);
      if (time < 0 || temp < 0 || time === temp) continue;
      const containsData = ti !== null && vi !== null && timeValue(rows[row][time], '') && textNumber(rows[row][temp]) !== null;
      parsed = {
        rows: rows.slice(row + (containsData ? 0 : 1)), time, temp,
        target: fields.findIndex(field => targetColumn.test(field)),
        reference: fields.findIndex(field => referenceColumn.test(field)),
        label: containsData ? '' : fields[time],
      };
      break;
    }
    if (parsed) break;
  }
  if (!parsed) throw new Error('未识别时间列和温度列，请指定两列的表头或列号。');
  const { rows, time, temp, target, reference, label } = parsed;
  const points = [];
  let absolute, missing = 0, dayOffset = 0, previousClock = null;
  for (const cells of rows) {
    const reading = textNumber(cells[temp]);
    const stamp = timeValue(cells[time], label);
    if (reading === null || !stamp || (absolute !== undefined && stamp.absolute !== absolute)) { missing++; continue; }
    absolute ??= stamp.absolute;
    if (/^\d{1,2}:\d{2}:\d{2}/.test(cells[time])) {
      if (previousClock !== null && previousClock - stamp.t > 43200000) dayOffset += 86400000;
      previousClock = stamp.t;
      stamp.t += dayOffset;
    }
    points.push([stamp.t, reading, textNumber(cells[target]), textNumber(cells[reference])]);
  }
  if (!points.length) throw new Error('文件中没有可读取的时间和摄氏温度记录。');
  points.sort((a, b) => a[0] - b[0]);
  return { points, absolute, missing };
}

export function parseSerialLine(line, now = Date.now()) {
  const [first, second, ...rest] = line.trim().split(',').map(field => field.trim());
  if (rest.length) return null;
  if (second === undefined) {
    const value = textNumber(first);
    return value === null ? null : [now, value, null, null];
  }
  const value = textNumber(second);
  const time = timeValue(first, '');
  return value === null || !time ? null : [time.absolute ? time.t : now, value, null, null];
}

export async function getText(file) {
  const bytes = await file.arrayBuffer();
  if (new Uint8Array(bytes).slice(0, 2).join(',') === '255,254') return new TextDecoder('utf-16le').decode(bytes);
  if (new Uint8Array(bytes).slice(0, 2).join(',') === '254,255') return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030').decode(bytes); }
}

function field(text, name) {
  return text.match(new RegExp('^\\|\\s*' + name + '\\s*:\\s*([^\\r\\n|]+)', 'mi'))?.[1].trim() ?? '';
}

export function parseVivadoReport(text) {
  const result = {
    design: field(text, 'Design'), part: field(text, 'Device') || field(text, 'Part'),
    date: field(text, 'Date'), timing: null, usage: null,
  };
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex(line => /^\s*\|?\s*WNS\(ns\)\s+TNS\(ns\).*WHS\(ns\)/i.test(line));
  if (header >= 0) {
    const row = lines[header + 2]?.trim().split(/\s+/) ?? [];
    const wns = textNumber(row[0]), whs = textNumber(row[4]);
    const tns = textNumber(row[1]), ths = textNumber(row[5]), wpws = textNumber(row[8]);
    if (wns !== null || whs !== null) result.timing = { wns, whs, tns, ths, wpws };
  }
  const usage = {};
  for (const line of lines) {
    if (!line.startsWith('|')) continue;
    const [label, ...columns] = line.split('|').slice(1, -1).map(cell => cell.trim());
    const matched = resources.find(([, , pattern]) => pattern.test(label ?? ''));
    if (!matched || usage[matched[0]] || columns.length < 4) continue;
    const used = textNumber(columns[0].replaceAll(',', ''));
    const total = textNumber(columns.at(-2).replaceAll(',', ''));
    if (used !== null && total !== null) usage[matched[0]] = { used, total };
  }
  if (Object.keys(usage).length) result.usage = usage;
  return result;
}

export function combineReports(entries, name, fallbackId) {
  const records = entries.map(({ name: file, text }) => ({ ...parseVivadoReport(text), file }));
  const timing = records.find(record => record.timing);
  const utilization = records.find(record => record.usage);
  if (!timing && !utilization) throw new Error('未找到 Vivado 时序汇总或资源利用率。请选择 Vivado 生成的报告。');
  if (timing?.design && utilization?.design && timing.design !== utilization.design) {
    throw new Error('两个报告的顶层设计不同，请选取同一构建的文件。');
  }
  const report = timing ?? utilization;
  return {
    id: fallbackId || crypto.randomUUID(),
    name: name.trim() || report.design || report.file,
    date: report.date,
    part: utilization?.part || report.part,
    timing: timing?.timing ?? null,
    usage: utilization?.usage ?? {},
    files: [...new Set([timing?.file, utilization?.file].filter(Boolean))],
  };
}
