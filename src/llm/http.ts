// fetch with a timeout and a couple of retries for overloaded / rate-limited servers.
// Without a timeout a hung model call would leave the chat stuck on "typing" forever.

const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  { timeoutMs = 60_000, retries = 2, baseDelayMs = 1_000 } = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (attempt >= retries) throw err; // network error or timeout
    }
    if (res && (res.ok || !RETRY_STATUSES.has(res.status) || attempt >= retries)) return res;

    const retryAfter = Number(res?.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : baseDelayMs * 2 ** attempt;
    await res?.body?.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, delay));
  }
}
