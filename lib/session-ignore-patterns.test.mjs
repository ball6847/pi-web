import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  compileIgnoreCwdPatterns,
  filterIgnoredSessions,
  ignoreCwdPatternEntries,
  isCwdIgnored,
  loadIgnoreCwdPatterns,
} = await jiti.import("./session-ignore-patterns.ts");
const reader = await jiti.import("./session-reader.ts");
const scanner = await jiti.import("./session-list-scanner.ts");
let listSessions = scanner.listSessionsIncremental;
scanner.listSessionsIncremental = (...args) => listSessions(...args);

const OPENBOT_PATTERN = "^/tmp/openbot-profile-[A-Za-z0-9]{6}$";

function silenceWarnings(t, collected = []) {
  const previous = console.warn;
  console.warn = (message) => collected.push(String(message));
  t.after(() => {
    console.warn = previous;
  });
  return collected;
}

function settingsFile(t, content) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-ignore-patterns-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settingsPath = join(dir, "settings.json");
  if (content !== undefined) writeFileSync(settingsPath, content);
  return settingsPath;
}

function sessionRow(id, cwd) {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    cwd,
    created: new Date("2026-01-01T00:00:00.000Z"),
    modified: new Date("2026-01-01T00:00:01.000Z"),
    messageCount: 1,
    firstMessage: "hello",
  };
}

test("a valid anchored pattern hides matching cwds and keeps the rest", async (t) => {
  silenceWarnings(t);
  const settingsPath = settingsFile(t, JSON.stringify({ piWeb: { ignoreCwdPatterns: [OPENBOT_PATTERN] } }));
  const patterns = await loadIgnoreCwdPatterns(settingsPath);
  assert.equal(patterns.length, 1);

  const sessions = [
    { id: "a", cwd: "/tmp/openbot-profile-Ab12Cd" },
    { id: "b", cwd: "/Users/me/pi-web" },
  ];
  assert.deepEqual(filterIgnoredSessions(sessions, patterns).map((s) => s.id), ["b"]);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", patterns), true);
  assert.equal(isCwdIgnored("/Users/me/pi-web", patterns), false);
});

test("an invalid regex is skipped with one warning while a valid entry still applies", async (t) => {
  const warnings = silenceWarnings(t);
  const settingsPath = settingsFile(t, JSON.stringify({
    piWeb: { ignoreCwdPatterns: ["([", OPENBOT_PATTERN] },
  }));
  const patterns = await loadIgnoreCwdPatterns(settingsPath);
  assert.equal(patterns.length, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes("(["), true);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", patterns), true);
});

test("wrong-typed config leaves the list unfiltered by the bad entries", async (t) => {
  const warnings = silenceWarnings(t);
  for (const settings of [
    {},
    { piWeb: null },
    { piWeb: "nope" },
    { piWeb: {} },
    { piWeb: { ignoreCwdPatterns: null } },
    { piWeb: { ignoreCwdPatterns: OPENBOT_PATTERN } },
    { piWeb: { ignoreCwdPatterns: {} } },
  ]) {
    const settingsPath = settingsFile(t, JSON.stringify(settings));
    assert.deepEqual(await loadIgnoreCwdPatterns(settingsPath), [], JSON.stringify(settings));
  }
  assert.equal(warnings.length, 0);

  const mixedPath = settingsFile(t, JSON.stringify({
    piWeb: { ignoreCwdPatterns: [42, null, OPENBOT_PATTERN] },
  }));
  const patterns = await loadIgnoreCwdPatterns(mixedPath);
  assert.equal(patterns.length, 1);
  assert.equal(warnings.length, 2);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", patterns), true);
});

test("a missing settings file reads as no patterns", async (t) => {
  const warnings = silenceWarnings(t);
  const settingsPath = settingsFile(t, undefined);
  assert.deepEqual(await loadIgnoreCwdPatterns(settingsPath), []);
  assert.equal(warnings.length, 0);
});

test("an unparseable settings file warns once and reads as no patterns", async (t) => {
  const warnings = silenceWarnings(t);
  const settingsPath = settingsFile(t, "{ not json");
  assert.deepEqual(await loadIgnoreCwdPatterns(settingsPath), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ignoreCwdPatterns/);
});

