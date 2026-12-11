import { deviation } from './data.mjs';

const $ = selector => document.querySelector(selector);
const faults = ['正常', '测温反馈无效', '温度反馈超时', '超温', '联锁断开', '运行超时'];

export function connectTerminal(updateChart) {
  let bridge = null, bridgeSession, lastSample = 0, sending = false;
  let feedRevision = 0;
  const portDialog = $('#port-dialog');
  const portPicker = $('#port-pick');
  const local = location.protocol === 'http:' && location.hostname === '127.0.0.1';
  function render() {
    const board = bridge?.board;
    const difference = deviation(bridge?.latest_temperature, board?.target);
    $('#board-target').textContent = board ? board.target.toFixed(2) + ' °C' : '—';
    $('#board-deviation').textContent = difference === null ? '—' : (difference > 0 ? '+' : '') + difference.toFixed(2) + ' °C';
    $('#board-duty').textContent = board ? board.duty + '%' : '—';
    const detail = board
      ? board.fault ? 'FPGA 故障 · ' + (faults[board.fault] || board.fault)
        : !board.heat_allowed ? '监测固件 · 加热输出禁用'
          : board.run ? (board.duty > 0 ? '运行中 · 加热输出' : '运行中 · 本帧 PWM 为零')
            : !board.interlock ? 'FPGA 已连接 · 联锁断开'
              : board.ready && bridge.fresh ? 'FPGA 已连接 · 可以启动' : 'FPGA 已连接 · 等待有效温度'
      : bridge?.port || '请在连接设备的电脑上打开本机终端';
    $('#control-status').textContent = detail;
    $('#start-heat').disabled = sending || !(board?.heat_allowed && board.ready && !board.run && bridge.fresh && !board.fault);
    $('#stop-heat').disabled = sending || !board;
  }
  async function poll() {
    let reset = false;
    try {
      const revision = feedRevision;
      const response = await fetch('./api/state?after=' + lastSample, { cache: 'no-store', signal: AbortSignal.timeout(1600) });
      if (!response.ok) throw Error();
      const state = await response.json();
      if (revision !== feedRevision) return;
      if (bridgeSession !== state.session) {
        reset = true;
        bridgeSession = state.session;
        if (lastSample) { lastSample = 0; state.points = []; }
      }
      if (state.points.length) lastSample = state.points.at(-1)[0];
      bridge = state;
    } catch {
      bridge = null;
    } finally {
      updateChart(bridge, reset);
      render();
      setTimeout(poll, 500);
    }
  }
  async function send(start) {
    if (sending) return;
    sending = true;
    render();
    const message = $('#heat-feedback');
    message.textContent = '等待 FPGA 回执…';
    message.hidden = false;
    message.classList.remove('error');
    try {
      const response = await fetch('./api/heat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start, target: Number($('#target').value) }),
        signal: AbortSignal.timeout(2200),
      });
      const reply = await response.json();
      if (!response.ok) throw new Error(reply.error);
      if (bridge) bridge.board = reply.board;
      message.textContent = start ? 'FPGA 已启动，目标 ' + reply.board.target.toFixed(2) + ' °C。' : 'FPGA 已确认停止。';
    } catch (error) {
      message.textContent = error.name === 'TimeoutError' ? '网页未收到回执，请查看板上状态。' : error.message;
      message.classList.add('error');
    } finally {
      sending = false;
      render();
    }
  }
  $('#heat-form').onsubmit = event => { event.preventDefault(); void send(true); };
  $('#stop-heat').onclick = () => { void send(false); };
  function portFeedback(text) {
    $('#port-feedback').textContent = text;
    $('#port-feedback').hidden = !text;
  }
  async function requestPorts(port) {
    const options = port === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port }),
    };
    $('#apply-port').disabled = true;
    $('#disconnect-port').disabled = true;
    $('#refresh-ports').disabled = true;
    try {
      const response = await fetch(port === undefined ? './api/ports' : './api/port', { ...options, signal: AbortSignal.timeout(2200) });
      const reply = await response.json();
      if (!response.ok) throw Error(reply.error);
      portPicker.replaceChildren(new Option('请选择 USB‑TTL 串口', '', !reply.selected, !reply.selected),
        ...reply.ports.map(item => new Option(item.name + ' / ' + item.label, item.name, false, item.name === reply.selected)));
      $('#disconnect-port').disabled = !reply.selected;
      portFeedback(port === undefined
        ? (reply.ports.length ? '' : '未发现串口。接上 USB‑TTL 适配器后刷新。')
        : port ? '正在连接 ' + port + '，请查看终端状态。' : '已断开串口。');
      if (port !== undefined) portDialog.close();
    } catch (error) {
      portFeedback(error.message);
    } finally {
      $('#refresh-ports').disabled = false;
      $('#apply-port').disabled = !portPicker.value;
    }
  }
  $('#open-ports').hidden = !local;
  $('#open-ports').onclick = () => { portDialog.showModal(); void requestPorts(); };
  $('#refresh-ports').onclick = () => { void requestPorts(); };
  $('#disconnect-port').onclick = () => { void requestPorts(''); };
  $('#port-form').onsubmit = event => { event.preventDefault(); if (portPicker.value) void requestPorts(portPicker.value); };
  portPicker.onchange = () => { $('#apply-port').disabled = !portPicker.value; };
  render();
  if (local) void poll();
  return () => { lastSample = 0; feedRevision++; };
}
