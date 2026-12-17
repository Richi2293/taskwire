import { MAX_RATE_LIMIT_WAIT_MS } from './client.ts';
import type { Client, FetchFn, HttpMethod, RequestOptions, Warn } from './client.ts';
import { apiError, configError, usageError } from './errors.ts';
import type { SpoolwireMe } from './spoolwire-types.ts';
import type { TaskwireError } from './errors.ts';

export interface SpoolwireClientDeps {
  // The server address from .taskwire.json, without a trailing slash.
  url: string;
  workspaceId?: string;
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

// The JSON client plus the two operations that move raw bytes: file uploads and downloads.
export interface SpoolwireClient extends Client {
  // Sends the file as the raw body, with its content type; the answer is JSON.
  upload<T>(path: string, query: RequestOptions['query'], file: { contentType: string; bytes: Uint8Array }): Promise<T>;
  // Reads the raw bytes of the answer.
  download(path: string): Promise<Uint8Array>;
}

// What goes in a request besides the method and the url.
interface Payload {
  body?: string | Uint8Array<ArrayBuffer>;
  contentType?: string;
  accept?: string;
}

export function createSpoolwireClient(deps: SpoolwireClientDeps): SpoolwireClient {
  const headers: Record<string, string> = { Authorization: `Bearer ${deps.key}`, Accept: 'application/json' };
  if (deps.agent !== undefined) headers['X-Spoolwire-Agent'] = deps.agent;

  async function send(method: HttpMethod, url: string, payload: Payload): Promise<Response> {
    try {
      return await deps.fetch(url, {
        method,
        // A redirect would carry the key to wherever the server points: refuse it.
        redirect: 'error',
        headers: {
          ...headers,
          ...(payload.accept === undefined ? {} : { Accept: payload.accept }),
          ...(payload.contentType === undefined ? {} : { 'Content-Type': payload.contentType }),
        },
        body: payload.body,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw apiError(`Network error calling spoolwire: ${reason}`, 'Check the connection and the server address registered for the account (taskwire accounts), then retry');
    }
  }

  // The connection can drop while the body is read, after the headers arrived.
  async function readBody<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw apiError(`Network error calling spoolwire: ${reason}`, 'Check the connection and retry');
    }
  }

  // One request, retried once after a rate limit wait; a failed answer is read and turned into an error.
  async function perform(method: HttpMethod, url: string, payload: Payload): Promise<Response> {
    let response = await send(method, url, payload);

    // The API does not rate limit today; this follows ClickUp in case it starts to.
    if (response.status === 429) {
      const waitMs = retryAfterMs(response);
      if (waitMs > MAX_RATE_LIMIT_WAIT_MS) {
        throw apiError('spoolwire rate limit reached', `Retry in ${Math.ceil(waitMs / 1000)} seconds`);
      }
      deps.warn(`spoolwire rate limit reached, waiting ${Math.ceil(waitMs / 1000)} seconds`);
      await deps.sleep(waitMs);
      response = await send(method, url, payload);
      if (response.status === 429) {
        throw apiError('spoolwire rate limit reached again after waiting', 'Retry in a minute');
      }
    }

    if (!response.ok) throw failure(response.status, await readBody(() => response.text()));
    return response;
  }

  async function readJson<T>(response: Response): Promise<T> {
    return parseSuccess(response.status, await readBody(() => response.text())) as T;
  }

  // Verify the live key once per command, even when requests start concurrently.
  let identity: Promise<SpoolwireMe> | undefined;
  async function verifyWorkspace(): Promise<SpoolwireMe | undefined> {
    if (!deps.workspaceId) return undefined;
    identity ??= perform('GET', buildUrl(deps.url, '/me'), {}).then(readJson<SpoolwireMe>);
    const me = await identity;
    if (me?.workspace?.id !== deps.workspaceId) {
      throw configError('The selected key belongs to a different workspace', 'Check the local account and project workspace');
    }
    return me;
  }

  return {
    async request<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<T> {
      const me = await verifyWorkspace();
      if (me && method === 'GET' && path === '/me') return me as T;
      const payload: Payload = options.body === undefined ? {} : { body: JSON.stringify(options.body), contentType: 'application/json' };
      return readJson<T>(await perform(method, buildUrl(deps.url, path, options.query), payload));
    },

    async upload<T>(path: string, query: RequestOptions['query'], file: { contentType: string; bytes: Uint8Array }): Promise<T> {
      await verifyWorkspace();
      // A copy, so the body is a plain Uint8Array whatever buffer the caller read the file into.
      const payload: Payload = { body: new Uint8Array(file.bytes), contentType: file.contentType };
      return readJson<T>(await perform('POST', buildUrl(deps.url, path, query), payload));
    },

    async download(path: string): Promise<Uint8Array> {
      await verifyWorkspace();
      const response = await perform('GET', buildUrl(deps.url, path), { accept: '*/*' });
      return new Uint8Array(await readBody(() => response.arrayBuffer()));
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
    throw apiError(`spoolwire API ${status}: the answer is not JSON`, 'Check the server address registered for the account (taskwire accounts): it must be the spoolwire server');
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
  if (code === 'too_large') return apiError(described, 'spoolwire accepts files up to 25 MB, and 5 GB per workspace');
  if (code === 'forbidden') return apiError(described, 'This agent key belongs to a viewer: ask a workspace owner for a member key');
  if (code === 'not_found') return apiError(described, 'Check the id: it may be wrong, deleted, or in another workspace');
  return apiError(described);
}
