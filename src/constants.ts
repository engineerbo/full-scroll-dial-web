export const POST_SYNC_SETTLE_MS = 1000;
export const SENSITIVITY_DEBOUNCE_MS = 500;
export const POLL_INTERVAL_MS = 1000;
export const THUMB_RADIUS_PX = 8;

// Firmware and bootloader both enumerate with this USB vendor ID
export const DEVICE_PORT_FILTER: SerialPortRequestOptions = {
  filters: [{ usbVendorId: 0xfeed }],
};
