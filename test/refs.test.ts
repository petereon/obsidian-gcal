import { expect, test } from "bun:test";
import { frontmatterRefs, parseInlineRefs, RefIndex } from "../src/refs";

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
