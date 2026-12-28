import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  createDisabledExtensionsOverride,
  disabledExtensionEntries,
  filterDisabledExtensions,
  loadDisabledExtensions,
  parseDisabledExtensions,
} = await jiti.import("./disabled-extensions.ts");

function silenceWarnings(t, collected = []) {
  const previous = console.warn;
  console.warn = (message) => collected.push(String(message));
  t.after(() => {
    console.warn = previous;
  });
  return collected;
}

function settingsFile(t, content) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-disabled-extensions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settingsPath = join(dir, "settings.json");
  if (content !== undefined) writeFileSync(settingsPath, content);
  return settingsPath;
}

function extension(path, sourceInfo) {
  return {
    path,
    resolvedPath: path,
    ...(sourceInfo ? { sourceInfo } : {}),
    tools: new Map(),
    commands: new Map(),
    handlers: new Map(),
  };
}

function mcpRegistry(servers) {
  const calls = [];
  return {
    calls,
    list: () => servers.map((server) => ({ ...server })),
    unregister(name, extensionPath) {
      calls.push([name, extensionPath]);
      const index = servers.findIndex((server) => server.name === name && server.extensionPath === extensionPath);
      if (index >= 0) servers.splice(index, 1);
    },
    get names() {
      return servers.map((server) => server.name);
    },
  };
}

function loadedBase(extensions, { errors = [], providers = [], mcpServers } = {}) {
  const registry = mcpServers ?? mcpRegistry([]);
  return {
    base: {
      extensions,
      errors,
      runtime: {
        pendingProviderRegistrations: providers.map((extensionPath) => ({ name: "p", config: {}, extensionPath })),
        pendingNativeProviderRegistrations: providers.map((extensionPath) => ({ provider: {}, extensionPath })),
        pendingVirtualModelRegistrations: providers.map((extensionPath) => ({ definition: {}, extensionPath })),
        mcpServers: registry,
      },
    },
    registry,
  };
}

test("valid names pass through lowercased, trimmed and deduped", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(parseDisabledExtensions(["Fixture", " other-ext ", "fixture", "FIXTURE"]), ["fixture", "other-ext"]);
  assert.equal(warnings.length, 0);
});

test("built-in names are dropped with a has-no-effect warning", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(parseDisabledExtensions(["codemode", "builtin:mcp", "Tool-Search", "fixture"]), ["fixture"]);
  assert.equal(warnings.length, 3);
  for (const name of ["codemode", "mcp", "tool-search"]) {
    assert.ok(warnings.some((warning) => warning.includes(name) && warning.includes("has no effect")), name);
  }
});

test("pi-web inline host names are dropped with a has-no-effect warning", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(
    parseDisabledExtensions(["pi-web-kanban", "kanban", "pi-web-subagents", "<inline:pi-web-mcp-host>", "fixture"]),
    ["fixture"],
  );
  assert.equal(warnings.length, 4);
  assert.ok(warnings.every((warning) => warning.includes("has no effect")), warnings.join(" | "));
});

test("non-string and empty entries are skipped with a warning", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(parseDisabledExtensions([42, null, "", "  ", "real-ext"]), ["real-ext"]);
  assert.equal(warnings.length, 4);
});

test("disabledExtensionEntries returns the raw entries only when the shape is right", () => {
  assert.deepEqual(disabledExtensionEntries({}), []);
  assert.deepEqual(disabledExtensionEntries({ piWeb: [] }), []);
  assert.deepEqual(disabledExtensionEntries({ piWeb: { disabledExtensions: "x" } }), []);
  assert.deepEqual(disabledExtensionEntries({ piWeb: { disabledExtensions: ["a", 1] } }), ["a", 1]);
});

test("loadDisabledExtensions reads the list, leaves the file untouched, and warns once on bad JSON", async (t) => {
  silenceWarnings(t);
  const before = JSON.stringify({ piWeb: { disabledExtensions: ["Fixture"] } }, null, 2);
  const settingsPath = settingsFile(t, before);
  assert.deepEqual(await loadDisabledExtensions(settingsPath), ["fixture"]);
  assert.equal(readFileSync(settingsPath, "utf8"), before);

  const warnings = [];
  const previous = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    assert.deepEqual(await loadDisabledExtensions(settingsFile(t, "{ not json")), []);
  } finally {
    console.warn = previous;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /disabledExtensions/);
});

test("an empty deny list returns the base unchanged", () => {
  const { base } = loadedBase([extension("/agent/extensions/fixture/index.ts")]);
  assert.equal(filterDisabledExtensions(base, []), base);
  assert.equal(createDisabledExtensionsOverride([])(base), base);
});

