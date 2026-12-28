/**
 * Whether this browser shows an extension's custom header, custom footer,
 * and status line in the chat. Kept per browser, like the notification
 * switches: the extension keeps rendering all three, this browser only hides
 * their display. All are on until turned off, so current behavior is unchanged.
 */

export interface ExtensionFramePreferences {
  header: boolean;
  footer: boolean;
  statuses: boolean;
}

export const EXTENSION_FRAME_PREFERENCE_KEYS = {
  header: "pi-web:show-extension-header",
  footer: "pi-web:show-extension-footer",
  statuses: "pi-web:show-extension-statuses",
} as const satisfies Record<keyof ExtensionFramePreferences, string>;

/**
 * Display-only gate for the header: off, the transcript renders no header
 * while the lines keep arriving, so turning it back on shows the current
 * frame at once.
 */
export function visibleExtensionHeader(showHeader: boolean, header: string[] | null): string[] | null {
  return showHeader ? header : null;
}

/**
 * Display-only gate for the footer: off, the status bar gets `null` instead
 * of the footer's lines, so extension status cells from `setStatus` show
 * again instead of staying suppressed under a hidden footer.
 */
export function visibleExtensionFooter(showFooter: boolean, footer: string[] | null): string[] | null {
  return showFooter ? footer : null;
}

/**
 * Display-only gate for the status line: off, the bar gets no statuses, so
 * neither text cells nor command buttons show. A custom footer is untouched:
 * it is the bar's last row, not the status line.
 */
export function visibleExtensionStatuses<Status>(showStatuses: boolean, statuses: Status[]): Status[] {
  return showStatuses ? statuses : [];
}

/**
 * Display-only gate for the widget triggers: they share the status line's
 * row, so they follow the status switch. Off with the footer off, the bar
 * has nothing left to draw and renders nothing at all.
 */
export function visibleExtensionWidgets<Widget>(showStatuses: boolean, widgets: Widget[]): Widget[] {
  return showStatuses ? widgets : [];
}
