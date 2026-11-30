// FrankFrames — proprietário. Ver LICENSE na raiz.
export interface JiraComment { created: string; body: unknown }

export async function readIssueComments(key: string, request: <T>(path: string) => Promise<T>): Promise<JiraComment[]> {
  const comments: JiraComment[] = [];
  let startAt = 0;
  for (;;) {
    const page = await request<{ startAt: number; total: number; comments: JiraComment[] }>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100`,
    );
    if (page.startAt !== startAt || !Array.isArray(page.comments) || !Number.isInteger(page.total) || page.total < 0)
      throw new Error(`paginação inválida dos comentários de ${key}`);
    comments.push(...page.comments);
    startAt += page.comments.length;
    if (startAt >= page.total) return comments;
    if (page.comments.length === 0) throw new Error(`página vazia antes do fim dos comentários de ${key}`);
  }
}
