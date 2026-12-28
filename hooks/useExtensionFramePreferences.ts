import { useMemo } from "react";
import {
  EXTENSION_FRAME_PREFERENCE_KEYS,
  type ExtensionFramePreferences,
} from "@/lib/extension-frame-preferences";
import { parseStoredSwitch } from "@/lib/notification-preferences";
import { createStoredChoice } from "./useStoredChoice";

const switches = {
  header: createStoredChoice(EXTENSION_FRAME_PREFERENCE_KEYS.header, parseStoredSwitch, "true"),
  footer: createStoredChoice(EXTENSION_FRAME_PREFERENCE_KEYS.footer, parseStoredSwitch, "true"),
  statuses: createStoredChoice(EXTENSION_FRAME_PREFERENCE_KEYS.statuses, parseStoredSwitch, "true"),
};

export function setExtensionFramePreference(key: keyof ExtensionFramePreferences, on: boolean): void {
  switches[key].set(on ? "true" : "false");
}

/**
 * The stored switches for code outside a render. The first render after server
 * rendering still sees the server all-on snapshot. This function reads browser
 * storage instead.
 */
export function getExtensionFramePreferences(): ExtensionFramePreferences {
  return {
    header: switches.header.get() === "true",
    footer: switches.footer.get() === "true",
    statuses: switches.statuses.get() === "true",
  };
}

/** These switches belong to this browser. Every component and tab shares them. */
export function useExtensionFramePreferences(): ExtensionFramePreferences {
  const header = switches.header.use() === "true";
  const footer = switches.footer.use() === "true";
  const statuses = switches.statuses.use() === "true";
  return useMemo(() => ({ header, footer, statuses }), [header, footer, statuses]);
}
