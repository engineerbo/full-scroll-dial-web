import { buildImageStateRequest, encodeLines } from '../protocol/mcumgr';
import { SERIAL_CONFIG } from '../protocol/reliable-serial';
import { CommandProtocol } from '../protocol/command';
import { APP_USB_PRODUCT_ID, DEVICE_PORT_FILTER } from './constants';

export const NO_RESPONSE_REASON =
  'No response from device — try updating its firmware';

export interface ConnectionCallbacks {
  onConnected(): void;
  onDisconnected(reason: string): void;
  onSynced(): void;
  onError(message: string): void;
  onSmpDetected(port: SerialPort): Promise<void>;
}

type ConnectedState = {
  readonly status: 'connected';
  readonly port: SerialPort;
  readonly protocol: CommandProtocol;
  readonly abort: AbortController;
  readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly disconnectListener: (event: SerialConnectionEvent) => void;
};

type State =
  | { readonly status: 'disconnected' }
  | { readonly status: 'connecting' }
  | ConnectedState
  | { readonly status: 'disconnecting' };

export class ConnectionManager {
  private state: State = { status: 'disconnected' };

  get protocol(): CommandProtocol | null {
    return this.state.status === 'connected' ? this.state.protocol : null;
  }

  get connected(): boolean {
    return this.state.status === 'connected';
  }

  get signal(): AbortSignal | null {
    return this.state.status === 'connected' ? this.state.abort.signal : null;
  }

  constructor(private readonly callbacks: ConnectionCallbacks) {}

  async connect(): Promise<void> {
    if (this.state.status !== 'disconnected') return;
    this.state = { status: 'connecting' };

    try {
      const requestedPort =
        await navigator.serial.requestPort(DEVICE_PORT_FILTER);
      await requestedPort.open({ baudRate: SERIAL_CONFIG.BAUD_RATE });

      // The app doesn't speak mcumgr, and the probe bytes would corrupt its first frame
      const probed =
        requestedPort.getInfo().usbProductId !== APP_USB_PRODUCT_ID;
      if (probed && (await this.probeSmp(requestedPort))) {
        try {
          await this.callbacks.onSmpDetected(requestedPort);
        } finally {
          this.state = { status: 'disconnected' };
        }
        return;
      }

      const abort = new AbortController();
      const protocol = new CommandProtocol();
      const writer = requestedPort.writable.getWriter();
      const reader = requestedPort.readable.getReader();

      if (probed) {
        // Terminate the probe bytes as their own frame so the device's decoder is
        // clean for the first SYNC
        await writer.write(new Uint8Array([0x00]));
      }

      // The engine reports 'connected' as soon as it starts, before the device has
      // answered, so only treat the device as connected once the handshake completes
      let isSynced = false;

      protocol.on('synced', () => {
        if (!isSynced) {
          isSynced = true;
          this.callbacks.onConnected();
        }
        this.callbacks.onSynced();
      });

      protocol.on('error', (error) => {
        // Nothing is sent before the handshake, so an error here means it failed
        if (!isSynced) {
          void this.disconnect(NO_RESPONSE_REASON);
          return;
        }
        this.callbacks.onError(`Error — ${error.message}`);
      });

      protocol.on('frameToSend', (frame) => {
        writer.write(frame).catch(() => {
          this.callbacks.onError('Send failed');
        });
      });

      const disconnectListener = (event: SerialConnectionEvent) => {
        if (event.target === requestedPort) {
          void this.disconnect('Device disconnected');
        }
      };

      this.state = {
        status: 'connected',
        port: requestedPort,
        protocol,
        abort,
        writer,
        reader,
        disconnectListener,
      };

      void this.listenForData(reader, abort.signal, protocol);
      navigator.serial.addEventListener('disconnect', disconnectListener);
      protocol.start();
    } catch (error) {
      this.state = { status: 'disconnected' };
      throw error;
    }
  }

  async disconnect(reason: string): Promise<void> {
    if (this.state.status !== 'connected') return;
    const { port, protocol, abort, reader, writer, disconnectListener } =
      this.state;
    this.state = { status: 'disconnecting' };

    navigator.serial.removeEventListener('disconnect', disconnectListener);
    protocol.stop();
    abort.abort();

    try {
      await reader.cancel();
    } catch {
      // already closed on physical disconnect
    }

    try {
      await writer.close();
    } catch {
      // already closed on physical disconnect
    }

    try {
      await port.close();
    } catch {
      // already closed on physical disconnect
    }

    this.state = { status: 'disconnected' };
    this.callbacks.onDisconnected(reason);
  }

  private async listenForData(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    signal: AbortSignal,
    protocol: CommandProtocol
  ): Promise<void> {
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          for (let i = 0; i < value.length; i++) {
            protocol.receiveByte(value[i]!);
          }
        }
      }
    } catch {
      // read() throws when port is physically removed or reader.cancel() is called
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // lock already released by cancel()
      }
      if (this.state.status === 'connected') {
        void this.disconnect('Device disconnected');
      }
    }
  }

  private async probeSmp(openPort: SerialPort): Promise<boolean> {
    const writer = openPort.writable.getWriter();
    const reader = openPort.readable.getReader();
    let detected = false;

    // Chrome only lets go of port.readable once the cancel it started has finished
    // flushing, and a later cancel() on the closed stream resolves before that. So
    // keep the timer's cancel promise and await that one during cleanup, otherwise
    // the caller's port.readable may still be this closed stream.
    let cancelled: Promise<void> | null = null;
    const cancelReader = () => (cancelled ??= reader.cancel());
    const cancelTimer = setTimeout(
      () => void cancelReader().catch(() => {}),
      1500
    );

    try {
      await writer.write(new Uint8Array([0x0d, 0x0a]));
      await writer.write(encodeLines(buildImageStateRequest(0)));

      while (true) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        if (value.includes(0x06)) {
          detected = true;
          break;
        }
      }
    } catch {
      // cancelled or port error — not SMP
    } finally {
      clearTimeout(cancelTimer);
      try {
        await cancelReader();
      } catch {
        // ignore cancel error during cleanup
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore if already released
      }
      try {
        writer.releaseLock();
      } catch {
        // ignore if already released
      }
    }
    return detected;
  }
}
