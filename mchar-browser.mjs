const CELSIUS = new Set(['c', '°c', '℃', 'degc', 'celsius']);
const sqlRoot = new URL('./vendor/', import.meta.url);
let sqlite;

function loadSQLite() {
  if (!sqlite) {
    sqlite = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('sql-wasm.js', sqlRoot).href;
      script.onload = () => globalThis.initSqlJs({ locateFile: file => new URL(file, sqlRoot).href }).then(resolve, reject);
      script.onerror = () => reject(Error('SQLite 组件加载失败，请刷新网页后重试。'));
      document.head.append(script);
    }).catch(error => { sqlite = null; throw error; });
  }
  return sqlite;
}

async function journalOpen(directory) {
  try {
    const handle = await directory.getFileHandle('ComChart.db-journal');
    return (await handle.getFile()).size > 0;
  } catch (error) {
    if (error.name === 'NotFoundError') return false;
    throw error;
  }
}

export async function openMchar(directory) {
  let file;
  try { file = await directory.getFileHandle('ComChart.db'); }
  catch (error) {
    if (error.name === 'NotFoundError') throw Error('所选目录中没有 ComChart.db，请选择 MChar 正在写入数据库的目录。');
    throw error;
  }
  return { directory, file, sql: await loadSQLite(), stamp: '' };
}

function execute(database, sql, params) {
  const statement = database.prepare(sql, params);
  try {
    const rows = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally { statement.free(); }
}

export async function sampleMchar(source, selected, after = 0) {
  const file = await source.file.getFile();
  const header = new Uint8Array(await file.slice(0, 100).arrayBuffer());
  if (header.length < 100) throw Error('ComChart.db 还没有初始化，请先在 MChar 中启动实时采集。');
  if (header[18] === 2 || header[19] === 2) {
    throw Error('该数据库使用 WAL 模式。浏览器实时接入支持 MChar 默认的 DELETE 日志模式。');
  }
  const change = new DataView(header.buffer).getUint32(24);
  const stamp = [file.lastModified, file.size, change, selected].join(':');
  if (stamp === source.stamp || await journalOpen(source.directory)) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (await journalOpen(source.directory)) return null;
  const current = await source.file.getFile();
  const currentHeader = await current.slice(24, 28).arrayBuffer();
  if (currentHeader.byteLength !== 4 || new DataView(currentHeader).getUint32(0) !== change || current.size !== file.size) return null;
  const database = new source.sql.Database(bytes);
  try {
    const channels = execute(database, 'SELECT d.id, d.device_model, d.device_sn, c.channel_no, c.unit_name FROM tb_device_info d JOIN tb_device_channel_info c ON c.device_id = d.id ORDER BY d.id, c.channel_no')
      .map(row => ({ ...row, key: JSON.stringify([row.id, row.channel_no]) }));
    const preferred = channels.filter(row => String(row.device_model).toUpperCase().replace(/[- ]/g, '') === 'YET610X');
    const channel = channels.find(row => row.key === selected)
      ?? (preferred.length === 1 ? preferred[0] : channels.length === 1 ? channels[0] : null);
    const rows = channel ? execute(database,
      'SELECT id, data_time, data_point FROM tb_realtime_data WHERE device_id = ? AND channel_no = ? AND id > ? ORDER BY id DESC LIMIT 128',
      [channel.id, channel.channel_no, channel.key === selected ? after : 0]).reverse() : [];
    source.stamp = stamp;
    return { channels, channel, rows };
  } finally { database.close(); }
}

export function measurement(row, unit) {
  const raw = row.data_point;
  const value = raw === null || String(raw).trim() === '' ? NaN : Number(raw);
  const time = Date.parse(String(row.data_time).trim().replace(/^(\d{4})[./](\d\d?)[./](\d\d?)/, (_, y, m, d) =>
    y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')));
  const valid = CELSIUS.has(String(unit).trim().toLowerCase().replaceAll(' ', '')) && value >= -327.68 && value <= 327.67;
  return { time, centi: valid ? Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-9) : null };
}
