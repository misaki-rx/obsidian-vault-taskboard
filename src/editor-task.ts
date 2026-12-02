import { parser } from "@lezer/markdown";
import type { Editor, TFile } from "obsidian";
import { parseTaskLine, taskBlockId, type Task } from "./model";

export interface EditorTask {
  line: number;
  blockId?: string;
  anchorLine?: number;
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

export function editorTasks(editor: Editor, source: string, indexed: readonly Task[] = []): EditorTask[] {
  const tasks: EditorTask[] = [];
  const byLine = new Map(indexed.map(task => [task.line, task]));
  // YAML can contain list or fence syntax of its own. Keep its offsets when masking it.
  const markdown = source.replace(frontmatter, text => text.replace(/[^\n]/g, " "));
  markdownParser.parse(markdown).iterate({
    enter(node) {
      if (node.name !== "ListItem") return;
      const line = editor.offsetToPos(node.from).line;
      const text = editor.getLine(line);
      const parsed = parseTaskLine(text);
      if (!parsed) return;
      const known = byLine.get(line);
      if (known) {
        tasks.push(known);
        return;
      }
      if (!parsed.body.trim()) return;

      const paragraph = node.node.getChild("Paragraph");
      const end = paragraph ? editor.offsetToPos(paragraph.to).line : line;
      const quoted = parsed.prefix.includes(">");
      const anchor = editor.getLine(quoted ? line : end);
      const blockId = taskBlockId(text, false) ?? (quoted ? undefined : taskBlockId(anchor));
      tasks.push({
        line,
        blockId,
        // Use the board's comment fallback when the task has no suitable paragraph anchor.
        anchorLine: !paragraph || quoted || blockId || /[\t ]$/.test(anchor) ? undefined : end,
      });
    },
  });
  return tasks;
}
