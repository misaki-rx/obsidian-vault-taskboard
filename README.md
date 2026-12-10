# Vault Taskboard

Vault Taskboard brings Markdown checkboxes from across your Obsidian vault into one Kanban board with **To Do**, **In Progress**, and **Done** columns. Completing or reopening a task updates the checkbox in its source note.

![Project Penguin example board with tasks in To Do, In Progress, and Done](docs/images/project-penguin-kanban.png)

## Install

Requires Obsidian 1.5.7 or later. From a checkout of this repo, run `npm ci` and `npm run build`. Copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/progress-checker/` in your vault, then enable **Progress Checker** under **Settings → Community plugins**.

## Use the board

Run **Progress Checker: Open board** from the command palette. The plugin opens `Progress Check.md` in Reading view and creates it on first use.

- Click a checkbox in **To Do** or **Done** to move the task to **In Progress**. Drag a card by its handle or click the handle to choose a column.
- Assign or create categories from a card, then filter the board by category. Click the note name on a card to jump to the source task.
- Use a card's folder menu to assign or create a project. **All projects** groups tasks into collapsible panels. Select a project to focus on it, and use the category filter to narrow the results.
- Long project panels scroll independently. Scroll over the panel header or between panels to move through the note.
- Use **+ New task** to add a Markdown task to an existing note or to `Progress Inbox.md` by default.
- Use **+ Subtask** on a **To Do** or **In Progress** card to add a nested checkbox in the same note. The subtask counter expands the list. Subtasks stay with their parent project and can have their own categories.
- Starting a subtask moves its parent to **In Progress**. Finishing every subtask completes the parent, and reopening any subtask reopens the parent. Nested checkboxes edited in the source note follow the same rules.
- Each top-level task can link one note. Use the file icon next to the task title to attach an existing Markdown note or create one. A plus sign indicates an unlinked task, an accent-colored file indicates a linked note, and an exclamation mark indicates a missing file. Click the task title to open its linked note in a new tab. The file icon also lets you replace or remove a link while keeping the previous note in the vault.
- New linked notes start with a name based on the first 10 characters of the task title. Set a project's default destination with **Note folder** in its panel. Projects default to `Task Notes/<project>/`, and unassigned tasks default to `Task Notes/No Project/`.

To embed the board in another note, add this block and open the note in Reading view.

````markdown
```progress-check
```
````

The plugin stores categories, project assignments, and **In Progress** status in its own data and can add block IDs to source notes to keep track of those tasks.

## Assign a project while editing

Place the cursor on a Markdown checkbox in Live Preview or Source mode, then run **Progress Checker: Assign project to current task**. To bind a key, find the command under **Settings → Hotkeys**. In Vim mode you can run it from Normal mode.

The project list starts focused. Use **j/k** or the arrow keys to navigate. Press **/** to search and **Tab** to return to the filtered list. Press **Enter** to select an existing project, **+ Project**, or **No project**, and **Esc** to cancel. The command works with newly typed tasks before they appear on the board.
