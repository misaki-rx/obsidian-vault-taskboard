import { MarkdownView, Notice, Plugin, TFile, TFolder } from "obsidian";
import type { Editor, TAbstractFile } from "obsidian";
import { Board } from "./src/board";
import { containsNewSubtask, editorTasks, type EditorTaskTarget } from "./src/editor-task";
import { defaultNotesFolder, isVaultPath, linkedNotePath } from "./src/linked-note";
import { appendTask, DEFAULT_INBOX, taskTitle, type CreatedTask, type TaskDraft } from "./src/new-task";
import {
  builtInCategories, categoryName, editTaskLines, findCategory, hasBoardBlock, hasTaskState, labelKey,
  parseTaskLine, projectName, stateKey, taskIdInsertion, taskStatus,
  type Category, type LineEdit, type NoteTasks, type Project, type ProjectChoice, type Status, type Task, type TaskState,
} from "./src/model";
import { CREATE_PROJECT, openProjectModal, TaskProjectPicker } from "./src/project-ui";
import { TaskIndex } from "./src/task-index";
import { insertSubtask, subtaskMove, subtaskSync } from "./src/subtasks";

const DEFAULT_BOARD = "Progress Check.md";
const BOARD_BLOCK = "```progress-check\n```\n";
const SUBTASK_PROJECT_MESSAGE = "A subtask inherits its project. Assign the project to the top-level task.";

function editorText(source: string): string {
  return source.replace(/\r\n|\r/g, "\n");
}

interface BoardData {
  boardPath: string;
  boardWidth?: number;
  customCategories: Category[];
  projects: Project[];
  tasks: Record<string, TaskState>;
}

type Change = { status: Status } | { category: Category | null } | { projectId: string | null } |
  { linkedNotePath: string | null };
class SourceChangedError extends Error {}

function restoreData(raw: unknown): BoardData {
  const data = raw as Partial<BoardData> | null;
  const customCategories: Category[] = [];
  if (Array.isArray(data?.customCategories)) {
    for (const entry of data.customCategories) {
      if (typeof entry !== "string") continue;
      try {
        const name = categoryName(entry);
        if (findCategory(builtInCategories, name) || findCategory(customCategories, name)) continue;
        customCategories.push(name);
      } catch {
        // Ignore malformed category names from stored data.
      }
    }
  }
  const available = [...builtInCategories, ...customCategories];
  const projects: Project[] = [];
  const projectIds = new Set<string>();
  const projectNames = new Set<string>();
  if (Array.isArray(data?.projects)) {
    for (const project of data.projects) {
      if (typeof project?.id !== "string" || !/^project-[a-f0-9]{16}$/.test(project.id) ||
        typeof project.name !== "string" || projectIds.has(project.id)) continue;
      try {
        const name = projectName(project.name);
        const key = labelKey(name);
        if (projectNames.has(key)) continue;
        projectIds.add(project.id);
        projectNames.add(key);
        const notesFolder = project.notesFolder === "" || isVaultPath(project.notesFolder) ? project.notesFolder : undefined;
        projects.push({ id: project.id, name, notesFolder });
      } catch {
        // Ignore malformed project names from stored data.
      }
    }
  }
  const tasks: Record<string, TaskState> = {};
  for (const [key, value] of Object.entries(data?.tasks ?? {})) {
    let pair: unknown;
    try {
      pair = JSON.parse(key);
    } catch {
      continue;
    }
    if (
      !Array.isArray(pair) || pair.length !== 2 ||
      typeof pair[0] !== "string" || typeof pair[1] !== "string"
    ) continue;
    const state: TaskState = {};
    if (value?.progress === true) state.progress = true;
    if (typeof value?.category === "string") state.category = findCategory(available, value.category);
    if (typeof value?.projectId === "string" && projectIds.has(value.projectId)) state.projectId = value.projectId;
    if (isVaultPath(value?.linkedNotePath) && value.linkedNotePath !== pair[0]) state.linkedNotePath = value.linkedNotePath;
    if (hasTaskState(state)) tasks[stateKey(pair[0], pair[1])] = state;
  }
  const boardWidth = typeof data?.boardWidth === "number" &&
    Number.isFinite(data.boardWidth) && data.boardWidth > 0 ? data.boardWidth : undefined;
  return { boardPath: data?.boardPath || DEFAULT_BOARD, boardWidth, customCategories, projects, tasks };
}

