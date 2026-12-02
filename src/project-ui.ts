import { Modal, prepareFuzzySearch, renderResults, type App } from "obsidian";
import { NameModal } from "./category-ui";
import { labelKey, projectName, type Project, type ProjectChoice } from "./model";

export const ALL_PROJECTS = "*";
export const CREATE_PROJECT = "+";
export const DRAFT_PROJECT = "?";
export const NO_PROJECT = "No project";

export function fillProjects(
  select: HTMLSelectElement,
  projects: readonly Project[],
  mode: "filter" | "assign",
): void {
  const previous = select.selectedIndex < 0 ? undefined : select.value;
  select.replaceChildren();
  if (mode === "filter") select.createEl("option", { value: ALL_PROJECTS, text: "All projects" });
  select.createEl("option", { value: "", text: NO_PROJECT });
  for (const project of projects) select.createEl("option", { value: project.id, text: project.name });
  if (mode === "assign") select.createEl("option", { value: CREATE_PROJECT, text: "+ Project" });
  if (previous !== undefined && Array.from(select.options).some(option => option.value === previous)) {
    select.value = previous;
  } else select.selectedIndex = 0;
}

export function openProjectModal(
  app: App,
  projects: () => readonly Project[],
  submit: (choice: ProjectChoice) => void | Promise<void>,
): void {
  new NameModal(app, "project", () => projects().map(project => project.name), projectName, name => {
    const existing = projects().find(project => labelKey(project.name) === labelKey(name));
    return submit(existing?.id ?? { name });
  }).open();
}

type ProjectOption = { label: string; choice: string | null };

export class TaskProjectPicker extends Modal {
  constructor(
    app: App,
    private readonly projects: readonly Project[],
    private readonly current: string | undefined,
    private readonly choose: (choice: ProjectOption["choice"]) => void,
  ) {
    super(app);
  }

  open(): void {
    super.open();
    // Obsidian focuses the search input after onOpen returns.
    this.contentEl.querySelector<HTMLElement>(".pc-project-picker-list")?.focus({ preventScroll: true });
  }

  onOpen(): void {
    this.setTitle("Assign project");
    this.modalEl.addClass("pc-project-picker");
    const listId = "pc-task-project-options";
    const input = this.contentEl.createEl("input", {
      attr: {
        type: "text", placeholder: "Search projects", "aria-label": "Search projects",
        role: "combobox", "aria-controls": listId, "aria-expanded": "true", "aria-autocomplete": "list",
      },
    });
    const list = this.contentEl.createDiv({
      cls: "pc-project-picker-list",
      attr: { id: listId, tabindex: "0", role: "listbox", "aria-label": "Projects" },
    });
    const empty = this.contentEl.createDiv({ text: "No matching projects.", attr: { role: "status" } });
    this.contentEl.createDiv({
      cls: "pc-project-picker-keys",
      text: "j / k or ↑ / ↓ to move · / to search · Tab to list · Enter to select · Esc to close",
    });

    const options: ProjectOption[] = [
      ...this.projects.map(project => ({ label: project.name, choice: project.id })),
      { label: NO_PROJECT, choice: null },
      { label: "+ Project", choice: CREATE_PROJECT },
    ];
    let results: ProjectOption[] = [];
    let rows: HTMLElement[] = [];
    let active = -1;

    const highlight = (index: number) => {
      if (active >= 0) {
        rows[active].removeClass("is-selected");
        rows[active].setAttribute("aria-selected", "false");
      }
      active = index;
      const row = rows[active];
      if (row) {
        row.addClass("is-selected");
        row.setAttribute("aria-selected", "true");
        input.setAttribute("aria-activedescendant", row.id);
        list.setAttribute("aria-activedescendant", row.id);
        row.scrollIntoView({ block: "nearest" });
      } else {
        input.removeAttribute("aria-activedescendant");
        list.removeAttribute("aria-activedescendant");
      }
    };
    const select = (option: ProjectOption) => {
      this.close();
      this.choose(option.choice);
    };
    const render = (initial = false) => {
      const query = input.value.trim();
      const search = query ? prepareFuzzySearch(query) : null;
      const matches = options.map(option => ({ option, match: search?.(option.label) ?? null }));
      const visible = search
        ? matches.filter(({ match }) => match !== null).sort((a, b) => b.match!.score - a.match!.score)
        : matches;
      results = visible.map(({ option }) => option);
      active = -1;
      list.empty();
      rows = visible.map(({ option, match }, index) => {
        const row = list.createDiv({
          cls: "suggestion-item",
          attr: { id: `${listId}-${index}`, role: "option", "aria-selected": "false" },
        });
        if (match) renderResults(row, option.label, match);
        else row.setText(option.label);
        if ((option.choice ?? undefined) === this.current) row.createSpan({ text: " (current)" });
        row.addEventListener("click", () => select(option));
        return row;
      });
      empty.hidden = results.length > 0;
      const current = initial && this.current ? results.findIndex(option => option.choice === this.current) : -1;
      highlight(results.length ? Math.max(current, 0) : -1);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const inList = event.currentTarget === list;
      const { key } = event;
      if (inList && (key === "/" || (key === "Tab" && event.shiftKey))) {
        input.focus();
      } else if (!inList && key === "Tab" && !event.shiftKey) {
        list.focus();
      } else if (key === "ArrowDown" || key === "ArrowUp" || (inList && (key === "j" || key === "k"))) {
        const direction = key === "ArrowDown" || key === "j" ? 1 : -1;
        if (results.length) highlight((active + direction + results.length) % results.length);
      } else if (key === "Enter") {
        const option = results[active];
        if (option) select(option);
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };

    input.addEventListener("input", () => render());
    input.addEventListener("keydown", onKeyDown);
    list.addEventListener("keydown", onKeyDown);
    render(true);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
