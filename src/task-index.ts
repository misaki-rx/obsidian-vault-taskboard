import type { App, CachedMetadata, TFile } from "obsidian";
import { collectTasks, type NoteTasks, type Task } from "./model";
import { taskChildren } from "./subtasks";

const READ_BATCH_SIZE = 20;

export class TaskIndex {
  readonly notes = new Map<string, NoteTasks>();
  loading = true;
  failedReads = 0;
  started = false;
  private stopped = false;
  private readonly pending = new Map<string, symbol>();
  private readonly metadataUpdates = new Map<TFile, symbol>();
  private readonly expectedEdits = new Map<string, { before: string; after: string }>();

  constructor(
    private readonly app: App,
    private readonly excluded: (path: string) => boolean,
    private readonly notify: () => void,
    private readonly indexed?: (path: string, note: NoteTasks) => void,
  ) {}

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    await this.scan(true);
  }

  async refresh(): Promise<void> {
    if (!this.started || this.loading || this.stopped) return;
    this.loading = true;
    this.failedReads = 0;
    this.notify();
    await this.scan(false);
  }

  private async scan(skipIndexed: boolean): Promise<void> {
    const files = this.app.vault.getMarkdownFiles();
    for (let offset = 0; offset < files.length && !this.stopped; offset += READ_BATCH_SIZE) {
      const batch = files.slice(offset, offset + READ_BATCH_SIZE)
        .filter(file => !skipIndexed || !this.notes.has(file.path));
      await Promise.all(batch.map(file => this.read(file)));
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    this.loading = false;
    this.notify();
  }

  all(): Task[] {
    const tasks: Task[] = [];
    for (const note of this.notes.values()) {
      for (const task of note.tasks) tasks.push(task);
    }
    return tasks;
  }

  expectLineEdit(path: string, before: string, after: string): () => void {
    const expected = { before, after };
    this.expectedEdits.set(path, expected);
    return () => {
      if (this.expectedEdits.get(path) === expected) this.expectedEdits.delete(path);
    };
  }

  async acceptLineEdit(file: TFile, before: NoteTasks, source: string): Promise<void> {
    const path = file.path;
    const { mtime, size } = file.stat;
    try {
      const current = await this.app.vault.read(file);
      if (current === source && file.stat.mtime === mtime && file.stat.size === size &&
          file.path === path && this.app.vault.getFileByPath(path) === file &&
          this.notes.get(path) === before) {
        this.accept(file, source, before.metadata);
      }
    } catch {
      // A verified metadata event can still publish the written note.
    }
  }

  async acceptMetadata(file: TFile, source: string, metadata: CachedMetadata): Promise<void> {
    const path = file.path;
    const matchesFile = () => !this.stopped && file.path === path && !this.excluded(path) &&
      this.app.vault.getFileByPath(path) === file && this.app.metadataCache.getFileCache(file) === metadata;
    if (!matchesFile()) return;
    if (!this.notes.has(path) && !metadata.listItems?.some(item => item.task !== undefined)) return;
    const update = Symbol();
    this.metadataUpdates.set(file, update);
    const isCurrent = () => this.metadataUpdates.get(file) === update && matchesFile();
    try {
      if (this.notes.get(path)?.source === source) {
        this.accept(file, source, metadata);
        return;
      }
      // The vault can change while this read is in flight. Retry the newest event against
      // a stable file revision, without treating an optimistic board index as authoritative.
      while (isCurrent()) {
        const { mtime, size } = file.stat;
        const current = await this.app.vault.read(file);
        if (!isCurrent()) return;
        if (file.stat.mtime !== mtime || file.stat.size !== size) continue;
        if (current === source) this.accept(file, source, metadata);
        return;
      }
    } catch {
      if (isCurrent()) console.warn("Progress Checker could not verify a note update");
    } finally {
      if (this.metadataUpdates.get(file) === update) this.metadataUpdates.delete(file);
    }
  }

  accept(file: TFile, source: string, metadata: CachedMetadata): void {
    const path = file.path;
    this.pending.delete(path);
    if (this.stopped || this.excluded(path)) {
      this.remove(path);
      return;
    }
    const last = this.notes.get(path);
    if (last?.source === source && last.metadata === metadata) {
      this.indexed?.(path, last);
      return;
    }

    let tasks = collectTasks(path, source, metadata);
    const expected = this.expectedEdits.get(path);
    // Keep queued clicks valid across our own line edits, but invalidate them after external edits.
    if (last && (last.source === source || (expected?.before === last.source && expected.after === source))) {
      const previousByLine = new Map(last.tasks.map(task => [task.line, task]));
      tasks = tasks.map(task => {
        const previous = previousByLine.get(task.line);
        return previous && previous.title === task.title && previous.details === task.details &&
          previous.marker === task.marker && previous.blockId === task.blockId &&
          previous.anchorLine === task.anchorLine && previous.parentKey === task.parentKey ? previous : task;
      });
    }
    if (tasks.length) {
      const note = { source, metadata, tasks, byKey: new Map(tasks.map(task => [task.key, task])), children: taskChildren(tasks) };
      this.notes.set(path, note);
      this.notify();
      this.indexed?.(path, note);
    } else {
      this.remove(path);
    }
  }

  async read(file: TFile): Promise<void> {
    const path = file.path;
    if (this.stopped || this.excluded(path) || file.extension !== "md") return;
    if (this.app.vault.getFileByPath(path) !== file || this.metadataUpdates.has(file)) return;
    const metadata = this.app.metadataCache.getFileCache(file);
    if (!metadata) return;
    if (!metadata.listItems?.some(item => item.task !== undefined)) {
      this.remove(path);
      return;
    }

    const token = Symbol();
    const modified = file.stat.mtime;
    this.pending.set(path, token);
    try {
      const source = await this.app.vault.cachedRead(file);
      const indexed = this.notes.get(path);
      if (
        this.pending.get(path) === token &&
        file.path === path &&
        file.stat.mtime === modified &&
        !this.metadataUpdates.has(file) &&
        (indexed?.metadata !== metadata || indexed.source === source) &&
        this.app.metadataCache.getFileCache(file) === metadata
      ) {
        this.accept(file, source, metadata);
      }
    } catch (error) {
      if (this.pending.get(path) === token) {
        this.failedReads += 1;
        this.notify();
        console.warn("Progress Checker could not read a note", error);
      }
    } finally {
      if (this.pending.get(path) === token) this.pending.delete(path);
    }
  }

  remove(path: string): void {
    this.pending.delete(path);
    if (this.notes.delete(path)) this.notify();
  }

  move(oldPath: string, file: TFile): void {
    this.metadataUpdates.delete(file);
    const note = this.notes.get(oldPath);
    this.remove(oldPath);
    if (note) this.accept(file, note.source, note.metadata);
    void this.read(file);
  }

  stop(): void {
    this.stopped = true;
    this.pending.clear();
    this.metadataUpdates.clear();
    this.expectedEdits.clear();
    this.notes.clear();
  }
}
