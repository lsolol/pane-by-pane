/**
 * The board occupies a touch-only viewport, but its overlay controls are real
 * buttons. Cancelling touchstart/touchend on a button suppresses the browser's
 * synthetic click on Android WebView and mobile Chrome.
 *
 * Keep touch cancellation for drawing/pinching and empty viewport space, but
 * never cancel touches that start on an interactive viewport control.
 */
export function isBoardViewportControl(target: EventTarget | null): boolean {
  // On iOS an invisible <input type=checkbox switch id="haptic"> covers the
  // whole board (see haptics.ts), so it is the target of every board touch.
  // It is part of the board, not a control.
  if ((target as Element | null)?.id === 'haptic') return false;
  return Boolean((target as Element | null)?.closest?.(
    'button, a, input, select, textarea, [role="button"]',
  ));
}

/**
 * Overlays inside the viewport (the pause screen, the generation banner) sit
 * on top of the board. A tap on them must not reach the hidden cells below.
 */
export function isBoardOverlay(target: EventTarget | null): boolean {
  return Boolean((target as Element | null)?.closest?.('.pause-overlay, .gen-banner'));
}

export function preventBoardTouchDefault(event: Pick<TouchEvent, 'target' | 'preventDefault'>): void {
  if (!isBoardViewportControl(event.target)) event.preventDefault();
}
