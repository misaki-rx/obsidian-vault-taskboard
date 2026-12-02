import { FuzzySuggestModal, type App, type FuzzyMatch } from "obsidian";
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

export class TaskProjectPicker extends FuzzySuggestModal<ProjectOption> {
  constructor(
    app: App,
    private readonly projects: readonly Project[],
    private readonly current: string | undefined,
    private readonly choose: (choice: ProjectOption["choice"]) => void,
  ) {
    super(app);
    this.setPlaceholder("Search projects");
    this.inputEl.setAttribute("aria-label", "Search projects");
    this.setInstructions([
      { command: "↑ ↓", purpose: "navigate" },
      { command: "↵", purpose: "select" },
      { command: "esc", purpose: "close" },
    ]);
  }

  getItems(): ProjectOption[] {
    return [
      ...this.projects.map(project => ({ label: project.name, choice: project.id })),
      { label: NO_PROJECT, choice: null },
      { label: "+ Project", choice: CREATE_PROJECT },
    ];
  }

  getItemText(option: ProjectOption): string {
    return option.label;
  }

  renderSuggestion(match: FuzzyMatch<ProjectOption>, el: HTMLElement): void {
    super.renderSuggestion(match, el);
    if ((match.item.choice ?? undefined) === this.current) {
      el.createSpan({ cls: "pc-current-project", text: " (current)" });
    }
  }

  onChooseItem(option: ProjectOption): void {
    this.choose(option.choice);
  }
}