test("a settings file that is not an object warns once and reads as no patterns", async (t) => {
  const warnings = silenceWarnings(t);
  for (const content of ["[]", "\"x\""]) {
    assert.deepEqual(await loadIgnoreCwdPatterns(settingsFile(t, content)), [], content);
  }
  assert.equal(warnings.length, 2);
});

test("an anchored pattern does not match the workflow builder project", () => {
  const [pattern] = compileIgnoreCwdPatterns([OPENBOT_PATTERN]);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", [pattern]), true);
  assert.equal(isCwdIgnored("/Users/me/openbot-workflow-builder", [pattern]), false);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd/extra", [pattern]), false);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd-extra", [pattern]), false);
});

test("an unanchored pattern matches substrings, which is why the anchored form is required", () => {
  const [pattern] = compileIgnoreCwdPatterns(["openbot-profile"]);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", [pattern]), true);
  assert.equal(isCwdIgnored("/Users/me/openbot-profile-backup/x", [pattern]), true);
});

test("a per-agent UUID pattern is the user's choice and works when configured", () => {
  const [pattern] = compileIgnoreCwdPatterns(["^/tmp/openbot-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"]);
  assert.equal(isCwdIgnored("/tmp/openbot-123e4567-e89b-12d3-a456-426614174000", [pattern]), true);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", [pattern]), false);
});

test("patterns match the decoded cwd, never the encoded session dirname", () => {
  const [encoded] = compileIgnoreCwdPatterns(["^--tmp-openbot-profile-Ab12Cd--$"]);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", [encoded]), false);
  const [decoded] = compileIgnoreCwdPatterns(["^/tmp/"]);
  assert.equal(isCwdIgnored("/tmp/openbot-profile-Ab12Cd", [decoded]), true);
});

test("reading patterns leaves every other settings key untouched", async (t) => {
  silenceWarnings(t);
  const before = JSON.stringify({ defaultModel: "m", piWeb: { ignoreCwdPatterns: [OPENBOT_PATTERN] } }, null, 2);
  const settingsPath = settingsFile(t, before);
  await loadIgnoreCwdPatterns(settingsPath);
  assert.equal(readFileSync(settingsPath, "utf8"), before);
});

test("ignoreCwdPatternEntries returns the raw entries only when the shape is right", () => {
  assert.deepEqual(ignoreCwdPatternEntries({}), []);
  assert.deepEqual(ignoreCwdPatternEntries({ piWeb: [] }), []);
  assert.deepEqual(ignoreCwdPatternEntries({ piWeb: { ignoreCwdPatterns: "x" } }), []);
  assert.deepEqual(ignoreCwdPatternEntries({ piWeb: { ignoreCwdPatterns: ["a", 1] } }), ["a", 1]);
});

test("filterIgnoredSessions with no patterns keeps every session", () => {
  const sessions = [{ id: "a", cwd: "/tmp/x" }];
  assert.deepEqual(filterIgnoredSessions(sessions, []), sessions);
});

test("loadAllSessions and listSessionSummaries filter persisted sessions", async (t) => {
  const warnings = silenceWarnings(t);
  const agentDir = mkdtempSync(join(tmpdir(), "pi-web-ignore-wiring-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ piWeb: { ignoreCwdPatterns: [OPENBOT_PATTERN] } }));
  const originalListSessions = listSessions;
  listSessions = async () => [
    sessionRow("ignored-id", "/tmp/openbot-profile-Ab12Cd"),
    sessionRow("kept-id", "/Users/me/pi-web"),
  ];
  globalThis.__piSessionListCache = undefined;
  globalThis.__piSessionListPromise = undefined;
  globalThis.__piSessionListPromiseGeneration = undefined;
  globalThis.__piSessionListGeneration = 0;
  t.after(() => {
    listSessions = originalListSessions;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    globalThis.__piSessionListCache = undefined;
    globalThis.__piSessionListPromise = undefined;
    globalThis.__piSessionListPromiseGeneration = undefined;
    globalThis.__piSessionListGeneration = 0;
    reader.invalidateSessionPathCache("ignored-id");
    reader.invalidateSessionPathCache("kept-id");
    rmSync(agentDir, { recursive: true, force: true });
  });

  assert.deepEqual(
    (await reader.listAllSessions({ force: true })).map((s) => s.id),
    ["kept-id"],
  );
  assert.deepEqual(
    (await reader.listSessionSummaries()).map((s) => s.id),
    ["kept-id"],
  );
  assert.equal(warnings.length, 0);
});
