import assert from "node:assert/strict";
import { test } from "node:test";
import { searchAllIssues } from "../../../scripts/jira-search.ts";

test("busca Jira percorre todas as páginas e inclui o estado", async () => {
  const paths: string[] = [];
  const request = async <T>(path: string): Promise<T> => {
    paths.push(path);
    const token = new URL(path, "https://example.invalid").searchParams.get("nextPageToken");
    return (token ? { issues: [{ key: "EDT-101", fields: { summary: "Segundo", status: { name: "Fazendo" } } }], isLast: true } :
      { issues: [{ key: "EDT-1", fields: { summary: "Primeiro", status: { name: "Feito" } } }], isLast: false, nextPageToken: "next+token" }) as T;
  };
  const issues = await searchAllIssues("EDT", request);
  assert.deepEqual(issues.map(issue => [issue.key, issue.fields.status?.name]), [["EDT-1", "Feito"], ["EDT-101", "Fazendo"]]);
  assert.equal(new URL(paths[1]!, "https://example.invalid").searchParams.get("nextPageToken"), "next+token");
});

test("busca Jira incompleta falha em vez de devolver inventário parcial", async () => {
  await assert.rejects(searchAllIssues("EDT", async <T>() => ({ issues: [], isLast: false }) as T), /próxima página ausente/);
  await assert.rejects(searchAllIssues("EDT", async <T>() => ({ issues: [], isLast: false, nextPageToken: "same" }) as T), /repetida/);
});
