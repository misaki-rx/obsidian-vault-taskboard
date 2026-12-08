import { Modal, Setting, type App, type TFolder } from "obsidian";
import { linkedNotePath, suggestedNoteName } from "./linked-note";
import { VaultPathPicker } from "./vault-path-picker";

export function folderPath(folder: TFolder): string {
  return folder.path === "/" ? "" : folder.path;
}

export class LinkedNoteModal extends Modal {
  constructor(
    app: App,
    private readonly taskTitle: string,
    private readonly initialFolder: string,
    private readonly replacing: boolean,
    private readonly folders: () => TFolder[],
    private readonly exists: (path: string) => boolean,
    private readonly create: (folder: string, name: string) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(this.replacing ? "Replace with new note" : "Create linked note");
    let folder = this.initialFolder;
    const form = this.contentEl.createEl("form", { cls: "pc-new-task-form" });
    const name = new Setting(form).setName("Note name").controlEl.createEl("input", {
      attr: { type: "text", "aria-label": "Note name", required: "" },
    });
    name.value = suggestedNoteName(this.taskTitle, folder, this.exists);
    const location = new Setting(form).setName("Folder");
    const choose = location.controlEl.createEl("button", { text: "Choose folder", attr: { type: "button" } });
    const preview = form.createDiv({ cls: "pc-linked-note-preview", attr: { "aria-live": "polite" } });
    const error = form.createDiv({ cls: "pc-new-task-error", attr: { role: "alert" } });
    const actions = new Setting(form);
    const cancel = actions.controlEl.createEl("button", { text: "Cancel", attr: { type: "button" } });
    const submit = actions.controlEl.createEl("button", {
      cls: "mod-cta", text: this.replacing ? "Create and replace" : "Create note", attr: { type: "submit" },
    });
    const updatePreview = () => {
      location.setDesc(folder || "/");
      try {
        preview.textContent = linkedNotePath(folder, name.value);
      } catch {
        preview.textContent = "";
      }
    };
    updatePreview();
    name.addEventListener("input", () => {
      error.textContent = "";
      updatePreview();
    });
    choose.addEventListener("click", () => {
      new VaultPathPicker(this.app, this.folders(), "Search folders…", selected => {
        const isSuggested = name.value === suggestedNoteName(this.taskTitle, folder, this.exists);
        folder = folderPath(selected);
        if (isSuggested) name.value = suggestedNoteName(this.taskTitle, folder, this.exists);
        error.textContent = "";
        updatePreview();
      }).open();
    });
    cancel.addEventListener("click", () => this.close());
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      name.disabled = choose.disabled = submit.disabled = cancel.disabled = true;
      error.textContent = "";
      try {
        await this.create(folder, name.value);
        this.close();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : "Could not create the linked note.";
      } finally {
        name.disabled = choose.disabled = submit.disabled = cancel.disabled = false;
      }
    });
    name.focus();
    name.select();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
