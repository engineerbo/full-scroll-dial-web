// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  GROUP,
  CONFIG_CMD,
  TLV_TYPE,
  RESPONSE_STATUS,
} from '../../protocol/command';
import {
  lowPowerHtml,
  bindLowPowerField,
  formatDuration,
  nearestStopIndex,
} from '../config/fields/low-power';
import { LOW_POWER_TIMEOUT_STOPS_S } from '../constants';
import type { FieldContext } from '../config/field-utils';
import type { ConnectionManager } from '../connection';
import type { Poller } from '../poller';

const ENABLED_KEY = `${GROUP.CONFIG}-${CONFIG_CMD.GET_LOW_POWER_ENABLED}`;
const TIMEOUT_KEY = `${GROUP.CONFIG}-${CONFIG_CMD.GET_LOW_POWER_TIMEOUT}`;

type ResponseHandler = (g: number, c: number, s: number, d: Uint8Array) => void;

function makeMockProtocol() {
  const handlers: ResponseHandler[] = [];
  const send = vi.fn();
  const on = vi
    .fn()
    .mockImplementation((_e: string, h: ResponseHandler) => handlers.push(h));
  const off = vi.fn().mockImplementation((_e: string, h: ResponseHandler) => {
    const idx = handlers.indexOf(h);
    if (idx !== -1) handlers.splice(idx, 1);
  });
  function simulateResponse(g: number, c: number, s: number) {
    for (const h of [...handlers]) h(g, c, s, new Uint8Array());
  }
  return { send, on, off, simulateResponse };
}

function makeSetup() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  container.innerHTML = lowPowerHtml;

  const protocol = makeMockProtocol();
  const conn = { protocol } as unknown as ConnectionManager;
  const poller = {
    beginCommand: vi.fn(),
    endCommand: vi.fn(),
  } as unknown as Poller;
  const pollLastSeen = new Map<string, number>();

  const ctx: FieldContext = {
    container,
    conn,
    getPoller: () => poller,
    pollLastSeen,
  };

  const binding = bindLowPowerField(ctx);

  function q<T extends Element>(id: string): T {
    return container.querySelector(`#${id}`) as T;
  }

  return { binding, protocol, pollLastSeen, q };
}

function entries(enabled?: number, timeout?: number) {
  const map = new Map<string, Uint8Array>();
  if (enabled !== undefined) map.set(ENABLED_KEY, new Uint8Array([enabled]));
  if (timeout !== undefined) {
    map.set(TIMEOUT_KEY, new Uint8Array([timeout & 0xff, timeout >> 8]));
  }
  return map;
}

const stopIndex = (seconds: number) =>
  LOW_POWER_TIMEOUT_STOPS_S.indexOf(
    seconds as (typeof LOW_POWER_TIMEOUT_STOPS_S)[number]
  ).toString();

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(5)).toBe('5 s');
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(60)).toBe('1 min');
    expect(formatDuration(90)).toBe('1 min 30 s');
    expect(formatDuration(1800)).toBe('30 min');
    expect(formatDuration(3600)).toBe('1 h');
  });
});

describe('nearestStopIndex', () => {
  it('returns the exact stop when the value is one', () => {
    for (const [i, stop] of LOW_POWER_TIMEOUT_STOPS_S.entries()) {
      expect(nearestStopIndex(stop)).toBe(i);
    }
  });

  it('snaps other values to the closest stop', () => {
    expect(nearestStopIndex(1)).toBe(0);
    expect(nearestStopIndex(100)).toBe(stopIndexNum(90));
    expect(nearestStopIndex(5000)).toBe(LOW_POWER_TIMEOUT_STOPS_S.length - 1);
  });
});

function stopIndexNum(seconds: number): number {
  return parseInt(stopIndex(seconds), 10);
}

