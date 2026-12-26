import {
  CONFIG_CMD,
  TLV_TYPE,
  GROUP,
  encodeTlv,
} from '../../../protocol/command';
import { CARD, checkPoll, readU16LE } from '../field-utils';
import type { FieldBinding, FieldContext } from '../field-utils';
import { bindDebouncedSlider } from '../../debounced-slider';
import { setFieldStatus } from '../../field-status';
import { makeSaver } from '../../save-command';
import {
  LOW_POWER_TIMEOUT_STOPS_S,
  SENSITIVITY_DEBOUNCE_MS,
} from '../../constants';
import type { BoundSlider } from '../../debounced-slider';
import { infoTip } from '../../info-tip';

const DEFAULT_TIMEOUT_S = 60;

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

export function nearestStopIndex(seconds: number): number {
  let best = 0;
  LOW_POWER_TIMEOUT_STOPS_S.forEach((stop, i) => {
    if (
      Math.abs(stop - seconds) <
      Math.abs(LOW_POWER_TIMEOUT_STOPS_S[best]! - seconds)
    ) {
      best = i;
    }
  });
  return best;
}

const SWITCH =
  "relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-neutral-300 transition-colors checked:bg-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-wait disabled:opacity-60 dark:bg-neutral-700 dark:checked:bg-blue-600 before:absolute before:left-0.5 before:top-0.5 before:h-4 before:w-4 before:rounded-full before:bg-white before:shadow before:transition-transform before:content-[''] checked:before:translate-x-4";

export const lowPowerHtml = `
<div id="lowPowerSection" class="${CARD}">
  <div class="flex items-center justify-between">
    <div class="flex items-center gap-1.5">
      <span class="text-sm font-medium text-neutral-700 dark:text-neutral-300">Low power</span>
      ${infoTip(
        'lowPowerInfo',
        'Saves battery by checking the dial less often once it has been left alone, so the first turn after a pause can be slightly delayed. Turn it off to keep the dial instantly responsive, at the cost of battery life. Low power is never used while USB is connected.'
      )}
    </div>
    <div class="flex items-center gap-1.5">
      <span id="lowPowerStatus" class="status-indicator status-idle" aria-label="Low power status"></span>
      <span id="lowPowerStatusText" class="text-xs text-neutral-400 dark:text-neutral-500"></span>
    </div>
  </div>
  <label class="flex items-center justify-between gap-3" for="lowPowerToggle">
    <span class="text-xs text-neutral-500 dark:text-neutral-400">Enter low power when the dial is left alone.</span>
    <input type="checkbox" role="switch" id="lowPowerToggle" class="${SWITCH}" checked />
  </label>
  <div id="lowPowerTimeoutRow" class="flex items-center gap-3">
    <label class="shrink-0 text-xs text-neutral-500 dark:text-neutral-400" for="lowPowerTimeoutSlider">After</label>
    <input type="range" id="lowPowerTimeoutSlider" min="0" max="${LOW_POWER_TIMEOUT_STOPS_S.length - 1}" step="1" value="${nearestStopIndex(DEFAULT_TIMEOUT_S)}" class="flex-1 accent-blue-600" />
    <span id="lowPowerTimeoutValue" class="w-20 text-right text-sm tabular-nums text-neutral-600 dark:text-neutral-400">${formatDuration(DEFAULT_TIMEOUT_S)}</span>
  </div>
</div>`;

