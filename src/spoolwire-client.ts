import { MAX_RATE_LIMIT_WAIT_MS } from './client.ts';
import type { Client, FetchFn, HttpMethod, RequestOptions, Warn } from './client.ts';
import { apiError, configError, usageError } from './errors.ts';
import type { TaskwireError } from './errors.ts';

export interface SpoolwireClientDeps {
  // The server address from .taskwire.json, without a trailing slash.
  url: string;
  // The agent key; it is never printed.
  key: string;
  fetch: FetchFn;
  sleep: (ms: number) => Promise<void>;
  warn: Warn;
  // The agent label recorded in the spoolwire activity; no header when missing.
  agent?: string;
}

// Printable ASCII, 1 to 64 characters, as the API accepts it.
const AGENT_LABEL = /^[\x20-\x7e]{1,64}$/;

// The agent label from TASKWIRE_AGENT, or undefined when it is missing or the API would ignore it.
export function agentLabel(env: Record<string, string | undefined>): string | undefined {
  const value = env.TASKWIRE_AGENT;
  return value !== undefined && AGENT_LABEL.test(value) ? value : undefined;
}

// Arrays repeat the key without [] ("tag=a&tag=b"), as the spoolwire API reads them.
function buildUrl(base: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(`${base}/api/v1${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export function createSpoolwireClient(deps: SpoolwireClientDeps): Client {
  const headers: Record<string, string> = { Authorization: `Bearer ${deps.key}`, Accept: 'application/json' };
  if (deps.agent !== undefined) headers['X-Spoolwire-Agent'] = deps.agent;

  async function send(method: HttpMethod, url: string, body: unknown): Promise<Response> {
    try {
      return await deps.fetch(url, {
        method,
        // A redirect would carry the key to wherever the server points: refuse it.
        redirect: 'error',
        headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw apiError(`Network error calling spoolwire: ${reason}`, 'Check the connection and the "url" in .taskwire.json, then retry');
    }
  }

  return {
    async request<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<T> {
      const url = buildUrl(deps.url, path, options.query);
      let response = await send(method, url, options.body);

      // The API does not rate limit today; this follows ClickUp in case it starts to.
      if (response.status === 429) {
        const waitMs = retryAfterMs(response);
        if (waitMs > MAX_RATE_LIMIT_WAIT_MS) {
          throw apiError('spoolwire rate limit reached', `Retry in ${Math.ceil(waitMs / 1000)} seconds`);
        }
        deps.warn(`spoolwire rate limit reached, waiting ${Math.ceil(waitMs / 1000)} seconds`);
        await deps.sleep(waitMs);
        response = await send(method, url, options.body);
        if (response.status === 429) {
          throw apiError('spoolwire rate limit reached again after waiting', 'Retry in a minute');
        }
      }

      const text = await response.text();
      if (!response.ok) throw failure(response.status, text);
      return parseSuccess(response.status, text) as T;
    },
  };
}

// Retry-After in seconds; without a usable value, the longest wait taskwire accepts.
function retryAfterMs(response: Response): number {
  const header = response.headers.get('Retry-After')?.trim();
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : MAX_RATE_LIMIT_WAIT_MS;
}

function parseSuccess(status: number, text: string): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw apiError(`spoolwire API ${status}: the answer is not JSON`, 'Check the "url" in .taskwire.json: it must be the spoolwire server');
  }
}

function readError(text: string): { code: string; message: string } | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || !('error' in data)) return null;
    const { error } = data;
    if (typeof error !== 'object' || error === null || !('code' in error) || !('message' in error)) return null;
    const { code, message } = error;
    return typeof code === 'string' && typeof message === 'string' ? { code, message } : null;
  } catch {
    return null;
  }
}

// Mistakes in the request are usage errors, a rejected key is a configuration error, the rest are API errors.
function failure(status: number, text: string): TaskwireError {
  const error = readError(text);
  if (error === null) return apiError(`spoolwire API ${status}: request failed`);
  const { code, message } = error;
  if (code === 'invalid_request' || code === 'conflict') return usageError(message);
  if (code === 'unauthorized') {
    return configError(message, 'The agent key was rejected: create a new one in spoolwire settings and save it in the Keychain');
  }
  const described = `spoolwire API ${status}: ${message}`;
  if (code === 'forbidden') return apiError(described, 'This agent key belongs to a viewer: ask a workspace owner for a member key');
  if (code === 'not_found') return apiError(described, 'Check the id: it may be wrong, deleted, or in another workspace');
  return apiError(described);
}