describe('low power field', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('stays hidden until both values have been polled', () => {
    const { binding, q } = makeSetup();
    const poll = binding.activate();
    const section = q('lowPowerSection');
    expect(section.classList.contains('hidden')).toBe(true);

    poll(entries(1));
    expect(section.classList.contains('hidden')).toBe(true);

    poll(entries(1, 60));
    expect(section.classList.contains('hidden')).toBe(false);
    expect(q('lowPowerStatusText').textContent).toBe('');
  });

  it('stays hidden when only the timeout is reported', () => {
    const { binding, q } = makeSetup();
    binding.activate()(entries(undefined, 60));
    expect(q('lowPowerSection').classList.contains('hidden')).toBe(true);
  });

  it('stays hidden on firmware that reports neither', () => {
    const { binding, q } = makeSetup();
    binding.activate()(new Map([['1-14', new Uint8Array([0])]]));
    expect(q('lowPowerSection').classList.contains('hidden')).toBe(true);
  });

  it('shows the polled u16 timeout on the nearest stop', () => {
    const { binding, q } = makeSetup();
    const poll = binding.activate();
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    poll(entries(1, 300));
    expect(q('lowPowerTimeoutValue').textContent).toBe('5 min');
    expect(slider.value).toBe(stopIndex(300));

    // Not a stop: the label keeps the exact value
    poll(entries(1, 75));
    expect(q('lowPowerTimeoutValue').textContent).toBe('1 min 15 s');
    expect(slider.value).toBe(stopIndex(60));
  });

  it('disables the timeout while low power is off', () => {
    const { binding, q } = makeSetup();
    const poll = binding.activate();
    const toggle = q<HTMLInputElement>('lowPowerToggle');
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    poll(entries(0, 60));
    expect(toggle.checked).toBe(false);
    expect(slider.disabled).toBe(true);
    expect(q('lowPowerTimeoutRow').classList.contains('opacity-50')).toBe(true);

    poll(entries(1, 60));
    expect(toggle.checked).toBe(true);
    expect(slider.disabled).toBe(false);
    expect(q('lowPowerTimeoutRow').classList.contains('opacity-50')).toBe(
      false
    );
  });

  it('shows Updated when a later poll differs', () => {
    const { binding, q } = makeSetup();
    const poll = binding.activate();
    poll(entries(1, 60));
    poll(entries(0, 60));
    expect(q('lowPowerStatusText').textContent).toBe('Updated');
  });

  it('saves the switch immediately and blocks it until answered', () => {
    const { binding, protocol, pollLastSeen, q } = makeSetup();
    binding.activate()(entries(1, 60));
    const toggle = q<HTMLInputElement>('lowPowerToggle');
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));

    expect(protocol.send).toHaveBeenCalledWith(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_ENABLED,
      new Uint8Array([TLV_TYPE.LOW_POWER_ENABLED, 1, 0])
    );
    expect(slider.disabled).toBe(true);
    expect(toggle.disabled).toBe(true);

    protocol.simulateResponse(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_ENABLED,
      RESPONSE_STATUS.SUCCESS
    );
    expect(toggle.disabled).toBe(false);
    expect(q('lowPowerStatusText').textContent).toBe('Saved');
    expect(pollLastSeen.get(ENABLED_KEY)).toBe(0);
  });

  it('saves 1 and re-enables the timeout when switched back on', () => {
    const { binding, protocol, q } = makeSetup();
    binding.activate()(entries(0, 60));
    const toggle = q<HTMLInputElement>('lowPowerToggle');

    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));

    expect(protocol.send).toHaveBeenCalledWith(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_ENABLED,
      new Uint8Array([TLV_TYPE.LOW_POWER_ENABLED, 1, 1])
    );
    expect(q<HTMLInputElement>('lowPowerTimeoutSlider').disabled).toBe(false);
  });

  it('reverts the switch when the device rejects it', () => {
    const { binding, protocol, q } = makeSetup();
    binding.activate()(entries(1, 60));
    const toggle = q<HTMLInputElement>('lowPowerToggle');

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    protocol.simulateResponse(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_ENABLED,
      RESPONSE_STATUS.ERROR
    );

    expect(q('lowPowerStatusText').textContent).toBe('Save failed');
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(q<HTMLInputElement>('lowPowerTimeoutSlider').disabled).toBe(false);
  });

  it('reverts the switch when the device never answers', () => {
    const { binding, q } = makeSetup();
    binding.activate()(entries(1, 60));
    const toggle = q<HTMLInputElement>('lowPowerToggle');

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    vi.advanceTimersByTime(1000);

    expect(q('lowPowerStatusText').textContent).toBe('Save failed');
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
  });

  it('saves the timeout as u16 little-endian after the debounce', () => {
    const { binding, protocol, pollLastSeen, q } = makeSetup();
    binding.activate()(entries(1, 60));
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    slider.value = stopIndex(300);
    slider.dispatchEvent(new Event('input'));
    expect(q('lowPowerTimeoutValue').textContent).toBe('5 min');
    expect(protocol.send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(protocol.send).toHaveBeenCalledTimes(1);
    expect(protocol.send).toHaveBeenCalledWith(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_TIMEOUT,
      new Uint8Array([TLV_TYPE.LOW_POWER_TIMEOUT, 2, 0x2c, 0x01])
    );

    protocol.simulateResponse(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_TIMEOUT,
      RESPONSE_STATUS.SUCCESS
    );
    expect(q('lowPowerStatusText').textContent).toBe('Saved');
    expect(pollLastSeen.get(TIMEOUT_KEY)).toBe(300);
  });

  it('rolls the timeout back when the device rejects it', () => {
    const { binding, protocol, q } = makeSetup();
    binding.activate()(entries(1, 75));
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    slider.value = stopIndex(3600);
    slider.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(500);
    protocol.simulateResponse(
      GROUP.CONFIG,
      CONFIG_CMD.SET_LOW_POWER_TIMEOUT,
      RESPONSE_STATUS.ERROR
    );

    expect(q('lowPowerStatusText').textContent).toBe('Save failed');
    expect(slider.value).toBe(stopIndex(60));
    expect(q('lowPowerTimeoutValue').textContent).toBe('1 min 15 s');
  });

  it('ignores a timeout poll while an edit is still pending', () => {
    const { binding, q } = makeSetup();
    const poll = binding.activate();
    poll(entries(1, 60));
    const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');

    slider.value = stopIndex(600);
    slider.dispatchEvent(new Event('input'));
    poll(entries(1, 30));

    expect(slider.value).toBe(stopIndex(600));
    expect(q('lowPowerTimeoutValue').textContent).toBe('10 min');
  });

  it('hides the card and unblocks the switch on cleanup', () => {
    const { binding, q } = makeSetup();
    binding.activate()(entries(1, 60));
    const toggle = q<HTMLInputElement>('lowPowerToggle');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));

    binding.cleanup();

    expect(q('lowPowerSection').classList.contains('hidden')).toBe(true);
    expect(toggle.disabled).toBe(false);
  });

  it('reveals again after a reconnect', () => {
    const { binding, pollLastSeen, q } = makeSetup();
    binding.activate()(entries(1, 60));
    binding.cleanup();
    // The panel clears this on every sync
    pollLastSeen.clear();

    const poll = binding.activate();
    poll(entries(1));
    expect(q('lowPowerSection').classList.contains('hidden')).toBe(true);
    poll(entries(1, 60));
    expect(q('lowPowerSection').classList.contains('hidden')).toBe(false);
  });
});
