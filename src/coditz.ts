// Tiny coditz API client.
export type Json = Record<string, unknown>;

export function requestTimeoutMs(path: string, override?: number) {
  if (override !== undefined) return override;
  const wait = Number(new URLSearchParams(path.split("?")[1] ?? "").get("wait") ?? 0);
  const configured = Number(process.env.DOOTZ_HTTP_TIMEOUT_MS ?? 10_000);
  const base = Number.isFinite(configured) && configured > 0 ? configured : 10_000;
  return base + (Number.isFinite(wait) && wait > 0 ? wait * 1_000 : 0);
}
/** Anything but a GET may take longer (coditz can create a worktree) and is never sent twice: it could be done already. */
const WRITE_TIMEOUT_MS = 60_000;
/** No answer at all: coditz is away, or this one connection was dead. */
export class NotReachable extends Error {
}

export async function call<T = Json>(url: string, token: string | null, method: string, path: string, body?: unknown, timeoutOverride?: number): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const timeout = requestTimeoutMs(path, timeoutOverride ?? (method === "GET" ? undefined : WRITE_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`coditz request timed out after ${timeout} ms`)), timeout);
  try {
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal };
    const away = () => { throw new NotReachable(controller.signal.aborted ? `coditz request timed out after ${timeout} ms` : `coditz is not reachable at ${url}`); };
    // one retry for reading: a coditz restart can leave a dead keep-alive socket
    const res = await fetch(url + path, init).catch(async () => {
      if (method !== "GET" || controller.signal.aborted) return away();
      await new Promise((ok) => setTimeout(ok, 500));
      return fetch(url + path, init).catch(away);
    });
    const text = await res.text();
    let data: unknown = text;
    try { data = JSON.parse(text); } catch { /* plain text */ }
    if (!res.ok) {
      const title = typeof data === "object" && data && "title" in data ? String((data as Json).title) : text;
      throw new Error(`coditz ${res.status}: ${title}`);
    }
    return data as T;
  } catch (error) {
    if (controller.signal.aborted) throw new NotReachable(`coditz request timed out after ${timeout} ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
