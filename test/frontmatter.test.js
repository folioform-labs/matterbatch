import test from "node:test";
import assert from "node:assert/strict";
import {
  splitFrontmatter,
  serializeFrontmatter,
  applyFrontmatter,
  parseYamlLite,
  detectTextFormat,
} from "../src/frontmatter.js";
import { applyOps } from "../src/ops.js";

test("splitFrontmatter parses simple note", () => {
  const text = `---\ntitle: Hello\ndraft: true\ntags: [a, b]\n---\n\nBody here.\n`;
  const { hasFrontmatter, data, body } = splitFrontmatter(text);
  assert.equal(hasFrontmatter, true);
  assert.equal(data.title, "Hello");
  assert.equal(data.draft, true);
  assert.deepEqual(data.tags, ["a", "b"]);
  assert.match(body, /Body here/);
});

test("parseYamlLite handles block arrays", () => {
  const data = parseYamlLite("tags:\n  - work\n  - launch\nstatus: draft\n");
  assert.deepEqual(data.tags, ["work", "launch"]);
  assert.equal(data.status, "draft");
});

test("applyOps set/rename/remove/add_if_missing", () => {
  const base = { title: "A", tags: ["x"], draft: true };
  const { data, changes } = applyOps(base, [
    { type: "set", key: "draft", value: "false" },
    { type: "rename", from: "tags", to: "keywords" },
    { type: "remove", key: "title" },
    { type: "add_if_missing", key: "status", value: "published" },
    { type: "add_if_missing", key: "draft", value: "true" },
  ]);
  assert.equal(data.draft, false);
  assert.deepEqual(data.keywords, ["x"]);
  assert.equal(data.title, undefined);
  assert.equal(data.status, "published");
  assert.ok(changes.length >= 4);
});

test("round-trip serialize preserves keys", () => {
  const data = { title: "Round", draft: false, tags: ["one", "two"], count: 3 };
  const fm = serializeFrontmatter(data);
  const again = splitFrontmatter(fm + "\nBody\n");
  assert.equal(again.data.title, "Round");
  assert.equal(again.data.draft, false);
  assert.deepEqual(again.data.tags, ["one", "two"]);
  assert.equal(again.data.count, 3);
});

test("applyFrontmatter inserts when missing", () => {
  const out = applyFrontmatter("# Hi\n", { title: "Hi", draft: true });
  assert.match(out, /^---\n/);
  assert.match(out, /title: Hi/);
  assert.match(out, /# Hi/);
});

test("CRLF frontmatter round-trip keeps CRLF", () => {
  const text = "---\r\ntitle: Win\r\n---\r\n\r\nBody\r\n";
  const out = applyFrontmatter(text, { title: "Win", draft: false });
  assert.equal(detectTextFormat(out).eol, "\r\n");
  assert.equal(splitFrontmatter(out).data.draft, false);
});
