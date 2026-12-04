import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/task-index.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  write: false,
});
const { TaskIndex } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

function metadataFor(source) {
  return {
    listItems: source.split("\n").flatMap((line, number) => {
      const marker = /^- \[(.)\]/.exec(line)?.[1];
      if (!marker) return [];
      return [{ task: marker, position: { start: { line: number }, end: { line: number } } }];
    }),
  };
}

function fixture(source) {
  const file = { path: "Tasks.md", extension: "md", stat: { mtime: 1, size: source.length } };
  let current = source;
  let metadata = metadataFor(source);
  const vault = {
    getFileByPath: path => path === file.path ? file : null,
    read: async () => current,
    cachedRead: async () => current,
  };
  const index = new TaskIndex({ vault, metadataCache: { getFileCache: () => metadata } }, () => false, () => {});
  index.accept(file, source, metadata);
  return {
    file, vault, index,
    write(source) {
      current = source;
      file.stat.mtime++;
      file.stat.size = source.length;
    },
    event(source) {
      metadata = metadataFor(source);
      return index.acceptMetadata(file, source, metadata);
    },
  };
}

test("retries the latest event if the file changes during verification", async () => {
  const before = "- [x] Existing";
  const edited = "- [ ] Existing\n- [ ] External addition";
  const f = fixture(before);
  let finishRead;
  f.vault.read = () => new Promise(resolve => { finishRead = resolve; });
  const update = f.event(edited);
  f.write(edited);
  f.vault.read = async () => edited;
  finishRead(before);
  await update;
  assert.deepEqual(f.index.all().map(task => task.title), ["Existing", "External addition"]);
});

test("the latest external event wins over a delayed board event", async () => {
  const before = "- [x] Existing";
  const board = "- [ ] Existing ^pc-0000000000000001";
  const external = board + "\n- [ ] External addition";
  const f = fixture(before);
  const releaseEdit = f.index.expectLineEdit(f.file.path, before, board);
  f.write(board);
  let finishRead;
  f.vault.read = () => new Promise(resolve => { finishRead = resolve; });
  const stale = f.event(board);
  f.write(external);
  f.vault.read = async () => external;
  await f.event(external);
  finishRead(board);
  await stale;
  await f.event(board);
  releaseEdit();
  assert.deepEqual(f.index.all().map(task => task.title), ["Existing", "External addition"]);
});

test("refresh does not apply older metadata positions to newly edited text", async () => {
  const before = "- [ ] Existing";
  const external = "Heading\n- [ ] Existing";
  const f = fixture(before);
  f.write(external);
  await f.index.read(f.file);
  assert.equal(f.index.all()[0].line, 0);
  await f.event(external);
  assert.equal(f.index.all()[0].line, 1);
});

test("a board line edit preserves other task references for queued clicks", async () => {
  const before = "- [x] Existing\n- [ ] Next";
  const board = "- [ ] Existing ^pc-0000000000000001\n- [ ] Next";
  const f = fixture(before);
  const next = f.index.all()[1];
  const releaseEdit = f.index.expectLineEdit(f.file.path, before, board);
  f.write(board);
  await f.event(board);
  releaseEdit();
  assert.equal(f.index.all()[1], next);
});

test("does not publish a batch line edit after another write has changed the note", async () => {
  const before = "- [ ] Parent\n- [ ] Child";
  const board = "- [x] Parent\n- [x] Child";
  const external = before + "\n- [ ] Concurrent addition";
  const f = fixture(before);
  const note = f.index.notes.get(f.file.path);
  f.write(board);
  let finishRead;
  f.vault.read = () => new Promise(resolve => { finishRead = resolve; });
  const publish = f.index.acceptLineEdit(f.file, note, board);
  f.write(external);
  f.vault.read = async () => external;
  await f.event(external);
  finishRead(board);
  await publish;
  assert.equal(f.index.notes.get(f.file.path).source, external);
});

test("renaming a note refreshes its tasks while an old-path event is pending", async () => {
  const before = "- [ ] Existing";
  const edited = before + "\n- [ ] External addition";
  const f = fixture(before);
  let finishRead;
  f.vault.read = () => new Promise(resolve => { finishRead = resolve; });
  f.write(edited);
  const update = f.event(edited);
  const oldPath = f.file.path;
  f.file.path = "Renamed.md";
  f.index.move(oldPath, f.file);
  finishRead(edited);
  await update;
  assert.deepEqual(f.index.all().map(task => [task.path, task.title]), [
    ["Renamed.md", "Existing"],
    ["Renamed.md", "External addition"],
  ]);
});
