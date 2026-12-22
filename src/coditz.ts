// Tiny coditz API client.
export type Json = Record<string, unknown>;

export async function call<T = Json>(url: string, token: string | null, method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    // one retry: a long sync step (worktree install) can leave a stale keep-alive socket
    res = await fetch(url + path, init).catch(() => new Promise<Response>((ok, bad) => setTimeout(() => fetch(url + path, init).then(ok, bad), 500)));
  } catch {
    throw new Error(`coditz is not reachable at ${url}`);
  }
  const text = await res.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  if (!res.ok) {
    const title = typeof data === "object" && data && "title" in data ? String((data as Json).title) : text;
    throw new Error(`coditz ${res.status}: ${title}`);
  }
  return data as T;
}
