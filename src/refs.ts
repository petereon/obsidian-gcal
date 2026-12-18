const ID = /^evt-[a-z2-7]{8}$/;
const INLINE = /\[event::\s*(evt-[a-z2-7]{8})\s*\]/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// equal-length backtick runs delimit a span; neither run may touch further backticks
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

// One entry per input line (dropped fence lines become ""), so indexes match the original text.
function stripCodeLines(text: string): string[] {
  const out: string[] = [];
  let fence: string | null = null; // the opening run, e.g. "```" or "~~~~"
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const close = line.match(/^ {0,3}(`+|~+)\s*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      out.push("");
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = open[1];
      out.push("");
      continue;
    }
    out.push(line.replace(CODE_SPAN, " "));
  }
  return out;
}

const stripCode = (text: string): string => stripCodeLines(text).join("\n");

export function parseInlineRefs(text: string): string[] {
  const ids = new Set<string>();
  for (const m of stripCode(text).matchAll(INLINE)) ids.add(m[1]);
  return [...ids];
}

export type TaskRef = { id: string; line: number; text: string; done: boolean };

const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+(.*)$/;
// matches a code span (kept) or a ref marker (dropped), so markers inside code stay in the text
const SPAN_OR_REF = new RegExp(`${CODE_SPAN.source}|${INLINE.source}`, "g");

/** Checkbox list items tied to events: by inline `[event:: id]` on the line, or all of them when the note itself is (`noteIds`). */
export function parseTaskRefs(text: string, noteIds: string[] = []): TaskRef[] {
  const raw = text.split(/\r?\n/);
  const tasks: TaskRef[] = [];
  stripCodeLines(text).forEach((code, line) => {
    const m = code.match(TASK);
    if (!m) return;
    // a line whose raw form is not a list item is not a task, even if stripping code made it look like one
    const body = raw[line].match(TASK)?.[2];
    if (body === undefined) return;
    const ids = new Set([...noteIds, ...[...m[2].matchAll(INLINE)].map((r) => r[1])]);
    if (!ids.size) return;
    const label = body.replace(SPAN_OR_REF, (all, ticks) => (ticks ? all : "")).replace(/\s+/g, " ").trim();
    for (const id of ids) tasks.push({ id, line, text: label, done: m[1] !== " " });
  });
  return tasks;
}

export function frontmatterRefs(fm: Record<string, unknown> | undefined): string[] {
  const ids = new Set<string>();
  for (const key of ["event", "events"]) {
    const v = fm?.[key];
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x === "string" && ID.test(x.trim())) ids.add(x.trim());
    }
  }
  return [...ids];
}

/** Backlink index. Stores raw IDs per note; resolves to canonical IDs at query time. */
export class RefIndex {
  private notes = new Map<string, string[]>();
  private tasks = new Map<string, TaskRef[]>();

  constructor(private resolve: (id: string) => string | undefined) {}

  setNote(path: string, ids: string[], tasks: TaskRef[] = []): void {
    if (ids.length) this.notes.set(path, [...new Set(ids)]);
    else this.notes.delete(path);
    if (tasks.length) this.tasks.set(path, [...tasks]);
    else this.tasks.delete(path);
  }

  removeNote(path: string): void {
    this.notes.delete(path);
    this.tasks.delete(path);
  }

  renameNote(from: string, to: string): void {
    const tasks = this.tasks.get(from);
    if (tasks) {
      this.tasks.delete(from);
      this.tasks.set(to, tasks);
    }
    const ids = this.notes.get(from);
    if (!ids) return;
    this.notes.delete(from);
    this.notes.set(to, ids);
  }

  /** Resolution happens per query, so there is nothing cached to re-resolve. */
  refresh(): void {}

  notesFor(canonicalId: string): string[] {
    const paths: string[] = [];
    for (const [path, ids] of this.notes) {
      if (ids.some((id) => this.resolve(id) === canonicalId)) paths.push(path);
    }
    return paths.sort();
  }

  tasksFor(canonicalId: string): { path: string; task: TaskRef }[] {
    const out: { path: string; task: TaskRef }[] = [];
    for (const [path, tasks] of this.tasks) {
      for (const task of tasks) if (this.resolve(task.id) === canonicalId) out.push({ path, task });
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.task.line - b.task.line));
  }

  hasTasks(canonicalId: string): boolean {
    for (const tasks of this.tasks.values()) if (tasks.some((t) => this.resolve(t.id) === canonicalId)) return true;
    return false;
  }

  dangling(): { id: string; paths: string[] }[] {
    const byId = new Map<string, string[]>();
    for (const [path, ids] of this.notes) {
      for (const id of ids) {
        if (this.resolve(id) === undefined) byId.set(id, [...(byId.get(id) ?? []), path]);
      }
    }
    return [...byId]
      .map(([id, paths]) => ({ id, paths: paths.sort() }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
