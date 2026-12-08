import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/linked-note.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  write: false,
});
const { defaultNotesFolder, isVaultPath, linkedNotePath, suggestedNoteName } = await import(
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
