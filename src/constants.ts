export const POST_SYNC_SETTLE_MS = 1000;
export const SENSITIVITY_DEBOUNCE_MS = 500;
export const POLL_INTERVAL_MS = 1000;
export const THUMB_RADIUS_PX = 8;
// Low power timeout slider stops, in seconds (firmware accepts 5–3600)
export const LOW_POWER_TIMEOUT_STOPS_S = [
  5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1800, 3600,
] as const;

// Firmware and bootloader both enumerate with this USB vendor ID
export const DEVICE_PORT_FILTER: SerialPortRequestOptions = {
  filters: [{ usbVendorId: 0xfeed }],
};

export const APP_USB_PRODUCT_ID = 0xbeef;
