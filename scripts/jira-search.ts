// FrankFrames — proprietário. Ver LICENSE na raiz.
export interface JiraIssue {
  key: string;
  fields: { summary: string; parent?: { key: string }; status?: { name: string; statusCategory?: { key: string } } };
}

/** Lê todas as páginas da busca JQL. Uma resposta incompleta interrompe a operação. */
export async function searchAllIssues(
  projectKey: string,
  request: <T>(path: string) => Promise<T>,
): Promise<JiraIssue[]> {
  const jql = `project = ${projectKey} ORDER BY key ASC`;
  const issues: JiraIssue[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ jql, fields: "summary,parent,status", maxResults: "100" });
    if (token) query.set("nextPageToken", token);
    const page = await request<{ issues?: JiraIssue[]; isLast?: boolean; nextPageToken?: string }>(
      `/rest/api/3/search/jql?${query}`,
    );
    if (!Array.isArray(page.issues)) throw new Error("Resposta incompleta da busca Jira: lista de cards ausente.");
    issues.push(...page.issues);
    if (page.isLast === true) return issues;
    const next = page.nextPageToken;
    if (typeof next !== "string" || !next || tokens.has(next)) {
      throw new Error("Resposta incompleta da busca Jira: próxima página ausente ou repetida.");
    }
    tokens.add(next);
    token = next;
  }
}
