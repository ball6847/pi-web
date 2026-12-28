import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook, the store it is built on and the switches' keys, compiled to run
// in a sandbox whose only other import is React.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const script = compile("./useExtensionFramePreferences.ts");
const storeScript = compile("./useStoredChoice.ts");
const preferencesScript = compile("../lib/extension-frame-preferences.ts");
const notificationPreferencesScript = compile("../lib/notification-preferences.ts");
const KEYS = {
  header: "pi-web:show-extension-header",
  footer: "pi-web:show-extension-footer",
  statuses: "pi-web:show-extension-statuses",
};

// A fresh module per fixture: each store caches its switch at module level.
// The stand-in useSyncExternalStore subscribes each store once, as a mounted
// component does, and renders the server snapshot where there is no window.
function fixture({ initial = {}, server = false } = {}) {
  const stored = new Map(Object.entries(initial));
  const subscriptions = new Map();
  const listeners = new Set();
  const react = {
    useMemo: (factory) => factory(),
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      if (!subscriptions.has(subscribe)) subscriptions.set(subscribe, subscribe(() => {}));
      return getSnapshot();
    },
  };
  const context = createContext({
    ...(!server && {
      window: {
        localStorage: {
          getItem: (key) => stored.get(key) ?? null,
          setItem: (key, value) => stored.set(key, value),
        },
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
      },
    }),
  });
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    if (id === "@/lib/extension-frame-preferences") return run(preferencesScript);
    if (id === "@/lib/notification-preferences") return run(notificationPreferencesScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  return { ...run(script), stored, listeners };
}

const plain = (value) => ({ ...value });

test("all three show for a browser that never chose", () => {
  const store = fixture();
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: true, footer: true, statuses: true });
  assert.deepEqual(plain(fixture({ server: true, initial: { [KEYS.header]: "false" } }).useExtensionFramePreferences()), {
    header: true, footer: true, statuses: true,
  });
});

test("each switch hides only its own frame and restores independently", () => {
  const store = fixture();
  store.setExtensionFramePreference("header", false);
  assert.equal(store.stored.get(KEYS.header), "false");
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: false, footer: true, statuses: true });

  store.setExtensionFramePreference("footer", false);
  assert.equal(store.stored.get(KEYS.footer), "false");
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: false, footer: false, statuses: true });

  store.setExtensionFramePreference("statuses", false);
  assert.equal(store.stored.get(KEYS.statuses), "false");
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: false, footer: false, statuses: false });

  store.setExtensionFramePreference("header", true);
  assert.equal(store.stored.get(KEYS.header), "true");
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: true, footer: false, statuses: false });

  store.setExtensionFramePreference("footer", true);
  store.setExtensionFramePreference("statuses", true);
  assert.deepEqual(plain(store.useExtensionFramePreferences()), { header: true, footer: true, statuses: true });
});

test("another tab's switch is followed", () => {
  const store = fixture();
  assert.equal(store.useExtensionFramePreferences().footer, true);
  store.stored.set(KEYS.footer, "false");
  for (const listener of store.listeners) listener({ key: KEYS.footer });
  assert.equal(store.useExtensionFramePreferences().footer, false);
  assert.equal(store.useExtensionFramePreferences().header, true);
  assert.equal(store.useExtensionFramePreferences().statuses, true);
});

test("outside a render the stored switches are read, not the server's all-on snapshot", () => {
  const store = fixture({ initial: { [KEYS.header]: "false", [KEYS.statuses]: "false" } });
  assert.deepEqual(plain(store.getExtensionFramePreferences()), { header: false, footer: true, statuses: false });
});
