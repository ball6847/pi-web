import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const bindingsModule = await jiti.import("./kanban-bindings.ts");

const {
  getKanbanBindingsPath,
  readKanbanBindings,
  updateKanbanBindings,
  setKanbanBinding,
  lookupKanbanBinding,
  lookupKanbanBindingIn,
  resolveKanbanBindingIn,
  canonicalKanbanPath,
} = bindingsModule;

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-bindings-")));
  const agentDir = join(root, "agent");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, agentDir, file: getKanbanBindingsPath(agentDir), project: join(root, "project") };
}

test("reading a missing file returns the empty shape and creates nothing", async (t) => {
  const f = fixture(t);
  assert.equal(f.file, join(f.agentDir, "kanban-bindings.json"));
  assert.deepEqual(await readKanbanBindings(f.agentDir), { version: 1, projects: {} });
  assert.equal(fs.existsSync(f.agentDir), false, "reading does not create the agent directory or file");
});

test("set writes the version 1 shape with mode 0600 at the canonical key; clear removes it", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.project);

  const set = await setKanbanBinding(f.project, "  board-1  ", f.agentDir);
  assert.deepEqual(set, { boardId: "board-1" });
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, "utf8")), {
    version: 1,
    projects: { [canonicalKanbanPath(f.project)]: { boardId: "board-1" } },
  });
  assert.deepEqual(await readKanbanBindings(f.agentDir), {
    version: 1,
    projects: { [f.project]: { boardId: "board-1" } },
  });

  const cleared = await setKanbanBinding(f.project, null, f.agentDir);
  assert.equal(cleared, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, "utf8")), { version: 1, projects: {} });
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
});

test("set rejects blank or non-string board ids without touching the file", async (t) => {
  const f = fixture(t);
  for (const value of ["", "   ", "\n\t", 12, null]) {
    if (value === null) continue;
    await assert.rejects(() => setKanbanBinding(f.project, value, f.agentDir), /boardId must be a non-empty string/);
  }
  assert.equal(fs.existsSync(f.file), false);
});

test("a corrupt or invalid file names the file and is never overwritten", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.agentDir, { recursive: true });
  const cases = [
    ["{not json", SyntaxError],
    ["", Error],
    ["[]", Error],
    [JSON.stringify({ version: 2, projects: {} }), Error],
    [JSON.stringify({ version: 1, projects: [] }), Error],
    [JSON.stringify({ version: 1, projects: { "relative/path": { boardId: "b" } } }), Error],
    [JSON.stringify({ version: 1, projects: { "/abs/path": { boardId: "   " } } }), Error],
    [JSON.stringify({ version: 1, projects: { "/abs/path": null } }), Error],
  ];
  for (const [content, kind] of cases) {
    fs.writeFileSync(f.file, content);
    await assert.rejects(
      () => readKanbanBindings(f.agentDir),
      (error) => {
        assert.ok(error instanceof kind);
        assert.match(error.message, new RegExp(f.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        return true;
      },
    );
    await assert.rejects(() => setKanbanBinding(f.project, "board-2", f.agentDir), new RegExp(f.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(fs.readFileSync(f.file, "utf8"), content, "the refused file is left untouched");
  }
});

test("concurrent locked updates keep every project key", async (t) => {
  const f = fixture(t);
  const projects = Array.from({ length: 12 }, (_, index) => join(f.root, `p-${index}`));
  await Promise.all(projects.map((project, index) => setKanbanBinding(project, `board-${index}`, f.agentDir)));
  const read = await readKanbanBindings(f.agentDir);
  assert.equal(Object.keys(read.projects).length, projects.length);
  for (const [index, project] of projects.entries()) {
    assert.equal(read.projects[project].boardId, `board-${index}`);
  }
});

test("lookup prefers the exact canonical path, then the longest ancestor, and never matches a path prefix", async (t) => {
  const f = fixture(t);
  const parent = join(f.root, "projects");
  const app = join(parent, "app");
  const sub = join(app, "src");
  const sibling = join(f.root, "projects2");
  for (const dir of [parent, app, sub, sibling]) fs.mkdirSync(dir, { recursive: true });
  await setKanbanBinding(parent, "parent-board", f.agentDir);
  await setKanbanBinding(app, "app-board", f.agentDir);
  await setKanbanBinding(app, "app-board", f.agentDir);

  assert.equal((await lookupKanbanBinding(sub, f.agentDir)).boardId, "app-board");
  assert.equal((await lookupKanbanBinding(app, f.agentDir)).boardId, "app-board");
  await setKanbanBinding(sub, "sub-board", f.agentDir);
  assert.equal((await lookupKanbanBinding(sub, f.agentDir)).boardId, "sub-board");
  assert.equal(await lookupKanbanBinding(sibling, f.agentDir), null, "a sibling prefix is not an ancestor");

  await setKanbanBinding(sub, null, f.agentDir);
  await setKanbanBinding(app, null, f.agentDir);
  assert.equal((await lookupKanbanBinding(sub, f.agentDir)).boardId, "parent-board");
});

test("lookup works for a non-git directory keyed by its canonical absolute path", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.project);
  const link = join(f.root, "link");
  fs.symlinkSync(f.project, link);
  await setKanbanBinding(f.project, "board-plain", f.agentDir);
  assert.equal((await lookupKanbanBinding(link, f.agentDir)).boardId, "board-plain");
});

test("lookup maps a linked worktree to its main repo root binding", async (t) => {
  const f = fixture(t);
  const repo = join(f.root, "repo");
  const worktree = join(f.root, "repo-worktrees", "feature");
  fs.mkdirSync(join(repo, ".git"), { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  await setKanbanBinding(repo, "board-repo", f.agentDir);
  assert.equal((await lookupKanbanBinding(worktree, f.agentDir)).boardId, "board-repo");
});

test("lookup supports an ancestor binding on an in-memory bindings map", async () => {
  const projects = {
    "/projects": { boardId: "root-board" },
    "/projects/app": { boardId: "app-board" },
  };
  const match = await lookupKanbanBindingIn({ version: 1, projects }, "/projects/app/sub");
  assert.deepEqual(match, { key: "/projects/app", boardId: "app-board" });
});

test("resolution classifies exact, project-root and ancestor matches", async () => {
  const projects = {
    "/projects": { boardId: "root-board" },
    "/projects/app": { boardId: "app-board" },
  };
  const exact = await resolveKanbanBindingIn({ version: 1, projects }, "/projects/app");
  assert.deepEqual(exact, { key: "/projects/app", boardId: "app-board", kind: "exact" });
  const ancestor = await resolveKanbanBindingIn({ version: 1, projects }, "/projects/app/sub");
  assert.deepEqual(ancestor, { key: "/projects/app", boardId: "app-board", kind: "ancestor" });
});

test("updateKanbanBindings propagates updater errors without leaving a partial write", async (t) => {
  const f = fixture(t);
  await setKanbanBinding(f.project, "board-1", f.agentDir);
  const before = fs.readFileSync(f.file, "utf8");
  await assert.rejects(
    () => updateKanbanBindings((bindings) => {
      bindings.projects["/another"] = { boardId: "board-2" };
      throw new Error("updater failed");
    }, f.agentDir),
    /updater failed/,
  );
  assert.equal(fs.readFileSync(f.file, "utf8"), before);
});
