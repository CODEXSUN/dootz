type Call = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/**
 * Sends a message and wakes the receiver, so it does not lie unread. `quiet` is for news that can wait.
 * A failed wake never hides that the message itself was sent.
 */
export async function sendMessage(api: Call, input: { to: string; from: string; text: string; quiet?: boolean }): Promise<string> {
  await api("POST", "/deliveries", { worker: input.to, body: `[coditz] from ${input.from}: ${input.text}` });
  if (input.quiet) return `queued for ${input.to}, not woken (--quiet): read at the next wake`;
  try {
    const wake = await api<{ id?: number } | null>("POST", `/workers/${encodeURIComponent(input.to)}/wake`, { note: `message from ${input.from}` });
    return wake?.id ? `sent to ${input.to} and woken` : `queued for ${input.to}, NOT woken: not active`;
  } catch (error) {
    return `queued for ${input.to}, NOT woken: ${error instanceof Error ? error.message : String(error)}`;
  }
}
