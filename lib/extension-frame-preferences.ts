/**
 * Whether this browser shows an extension's custom header and footer in the
 * chat. Kept per browser, like the notification switches: the extension keeps
 * rendering both, this browser only hides their display. Both are on until
 * turned off, so current behavior is unchanged.
 */

export interface ExtensionFramePreferences {
  header: boolean;
  footer: boolean;
}

export const EXTENSION_FRAME_PREFERENCE_KEYS = {
  header: "pi-web:show-extension-header",
  footer: "pi-web:show-extension-footer",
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