export default class ProgressChecker extends Plugin {
  private data: BoardData = { boardPath: DEFAULT_BOARD, customCategories: [], projects: [], tasks: {} };
  private index!: TaskIndex;
  private readonly listeners = new Set<() => void>();
  private readonly editorRevisions = new WeakMap<Editor, number>();
  private readonly pendingSubtaskSync = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = true;

  async onload(): Promise<void> {
    this.data = restoreData(await this.loadData());
    this.index = new TaskIndex(this.app, path => path === this.data.boardPath, () => this.notify(),
      (path, note) => this.scheduleSubtaskSync(path, note));

    this.registerMarkdownCodeBlockProcessor("progress-check", (_source, element, context) => {
      context.addChild(new Board(element, {
        app: this.app,
        snapshot: () => ({
          tasks: this.index.all(),
          loading: this.index.loading,
          failedReads: this.index.failedReads,
        }),
        state: task => this.stateFor(task),
        categories: () => this.categoryNames(),
        projects: () => this.data.projects,
        subscribe: listener => {
          this.listeners.add(listener);
          return () => this.listeners.delete(listener);
        },
        move: (task, status) => this.moveTask(task, status),
        categorize: (task, category, create) => this.setTaskCategory(task, category, create),
        setProject: (task, choice) => this.setTaskProject(task, choice),
        refresh: () => this.index.refresh(),
        open: task => this.openTask(task),
        linkedNoteFolder: projectId => this.linkedNoteFolder(projectId),
        setLinkedNoteFolder: (id, folder) => this.enqueue(() => this.setLinkedNoteFolder(id, folder)),
        linkNote: (task, file, expected) => this.enqueue(() => this.linkNote(task, file, expected)),
        createLinkedNote: (task, folder, name, expected) =>
          this.enqueue(() => this.createLinkedNote(task, folder, name, expected)),
        destinations: () => this.app.vault.getMarkdownFiles()
          .filter(file => this.isTaskDestination(file.path, context.sourcePath)),
        create: draft => this.enqueue(() => this.createTask(draft, context.sourcePath)),
        createSubtask: (parent, title) => this.enqueue(() => this.createSubtask(parent, title)),
        width: () => this.data.boardWidth,
        saveWidth: width => this.enqueue(async () => {
          if (width === this.data.boardWidth) return;
          const next = { ...this.data, boardWidth: width };
          await this.saveData(next);
          this.data = next;
          this.notify();
        }).catch(error => this.report("Could not save the board width", error)),
      }));
      this.app.workspace.onLayoutReady(() => {
        if (this.loaded) void this.index.start();
      });
    });

    this.addCommand({
      id: "open-board",
      name: "Open board",
      callback: () => {
        void this.enqueue(() => this.openBoard()).catch(error => this.report("Could not open the board", error));
      },
    });

    this.addCommand({
      id: "assign-project-to-current-task",
      name: "Assign project to current task",
      editorCheckCallback: (checking, editor, { file }) => {
        if (!file || file.extension !== "md" || !this.isTaskDestination(file.path, this.data.boardPath)) return false;
        const { line } = editor.getCursor();
        if (!parseTaskLine(editor.getLine(line))) return false;
        if (!checking) this.openTaskProjectPicker(editor, file, line);
        return true;
      },
    });

    this.registerEvent(this.app.workspace.on("editor-change", editor => {
      this.editorRevisions.set(editor, this.editorRevision(editor) + 1);
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file, source, metadata) => {
      if (this.index.started) void this.index.acceptMetadata(file, source, metadata);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file, oldPath)));
    this.registerEvent(this.app.vault.on("delete", file => this.onDelete(file)));
    this.registerEvent(this.app.vault.on("create", file => {
      if (file instanceof TFile && file.extension.toLowerCase() === "md") this.notify();
    }));
  }

