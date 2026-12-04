import type { CachedMetadata } from "obsidian";
import { taskStatus, type NoteTasks, type Status, type Task, type TaskState } from "./model";

export function taskChildren(tasks: readonly Task[]): Map<string, Task[]> {
  const children = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parentKey) continue;
    const siblings = children.get(task.parentKey);
    if (siblings) siblings.push(task);
    else children.set(task.parentKey, [task]);
  }
  return children;
}

type StateFor = (task: Task) => TaskState | undefined;

function parentStatus(current: Status, children: readonly Task[], statusOf: (task: Task) => Status): Status {
  let allDone = true;
  let anyStarted = false;
  for (const child of children) {
    const status = statusOf(child);
    if (status !== "done") allDone = false;
    if (status !== "todo") anyStarted = true;
  }
  if (allDone) return "done";
  return current === "done" || anyStarted ? "progress" : current;
}

export function subtaskMove(note: NoteTasks, task: Task, target: Status, stateFor: StateFor): Map<Task, Status> {
  const changes = new Map<Task, Status>();
  const current = (item: Task) => taskStatus(item, stateFor(item));
  const statusOf = (item: Task) => changes.get(item) ?? current(item);
  const children = note.children.get(task.key);
  if (children) {
    const actual = parentStatus(target, children, statusOf);
    if (actual !== target) {
      if (target === "done") throw new Error("Finish subtasks first.");
      if (actual === "done") throw new Error("Restart a subtask first.");
      throw new Error("A subtask has already started.");
    }
  }
  if (current(task) !== target) changes.set(task, target);
  for (let key = task.parentKey; key;) {
    const parent = note.byKey.get(key)!;
    const status = parentStatus(current(parent), note.children.get(key)!, statusOf);
    if (status === current(parent)) break;
    changes.set(parent, status);
    key = parent.parentKey;
  }
  return changes;
}

export function subtaskSync(note: NoteTasks, stateFor: StateFor): Map<Task, Status> {
  const changes = new Map<Task, Status>();
  for (let i = note.tasks.length - 1; i >= 0; i -= 1) {
    const task = note.tasks[i];
    const state = stateFor(task);
    const current = taskStatus(task, state);
    const children = note.children.get(task.key);
    if (children) {
      const status = parentStatus(current, children, child => changes.get(child) ?? taskStatus(child, stateFor(child)));
      if (status !== current || (status === "done" && state?.progress)) changes.set(task, status);
    } else if (task.parentKey && current === "done" && state?.progress) {
      // A checkbox completed in the editor must not retain its previous In Progress state.
      changes.set(task, "done");
    }
  }
  return changes;
}

export function insertSubtask(source: string, metadata: CachedMetadata, task: Task, title: string, id: string): string {
  const lines = source.split(/(\r\n|\n|\r)/);
  const prefix = /^([\uFEFF\t >]*)([-+*]|\d{1,9}[.)])([\t ]+)\[/.exec(lines[task.line * 2] ?? "");
  const items = metadata.listItems;
  const index = items?.findIndex(item => item.position.start.line === task.line) ?? -1;
  if (!prefix || !items || index < 0) throw new Error("The source task changed.");

  const descendants = new Set([task.line]);
  let end = items[index].position.end.line;
  for (let i = index + 1; i < items.length && descendants.has(items[i].parent); i += 1) {
    descendants.add(items[i].position.start.line);
    end = Math.max(end, items[i].position.end.line);
  }
  const indent = prefix[1].replace(/^\uFEFF/, "");
  const markerEnd = [...indent + prefix[2]].reduce((column, char) => char === "\t"
    ? column + (4 - column % 4) : column + 1, 0);
  // CommonMark treats five or more spaces after the marker as content indentation.
  const width = [...prefix[3]].reduce((column, char) => char === "\t"
    ? column + (4 - column % 4) : column + 1, markerEnd) - markerEnd;
  if (width > 4) throw new Error("Use standard Markdown list indentation for this task.");
  const anchor = indent.includes(">") ? `<!-- progress-check:${id} -->` : `^${id}`;
  const child = `${indent}${" ".repeat(prefix[2].length + width)}- [ ] ${title} ${anchor}`;
  const newline = lines[end * 2 + 1] ?? lines[task.line * 2 + 1] ?? source.match(/\r\n|\n|\r/)?.[0] ?? "\n";
  const offset = end * 2 + 2;
  if (offset <= lines.length) lines.splice(offset, 0, child, newline);
  else lines.push(newline, child, newline);
  return lines.join("");
}
