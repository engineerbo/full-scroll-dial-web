import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConnectionManager, NO_RESPONSE_REASON } from '../connection';
import { FrameCodec } from '../../protocol/reliable-serial/src/frame-codec';

// Uses the real CommandProtocol: a mock that reports 'connected' on start() hid
// a device that never answers the handshake.

const SYNC_TIMEOUT_MS = 1500 + 6 * 250; // SMP probe, then SYNC + 5 retries

function makePort(respond: (written: Uint8Array) => Uint8Array | null) {
  let push: ((b: Uint8Array) => void) | null = null;
  const writable = new WritableStream<Uint8Array>({
    write: (chunk) => {
      const reply = respond(chunk);
      if (reply) push?.(reply);
    },
  });
  const port = {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: () => ({ usbVendorId: 0xfeed }),
    get writable() {
      return writable;
    },
    // Each access returns a fresh stream, like Chrome after the probe's cancel
    get readable() {
      return new ReadableStream<Uint8Array>({
        start(ctrl) {
          push = (b) => ctrl.enqueue(b);
        },
      });
    },
  };
  return port as unknown as SerialPort;
}

function connectTo(port: SerialPort) {
  const calls = { connected: 0, synced: 0, disconnected: [] as string[] };
  vi.stubGlobal('navigator', {
    serial: {
      requestPort: vi.fn().mockResolvedValue(port),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  const conn = new ConnectionManager({
    onConnected: () => calls.connected++,
    onDisconnected: (r) => calls.disconnected.push(r),
    onSynced: () => calls.synced++,
    onError: vi.fn(),
    onSmpDetected: vi.fn(),
  });
  return { conn, calls, connecting: conn.connect() };
}

describe('ConnectionManager handshake (real protocol)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a device that never answers is disconnected, never reported connected', async () => {
    const { conn, calls, connecting } = connectTo(makePort(() => null));
    await vi.advanceTimersByTimeAsync(SYNC_TIMEOUT_MS);
    await connecting;

    expect(calls.connected).toBe(0);
    expect(calls.disconnected).toEqual([NO_RESPONSE_REASON]);
    expect(conn.connected).toBe(false);
  });

  it('a device that completes the handshake is reported connected once', async () => {
    const codec = new FrameCodec();
    const sync = codec.encodeFrame(new Uint8Array([0x00]));
    const ackSync = codec.encodeFrame(new Uint8Array([0x01]));
    const isSync = (w: Uint8Array) =>
      w.length === sync.length && w.every((b, i) => b === sync[i]);

    const { conn, calls, connecting } = connectTo(
      makePort((w) => (isSync(w) ? ackSync : null))
    );
    await vi.advanceTimersByTimeAsync(SYNC_TIMEOUT_MS);
    await connecting;

    expect(calls.connected).toBe(1);
    expect(calls.synced).toBe(1);
    expect(calls.disconnected).toEqual([]);
    expect(conn.connected).toBe(true);
  });
});
