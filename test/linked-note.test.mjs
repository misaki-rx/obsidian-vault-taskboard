import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./src/linked-note"; export { default as ProgressChecker } from "./main";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  write: false,
  plugins: [{
    name: "obsidian-stub",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, args => ({ path: args.path, namespace: "stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `
        export class Plugin {}
        export class MarkdownView {}
        export class MarkdownRenderChild {}
        export class Component {}
        export class Modal {}
        export class FuzzySuggestModal {}
        export class TFile {}
        export class TFolder {}
        export const Menu = {}, Notice = {}, Setting = {}, MarkdownRenderer = {}, setIcon = () => {};
        export const prepareFuzzySearch = () => {}, renderResults = () => {};
      ` }));
    },
  }],
});
const { defaultNotesFolder, isVaultPath, linkedNotePath, suggestedNoteName, ProgressChecker } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

test("suggests the first ten visible characters and appends a free suffix", () => {
  const title = "检查👩🏽‍💻横向融合性能并整理结论";
  const folder = defaultNotesFolder("Falcon");
  const base = "检查👩🏽‍💻横向融合性能并";
  const reserved = new Set([`${folder}/${base}.md`, `${folder}/${base} - 2.md`]);
  assert.equal(suggestedNoteName(title, folder, path => reserved.has(path)), `${base} - 3`);
});

test("project defaults use safe folder names and unassigned tasks have their own folder", () => {
  assert.equal(defaultNotesFolder(), "Task Notes/No Project");
  assert.equal(defaultNotesFolder("Research/Prototype"), "Task Notes/Research-Prototype");
  assert.equal(defaultNotesFolder(".."), "Task Notes/Project");
  assert.equal(linkedNotePath("", "Materials.md"), "Materials.md");
  assert.equal(isVaultPath("../Outside"), false);
  assert.throws(() => linkedNotePath("Projects", "../Outside"), /valid note name/);
});

test("a suggested note name stays valid with repeated Markdown extensions", () => {
  const folder = defaultNotesFolder();
  for (const [title, expected] of [["abc .md.md", "abc"], ["abc..md.md", "abc"], ["a.md .md", "a"]]) {
    const name = suggestedNoteName(title, folder, () => false);
    assert.equal(linkedNotePath(folder, name), `${folder}/${expected}.md`);
  }
});

test("a task has one link, and replacing or unlinking preserves the note files", async () => {
  const plugin = new ProgressChecker();
  const task = { key: "task", path: "Tasks.md", blockId: "task-id" };
  const source = "- [ ] Task ^task-id";
  const files = new Map();
  const addFile = path => {
    const file = { path, extension: "md" };
    files.set(path, file);
    return file;
  };
  addFile(task.path);
  const first = addFile("First.md");
  const second = addFile("Second.md");
  plugin.app = {
    vault: {
      getFileByPath: path => files.get(path),
      getAbstractFileByPath: path => files.get(path),
      read: async () => source,
      adapter: { exists: async path => files.has(path) },
      create: async path => addFile(path),
    },
    workspace: { iterateAllLeaves() {} },
  };
  plugin.index = { notes: new Map([[task.path, { source, tasks: [task], byKey: new Map([[task.key, task]]) }]]), read() {} };
  plugin.saveData = async () => {};
  const current = () => plugin.stateFor(task)?.linkedNotePath;

  await plugin.linkNote(task, first, undefined);
  assert.equal(current(), first.path);
  await assert.rejects(plugin.linkNote(task, second, undefined), /linked note changed/i);
  await assert.rejects(plugin.createLinkedNote(task, "", "Stale", undefined), /linked note changed/i);
  assert.equal(files.has("Stale.md"), false);

  plugin.saveData = async () => { throw new Error("Save failed"); };
  await assert.rejects(plugin.linkNote(task, second, first.path), /Save failed/);
  assert.equal(current(), first.path);
  plugin.saveData = async () => {};

  await plugin.linkNote(task, second, first.path);
  assert.equal(current(), second.path);
  const replacement = await plugin.createLinkedNote(task, "", "Replacement", second.path);
  assert.equal(current(), replacement.path);
  await assert.rejects(plugin.linkNote(task, null, second.path), /linked note changed/i);
  await plugin.linkNote(task, null, replacement.path);
  assert.equal(current(), undefined);
  assert.deepEqual([...files.keys()], [task.path, first.path, second.path, replacement.path]);
});
