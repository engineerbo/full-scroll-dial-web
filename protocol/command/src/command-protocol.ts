import {
  MAX_PAYLOAD_SIZE,
  ProtocolEngine,
  type ProtocolEngineEvents,
} from '../../reliable-serial/src/protocol-engine';
import { TypedEmitter } from '../../shared/src/typed-emitter';

export type CommandProtocolEvents = {
  data: [data: Uint8Array];
  error: [error: Error];
  stateChange: [state: 'connected' | 'disconnected'];
  synced: [];
  frameToSend: [frame: Uint8Array];
  response: [group: number, cmd: number, status: number, data: Uint8Array];
};

/** Commands waiting for the engine's single in-flight slot. */
export const MAX_QUEUED_COMMANDS = 8;

export class CommandProtocol
  extends TypedEmitter<CommandProtocolEvents>
  implements ProtocolEngineEvents
{
  private engine: ProtocolEngine;
  private queue: Uint8Array[] = [];

  constructor() {
    super();
    this.engine = new ProtocolEngine(this);
    this.engine.setOnFrameToSend((frame) => this.emit('frameToSend', frame));
  }

  /**
   * Sends now if the engine is free, otherwise queues behind the frame in flight.
   * Throws if disconnected, the payload is too large or the queue is full.
   */
  public send(group: number, cmd: number, payload?: Uint8Array): void {
    const frame = new Uint8Array([group, cmd, ...(payload ?? [])]);
    if (!this.engine.busy && this.queue.length === 0) {
      this.engine.send(frame);
      return;
    }
    // Validate now, since a queued frame is sent from an engine callback
    if (frame.length > MAX_PAYLOAD_SIZE) {
      throw new Error(
        `Payload size ${frame.length} exceeds maximum ${MAX_PAYLOAD_SIZE}`
      );
    }
    if (this.queue.length >= MAX_QUEUED_COMMANDS) {
      throw new Error('Send queue full');
    }
    this.queue.push(frame);
  }

  public receiveByte(byte: number): void {
    this.engine.receiveByte(byte);
  }

  public start(): void {
    this.engine.start();
  }

  public stop(): void {
    this.queue = [];
    this.engine.stop();
  }

  // ProtocolEngineEvents implementation

  onData(data: Uint8Array): void {
    this.emit('data', data);
    // Response format: [status: u8][group: u8][cmd: u8][data: 0-N bytes]
    if (data.length < 3) return;
    this.emit('response', data[1]!, data[2]!, data[0]!, data.subarray(3));
  }

  onError(error: Error): void {
    this.emit('error', error);
  }

  onStateChange(state: 'connected' | 'disconnected'): void {
    this.emit('stateChange', state);
  }

  onSynced(): void {
    this.emit('synced');
  }

  onIdle(): void {
    if (this.engine.busy) return;
    const next = this.queue.shift();
    if (next) this.engine.send(next);
  }
}
