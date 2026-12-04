import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: [
      'export { collectTasks } from "./src/model";',
      'export { insertSubtask, subtaskMove, subtaskSync, taskChildren } from "./src/subtasks";',
      'export { containsNewSubtask } from "./src/editor-task";',
    ].join("\n"),
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { collectTasks, containsNewSubtask, insertSubtask, subtaskMove, subtaskSync, taskChildren } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

function indexed(source, items) {
  const metadata = {
    listItems: items.map(([line, parent, task, end = line]) => ({
      task, parent, position: { start: { line }, end: { line: end } },
    })),
  };
  const tasks = collectTasks("Tasks.md", source, metadata);
  return { source, metadata, tasks, byKey: new Map(tasks.map(task => [task.key, task])), children: taskChildren(tasks) };
}

test("groups only descendant checkboxes, including tasks under an intermediate bullet", () => {
  const note = indexed("- [ ] Parent\n  - Heading\n    - [ ] Child\n- [ ] Peer", [
    [0, -1, " "], [1, 0], [2, 1, " "], [3, -1, " "],
  ]);
  const [parent, child, peer] = note.tasks;
  assert.deepEqual(note.children.get(parent.key), [child]);
  assert.equal(peer.parentKey, undefined);
});

test("a final grandchild move completes its ancestors, then reopening it restarts them", () => {
  const source = "- [ ] Parent\n  - [ ] Child\n    - [ ] Grandchild\n  - [x] Finished sibling";
  const note = indexed(source, [[0, -1, " "], [1, 0, " "], [2, 1, " "], [3, 0, "x"]]);
  const [parent, child, grandchild] = note.tasks;
  const stateFor = () => undefined;
  assert.throws(() => subtaskMove(note, parent, "done", stateFor), /Finish subtasks first/);
  assert.deepEqual([...subtaskMove(note, grandchild, "done", stateFor)], [
    [grandchild, "done"], [child, "done"], [parent, "done"],
  ]);
  const completed = indexed(source.replaceAll("[ ]", "[x]"), [[0, -1, "x"], [1, 0, "x"], [2, 1, "x"], [3, 0, "x"]]);
  const [doneParent, doneChild, doneGrandchild] = completed.tasks;
  assert.deepEqual([...subtaskMove(completed, doneGrandchild, "progress", stateFor)], [
    [doneGrandchild, "progress"], [doneChild, "progress"], [doneParent, "progress"],
  ]);
});

test("syncs external checkbox edits bottom-up and leaves peer tasks alone", () => {
  const note = indexed("- [x] Parent\n  - [ ] Child\n    - [ ] Grandchild\n  - [x] Complete child\n- [x] Peer", [
    [0, -1, "x"], [1, 0, " "], [2, 1, " "], [3, 0, "x"], [4, -1, "x"],
  ]);
  const [parent, child, grandchild, complete, peer] = note.tasks;
  assert.deepEqual([...subtaskSync(note, task => [grandchild, complete, peer].includes(task) ? { progress: true } : undefined)], [
    [complete, "done"], [child, "progress"], [parent, "progress"],
  ]);
});

test("inserts after descendants and preserves quoted list indentation and CRLF", () => {
  const id = "pc-0000000000000001";
  const source = "> 1. [ ] Parent\r\n>    Details\r\n>    - [ ] Child\r\n> 2. [ ] Peer";
  const note = indexed(source, [[0, -1, " ", 1], [2, 0, " "], [3, -1, " "]]);
  const result = insertSubtask(source, note.metadata, note.tasks[0], "New child", id);
  assert.equal(result, source.replace("> 2.", `>    - [ ] New child <!-- progress-check:${id} -->\r\n> 2.`));
  assert.equal(containsNewSubtask(result.replaceAll("\r\n", "\n"), 0, id), true);
});

test("refuses an insertion hidden by an unclosed fenced code block", () => {
  const id = "pc-0000000000000001";
  const source = "- [ ] Parent\n  ```ts\n  code";
  const note = indexed(source, [[0, -1, " ", 2]]);
  const result = insertSubtask(source, note.metadata, note.tasks[0], "New child", id);
  assert.equal(containsNewSubtask(result, 0, id), false);
});
