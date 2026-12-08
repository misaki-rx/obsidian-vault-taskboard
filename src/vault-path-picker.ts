import { FuzzySuggestModal, type App, type TAbstractFile } from "obsidian";

export class VaultPathPicker<T extends TAbstractFile> extends FuzzySuggestModal<T> {
  constructor(
    app: App,
    private readonly entries: T[],
    placeholder: string,
    private readonly choose: (entry: T) => void,
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  getItems(): T[] {
    return this.entries;
  }

  getItemText(entry: T): string {
    return entry.path === "/" ? "/ (Vault root)" : entry.path;
  }

  onChooseItem(entry: T): void {
    this.choose(entry);
  }
}
