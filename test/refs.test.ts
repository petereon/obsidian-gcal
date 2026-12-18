import { expect, test } from "bun:test";
import { frontmatterRefs, parseInlineRefs, parseTaskRefs, RefIndex, type TaskRef } from "../src/refs";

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
