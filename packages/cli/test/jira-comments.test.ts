import { test } from "node:test";
import assert from "node:assert/strict";
import { readIssueComments } from "../../../scripts/jira-comments.ts";

test("lê todas as páginas de comentários do card", async () => {
  const paths: string[] = [];
  const comments = await readIssueComments("EDT-138", async <T>(path: string) => {
    paths.push(path);
    const startAt = paths.length === 1 ? 0 : 1;
    return { startAt, total: 2, comments: [{ created: String(startAt), body: `evidência ${startAt}` }] } as T;
  });
  assert.deepEqual(comments.map((item) => item.body), ["evidência 0", "evidência 1"]);
  assert.match(paths[1]!, /startAt=1/);
});

test("falha explicitamente quando a paginação para antes do fim", async () => {
  await assert.rejects(readIssueComments("EDT-138", async <T>() => ({ startAt: 0, total: 1, comments: [] }) as T), /página vazia/);
});
