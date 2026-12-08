const invalidName = /[\\/:*?"<>|#\[\]^\u0000-\u001f\u007f]/g;
const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;

function cleanName(name: string): string {
  const clean = name.normalize("NFC").replace(invalidName, "-").replace(/^[.\s]+|[.\s]+$/g, "");
  return reservedName.test(clean) ? "_" + clean : clean;
}

export function defaultNotesFolder(projectName?: string): string {
  return `Task Notes/${projectName ? cleanName(projectName) || "Project" : "No Project"}`;
}

export function suggestedNoteName(title: string, folder: string, exists: (path: string) => boolean): string {
  const clean = cleanName(title);
  const characters = segmenter ? segmenter.segment(clean) : clean;
  const start: string[] = [];
  for (const character of characters) {
    start.push(typeof character === "string" ? character : character.segment);
    if (start.length === 10) break;
  }
  const base = cleanName(start.join("").replace(/(?:\.md[.\s]*)+$/i, "")) || "Task";
  let name = base;
  for (let i = 2; exists(linkedNotePath(folder, name)); i += 1) name = `${base} - ${i}`;
  return name;
}

export function linkedNotePath(folder: string, input: string): string {
  const name = input.trim().replace(/\.md$/i, "");
  if (!name || cleanName(name) !== name.normalize("NFC")) {
    throw new Error("Enter a valid note name without special characters or trailing dots.");
  }
  return (folder ? folder + "/" : "") + name.normalize("NFC") + ".md";
}

export function isVaultPath(value: unknown): value is string {
  return typeof value === "string" && value.split("/").every(part =>
    part.length > 0 && part !== "." && part !== ".." && !/[\\\u0000-\u001f\u007f]/.test(part));
}