test("the filter drops matches by directory, file and case, and keeps the rest", (t) => {
  silenceWarnings(t);
  const byDir = extension("/agent/extensions/alpha-ext/index.ts");
  const byFile = extension("/agent/extensions/beta.ts");
  const kept = extension("/agent/extensions/gamma/index.ts");
  const { base } = loadedBase([byDir, byFile, kept]);
  const result = filterDisabledExtensions(base, ["ALPHA-EXT", "beta"]);
  assert.deepEqual(result.extensions, [kept]);
});

test("the filter always keeps inline and builtin extensions", (t) => {
  silenceWarnings(t);
  const inline = extension("<inline:pi-web-kanban>");
  const builtin = extension("builtin:mcp");
  const dropped = extension("/agent/extensions/fixture/index.ts");
  const { base } = loadedBase([inline, builtin, dropped]);
  const result = filterDisabledExtensions(base, ["pi-web-kanban", "mcp", "fixture"]);
  assert.deepEqual(result.extensions, [inline, builtin]);
});

test("an ambiguous name drops every match and warns once across reloads", (t) => {
  const warnings = silenceWarnings(t);
  const first = extension("/a/extensions/sharedamb/index.ts");
  const second = extension("/b/extensions/sharedamb/index.ts");
  const kept = extension("/a/extensions/other/index.ts");
  const { base } = loadedBase([first, second, kept]);
  const override = createDisabledExtensionsOverride(["sharedamb"]);
  assert.deepEqual(override(base).extensions, [kept]);
  assert.deepEqual(override(base).extensions, [kept]);
  const ambiguous = warnings.filter((warning) => warning.includes("multiple sources"));
  assert.equal(ambiguous.length, 1, warnings.join(" | "));
  assert.ok(ambiguous[0].includes("sharedamb"), ambiguous[0]);
});

test("an unmatched entry warns once across reloads", (t) => {
  const warnings = silenceWarnings(t);
  const { base } = loadedBase([extension("/agent/extensions/present/index.ts")]);
  const override = createDisabledExtensionsOverride(["no-such-ext-xyz"]);
  override(base);
  override(base);
  const unmatched = warnings.filter((warning) => warning.includes("matched no loaded extension"));
  assert.equal(unmatched.length, 1, warnings.join(" | "));
  assert.ok(unmatched[0].includes("no-such-ext-xyz"), unmatched[0]);
});

test("dropping purges provider queues, filters errors and unregisters MCP servers", (t) => {
  silenceWarnings(t);
  const droppedPath = "/agent/extensions/doomed/index.ts";
  const keptPath = "/agent/extensions/safe/index.ts";
  const registry = mcpRegistry([
    { name: "doomed-server", config: {}, extensionPath: droppedPath },
    { name: "safe-server", config: {}, extensionPath: keptPath },
  ]);
  const { base } = loadedBase([extension(droppedPath), extension(keptPath)], {
    errors: [
      { path: droppedPath, error: "boom" },
      { path: keptPath, error: "kept error" },
      { path: "/agent/extensions/other/index.ts", error: `Tool x conflicts with ${droppedPath}` },
    ],
    providers: [droppedPath, keptPath],
    mcpServers: registry,
  });
  const result = filterDisabledExtensions(base, ["doomed"]);
  assert.deepEqual(result.extensions.map((item) => item.path), [keptPath]);
  assert.deepEqual(result.errors, [{ path: keptPath, error: "kept error" }]);
  assert.deepEqual(result.runtime.pendingProviderRegistrations.map((item) => item.extensionPath), [keptPath]);
  assert.deepEqual(result.runtime.pendingNativeProviderRegistrations.map((item) => item.extensionPath), [keptPath]);
  assert.deepEqual(result.runtime.pendingVirtualModelRegistrations.map((item) => item.extensionPath), [keptPath]);
  assert.deepEqual(registry.calls, [["doomed-server", droppedPath]]);
  assert.deepEqual(registry.names, ["safe-server"]);
});

test("a package name reconstructed from configured roots matches", (t) => {
  silenceWarnings(t);
  const packaged = extension("/pkgs/@team/adapter/extensions/main.ts");
  const { base } = loadedBase([packaged]);
  const roots = () => [{ source: "npm:@team/adapter@1.2.3", root: "/pkgs/@team/adapter" }];
  assert.deepEqual(filterDisabledExtensions(base, ["@team/adapter"], roots).extensions, []);
  assert.deepEqual(filterDisabledExtensions(base, ["adapter"], roots).extensions, []);
});