  onunload(): void {
    this.loaded = false;
    this.index?.stop();
    this.listeners.clear();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(() => {
      if (!this.loaded) throw new Error("Progress Checker is disabled.");
      return work();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private report(message: string, error: unknown): void {
    console.warn(`Progress Checker: ${message}`, error);
    new Notice(`Progress Checker: ${message}.`);
  }

  private async openBoard(): Promise<void> {
    const path = this.data.boardPath;
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFolder) throw new Error("The board path is a folder.");
    let file = existing instanceof TFile ? existing : null;
    if (file) {
      const current = await this.app.vault.cachedRead(file);
      if (!hasBoardBlock(current)) {
        await this.app.vault.process(file, source => hasBoardBlock(source)
          ? source
          : source + (source.length ? "\n\n" : "") + BOARD_BLOCK);
      }
    } else {
      file = await this.app.vault.create(path, BOARD_BLOCK);
    }
    await this.app.workspace.getLeaf(false).openFile(file, { state: { mode: "preview" } });
  }

  private async openTask(task: Task): Promise<void> {
    const file = this.app.vault.getFileByPath(task.path);
    if (!file) {
      new Notice("Progress Checker: the source note is no longer available.");
      return;
    }
    try {
      const leaf = this.app.workspace.getLeaf(false);
      const anchor = task.blockId && this.app.metadataCache.getFileCache(file)?.blocks?.[task.blockId];
      if (anchor && anchor.position.start.line === task.line) {
        await leaf.openFile(file, { eState: { subpath: `#^${task.blockId}` } });
      } else {
        await leaf.openFile(file, { eState: { line: task.line } });
        if (leaf.view instanceof MarkdownView && leaf.view.getMode() === "source") {
          const cursor = { line: task.line, ch: 0 };
          leaf.view.editor.setCursor(cursor);
          leaf.view.editor.scrollIntoView({ from: cursor, to: cursor }, true);
        }
      }
    } catch (error) {
      this.report(`Could not open ${task.path}`, error);
    }
  }

  private stateFor(task: Task): TaskState | undefined {
    return task.blockId ? this.data.tasks[stateKey(task.path, task.blockId)] : undefined;
  }

  private categoryNames(): readonly Category[] {
    return [...builtInCategories, ...this.data.customCategories];
  }

  private resolveCategory(requested: Category | null, allowCreate = false): {
    category: Category | null;
    customCategories?: Category[];
  } {
    if (requested === null) return { category: null };
    const existing = findCategory(this.categoryNames(), requested);
    if (existing) return { category: existing };
    if (!allowCreate) throw new Error("This category is no longer available.");
    const category = categoryName(requested);
    return { category, customCategories: [...this.data.customCategories, category] };
  }

  private setTaskCategory(task: Task, requested: Category | null, create: boolean): Promise<Category | null> {
    return this.enqueue(async () => {
      const { category, customCategories } = this.resolveCategory(requested, create);
      await this.updateTaskMetadata(task, { category }, { customCategories });
      return category;
    });
  }

  private resolveProject(choice: ProjectChoice): { projectId: string | null; projects?: Project[] } {
    if (choice === null) return { projectId: null };
    if (typeof choice === "string") {
      if (!this.data.projects.some(project => project.id === choice)) {
        throw new Error("This project is no longer available.");
      }
      return { projectId: choice };
    }
    const name = projectName(choice.name);
    const existing = this.data.projects.find(project => labelKey(project.name) === labelKey(name));
    if (existing) return { projectId: existing.id };
    let id: string;
    do { id = this.randomId("project"); } while (this.data.projects.some(project => project.id === id));
    return { projectId: id, projects: [...this.data.projects, { id, name }] };
  }

  private setTaskProject(task: Task, choice: ProjectChoice): Promise<string | null> {
    return this.enqueue(async () => {
      const { projectId, projects } = this.resolveProject(choice);
      await this.updateTaskMetadata(task, { projectId }, { projects });
      return projectId;
    });
  }

  private editorRevision(editor: Editor): number {
    return this.editorRevisions.get(editor) ?? 0;
  }

  private readEditorTasks(editor: Editor, path: string, source: string) {
    const indexed = this.index.notes.get(path);
    return editorTasks(editor, source, indexed && editorText(indexed.source) === source ? indexed.tasks : undefined);
  }

  private openTaskProjectPicker(editor: Editor, file: TFile, line: number): void {
    const path = file.path;
    const source = editor.getValue();
    const task = this.readEditorTasks(editor, path, source).find(task => task.line === line);
    if (!task) {
      new Notice("Progress Checker: Place the cursor on a Markdown task.");
      return;
    }
    if (task.isSubtask) {
      new Notice(`Progress Checker: ${SUBTASK_PROJECT_MESSAGE}`);
      return;
    }
    const disk = this.app.vault.read(file).then(editorText, () => null);
    const target: EditorTaskTarget = { editor, file, path, task, source, revision: this.editorRevision(editor), disk };
    const current = task.blockId ? this.data.tasks[stateKey(path, task.blockId)]?.projectId : undefined;
    const submit = (choice: ProjectChoice) => this.enqueue(() => this.assignEditorTaskProject(target, choice));
    new TaskProjectPicker(this.app, this.data.projects, current, choice => {
      if (choice === CREATE_PROJECT) {
        openProjectModal(this.app, () => this.data.projects, submit);
      } else {
        void submit(choice).catch(error => {
          new Notice(`Progress Checker: ${error instanceof Error ? error.message : "Could not assign the project."}`);
        });
      }
    }).open();
  }

  private async assignEditorTaskProject(target: EditorTaskTarget, choice: ProjectChoice): Promise<void> {
    const { editor, file, path, task: original } = target;
    const changed = "The source task changed. Run the command again.";
    const validateEditor = () => {
      const active = this.app.workspace.activeEditor;
      if (!this.loaded || active?.editor !== editor || active.file !== file ||
        file.path !== path || this.app.vault.getFileByPath(path) !== file ||
        !this.isTaskDestination(path, this.data.boardPath)) {
        throw new Error("The source editor changed. Run the command again.");
      }
    };
    const baseline = await target.disk;
    validateEditor();
    if (baseline === null) throw new Error("Could not read the source note. Run the command again.");
    const validateDisk = async () => {
      const { mtime, size } = file.stat;
      const current = editorText(await this.app.vault.read(file));
      validateEditor();
      const source = editor.getValue();
      if (mtime !== file.stat.mtime || size !== file.stat.size || (current !== baseline && current !== source)) {
        throw new Error("The source note changed on disk. Let Obsidian sync the editor and try again.");
      }
      // A second editor can have pending changes to the same note.
      this.app.workspace.iterateAllLeaves(leaf => {
        const view = leaf.view;
        if (view instanceof MarkdownView && view.getMode() === "source" && view.file === file &&
          view.editor !== editor && view.editor.getValue() !== current && view.editor.getValue() !== source) {
          throw new Error("Another editor has unsaved changes to this note.");
        }
      });
      return source;
    };

    const source = await validateDisk();
    const revision = this.editorRevision(editor);
    if (!original.blockId && (revision !== target.revision || source !== target.source)) throw new Error(changed);
    const tasks = this.readEditorTasks(editor, path, source);
    const matches = tasks.filter(task => original.blockId ? task.blockId === original.blockId : task.line === original.line);
    if (matches.length > 1) throw new Error("Multiple source tasks have the same block ID.");
    const task = matches[0];
    if (!task || task.blockId !== original.blockId) throw new Error(changed);
    if (task.isSubtask) throw new Error(SUBTASK_PROJECT_MESSAGE);

    const { projectId, projects } = this.resolveProject(choice);
    const old = task.blockId ? this.data.tasks[stateKey(path, task.blockId)] : undefined;
    if (old?.projectId === (projectId ?? undefined)) return;

    const blockId = task.blockId ?? this.makeBlockId(source);
    const key = stateKey(path, blockId);
    const state = { ...old };
    if (projectId) state.projectId = projectId;
    else delete state.projectId;
    const next = { ...this.data, projects: projects ?? this.data.projects, tasks: { ...this.data.tasks } };
    if (hasTaskState(state)) next.tasks[key] = state;
    else delete next.tasks[key];

    await this.persistTaskChange(next, async () => {
      if (await validateDisk() !== source || this.editorRevision(editor) !== revision || editor.getValue() !== source) {
        throw new Error(changed);
      }
      if (!task.blockId) {
        const line = task.anchorLine ?? task.line;
        const { ch, text } = taskIdInsertion(editor.getLine(line), blockId, task.anchorLine !== undefined);
        editor.replaceRange(text, { line, ch });
      }
      // Let Obsidian save the editor buffer and publish its matching metadata.
    });
  }

  private async updateTaskMetadata(
    task: Task,
    change: Change,
    registries: Partial<Pick<BoardData, "customCategories" | "projects">> = {},
  ): Promise<void> {
    try {
      await this.changeNote(task, change, registries);
    } catch (error) {
      const file = this.app.vault.getFileByPath(task.path);
      if (file) void this.index.read(file);
      throw error;
    }
  }

  private isTaskDestination(path: string, boardPath: string): boolean {
    return path !== boardPath && path !== this.data.boardPath;
  }

  private async createTask(draft: TaskDraft, boardPath: string): Promise<CreatedTask> {
    const title = taskTitle(draft.title);
    const { category, customCategories } = this.resolveCategory(draft.category, draft.createCategory);
    const { projectId, projects } = this.resolveProject(draft.project);
    const path = draft.destination?.path ?? DEFAULT_INBOX;
    if (!this.isTaskDestination(path, boardPath)) {
      throw new Error("Choose a note other than the board.");
    }

    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing && !(existing instanceof TFile)) {
      throw new Error("The inbox path is already a folder. Choose another note.");
    }
    const file = existing instanceof TFile ? existing : null;
    if (draft.destination && file !== draft.destination) {
      throw new Error("The selected note is no longer available. Choose another note.");
    }

    const current = file ? await this.app.vault.read(file) : "";
    if (file) this.validateSource(file, path, current, current);
    const blockId = this.makeBlockId(current);
    const content = appendTask(current, title, blockId);
    const next = category || projectId ? {
      ...this.data,
      customCategories: customCategories ?? this.data.customCategories,
      projects: projects ?? this.data.projects,
      tasks: {
        ...this.data.tasks,
        [stateKey(path, blockId)]: { category: category ?? undefined, projectId: projectId ?? undefined },
      },
    } : undefined;

    await this.persistTaskChange(next, async () => {
      if (file) {
        await this.app.vault.process(file, source => {
          this.validateSource(file, path, source, current);
          return content;
        });
      } else {
        await this.app.vault.create(path, content);
      }
    });
    return { path, blockId, category, projectId: projectId ?? undefined };
  }

  private moveTask(task: Task, status: Status): Promise<boolean> {
    return this.enqueue(() => this.updateTaskMetadata(task, { status })).then(() => true).catch(error => {
      new Notice(`Progress Checker: ${error instanceof Error ? error.message : "Could not move the task."}`);
      return false;
    });
  }

  private async createSubtask(parent: Task, input: string): Promise<void> {
    const title = taskTitle(input);
    const file = this.app.vault.getFileByPath(parent.path);
    const note = this.index.notes.get(parent.path);
    if (!file || note?.byKey.get(parent.key) !== parent) throw new SourceChangedError("The source task changed.");
    if (taskStatus(parent, this.stateFor(parent)) === "done") throw new Error("Restart the task first.");
    const id = this.makeBlockId(note.source);
    const updated = insertSubtask(note.source, note.metadata, parent, title, id);
    if (!containsNewSubtask(editorText(updated), parent.line, id)) {
      throw new Error("This list cannot be extended here. Add the subtask in the source note.");
    }
    await this.app.vault.process(file, current => {
      this.validateSource(file, parent.path, current, note.source);
      return updated;
    });
  }

  private linkedNoteFolder(projectId: string): string {
    const project = this.data.projects.find(item => item.id === projectId);
    return project?.notesFolder ?? defaultNotesFolder(project?.name);
  }

  private async setLinkedNoteFolder(id: string, folder: TFolder): Promise<void> {
    const project = this.data.projects.find(item => item.id === id);
    const path = folder.path === "/" ? "" : folder.path;
    if (!project || (path && this.app.vault.getAbstractFileByPath(path) !== folder)) {
      throw new Error("The project or folder is no longer available.");
    }
    if (project.notesFolder === path) return;
    const next = { ...this.data, projects: this.data.projects.map(item => item === project
      ? { ...item, notesFolder: path } : item) };
    await this.saveData(next);
    this.data = next;
    this.notify();
  }

  private validateLinkedNoteChange(task: Task, expected: string | undefined): void {
    if (task.parentKey) throw new Error("Only top-level tasks can link a note.");
    if (this.stateFor(task)?.linkedNotePath !== expected) {
      throw new Error("The linked note changed. Reopen the menu and try again.");
    }
  }

  private async linkNote(task: Task, file: TFile | null, expected: string | undefined): Promise<void> {
    this.validateLinkedNoteChange(task, expected);
    if (file && (file.path === task.path || file.extension.toLowerCase() !== "md" ||
        this.app.vault.getFileByPath(file.path) !== file)) {
      throw new Error("Choose an available Markdown note other than the task's source.");
    }
    await this.updateTaskMetadata(task, { linkedNotePath: file?.path ?? null });
  }

  private async ensureNoteFolder(folder: string): Promise<void> {
    if (!folder) return;
    if (!isVaultPath(folder)) throw new Error("Choose a folder in this vault.");
    let path = "";
    for (const part of folder.split("/")) {
      path = path ? path + "/" + part : part;
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`A file already exists at ${path}.`);
      try {
        await this.app.vault.createFolder(path);
      } catch (error) {
        if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) throw error;
      }
    }
  }

  private async createLinkedNote(task: Task, folder: string, name: string, expected: string | undefined): Promise<TFile> {
    this.validateLinkedNoteChange(task, expected);
    const source = this.app.vault.getFileByPath(task.path);
    const note = this.index.notes.get(task.path);
    if (!source || note?.byKey.get(task.key) !== task) throw new SourceChangedError("The task list changed. Try again.");
    if (task.blockId && note.tasks.filter(item => item.blockId === task.blockId).length > 1) {
      throw new Error("Multiple source tasks have the same block ID.");
    }
    this.validateSource(source, task.path, await this.app.vault.read(source), note.source);
    const path = linkedNotePath(folder, name);
    await this.ensureNoteFolder(folder);
    if (this.app.vault.getAbstractFileByPath(path) || await this.app.vault.adapter.exists(path)) {
      throw new Error("This path already exists. Choose a different note name.");
    }
    this.validateSource(source, task.path, await this.app.vault.read(source), note.source);
    const created = await this.app.vault.create(path, "");
    try {
      await this.linkNote(task, created, expected);
    } catch (error) {
      throw new Error(`Created ${created.path}. Use the linked note menu to attach it. ${error instanceof Error ? error.message : ""}`.trim());
    }
    return created;
  }

  private scheduleSubtaskSync(path: string, indexed: NoteTasks): void {
    if (!indexed.children.size || this.pendingSubtaskSync.has(path)) return;
    this.pendingSubtaskSync.add(path);
    void this.enqueue(async () => {
      this.pendingSubtaskSync.delete(path);
      const file = this.app.vault.getFileByPath(path);
      const note = this.index.notes.get(path);
      if (!file || !note?.children.size) return;
      const changes = subtaskSync(note, task => this.stateFor(task));
      await this.applyNoteChanges(file, path, note, Array.from(changes, ([task, status]) => [task, { status }]));
    }).catch(error => {
      if (this.loaded && !(error instanceof SourceChangedError)) this.report("Could not sync subtasks", error);
    });
  }

  private async changeNote(
    task: Task,
    change: Change,
    registries: Partial<Pick<BoardData, "customCategories" | "projects">> = {},
  ): Promise<void> {
    const { path } = task;
    const file = this.app.vault.getFileByPath(path);
    const note = this.index.notes.get(path);
    if (!file || note?.byKey.get(task.key) !== task) {
      throw new SourceChangedError("The task list changed. Try again.");
    }
    const changes: [Task, Change][] = "status" in change
      ? Array.from(subtaskMove(note, task, change.status, item => this.stateFor(item)),
        ([affected, status]) => [affected, { status }])
      : [[task, change]];
    await this.applyNoteChanges(file, path, note, changes, registries);
  }

  private async applyNoteChanges(
    file: TFile,
    path: string,
    note: NoteTasks,
    changes: [Task, Change][],
    registries: Partial<Pick<BoardData, "customCategories" | "projects">> = {},
  ): Promise<void> {
    if (!changes.length) return;
    const counts = new Map<string, number>();
    for (const { blockId } of note.tasks) {
      if (blockId) counts.set(blockId, (counts.get(blockId) ?? 0) + 1);
    }

    const previous = this.data;
    const next: BoardData = {
      ...previous,
      customCategories: registries.customCategories ?? previous.customCategories,
      projects: registries.projects ?? previous.projects,
      tasks: { ...previous.tasks },
    };
    const edits: LineEdit[] = [];
    let stateChanged = Boolean(registries.customCategories || registries.projects);
    for (const [task, change] of changes) {
      const old = this.stateFor(task);
      const state = { ...old };
      let marker = task.marker;

      if ("status" in change) {
        const target = change.status;
        if (taskStatus(task, old) !== target) marker = target === "done" ? "x" : " ";
        if (target === "progress") state.progress = true;
        else delete state.progress;
      } else if ("category" in change) {
        if (old?.category === (change.category ?? undefined)) continue;
        if (change.category) state.category = change.category;
        else delete state.category;
      } else if ("projectId" in change) {
        if (old?.projectId === (change.projectId ?? undefined)) continue;
        if (change.projectId) state.projectId = change.projectId;
        else delete state.projectId;
      } else {
        if (old?.linkedNotePath === (change.linkedNotePath ?? undefined)) continue;
        if (change.linkedNotePath) state.linkedNotePath = change.linkedNotePath;
        else delete state.linkedNotePath;
      }

      if (task.blockId && (counts.get(task.blockId) ?? 0) > 1) {
        throw new Error("Multiple source tasks have the same block ID.");
      }
      const needsId = !task.blockId && hasTaskState(state);
      const newBlockId = needsId ? this.makeBlockId(note.source) : undefined;
      const blockId = task.blockId ?? newBlockId;
      if (blockId && (state.progress !== old?.progress || state.category !== old?.category ||
        state.projectId !== old?.projectId || state.linkedNotePath !== old?.linkedNotePath)) {
        const key = stateKey(path, blockId);
        if (hasTaskState(state)) next.tasks[key] = state;
        else delete next.tasks[key];
        stateChanged = true;
      }
      if (newBlockId || marker !== task.marker) edits.push({ task, marker, newBlockId });
    }

    if (!edits.length && !stateChanged) return;
    if (stateChanged) {
      const latest = await this.app.vault.read(file);
      this.validateSource(file, path, latest, note.source);
    }
    await this.persistTaskChange(stateChanged ? next : undefined, async () => {
      if (!edits.length) {
        this.validateSource(file, path, await this.app.vault.read(file), note.source);
        return;
      }
      let clearExpectedEdit: (() => void) | undefined;
      try {
        const source = await this.app.vault.process(file, current => {
          this.validateSource(file, path, current, note.source);
          const updated = editTaskLines(current, edits);
          clearExpectedEdit = this.index.expectLineEdit(path, current, updated);
          return updated;
        });
        await this.index.acceptLineEdit(file, note, source);
      } finally {
        clearExpectedEdit?.();
      }
    });
  }

  private async persistTaskChange(next: BoardData | undefined, write: () => Promise<void>): Promise<void> {
    const previous = this.data;
    // Stage metadata first so a source write failure can restore the prior state.
    if (next) await this.saveData(next);
    try {
      await write();
    } catch (error) {
      if (next) {
        try {
          await this.saveData(previous);
        } catch (rollbackError) {
          this.report("Could not restore saved task metadata", rollbackError);
        }
      }
      throw error;
    }

    if (next) this.data = next;
    this.notify();
  }

  private validateSource(file: TFile, path: string, current: string, indexed: string): void {
    if (file.path !== path || this.app.vault.getFileByPath(path) !== file || current !== indexed) {
      throw new SourceChangedError("The source note changed. Try again after it syncs.");
    }
    this.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (
        view instanceof MarkdownView && view.file === file && view.getMode() === "source" &&
        view.editor.getValue() !== editorText(current)
      ) {
        throw new SourceChangedError("The source note has unsaved edits.");
      }
    });
  }

  private makeBlockId(source: string): string {
    let id: string;
    do { id = this.randomId("pc"); } while (source.includes(id));
    return id;
  }

  private randomId(prefix: string): string {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return prefix + "-" + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  private onRename(file: TAbstractFile, oldPath: string): void {
    const newPath = file.path;
    const folder = file instanceof TFolder;
    if (this.index.started) {
      if (file instanceof TFile) this.index.move(oldPath, file);
      else if (folder) {
        for (const note of this.app.vault.getMarkdownFiles()) {
          if (note.path.startsWith(newPath + "/")) {
            this.index.move(oldPath + note.path.slice(newPath.length), note);
          }
        }
      }
    }
    void this.enqueue(() => this.remapPaths(oldPath, folder, newPath))
      .catch(error => this.report("Could not update metadata after a rename", error));
  }

  private onDelete(file: TAbstractFile): void {
    const path = file.path;
    const folder = file instanceof TFolder;
    for (const indexed of this.index.notes.keys()) {
      if (indexed === path || (folder && indexed.startsWith(path + "/"))) this.index.remove(indexed);
    }
    void this.enqueue(() => this.remapPaths(path, folder))
      .catch(error => this.report("Could not remove metadata for a deleted note", error));
  }

  private async remapPaths(path: string, folder: boolean, destination?: string): Promise<void> {
    const matches = (entry: string) => entry === path || (folder && entry.startsWith(path + "/"));
    const movedPath = (entry: string) => destination + entry.slice(path.length);
    const previous = this.data;
    const next: BoardData = { ...previous, tasks: {} };
    let changed = false;
    let missingLink = false;
    for (const [key, state] of Object.entries(previous.tasks)) {
      const [taskPath, id] = JSON.parse(key) as [string, string];
      const sourceMoved = matches(taskPath);
      if (sourceMoved) {
        changed = true;
        if (!destination) continue;
      }
      const nextKey = sourceMoved ? stateKey(movedPath(taskPath), id) : key;
      const link = state.linkedNotePath;
      if (link && matches(link)) {
        if (destination) {
          next.tasks[nextKey] = { ...state, linkedNotePath: movedPath(link) };
          changed = true;
          continue;
        }
        missingLink = true;
      }
      next.tasks[nextKey] = state;
    }
    if (folder && destination) {
      const projects = previous.projects.map(project => {
        const notesFolder = project.notesFolder ?? defaultNotesFolder(project.name);
        return matches(notesFolder) ? { ...project, notesFolder: movedPath(notesFolder) } : project;
      });
      if (projects.some((project, index) => project !== previous.projects[index])) {
        next.projects = projects;
        changed = true;
      }
    }
    if (matches(previous.boardPath)) {
      next.boardPath = destination ? movedPath(previous.boardPath) : DEFAULT_BOARD;
      changed = true;
    }
    if (!changed) {
      if (missingLink) this.notify();
      return;
    }
    await this.saveData(next);
    this.data = next;
    this.index.remove(next.boardPath);
    this.notify();
  }
}