export function bindLowPowerField(ctx: FieldContext): FieldBinding {
  const { container, conn, getPoller, pollLastSeen } = ctx;
  const q = <T extends Element>(id: string): T =>
    container.querySelector(`#${id}`) as T;

  const section = q<HTMLDivElement>('lowPowerSection');
  const toggle = q<HTMLInputElement>('lowPowerToggle');
  const timeoutRow = q<HTMLDivElement>('lowPowerTimeoutRow');
  const slider = q<HTMLInputElement>('lowPowerTimeoutSlider');
  const valueLabel = q<HTMLSpanElement>('lowPowerTimeoutValue');
  const dot = q<HTMLSpanElement>('lowPowerStatus');
  const statusText = q<HTMLSpanElement>('lowPowerStatusText');

  const enabledKey = `${GROUP.CONFIG}-${CONFIG_CMD.GET_LOW_POWER_ENABLED}`;
  const timeoutKey = `${GROUP.CONFIG}-${CONFIG_CMD.GET_LOW_POWER_TIMEOUT}`;

  let lastGoodEnabled: boolean | null = null;
  let lastGoodTimeout: number | null = null;
  let isSavingEnabled = false;
  let bound: BoundSlider | null = null;

  const enabledSaver = makeSaver(
    getPoller,
    () => conn.protocol,
    GROUP.CONFIG,
    CONFIG_CMD.SET_LOW_POWER_ENABLED,
    dot,
    statusText,
    'low power enabled'
  );
  const timeoutSaver = makeSaver(
    getPoller,
    () => conn.protocol,
    GROUP.CONFIG,
    CONFIG_CMD.SET_LOW_POWER_TIMEOUT,
    dot,
    statusText,
    'low power timeout'
  );

  function showEnabled(enabled: boolean): void {
    toggle.checked = enabled;
    slider.disabled = !enabled;
    timeoutRow.classList.toggle('opacity-50', !enabled);
  }

  function showTimeout(seconds: number): void {
    slider.value = nearestStopIndex(seconds).toString();
    valueLabel.textContent = formatDuration(seconds);
  }

  function endEnabledSave(): void {
    isSavingEnabled = false;
    toggle.disabled = false;
  }

  // Blocked while saving: a second change would be dropped by the saver
  toggle.addEventListener('change', () => {
    const enabled = toggle.checked;
    showEnabled(enabled);
    isSavingEnabled = true;
    toggle.disabled = true;
    enabledSaver.save(
      encodeTlv(TLV_TYPE.LOW_POWER_ENABLED, new Uint8Array([enabled ? 1 : 0])),
      () => {
        endEnabledSave();
        lastGoodEnabled = enabled;
        pollLastSeen.set(enabledKey, enabled ? 1 : 0);
      },
      () => {
        endEnabledSave();
        if (lastGoodEnabled !== null) showEnabled(lastGoodEnabled);
      }
    );
  });

  function saveTimeout(index: number): void {
    const seconds = LOW_POWER_TIMEOUT_STOPS_S[index];
    if (seconds === undefined) return;
    timeoutSaver.save(
      encodeTlv(
        TLV_TYPE.LOW_POWER_TIMEOUT,
        new Uint8Array([seconds & 0xff, seconds >> 8])
      ),
      () => {
        lastGoodTimeout = seconds;
        pollLastSeen.set(timeoutKey, seconds);
      },
      () => {
        if (lastGoodTimeout !== null) showTimeout(lastGoodTimeout);
      }
    );
  }

  return {
    activate() {
      bound?.cleanup();
      bound = bindDebouncedSlider(slider, {
        onInput: (s) => {
          const seconds = LOW_POWER_TIMEOUT_STOPS_S[parseInt(s.value, 10)];
          if (seconds !== undefined) {
            valueLabel.textContent = formatDuration(seconds);
          }
        },
        onSave: (index) => saveTimeout(index),
        delayMs: SENSITIVITY_DEBOUNCE_MS,
      });

      let hasEnabled = false;
      let hasTimeout = false;
      const reveal = (): boolean => {
        const wasVisible = !section.classList.contains('hidden');
        if (hasEnabled && hasTimeout) section.classList.remove('hidden');
        return wasVisible;
      };

      const onEnabled = (v: number) => {
        if (isSavingEnabled) return;
        lastGoodEnabled = v !== 0;
        showEnabled(lastGoodEnabled);
        const firstSeen = !hasEnabled;
        hasEnabled = true;
        if (reveal() && !firstSeen) {
          setFieldStatus(dot, statusText, 'success', 'Updated', true);
        }
      };

      const onTimeout = (v: number) => {
        // Do not fight the user while a save is still pending
        if (bound?.hasPending()) return;
        lastGoodTimeout = v;
        showTimeout(v);
        const firstSeen = !hasTimeout;
        hasTimeout = true;
        if (reveal() && !firstSeen) {
          setFieldStatus(dot, statusText, 'success', 'Updated', true);
        }
      };

      return (entries) => {
        checkPoll(entries, enabledKey, 1, pollLastSeen, onEnabled);
        checkPoll(
          entries,
          timeoutKey,
          DEFAULT_TIMEOUT_S,
          pollLastSeen,
          onTimeout,
          readU16LE
        );
      };
    },

    cleanup() {
      enabledSaver.cleanup();
      timeoutSaver.cleanup();
      bound?.cleanup();
      bound = null;
      lastGoodEnabled = null;
      lastGoodTimeout = null;
      endEnabledSave();
      section.classList.add('hidden');
    },
  };
}
