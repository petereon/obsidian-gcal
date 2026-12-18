const ID = /^evt-[a-z2-7]{8}$/;
const INLINE = /\[event::\s*(evt-[a-z2-7]{8})\s*\]/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// equal-length backtick runs delimit a span; neither run may touch further backticks
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

function stripCode(text: string): string {
  const out: string[] = [];
  let fence: string | null = null; // the opening run, e.g. "```" or "~~~~"
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const close = line.match(/^ {0,3}(`+|~+)\s*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = open[1];
      continue;
    }
    out.push(line.replace(CODE_SPAN, " "));
  }
  return out.join("\n");
}

export function parseInlineRefs(text: string): string[] {
  const ids = new Set<string>();
  for (const m of stripCode(text).matchAll(INLINE)) ids.add(m[1]);
  return [...ids];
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

  constructor(private resolve: (id: string) => string | undefined) {}

  setNote(path: string, ids: string[]): void {
    if (ids.length) this.notes.set(path, [...new Set(ids)]);
    else this.notes.delete(path);
  }

  removeNote(path: string): void {
    this.notes.delete(path);
  }

  renameNote(from: string, to: string): void {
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
