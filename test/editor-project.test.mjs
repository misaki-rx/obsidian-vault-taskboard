import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../main.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  write: false,
  plugins: [{
    name: "obsidian-stub",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, args => ({ path: args.path, namespace: "stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
        contents: `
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
        `,
      }));
    },
  }],
});
const { default: ProgressChecker } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

const project = { id: "project-0000000000000001", name: "Thesis" };

function fixture(initial) {
  const plugin = new ProgressChecker();
  const file = { path: "Tasks.md", stat: { mtime: 1, size: initial.length } };
  let source = initial;
  let disk = initial;
  const editor = {
    getValue: () => source,
    getLine: line => source.split("\n")[line],
    offsetToPos: offset => ({ line: source.slice(0, offset).split("\n").length - 1 }),
    replaceRange(text, { line, ch }) {
      const lines = source.split("\n");
      lines[line] = lines[line].slice(0, ch) + text + lines[line].slice(ch);
      source = lines.join("\n");
    },
  };
  plugin.app = {
    vault: { read: async () => disk, getFileByPath: () => file },
    workspace: { activeEditor: { editor, file }, iterateAllLeaves() {} },
  };
  plugin.index = { notes: new Map() };
  plugin.data.projects = [project];
  function target(line) {
    return {
      file, editor, path: file.path, source, revision: plugin.editorRevision(editor),
      task: plugin.readEditorTasks(editor, file.path, source).find(task => task.line === line),
      disk: Promise.resolve(disk),
    };
  }
  return {
    plugin, editor, target,
    externalEdit(value) {
      file.stat = { mtime: file.stat.mtime + 1, size: value.length };
      disk = source = value;
      plugin.editorRevisions.set(editor, plugin.editorRevision(editor) + 1);
    },
  };
}

test("an external edit during project assignment rolls back staged plugin data", async () => {
  const f = fixture("- [ ] Pending");
  const target = f.target(0);
  const before = f.plugin.data;
  let saved;
  const external = "- [ ] Pending\n- [ ] External task";
  f.plugin.saveData = async data => {
    saved = data;
    if (data !== before) f.externalEdit(external);
  };

  await assert.rejects(f.plugin.assignEditorTaskProject(target, project.id), /source task changed/i);
  assert.equal(saved, before);
  assert.equal(f.plugin.data, before);
  assert.equal(f.editor.getValue(), external);
});

test("a changed editor revision rejects a task without an ID even when its text matches", async () => {
  const f = fixture("- [ ] Same title\n- [ ] Same title");
  const target = f.target(0);
  f.externalEdit("- [ ] Same title");
  f.externalEdit(target.source);
  f.plugin.saveData = async () => assert.fail("Should not write a project assignment");

  await assert.rejects(f.plugin.assignEditorTaskProject(target, project.id), /source task changed/i);
});

test("an unsaved task is recognized alongside fenced Markdown examples", async () => {
  const f = fixture("");
  f.editor.replaceRange("```md\n- [ ] Example\n```\n\n- [ ] New task", { line: 0, ch: 0 });
  assert.equal(f.target(1).task, undefined);
  f.plugin.saveData = async () => {};

  await f.plugin.assignEditorTaskProject(f.target(4), project.id);
  assert.match(f.editor.getValue(), /- \[ \] New task \^pc-[a-f0-9]{16}$/);
  assert.deepEqual(Object.values(f.plugin.data.tasks), [{ projectId: project.id }]);
});

test("a task with a Setext heading uses an ID the board can recover", async () => {
  const f = fixture("- [ ] Pending\n  heading\n  ---");
  f.plugin.saveData = async () => {};

  await f.plugin.assignEditorTaskProject(f.target(0), project.id);
  assert.match(f.editor.getValue(), /^- \[ \] Pending <!-- progress-check:pc-[a-f0-9]{16} -->\n  heading\n  ---$/);
});

test("a nested checkbox inherits its parent project in the editor", async () => {
  const source = "- [ ] Parent\n  - Group\n    - [ ] Child\n- Group\n  - [ ] Independent task";
  const f = fixture(source);
  f.plugin.saveData = async () => {};

  await assert.rejects(f.plugin.assignEditorTaskProject(f.target(2), project.id), /inherits its project/);
  assert.equal(f.editor.getValue(), source);
  assert.deepEqual(f.plugin.data.tasks, {});
  await f.plugin.assignEditorTaskProject(f.target(4), project.id);
  assert.deepEqual(Object.values(f.plugin.data.tasks), [{ projectId: project.id }]);
});
