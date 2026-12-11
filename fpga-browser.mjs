const SYNC = [0xa5, 0x5a];

export function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x80 ? 7 : 0)) & 255;
  }
  return crc;
}

export function packet(version, seq, value, opcode) {
  const bytes = Uint8Array.of(...SYNC, version, seq, value & 255, (value >> 8) & 255, opcode, 0);
  bytes[7] = crc8(bytes.subarray(2, 7));
  return bytes;
}

export function statusReader(onStatus) {
  const buffer = [];
  return bytes => {
    for (const byte of bytes) {
      buffer.push(byte);
      if (buffer[0] !== 0xa5 || (buffer.length > 1 && buffer[1] !== 0x5a)) {
        const last = buffer.at(-1);
        buffer.length = 0;
        if (last === 0xa5) buffer.push(last);
      }
      if (buffer.length < 11) continue;
      if (buffer[2] === 3 && buffer[10] === crc8(buffer.slice(2, 10))) {
        const [, , , ack, low, high, flags, fault, duty, result] = buffer;
        const target = new Int16Array([low | (high << 8)])[0] / 100;
        onStatus({
          ack, target, fault, duty, result, phase: flags >> 6,
          run: Boolean(flags & 1), ready: Boolean(flags & 2), heat_allowed: Boolean(flags & 4),
          ack_valid: Boolean(flags & 8), interlock: Boolean(flags & 32),
        });
        buffer.length = 0;
      } else {
        // Keep any next sync prefix already present in the unread bytes.
        buffer.shift();
        while (buffer.length && (buffer[0] !== 0xa5 || (buffer.length > 1 && buffer[1] !== 0x5a))) buffer.shift();
      }
    }
  };
}

export async function connectFpga(port, onStatus, onClose) {
  await port.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' });
  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  const receive = statusReader(onStatus);
  let closing = false;
  let writeTail = Promise.resolve();
  const done = (async () => {
    let failure;
    try {
      while (!closing) {
        const next = await reader.read();
        if (next.done) break;
        receive(next.value);
      }
    } catch (error) {
      failure = error;
    } finally {
      closing = true;
      reader.releaseLock();
      await writeTail;
      writer.releaseLock();
      await port.close().catch(() => {});
      onClose(failure);
    }
  })();
  return {
    write(bytes) {
      if (closing) return Promise.reject(Error('FPGA 串口已断开。'));
      const operation = writeTail.then(() => writer.write(bytes));
      writeTail = operation.catch(() => {});
      return operation;
    },
    async close() {
      if (!closing) {
        closing = true;
        await reader.cancel().catch(() => {});
      }
      await done;
    },
  };
}
