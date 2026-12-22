import type {
  BaseResult,
  BrowserCallResult,
  ChatDetail, ChatSummary, Change, Command, InstagramLoginAnswer, InstagramStatus, CommitResult, ConflictChoice, Diff, FileContent, FileEntry, GraphData, MetricsRange, MetricsReport,
  OpenPage, ReturnedPrompt, SearchHit, SecretStatus, Settings, SettingsView, TerminalInfo, TokenTest, UploadResult, UsageDays, UsageReport, Vault, VaultConfig, VaultStatus,
} from '@karpathy/shared';

import { clientContext, type ClientContext } from './client-context';
import { parseLoginCode } from './login-code';

const TOKEN_KEY = 'karpathy.token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string) => localStorage.setItem(TOKEN_KEY, t);

/**
 * Login link `#token=…` (`just token <target> --qr`): stores the token and removes it from the URL
 * and the history before anything routes on the hash. The fragment never reaches the server.
 */
export function takeTokenFromUrl() {
  if (!location.hash.startsWith('#token=')) return;
  const token = parseLoginCode(location.hash);
  if (!token) return;
  setToken(token);
  history.replaceState(null, '', location.pathname + location.search);
}

let onUnauthorized = () => {};
/** Called on any 401: the stored token is dropped and the app shows the token screen. */
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly body: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Raw authed fetch against /api; throws ApiError for non-2xx. */
export async function request(method: string, path: string, body?: unknown, signal?: AbortSignal, keepalive = false): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${getToken() ?? ''}` };
  // A Blob is a file's bytes (upload); everything else is JSON.
  const bytes = body instanceof Blob;
  if (body !== undefined) headers['Content-Type'] = bytes ? 'application/octet-stream' : 'application/json';
  const data = body === undefined ? undefined : bytes ? body : JSON.stringify(body);
  // keepalive lets a save outlive the page (pagehide), but browsers cap such bodies at 64 KiB.
  const res = await fetch(`/api${path}`, { method, headers, body: data, signal, keepalive: keepalive && new Blob([data ?? '']).size < 60_000 });
  if (res.ok) return res;
  const err = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY);
    // The offline cache holds note contents; drop it together with the token.
    void globalThis.caches?.delete('vault-api');
    onUnauthorized();
  }
  throw new ApiError(res.status, typeof err.error === 'string' ? err.error : `${res.status} ${res.statusText}`, err.code as string | undefined, err);
}

async function json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, keepalive = false): Promise<T> {
  const res = await request(method, path, body, signal, keepalive);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const v = (id: string) => `/vaults/${encodeURIComponent(id)}`;
const q = (path: string) => `path=${encodeURIComponent(path)}`;

export const api = {
  health: () => json<{ backend: string; opencode: string; version: string; built: string | null; deployed: string | null }>('GET', '/health'),
  settings: () => json<SettingsView>('GET', '/settings'),
  secrets: () => json<{ secrets: SecretStatus[] }>('GET', '/settings/secrets'),
  metrics: (range: MetricsRange) => json<MetricsReport>('GET', `/metrics?range=${range}`),
  usage: (days: UsageDays) => json<UsageReport>('GET', `/usage?days=${days}`),
  /** `null` for the two optional models means back to the default. */
  patchSettings: (s: Omit<Partial<Settings>, 'titleModel' | 'visionModel'> & { titleModel?: string | null; visionModel?: string | null }) => json<SettingsView>('PATCH', '/settings', s),
  putGithubToken: (token: string) => json<void>('PUT', '/settings/github-token', { token }),
  removeGithubToken: () => json<void>('DELETE', '/settings/github-token'),
  /** Tests `token`, or the stored token when omitted. */
  testGithubToken: (token?: string) => json<TokenTest>('POST', '/settings/github-token/test', token ? { token } : {}),

  instagram: () => json<InstagramStatus>('GET', '/ingest/instagram'),
  instagramLogin: (username: string, password: string) => json<InstagramLoginAnswer>('POST', '/ingest/instagram/login', { username, password }),
  instagramCode: (code: string) => json<InstagramLoginAnswer>('POST', '/ingest/instagram/code', { code }),
  instagramDisconnect: () => json<InstagramStatus>('POST', '/ingest/instagram/disconnect'),

  vaults: () => json<Vault[]>('GET', '/vaults'),
  addVault: (c: Omit<VaultConfig, 'id'> & { createFolders?: boolean }) => json<Vault>('POST', '/vaults', c),
  patchVault: (id: string, c: Partial<Omit<VaultConfig, 'id'>>) => json<Vault>('PATCH', v(id), c),
  removeVault: (id: string) => json<void>('DELETE', v(id)),

  open: (id: string) => json<VaultStatus>('POST', `${v(id)}/open`),
  status: (id: string) => json<VaultStatus>('GET', `${v(id)}/status`),
  events: (id: string, signal: AbortSignal) => request('GET', `${v(id)}/events`, undefined, signal),

  /** The bytes of a vault file (`GET /raw`): media as stored, anything else as an attachment. */
  raw: (id: string, path: string, signal?: AbortSignal) => request('GET', `${v(id)}/raw?${q(path)}`, undefined, signal),
  rawHead: (id: string, path: string) => request('HEAD', `${v(id)}/raw?${q(path)}`),
  files: (id: string) => json<FileEntry[]>('GET', `${v(id)}/files`),
  file: (id: string, path: string) => json<FileContent>('GET', `${v(id)}/file?${q(path)}`),
  putFile: (id: string, path: string, content: string, version: string | null, force = false, keepalive = false) =>
    json<{ version: string }>('PUT', `${v(id)}/file?${q(path)}`, { content, version, ...(force ? { force } : {}) }, undefined, keepalive),
  deleteFile: (id: string, path: string, version: string) =>
    json<void>('DELETE', `${v(id)}/file?${q(path)}&version=${encodeURIComponent(version)}`),
  /**
   * Stores a file from the device: next to the note `note` (its own folder), or in a chat's source folder
   * (`source: 'new'` with the local time `at`, or the folder name of an earlier upload). The server picks the final name.
   */
  upload: (id: string, name: string, target: { note: string } | { source: string; at?: string }, bytes: Blob) =>
    json<UploadResult>('POST', `${v(id)}/raw?name=${encodeURIComponent(name)}&${new URLSearchParams(target as Record<string, string>)}`, bytes),
  search: (id: string, text: string, signal?: AbortSignal) =>
    json<{ hits: SearchHit[]; truncated: boolean }>('GET', `${v(id)}/search?q=${encodeURIComponent(text)}`, undefined, signal),
  graph: (id: string) => json<GraphData>('GET', `${v(id)}/graph`),
  /** Runs a fenced ```base block's source over the vault (#91). */
  base: (id: string, source: string) => json<BaseResult>('POST', `${v(id)}/base`, { source }),

  changes: (id: string) => json<Change[]>('GET', `${v(id)}/changes`),
  diff: (id: string, path: string) => json<Diff>('GET', `${v(id)}/changes/diff?${q(path)}`),
  /** `version` = what the user reviewed; the backend refuses if the file changed since (#32). */
  discard: (id: string, path: string, version?: string | null) =>
    json<void>('POST', `${v(id)}/discard?${q(path)}${version !== undefined ? `&version=${encodeURIComponent(String(version))}` : ''}`),
  commitMessage: (id: string, signal: AbortSignal) => json<{ message: string }>('POST', `${v(id)}/commit-message`, undefined, signal),
  /**
   * `paths` = the changed files the user reviewed; 409 `changes-moved` if others arrived (#33). 422 `secrets` with
   * `findings` if the changes hold possible secrets; `allowSecrets` = their fingerprints, to commit anyway (#141).
   */
  commit: (id: string, message: string, paths?: string[], allowSecrets?: string[]) =>
    json<CommitResult>('POST', `${v(id)}/commit`, { message, paths, ...(allowSecrets ? { allowSecrets } : {}) }),
  push: (id: string) => json<CommitResult>('POST', `${v(id)}/push`),
  pull: (id: string) => json<VaultStatus>('POST', `${v(id)}/pull`),
  conflictSides: (id: string, path: string) => json<{ mine: string | null; theirs: string | null }>('GET', `${v(id)}/conflicts/sides?${q(path)}`),
  resolve: (id: string, path: string, choice: ConflictChoice) => json<VaultStatus>('POST', `${v(id)}/conflicts/resolve`, { path, choice }),

  commands: (id: string) => json<Command[]>('GET', `${v(id)}/commands`),
  chats: (id: string) => json<ChatSummary[]>('GET', `${v(id)}/chats`),
  newChat: (id: string) => json<{ chatId: string }>('POST', `${v(id)}/chats`),
  chat: (id: string, chatId: string) => json<ChatDetail>('GET', `${v(id)}/chats/${encodeURIComponent(chatId)}`),
  deleteChat: (id: string, chatId: string) => json<void>('DELETE', `${v(id)}/chats/${encodeURIComponent(chatId)}`),

  // The terminal panel (#175); the stream is read by lib/terminal.ts.
  terminals: () => json<{ terminals: TerminalInfo[] }>('GET', '/terminals'),
  openTerminal: (id: string, cols: number, rows: number) => json<TerminalInfo>('POST', `${v(id)}/terminals`, { cols, rows }),
  /** keepalive: keys typed just before a reload or a closed tab still arrive. */
  terminalInput: (tid: string, data: string, tag: { cid: string; seq: number }) =>
    json<void>('POST', `/terminals/${tid}/input`, { data, ...tag }, undefined, true),
  terminalResize: (tid: string, cols: number, rows: number) => json<void>('POST', `/terminals/${tid}/resize`, { cols, rows }),
  closeTerminal: (tid: string) => json<void>('DELETE', `/terminals/${tid}`),
  renameChat: (id: string, chatId: string, title: string) => json<void>('PATCH', `${v(id)}/chats/${encodeURIComponent(chatId)}`, { title }),
  keepChatTitle: (id: string, chatId: string) => json<void>('DELETE', `${v(id)}/chats/${encodeURIComponent(chatId)}/title-suggestion`),
  prompt: (id: string, chatId: string, text: string, attachments?: string[], openPage?: OpenPage) =>
    json<{ queued: boolean; id: string }>('POST', `${v(id)}/chats/${encodeURIComponent(chatId)}/prompt`, promptBody(text, attachments, openPage, clientContext())),
  chatStream: (id: string, chatId: string, signal: AbortSignal) => request('GET', `${v(id)}/chats/${encodeURIComponent(chatId)}/stream`, undefined, signal),
  /** Stop: ends the running turn and hands back the chat's queued prompts (#155). */
  abort: (id: string, chatId: string) => json<{ restored: ReturnedPrompt[] }>('POST', `${v(id)}/chats/${encodeURIComponent(chatId)}/abort`),
  /** Takes a queued prompt back before it runs (#155). */
  unqueue: (id: string, chatId: string, promptId: string) =>
    json<ReturnedPrompt>('DELETE', `${v(id)}/chats/${encodeURIComponent(chatId)}/queue/${encodeURIComponent(promptId)}`),
  /** Send now: interrupts the chat's reply, so this queued prompt runs next. */
  sendNow: (id: string, chatId: string, promptId: string) =>
    json<void>('POST', `${v(id)}/chats/${encodeURIComponent(chatId)}/queue/${encodeURIComponent(promptId)}/now`),
  answerBrowserCall: (id: string, chatId: string, callId: string, result: BrowserCallResult) =>
    json<void>('POST', `${v(id)}/chats/${encodeURIComponent(chatId)}/browser-calls/${encodeURIComponent(callId)}`, result),
};

/** A prompt's body: the text, attachments and open page, plus the sending tab's context (#151). */
export const promptBody = (text: string, attachments: string[] | undefined, openPage: OpenPage | undefined, ctx: ClientContext) => ({
  text,
  ...(attachments?.length ? { attachments } : {}),
  ...(openPage ? { openPage } : {}),
  ...ctx,
});

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
