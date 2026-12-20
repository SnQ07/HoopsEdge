export async function fetchJsonSafe<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
  fallbackError = 'Request failed'
): Promise<T> {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const maxAttempts = urlStr.includes('/api/ai/') ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await fetch(input, init);
    if (res.status === 503 && attempt + 1 < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    const trimmed = rawText.trim();

    if (!trimmed) {
      throw new Error(`${fallbackError} (empty response, HTTP ${res.status})`);
    }

    const looksLikeHtml = trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype');
    if (looksLikeHtml || (!contentType.includes('application/json') && !trimmed.startsWith('{') && !trimmed.startsWith('['))) {
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        throw new Error('The AI analyst timed out or the server is restarting. Please wait a few seconds and retry.');
      }
      throw new Error(
        `Server returned an HTML response instead of JSON (HTTP ${res.status}). Refresh the page or retry in a moment.`
      );
    }

    let parsed: any;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${fallbackError} (invalid server response, HTTP ${res.status})`);
    }

    if (!res.ok) {
      throw new Error(String(parsed?.error || `${fallbackError} (HTTP ${res.status})`));
    }

    return parsed as T;
  }

  throw new Error(fallbackError);
}
