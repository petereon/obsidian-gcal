import { expect, test } from "bun:test";
import { frontmatterRefs, parseInlineRefLines, parseInlineRefs, parseTaskRefs, RefIndex, refPreview, type TaskRef, toggleTaskLine } from "../src/refs";

test("inline refs: variants, dedupe, order", () => {
  expect(parseInlineRefs("a [event:: evt-aaaaaaaa] b [event::evt-bbbbbbbb ] c [event:: evt-aaaaaaaa]")).toEqual(["evt-aaaaaaaa", "evt-bbbbbbbb"]);
});

test("refs inside fenced or inline code are ignored", () => {
  expect(parseInlineRefs("```\n[event:: evt-aaaaaaaa]\n```\n`[event:: evt-bbbbbbbb]` [event:: evt-cccccccc]")).toEqual(["evt-cccccccc"]);
});

test("tilde fences, longer fences, unclosed fences and multi-backtick spans", () => {
  expect(parseInlineRefs("~~~\n[event:: evt-aaaaaaaa]\n~~~\n[event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
  expect(parseInlineRefs("````\n```\n[event:: evt-aaaaaaaa]\n```\n````\n[event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
  expect(parseInlineRefs("[event:: evt-aaaaaaaa]\n```\n[event:: evt-bbbbbbbb]")).toEqual(["evt-aaaaaaaa"]);
  expect(parseInlineRefs("``a ` [event:: evt-aaaaaaaa]`` [event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
});

test("malformed ids ignored", () => {
  expect(parseInlineRefs("[event:: evt-AAAA] [event:: Team sync] [event:: evt-aaaaaaaa1]")).toEqual([]);
});

test("frontmatter: string, list, both keys", () => {
  expect(frontmatterRefs({ event: "evt-aaaaaaaa", events: ["evt-bbbbbbbb"] })).toEqual(["evt-aaaaaaaa", "evt-bbbbbbbb"]);
  expect(frontmatterRefs(undefined)).toEqual([]);
});

test("frontmatter: trims, ignores non-strings and malformed, dedupes", () => {
  expect(frontmatterRefs({ events: [" evt-bbbbbbbb ", 3, null, "nope", "evt-aaaaaaaa"], event: "evt-aaaaaaaa" })).toEqual(["evt-aaaaaaaa", "evt-bbbbbbbb"]);
  expect(frontmatterRefs({ event: 5 })).toEqual([]);
});

test("index resolves merged ids to canonical; unknown ids are dangling", () => {
  const map: Record<string, string> = { "evt-aaaaaaaa": "evt-aaaaaaaa", "evt-oldoldol": "evt-aaaaaaaa" };
  const idx = new RefIndex((id) => map[id]);
  idx.setNote("n1.md", ["evt-oldoldol"]);
  idx.setNote("n2.md", ["evt-zzzzzzzz"]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["n1.md"]);
  expect(idx.dangling()).toEqual([{ id: "evt-zzzzzzzz", paths: ["n2.md"] }]);
});

test("notesFor and dangling are sorted and deduped; setNote replaces", () => {
  const idx = new RefIndex((id) => (id.startsWith("evt-a") ? "evt-aaaaaaaa" : undefined));
  idx.setNote("b.md", ["evt-aaaaaaaa", "evt-aaaaaaa2"]);
  idx.setNote("a.md", ["evt-aaaaaaaa"]);
  idx.setNote("c.md", ["evt-zzzzzzzz", "evt-yyyyyyyy"]);
  idx.setNote("d.md", ["evt-yyyyyyyy"]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["a.md", "b.md"]);
  expect(idx.dangling()).toEqual([
    { id: "evt-yyyyyyyy", paths: ["c.md", "d.md"] },
    { id: "evt-zzzzzzzz", paths: ["c.md"] },
  ]);
  idx.setNote("a.md", ["evt-yyyyyyyy"]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["b.md"]);
  idx.setNote("c.md", []);
  expect(idx.dangling()).toEqual([{ id: "evt-yyyyyyyy", paths: ["a.md", "d.md"] }]);
});

test("rename and remove", () => {
  const idx = new RefIndex((id) => (id === "evt-aaaaaaaa" ? id : undefined));
  idx.setNote("old.md", ["evt-aaaaaaaa", "evt-zzzzzzzz"]);
  idx.renameNote("old.md", "new.md");
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["new.md"]);
  expect(idx.dangling()).toEqual([{ id: "evt-zzzzzzzz", paths: ["new.md"] }]);
  idx.renameNote("missing.md", "other.md");
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["new.md"]);
  idx.removeNote("new.md");
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual([]);
  expect(idx.dangling()).toEqual([]);
});

test("refresh picks up newly resolvable ids", () => {
  const map: Record<string, string> = {};
  const idx = new RefIndex((id) => map[id]);
  idx.setNote("n.md", ["evt-bbbbbbbb"]);
  expect(idx.dangling()).toEqual([{ id: "evt-bbbbbbbb", paths: ["n.md"] }]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual([]);
  map["evt-bbbbbbbb"] = "evt-aaaaaaaa";
  idx.refresh();
  expect(idx.dangling()).toEqual([]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["n.md"]);
});

test("CRLF line endings: fences with and without info strings are stripped", () => {
  expect(parseInlineRefs("```\r\n[event:: evt-aaaaaaaa]\r\n```\r\n[event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
  expect(parseInlineRefs("```js\r\n[event:: evt-aaaaaaaa]\r\n```\r\n[event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
  expect(parseInlineRefs("~~~md\r\n[event:: evt-aaaaaaaa]\r\n~~~\r\n[event:: evt-bbbbbbbb]")).toEqual(["evt-bbbbbbbb"]);
});

const A = "evt-aaaaaaaa";
const B = "evt-bbbbbbbb";

test("tasks: inline ref on a checkbox line", () => {
  expect(parseTaskRefs(`- [ ] call vendor [event:: ${A}]`)).toEqual([{ id: A, line: 0, text: "call vendor", done: false }]);
  expect(parseTaskRefs(`- [x] done [event:: ${A}]`)[0].done).toBe(true);
  for (const marker of ["* [X]", "1. [ ]", "1) [ ]", "+ [ ]", "    - [ ]", "\t- [ ]"]) {
    expect(parseTaskRefs(`${marker} t [event:: ${A}]`).map((t) => t.id)).toEqual([A]);
  }
  expect(parseTaskRefs(`* [X] t [event:: ${A}]`)[0].done).toBe(true);
});

test("tasks: non-checkbox lines produce nothing", () => {
  expect(parseTaskRefs(`- plain [event:: ${A}]\n- [ ] no ref\npara [event:: ${A}]\n[ ] not a list [event:: ${A}]`)).toEqual([]);
});

test("tasks: two refs on a line, markers removed from text", () => {
  expect(parseTaskRefs(`- [ ] a [event:: ${A}]  b   [event:: ${B}]`)).toEqual([
    { id: A, line: 0, text: "a b", done: false },
    { id: B, line: 0, text: "a b", done: false },
  ]);
});

test("tasks: code ignored and line numbers stay original; CRLF", () => {
  const text = `intro\n\`\`\`\n- [ ] x [event:: ${A}]\n\`\`\`\n- [ ] after [event:: ${B}]\n- [ ] \`[event:: ${A}]\` span`;
  expect(parseTaskRefs(text)).toEqual([{ id: B, line: 4, text: "after", done: false }]);
  expect(parseTaskRefs(text.replace(/\n/g, "\r\n"))).toEqual([{ id: B, line: 4, text: "after", done: false }]);
});

test("tasks: invalid ids ignored", () => {
  expect(parseTaskRefs("- [ ] t [event:: evt-bad]")).toEqual([]);
});

test("tasks: note-level ids make every checkbox a task", () => {
  const text = `- [ ] one\n- bullet\n- [x] two\ntext\n1. [ ] three`;
  expect(parseTaskRefs(text, [A])).toEqual([
    { id: A, line: 0, text: "one", done: false },
    { id: A, line: 2, text: "two", done: true },
    { id: A, line: 4, text: "three", done: false },
  ]);
  expect(parseTaskRefs(`- [ ] x [event:: ${B}]`, [A]).map((t) => t.id)).toEqual([A, B]);
  expect(parseTaskRefs(`- [ ] x [event:: ${A}]`, [A])).toEqual([{ id: A, line: 0, text: "x", done: false }]);
  expect(parseTaskRefs("- [ ] x", [A, B]).map((t) => t.id)).toEqual([A, B]);
  expect(parseTaskRefs("```\n- [ ] x\n```", [A])).toEqual([]);
  expect(parseTaskRefs("- [ ] x", [])).toEqual([]);
});

const t = (id: string, line: number, text = "t"): TaskRef => ({ id, line, text, done: false });

test("index: tasksFor, alias resolution, hasTasks", () => {
  const map: Record<string, string> = { [A]: A, "evt-oldoldol": A };
  const idx = new RefIndex((id) => map[id]);
  const task = t("evt-oldoldol", 3);
  idx.setNote("a.md", ["evt-oldoldol"], [task]);
  expect(idx.tasksFor(A)).toEqual([{ path: "a.md", task }]);
  expect(idx.hasTasks(A)).toBe(true);
  expect(idx.hasTasks(B)).toBe(false);
  expect(idx.tasksFor(B)).toEqual([]);
});

test("index: tasks ordered by path then line; setNote replaces; remove and rename move them", () => {
  const idx = new RefIndex((id) => id);
  idx.setNote("b.md", [A], [t(A, 5), t(A, 1)]);
  idx.setNote("a.md", [A], [t(A, 9)]);
  expect(idx.tasksFor(A).map((x) => [x.path, x.task.line])).toEqual([["a.md", 9], ["b.md", 1], ["b.md", 5]]);
  idx.setNote("b.md", [A], [t(A, 2)]);
  expect(idx.tasksFor(A).map((x) => [x.path, x.task.line])).toEqual([["a.md", 9], ["b.md", 2]]);
  idx.renameNote("b.md", "c.md");
  expect(idx.tasksFor(A).map((x) => x.path)).toEqual(["a.md", "c.md"]);
  idx.removeNote("a.md");
  idx.setNote("c.md", [A]);
  expect(idx.hasTasks(A)).toBe(false);
  idx.setNote("d.md", [A], [t(A, 0)]);
  idx.removeNote("d.md");
  expect(idx.hasTasks(A)).toBe(false);
});

test("tasks: code span in the list prefix does not throw and is not a task", () => {
  for (const l of ["`a` - [ ] x", "`a`- [ ] x", "- `a` [ ] x"]) {
    expect(parseTaskRefs(`${l} [event:: ${A}]`)).toEqual([]);
    expect(parseTaskRefs(l, [A])).toEqual([]);
  }
  expect(parseTaskRefs(`- [ ] run \`x\` [event:: ${A}]`)).toEqual([{ id: A, line: 0, text: "run `x`", done: false }]);
});

test("index: hasTasks agrees with tasksFor; setNote copies tasks", () => {
  const map: Record<string, string> = { [A]: A, "evt-oldoldol": A };
  const idx = new RefIndex((id) => map[id]);
  const tasks = [t("evt-oldoldol", 1), t("evt-zzzzzzzz", 2)];
  idx.setNote("a.md", [], tasks);
  for (const id of [A, B, "evt-zzzzzzzz", "evt-oldoldol"]) expect(idx.hasTasks(id)).toBe(idx.tasksFor(id).length > 0);
  expect(idx.hasTasks(A)).toBe(true);
  expect(idx.hasTasks("evt-zzzzzzzz")).toBe(false);
  tasks.length = 0;
  expect(idx.hasTasks(A)).toBe(true);
});

test("inline ref lines: one entry per (line, id) with original line numbers", () => {
  const text = `[event:: ${A}]\nplain\n[event:: ${B}] x [event:: ${A}] [event::${B} ]`;
  expect(parseInlineRefLines(text)).toEqual([
    { id: A, line: 0 },
    { id: B, line: 2 },
    { id: A, line: 2 },
  ]);
});

test("inline ref lines: code ignored, CRLF same as LF, invalid ids ignored", () => {
  const text = `intro\n\`\`\`\n[event:: ${A}]\n\`\`\`\n\`[event:: ${A}]\` [event:: ${B}]\n[event:: evt-bad] [event:: evt-AAAAAAAA]`;
  expect(parseInlineRefLines(text)).toEqual([{ id: B, line: 4 }]);
  expect(parseInlineRefLines(text.replace(/\n/g, "\r\n"))).toEqual([{ id: B, line: 4 }]);
  expect(parseInlineRefLines("")).toEqual([]);
});

test("inline ref lines agree with parseInlineRefs on single-line refs", () => {
  for (const text of [`a [event:: ${A}]\n~~~\n[event:: ${B}]\n~~~\n[event:: ${B}] [event:: ${A}]`, "```\n[event:: evt-aaaaaaaa]\n```\n`[event:: evt-bbbbbbbb]` [event:: evt-cccccccc]"]) {
    expect([...new Set(parseInlineRefLines(text).map((r) => r.id))]).toEqual(parseInlineRefs(text));
  }
});

test("index: refsFor lists inline lines, one row for property-only notes, sorted by path then line", () => {
  const map: Record<string, string> = { [A]: A, "evt-oldoldol": A, [B]: B };
  const idx = new RefIndex((id) => map[id]);
  idx.setNote("b.md", [A, B], [], [{ id: A, line: 7 }, { id: B, line: 3 }, { id: "evt-oldoldol", line: 2 }]);
  idx.setNote("a.md", [A]); // property only
  idx.setNote("c.md", [B, A], [], [{ id: B, line: 1 }]); // inline B, property A
  idx.setNote("d.md", ["evt-oldoldol", A], [], [{ id: A, line: 4 }, { id: "evt-oldoldol", line: 4 }]); // alias + canonical on one line
  expect(idx.refsFor(A)).toEqual([
    { path: "a.md" },
    { path: "b.md", line: 2 },
    { path: "b.md", line: 7 },
    { path: "c.md" },
    { path: "d.md", line: 4 },
  ]);
  expect(idx.refsFor(B)).toEqual([{ path: "b.md", line: 3 }, { path: "c.md", line: 1 }]);
  expect(idx.refsFor("evt-zzzzzzzz")).toEqual([]);
  expect(idx.notesFor(A)).toEqual(["a.md", "b.md", "c.md", "d.md"]);
});

test("index: ref lines are copied, replaced, moved on rename and dropped on remove", () => {
  const idx = new RefIndex((id) => id);
  const lines = [{ id: A, line: 1 }];
  idx.setNote("a.md", [A], [], lines);
  lines.length = 0;
  expect(idx.refsFor(A)).toEqual([{ path: "a.md", line: 1 }]);
  idx.setNote("a.md", [A], [], [{ id: A, line: 5 }]);
  expect(idx.refsFor(A)).toEqual([{ path: "a.md", line: 5 }]);
  idx.renameNote("a.md", "z.md");
  expect(idx.refsFor(A)).toEqual([{ path: "z.md", line: 5 }]);
  idx.setNote("z.md", [A]);
  expect(idx.refsFor(A)).toEqual([{ path: "z.md" }]);
  idx.setNote("z.md", [A], [], [{ id: A, line: 0 }]);
  idx.removeNote("z.md");
  idx.setNote("z.md", [A]);
  expect(idx.refsFor(A)).toEqual([{ path: "z.md" }]);
});

test("refPreview: markers dropped, whitespace collapsed, truncated", () => {
  expect(refPreview(`  - [ ] call   vendor [event:: ${A}]  `)).toBe("- [ ] call vendor");
  expect(refPreview(`[event:: ${A}]`)).toBe("");
  expect(refPreview("line\r")).toBe("line");
  const long = "x".repeat(100);
  expect(refPreview(long)).toBe(`${"x".repeat(79)}…`);
  expect(refPreview("y".repeat(80))).toBe("y".repeat(80));
});

// the TaskRef parseTaskRefs would report for line `line` of `text` (as the calendar passes it back)
const ref = (text: string, line: number, id = A): TaskRef => parseTaskRefs(text, [id]).find((x) => x.line === line)!;
const flip = (text: string, line: number, done: boolean, task = ref(text, line)) => toggleTaskLine(text, task, done);

test("toggle: flips only the checkbox char for every marker form", () => {
  for (const [open, closed] of [["- [ ] a", "- [x] a"], ["* [ ] a", "* [x] a"], ["+ [ ] a", "+ [x] a"], ["1. [ ] a", "1. [x] a"], ["12) [ ] a", "12) [x] a"]]) {
    expect(flip(`${open} [event:: ${A}]`, 0, true)).toEqual({ ok: true, text: `${closed} [event:: ${A}]` });
    expect(flip(`${closed} [event:: ${A}]`, 0, false)).toEqual({ ok: true, text: `${open} [event:: ${A}]` });
  }
});

test("toggle: nested and tab indent, other lines and the rest of the line untouched", () => {
  const text = `# h\n- [ ] parent\n    - [ ]  child  [event:: ${A}] [done:: 2026-01-01 10:00]\n\t* [ ] tab [event:: ${A}]\n`;
  expect(flip(text, 2, true)).toEqual({ ok: true, text: text.replace("    - [ ]  child", "    - [x]  child") });
  expect(flip(text, 3, true)).toEqual({ ok: true, text: text.replace("\t* [ ] tab", "\t* [x] tab") });
});

test("toggle: CRLF stays CRLF", () => {
  const text = `a\r\n- [ ] t [event:: ${A}]\r\nb\r\n`;
  expect(flip(text, 1, true)).toEqual({ ok: true, text: `a\r\n- [x] t [event:: ${A}]\r\nb\r\n` });
});

test("toggle: already in the wanted state returns the text unchanged; [X] counts as done and unchecks to a space", () => {
  const done = `- [x] t [event:: ${A}]`, open = `- [ ] t [event:: ${A}]`, upper = `- [X] t [event:: ${A}]`;
  expect(flip(done, 0, true)).toEqual({ ok: true, text: done });
  expect(flip(open, 0, false)).toEqual({ ok: true, text: open });
  expect(flip(upper, 0, true)).toEqual({ ok: true, text: upper });
  expect(flip(upper, 0, false)).toEqual({ ok: true, text: open });
});

test("toggle: drift guard returns moved and nothing else", () => {
  const text = `x\n- [ ] call vendor [event:: ${A}]\ny`;
  const task = ref(text, 1);
  expect(task.text).toBe("call vendor");
  const moved = { ok: false, reason: "moved" } as const;
  expect(toggleTaskLine(text.replace("call vendor", "call client"), task, true)).toEqual(moved); // edited
  expect(toggleTaskLine(`new\n${text}`, task, true)).toEqual(moved); // shifted down
  expect(toggleTaskLine("x", task, true)).toEqual(moved); // line deleted
  expect(toggleTaskLine(text.replace("- [ ] call", "- call"), task, true)).toEqual(moved); // now a plain bullet
  expect(toggleTaskLine(`x\n\`\`\`\n- [ ] call vendor [event:: ${A}]\n\`\`\``, { ...task, line: 2 }, true)).toEqual(moved); // now inside code
  expect(toggleTaskLine(text, { ...task, line: -1 }, true)).toEqual(moved);
});

test("toggle: whitespace and markers in the task text normalised like parseTaskRefs; code spans kept", () => {
  const text = `- [ ] run \`[event:: ${B}]\`   now [event:: ${A}] [event:: ${B}]`;
  const task = ref(text, 0);
  expect(task.text).toBe(`run \`[event:: ${B}]\` now`);
  expect(toggleTaskLine(text, task, true)).toEqual({ ok: true, text: text.replace("- [ ]", "- [x]") });
  expect(toggleTaskLine(text, { ...task, text: "run now" }, true)).toEqual({ ok: false, reason: "moved" });
});

test("toggle: property-linked task (no inline ref) can be toggled", () => {
  expect(flip("- [ ] plain", 0, true)).toEqual({ ok: true, text: "- [x] plain" });
});
