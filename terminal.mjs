import { deviation } from './data.mjs';
import { connectFpga, packet } from './fpga-browser.mjs';
import { measurement, openMchar, sampleMchar } from './mchar-browser.mjs';

const $ = selector => document.querySelector(selector);
const faults = ['正常', '测温反馈无效', '温度反馈超时', '超温', '联锁断开', '运行超时'];
const phases = ['升温', '收功率', '回落', '保温'];
const errors = ['已确认', 'FPGA 启动条件未满足。', '目标温度超出范围。', '控制器已经在运行。'];

export function connectTerminal(updateChart) {
  let serial = null, serialText = '尚未连接 FPGA 串口', connecting = false, pending;
  let status, statusAt = 0, commandSeq, sampleSeq = 0;
  let source, sourceText = '请选择 MChar 正在写入 ComChart.db 的目录。';
  let opening = false, selected = '', lastId = 0, sample, history = [], sampleId = 0;
  let previousSource, previousFresh;
  const channelPicker = $('#mchar-channel');
  const displayCelsius = $('#display-celsius');
  let displayOnlyKey = '';
  displayCelsius.onclick = () => {
    if (!source || !selected || displayCelsius.hidden) return;
    displayOnlyKey = selected;
    displayCelsius.hidden = true;
    source.stamp = '';
    resetReadings();
    emit([], true);
  };

  const board = () => serial && Date.now() - statusAt < 800 ? status : null;
  const fresh = () => {
    const age = sample ? Date.now() - sample.time : Infinity;
    return age >= -500 && age < 1500 && sample.centi !== null;
  };
  const canStart = current => current?.heat_allowed && current.interlock && current.ready &&
    !current.run && !current.fault && fresh() && sample.verifiedUnit;
  function render() {
    const current = board();
    const delta = deviation(fresh() ? sample.centi / 100 : null, current?.target);
    $('#board-target').textContent = current ? current.target.toFixed(2) + ' °C' : '—';
    $('#board-duty').textContent = current ? current.duty + '%' : '—';
    $('#board-deviation').textContent = delta === null ? '—' : (delta > 0 ? '+' : '') + delta.toFixed(2) + ' °C';
    $('#control-status').textContent = current
      ? current.fault ? 'FPGA 故障 · ' + (faults[current.fault] || current.fault)
        : current.run ? '运行中 · ' + phases[current.phase]
          : !current.heat_allowed ? '监测固件 · 加热输出禁用'
            : !current.interlock ? 'FPGA 已连接 · 联锁断开'
              : canStart(current) ? 'FPGA 已连接 · 可以启动' : 'FPGA 已连接 · 等待有效温度'
      : serialText;
    $('#start-heat').disabled = !!pending || !canStart(current);
    $('#stop-heat').disabled = !!pending || !current;
    $('#open-ports').textContent = serial ? '断开 FPGA' : '连接 FPGA 串口';
    $('#open-ports').disabled = connecting;
    $('#mchar-connect').textContent = source ? '断开 MChar' : '连接 MChar';
    $('#mchar-connect').disabled = opening;
  }
  function emit(points = [], reset = false) {
    const live = fresh();
    if (points.length || reset || sourceText !== previousSource || live !== previousFresh) {
      updateChart({ points, fresh: live, source: sourceText }, reset);
      previousSource = sourceText;
      previousFresh = live;
    }
  }
  function setTemperatureSource(message) {
    sourceText = message;
    if (!source || !history.length) emit();
  }

  function onBoard(next) {
    status = next;
    statusAt = Date.now();
    if (pending && next.ack_valid && next.ack === pending.sequence) pending.resolve(next);
    render();
  }
  $('#open-ports').onclick = async () => {
    if (connecting) return;
    if (!navigator.serial) {
      serialText = '请在桌面版 Edge 或 Chrome 中连接 FPGA。';
      render();
      return;
    }
    connecting = true;
    render();
    try {
      if (serial) { await serial.close(); return; }
      const port = await navigator.serial.requestPort();
      status = null;
      commandSeq = undefined;
      serial = await connectFpga(port, onBoard, error => {
        serial = null;
        status = null;
        pending?.reject(Error('FPGA 串口已断开。'));
        serialText = error ? 'FPGA 串口断开 · ' + error.message : 'FPGA 串口已断开';
        render();
      });
      serialText = '串口已打开 · 等待 FPGA 状态帧';
    } catch (error) {
      if (error.name !== 'NotFoundError') serialText = '打开串口失败 · ' + error.message;
    } finally {
      connecting = false;
      render();
    }
  };

  async function send(start) {
    const current = board();
    if (pending || !current || (start && !canStart(current))) return;
    const value = start ? Math.round(Number($('#target').value) * 100) : 0;
    if (start && !(value >= 6500 && value <= 7800)) return;
    const sequence = (1 + (commandSeq ?? current.ack)) & 255;
    commandSeq = sequence;
    const feedback = $('#heat-feedback');
    feedback.textContent = '等待 FPGA 回执…';
    feedback.hidden = false;
    feedback.classList.remove('error');
    let timeout;
    try {
      const reply = new Promise((resolve, reject) => {
        pending = { sequence, resolve, reject };
        timeout = setTimeout(() => reject(Error('未收到 FPGA 命令回执，请查看板上状态。')), 1250);
      });
      render();
      const link = serial;
      const [response] = await Promise.all([reply, link.write(packet(2, sequence, value, Number(start)))]);
      if (response.result) throw Error(errors[response.result] || 'FPGA 拒绝了命令。');
      if (response.run !== start || (start && response.target !== value / 100)) throw Error('FPGA 回读状态与命令不同。');
      feedback.textContent = start ? 'FPGA 已启动，目标 ' + response.target.toFixed(2) + ' °C。' : 'FPGA 已确认停止。';
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
    } finally {
      clearTimeout(timeout);
      pending = null;
      render();
    }
  }
  $('#heat-form').onsubmit = event => { event.preventDefault(); void send(true); };
  $('#stop-heat').onclick = () => { void send(false); };

  function resetReadings() {
    sample = null;
    history = [];
    lastId = 0;
  }

  function updateChannels(channels, key) {
    const signature = JSON.stringify(channels.map(row => [row.key, row.device_model, row.unit_name]));
    if (channelPicker.dataset.keys !== signature) {
      channelPicker.replaceChildren(new Option('选择测温通道', ''), ...channels.map(row =>
        new Option((row.device_model || '仪表') + ' / 通道 ' + row.channel_no + ' / ' + row.unit_name, row.key)));
      channelPicker.dataset.keys = signature;
    }
    channelPicker.value = key;
    channelPicker.hidden = channels.length < 2;
  }
  channelPicker.onchange = () => {
    displayOnlyKey = '';
    displayCelsius.hidden = true;
    selected = channelPicker.value;
    if (source) source.stamp = '';
    resetReadings();
    emit([], true);
  };

  $('#mchar-connect').onclick = async () => {
    if (opening) return;
    if (source) {
      source = null;
      displayOnlyKey = '';
      displayCelsius.hidden = true;
      selected = '';
      sample = null;
      channelPicker.hidden = true;
      setTemperatureSource('MChar 已断开，曲线保留本次记录。');
      render();
      return;
    }
    if (!window.showDirectoryPicker) {
      setTemperatureSource('请选择桌面版 Edge 或 Chrome 连接 MChar。');
      return;
    }
    opening = true;
    render();
    try {
      const directory = await window.showDirectoryPicker({ id: 'mchar-data', mode: 'read' });
      source = await openMchar(directory);
      resetReadings();
      setTemperatureSource('已连接 ' + directory.name + ' / ComChart.db，等待采样。');
    } catch (error) {
      if (error.name !== 'AbortError') setTemperatureSource(error.message);
    } finally {
      opening = false;
      render();
    }
  };

  async function poll() {
    const connection = source;
    const requestedChannel = selected;
    let points = [], reset = false;
    if (connection) {
      try {
        const result = await sampleMchar(connection, requestedChannel, lastId);
        if (source === connection && requestedChannel === selected && result) {
          const { channels, channel, rows } = result;
          if (channel && channel.key !== selected) {
            displayOnlyKey = '';
            selected = channel.key;
            resetReadings();
            reset = true;
          }
          updateChannels(channels, selected);
          const noUnit = !!channel && !String(channel.unit_name ?? '').trim();
          if (!noUnit) displayOnlyKey = '';
          const displayOnly = noUnit && selected === displayOnlyKey;
          displayCelsius.hidden = !noUnit || displayOnly;
          if (!channel || noUnit) sample = null;
          if (!channel) {
            sourceText = channels.length ? '请选择 MChar 测温通道。' : '请在 MChar 中连接仪表并开启实时采集。';
          } else if (noUnit && !displayOnly) {
            sourceText = '该通道未记录单位。请核对仪表，确认后仅显示曲线，禁止串口控制。';
          } else if (!rows.length) {
            sourceText = '等待 MChar 写入新采样 · 通道 ' + channel.channel_no;
          } else {
            lastId = rows.at(-1).id;
            const activeTarget = displayOnly ? null : board()?.target ?? null;
            for (const row of rows) {
              const reading = measurement(row, displayOnly ? '°C' : channel.unit_name);
              reading.verifiedUnit = !displayOnly;
              if (!Number.isFinite(reading.time)) continue;
              if (reading.centi !== null) points.push([++sampleId, reading.time, reading.centi / 100, activeTarget]);
              sample = reading;
            }
            if (sample) {
              const age = Date.now() - sample.time;
              if (age >= -500 && age < 1500 && serial && sample.verifiedUnit && board()) {
                await serial.write(packet(1, sampleSeq++ & 255, sample.centi ?? 0, Number(sample.centi !== null)));
              }
              if (source === connection) sourceText = sample.centi === null
                ? '请将 MChar 设为摄氏度并检查测温读数。'
                : 'MChar · 通道 ' + channel.channel_no + (displayOnly ? ' · 手动确认 °C，仅显示' : '') +
                  (fresh() ? ' · 采集中' : ' · 等待新样本');
            }
          }
          if (points.length && source === connection) history = history.concat(points).slice(-7200);
        } else if (source === connection && sample && !fresh()) {
          sourceText = '等待 MChar 写入新采样。';
        }
      } catch (error) {
        if (source === connection && error.name !== 'NotReadableError') sourceText = 'MChar · ' + error.message;
      }
    }
    if (source === connection) emit(points, reset);
    render();
    setTimeout(poll, 250);
  }
  render();
  void poll();
  return () => emit(history, true);
}
