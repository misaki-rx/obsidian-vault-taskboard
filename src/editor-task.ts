import { parser } from "@lezer/markdown";
import type { Editor, TFile } from "obsidian";
import { parseTaskLine, taskBlockId, type Task } from "./model";

export interface EditorTask {
  line: number;
  blockId?: string;
  anchorLine?: number;
  isSubtask: boolean;
}

export interface EditorTaskTarget {
  editor: Editor;
  file: TFile;
  path: string;
  task: EditorTask;
  source: string;
  revision: number;
  disk: Promise<string | null>;
}

const frontmatter = /^\uFEFF?---[\t ]*\n(?:[^\n]*\n)*?(?:---|\.\.\.)[\t ]*(?=\n|$)/;

const markdownParser = parser.configure({
  defineNodes: [{ name: "ObsidianComment", block: true }],
  parseBlock: [{
    name: "ObsidianComment",
    parse(context, line) {
      if (!line.text.startsWith("%%", line.pos)) return false;
      const from = context.lineStart + line.pos;
      if (!line.text.includes("%%", line.pos + 2)) {
        while (context.nextLine() && !line.text.includes("%%", line.pos)) {
          // Consume Markdown hidden inside the comment.
        }
      }
      const end = context.lineStart + line.text.length;
      context.nextLine();
      context.addElement(context.elt("ObsidianComment", from, end));
      return true;
    },
    endLeaf: (_context, line) => line.text.startsWith("%%", line.pos),
  }],
});

export function containsNewSubtask(source: string, parentLine: number, id: string): boolean {
  const lines = source.split("\n");
  const child = lines.findIndex(line => taskBlockId(line) === id);
  if (child < 0) return false;
  const offsetOf = (line: number) => lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, 0);
  const start = offsetOf(child);
  const parentStart = offsetOf(parentLine);
  const tree = markdownParser.parse(source.replace(frontmatter, text => text.replace(/[^\n]/g, " ")));
  let node = tree.resolveInner(start + lines[child].length, -1);
  while (node.parent && node.name !== "ListItem") node = node.parent;
  if (node.name !== "ListItem" || node.from < start || node.from >= start + lines[child].length) return false;
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.name === "ListItem" && ancestor.from >= parentStart &&
        ancestor.from < parentStart + lines[parentLine].length) return true;
  }
  return false;
}

export function editorTasks(editor: Editor, source: string, indexed: readonly Task[] = []): EditorTask[] {
  const tasks: EditorTask[] = [];
  const byLine = new Map(indexed.map(task => [task.line, task]));
  const taskStarts = new Set<number>();
  // YAML can contain list or fence syntax of its own. Keep its offsets when masking it.
  const markdown = source.replace(frontmatter, text => text.replace(/[^\n]/g, " "));
  markdownParser.parse(markdown).iterate({
    enter(node) {
      if (node.name !== "ListItem") return;
      const line = editor.offsetToPos(node.from).line;
      const text = editor.getLine(line);
      const parsed = parseTaskLine(text);
      if (!parsed) return;
      taskStarts.add(node.from);
      const known = byLine.get(line);
      if (known) {
        tasks.push({ ...known, isSubtask: Boolean(known.parentKey) });
        return;
      }
      if (!parsed.body.trim()) return;

      let parent = node.node.parent;
      while (parent && !(parent.name === "ListItem" && taskStarts.has(parent.from))) parent = parent.parent;
      const paragraph = node.node.getChild("Paragraph");
      const end = paragraph ? editor.offsetToPos(paragraph.to).line : line;
      const quoted = parsed.prefix.includes(">");
      const anchor = editor.getLine(quoted ? line : end);
      const blockId = taskBlockId(text, false) ?? (quoted ? undefined : taskBlockId(anchor));
      tasks.push({
        line,
        blockId,
        isSubtask: parent !== null,
        // Use the board's comment fallback when the task has no suitable paragraph anchor.
        anchorLine: !paragraph || quoted || blockId || /[\t ]$/.test(anchor) ? undefined : end,
      });
    },
  });
  return tasks;
}
