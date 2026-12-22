import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_QUEUED, uploadMime, type PromptClient, type QueuedPrompt, type ReturnedPrompt, type ToolCall, type OpenPage, type ChatDetail, type Command, type ChatEvent, type ChatSummary, type TurnState } from '@karpathy/shared';
import { ChatTitles } from './chat-title.js';
import type { ConfigStore } from './config-store.js';
import { readFrontmatter } from './agents-standard.js';
import { versionOfFile } from './files.js';
import { commandInstructions, expandCommand, parseCommand, withoutBaseDir } from './harness/command.js';
import { localTimeLine } from './harness/local-time.js';
import type { Harness, HarnessCommand } from './harness/opencode.js';
import type { HarnessEvent } from './harness/map.js';
import type { Release } from './lock.js';
import { removeOpenPage, writeOpenPage } from './open-page.js';
import { HttpError, type Vaults } from './vaults.js';

type Listener = (e: ChatEvent) => void;

/** `tabId` answers the turn's browser calls (#151); time zone and locale give the local-time line when it starts. */
interface Turn extends PromptClient {
  /** The queued prompt's id (#155): the client removes or edits it by this. */
  id: string;
  chatId: string;
  text: string;
  /** Vault paths of files sent with the prompt (uploaded before); checked when the turn starts. */
  attachments?: string[];
  /**
   * The open page of a prompt sent while its chat was busy (#155), written when the turn starts so the running turn
   * keeps seeing its own; null = nothing open. Absent: written when the prompt was sent (its chat was idle).
   */
  openPage?: OpenPage | null;
}

/** The turn without its undefined fields, as it is queued and saved. */
const withoutUndefined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

interface Running {
  chatId: string;
  release: Release;
  /**
   * Set once opencode reported the session busy. Not when the prompt call returns: an aborted turn ends in two idle
   * events, and the second can arrive after the chat's next prompt was sent.
   */
  started: boolean;
  /** The prompt call returned: from then on a session missing from opencode's busy list has ended (missed events). */
  sent?: boolean;
  /** The harness event stream dropped during the turn (e.g. opencode restarted, #28). */
  interrupted?: boolean;
  readonly: boolean;
  startedAt: number;
  /** The tab that sent the prompt: it answers the turn's browser calls (#151). */
  tabId?: string;
  /** False while still waiting for the lock (the slot is only reserved). */
  holding: boolean;
  /** Subagent sessions (`task`) whose browser calls belong to this turn (#151). */
  children: Set<string>;
  /** The prompt this turn runs, once it left the queue: Stop hands it back while it has not reached opencode. */
  turn?: Turn;
  /** Set when the prompt goes to opencode (the 'running' event): from then on Stop aborts it there. */
  prompted?: boolean;
  /** Stopped after it left the queue: it never goes to opencode, or is aborted there once its prompt call returns. */
  aborted?: boolean;
  /**
   * A message sent now interrupts it before opencode reported it busy: it is aborted once it does. Until then opencode
   * may not have stored its prompt, and an abort would lose it.
   */
  superseded?: boolean;
}

interface VaultChats {
  queue: Turn[];
  /** The running turns by chat (#174): one per chat, side by side. */
  running: Map<string, Running>;
  /** A turn is getting the lock (one at a time, so that turns sent together share one pull). */
  starting: boolean;
  /** Paths the AI wrote since no turn ran: when the last running turn ends, the pictures those pages show move next to them. */
  edited: Set<string>;
  /** Pictures are being moved under the last turn's lock: no turn may join meanwhile. */
  tidying: boolean;
  /** Sessions found busy at startup that we didn't start; the lock is held until they're idle. */
  adopted: { ids: Set<string>; release: Release } | null;
  unsubscribe: () => void;
  /** Directory the subscription is for; a vault-root change needs a new one. */
  dir: string;
  listeners: Map<string, Set<Listener>>;
  /**
   * Per chat: the text and thinking parts streamed in its turn. opencode stores a part's text only once the part is
   * complete, so a client that connects in the middle gets them from here.
   */
  live: Map<string, Map<string, Extract<ChatEvent, { type: 'part' }>>>;
  poll?: NodeJS.Timeout;
}

/** Idle safety net for a missed event: poll opencode's busy list while a turn runs. */
const POLL_MS = 3000;
/** How long a command listing waits for a pull or commit to end before it skips the skill refresh. */
const SYNC_WAIT_MS = 10_000;

/**
 * Chats = opencode sessions, one vault each (mvp §3.2 Chat API). One running turn per chat, chats side by side (#174);
 * a chat's further prompts queue. A turn starts with a pull under the exclusive lock, or joins the turns already
 * running without one, then holds the shared lock until opencode reports the session idle. Turns outlive client
 * connections.
 */
export class ChatService {
  private v = new Map<string, VaultChats>();
  /** Per vault: the skill stamp opencode's skill list was last refreshed for. */
  private stamps = new Map<string, string>();
  /** AI-written titles and drift suggestions (#148). */
  readonly titles: ChatTitles;

  constructor(
    private readonly vaults: Vaults,
    private readonly store: ConfigStore,
    private readonly harness: Harness,
    /** The vaults dir as the harness sees it (`/vaults` in compose). */
    private readonly harnessVaultsDir: string,
  ) {
    this.titles = new ChatTitles(store, harness, (id) => this.dir(id), harnessVaultsDir, (id, e) => vaults.publish(id, e));
  }

  /** Opens one event subscription per ready vault; adopts turns still running in opencode. */
  async init(): Promise<void> {
    for (const vault of this.vaults.list()) if (vault.state === 'ready' || vault.state === 'conflict') await this.watch(vault.id);
  }

  private saveQueue(vaultId: string): Promise<void> {
    const q = this.v.get(vaultId)?.queue ?? [];
    return this.store
      .update((c) => {
        if (q.length) c.queued[vaultId] = q.map(({ id, chatId, text, attachments, openPage, tabId, timeZone, locale }) => withoutUndefined({ id, chatId, text, ...(attachments?.length ? { attachments } : {}), openPage, tabId, timeZone, locale }));
        else delete c.queued[vaultId];
      })
      .catch(() => undefined);
  }

  /** Deletes every chat of a vault (it is being removed, #34). */
  async deleteAllChats(vaultId: string) {
    const dir = this.dir(vaultId);
    // A vault carrying harness config never reached opencode, so it has no chats to delete.
    if (!this.vaults.harnessConfigIn(vaultId))
      for (const s of await this.harness.listSessions(dir).catch(() => [])) {
        await this.harness.deleteSession(dir, s.id).catch(() => undefined);
        await removeOpenPage(this.vaults.vaultsPath(), s.id).catch(() => undefined);
        await this.vaults.browserCalls.removeChat(vaultId, s.id).catch(() => undefined);
      }
    this.vaultRemoved(vaultId);
    await this.store.update((c) => { delete c.queued[vaultId]; });
    await this.titles.forget(vaultId);
  }

  close() {
    for (const c of this.v.values()) {
      c.unsubscribe();
      clearInterval(c.poll);
    }
  }

  dir(vaultId: string): string {
    const vault = this.vaults.getVault(vaultId);
    return posix.join(this.harnessVaultsDir, vaultId, vault.root);
  }

  /**
   * `guard`: hold the lock while asking opencode for busy sessions (startup / vault ready),
   * so no exclusive op runs next to a turn left over from before a restart (mvp §2.4).
   */
  private async attach(vaultId: string, guard = false): Promise<VaultChats> {
    this.refuseUnsafe(vaultId);
    const dir = this.dir(vaultId);
    let c = this.v.get(vaultId);
    if (c && (c.dir === dir || c.running.size || c.queue.length)) return c;
    if (c) this.vaultRemoved(vaultId);
    c = { queue: [], running: new Map(), starting: false, edited: new Set(), tidying: false, adopted: null, listeners: new Map(), live: new Map(), unsubscribe: () => undefined, dir };
    this.v.set(vaultId, c);
    c.unsubscribe = this.harness.subscribe(
      dir,
      (e) => this.onEvent(vaultId, e),
      // A pull may bring harness config in later; never (re)connect then.
      () => this.vaults.harnessConfigIn(vaultId) === null,
    );
    const lock = this.vaults.lock(vaultId);
    let release = guard ? await lock.acquireShared('turn') : null;
    let busy: string[];
    try {
      busy = await this.busyWithRetry(dir, guard ? 15 : 0);
    } catch (e) {
      release?.();
      // Another request may already use this entry (queued or running turn): keep it then.
      if (!c.running.size && c.queue.length === 0) this.vaultRemoved(vaultId);
      throw e;
    }
    if (busy.length > 0) {
      release ??= await lock.acquireShared('turn');
      c.adopted = { ids: new Set(busy), release };
      this.startPoll(vaultId);
    } else release?.();
    if (guard) {
      // Prompts queued before a restart run now (#37).
      // Entries saved before #155 have no id.
      const saved = (this.store.get().queued[vaultId] ?? []).map((t) => ({ ...t, id: t.id ?? randomUUID() }));
      if (saved.length) {
        c.queue.push(...saved.filter((t) => !c.queue.some((q) => q.id === t.id)));
        void this.kick(vaultId);
      }
    }
    return c;
  }

  private refuseUnsafe(vaultId: string) {
    const found = this.vaults.harnessConfigIn(vaultId);
    if (found) throw new HttpError(409, unsafeMessage(found), 'unsafe-config');
  }

  /** Opens the vault's event subscription (startup, vault added or re-cloned). */
  async watch(vaultId: string): Promise<void> {
    await this.attach(vaultId, true).catch((e) => console.warn(`chat watch ${vaultId}:`, (e as Error).message));
  }

  /** Startup/ready (`retries` > 0): wait up to 30 s, then assume none. On a request: fail fast (503). */
  private async busyWithRetry(dir: string, retries: number): Promise<string[]> {
    for (let i = 0; ; i++) {
      try {
        return await this.harness.busySessions(dir);
      } catch (e) {
        if (retries === 0) throw aiUnavailable();
        // compose starts us after opencode is healthy; give a restarting opencode 30 s.
        if (i >= retries) {
          console.warn(`opencode unreachable, assuming no running turn in ${dir}:`, (e as Error).message);
          return [];
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  private async chats(vaultId: string): Promise<VaultChats> {
    const vault = this.vaults.getVault(vaultId);
    if (vault.state !== 'ready' && vault.state !== 'conflict') throw new HttpError(409, `vault is ${vault.state}`, 'not-ready');
    this.refuseUnsafe(vaultId);
    return this.attach(vaultId);
  }

  private async requireChat(vaultId: string, chatId: string) {
    await this.chats(vaultId);
    if (await this.harness.sessionExists(this.dir(vaultId), chatId)) return;
    if (!(await this.harness.health().catch(() => false)))
      throw aiUnavailable();
    throw new HttpError(404, `no such chat: ${chatId}`);
  }

  turnState(vaultId: string, chatId: string): TurnState {
    const c = this.v.get(vaultId);
    // A running chat may have more prompts queued (#155): it stays running until its turn ends.
    if (c?.running.get(chatId)?.holding) return 'running';
    if (c?.adopted?.ids.has(chatId)) return 'running';
    // A turn stays in the queue until it holds the lock (the pull may still be running).
    if (c?.queue.some((t) => t.chatId === chatId)) return 'queued';
    return 'idle';
  }

  /** The chat's queued prompts, oldest first (#155). */
  private queuedOf(vaultId: string, chatId: string): QueuedPrompt[] {
    return (this.v.get(vaultId)?.queue ?? []).filter((t) => t.chatId === chatId)
      .map(({ id, text, attachments }) => ({ id, text, ...(attachments?.length ? { attachments } : {}) }));
  }

  async list(vaultId: string): Promise<ChatSummary[]> {
    await this.chats(vaultId);
    return (await this.harness.listSessions(this.dir(vaultId))).map((s) => {
      const titleSuggestion = this.titles.suggestion(vaultId, s.id);
      return { ...s, turn: this.turnState(vaultId, s.id), ...(titleSuggestion ? { titleSuggestion } : {}) };
    });
  }

  async create(vaultId: string): Promise<{ chatId: string }> {
    await this.chats(vaultId);
    return { chatId: await this.harness.createSession(this.dir(vaultId)) };
  }

  async get(vaultId: string, chatId: string): Promise<ChatDetail> {
    await this.requireChat(vaultId, chatId);
    const dir = this.dir(vaultId);
    const [messages, sessions] = await Promise.all([this.harness.messages(dir, chatId), this.harness.listSessions(dir)]);
    const titleSuggestion = this.titles.suggestion(vaultId, chatId);
    return {
      id: chatId,
      title: sessions.find((s) => s.id === chatId)?.title ?? '',
      messages,
      turn: this.turnState(vaultId, chatId),
      queued: this.queuedOf(vaultId, chatId),
      ...(titleSuggestion ? { titleSuggestion } : {}),
    };
  }

  /** The user's title for the chat (accepting a suggestion, #148). */
  async rename(vaultId: string, chatId: string, title: string): Promise<void> {
    await this.requireChat(vaultId, chatId);
    await this.titles.rename(vaultId, chatId, title);
  }

  /** Keeps the title: drops the chat's title suggestion. */
  async keepTitle(vaultId: string, chatId: string): Promise<void> {
    await this.requireChat(vaultId, chatId);
    await this.titles.dismiss(vaultId, chatId);
  }

  async remove(vaultId: string, chatId: string): Promise<void> {
    await this.requireChat(vaultId, chatId);
    if (this.turnState(vaultId, chatId) !== 'idle') throw new HttpError(409, 'stop the running turn first', 'busy');
    await this.harness.deleteSession(this.dir(vaultId), chatId);
    await removeOpenPage(this.vaults.vaultsPath(), chatId);
    await this.vaults.browserCalls.removeChat(vaultId, chatId);
    await this.titles.forget(vaultId, chatId);
  }

  /** Queues the prompt and returns its id. A busy chat's prompt waits behind its own turn (#155). */
  async prompt(vaultId: string, chatId: string, text: string, attachments?: string[], openPage?: OpenPage, client: PromptClient = {}): Promise<{ id: string }> {
    await this.requireChat(vaultId, chatId);
    const c = this.v.get(vaultId)!;
    if (this.queuedOf(vaultId, chatId).length >= MAX_QUEUED) throw new HttpError(409, `At most ${MAX_QUEUED} messages can wait in a chat`, 'queue-full');
    const idle = this.turnState(vaultId, chatId) === 'idle';
    // What the AI's current_page tool reports (#143); none = nothing open, never the page of an earlier prompt.
    // A busy chat's turn still reads its own page: this one is written when its turn starts.
    if (idle) {
      if (openPage) await writeOpenPage(this.vaults.vaultsPath(), chatId, openPage);
      else await removeOpenPage(this.vaults.vaultsPath(), chatId);
    }
    const id = randomUUID();
    c.queue.push(withoutUndefined({ id, chatId, text, ...(attachments?.length ? { attachments } : {}), ...(idle ? {} : { openPage: openPage ?? null }), ...client }));
    // 202 means the prompt survives a backend restart (#37).
    await this.saveQueue(vaultId);
    this.emitQueue(vaultId, chatId);
    if (this.turnState(vaultId, chatId) === 'queued') this.emit(vaultId, chatId, this.queuedEvent(vaultId));
    if (idle) void this.titleFromFirstPrompt(vaultId, chatId, text || (attachments?.[0]?.split('/').pop() ?? ''));
    void this.kick(vaultId);
    return { id };
  }

  private emitQueue(vaultId: string, chatId: string, started?: string) {
    this.emit(vaultId, chatId, { type: 'queue', queued: this.queuedOf(vaultId, chatId), ...(started ? { started } : {}) });
  }

  /** Takes queued prompts of a chat out of the queue; the chat goes idle when nothing else of it waits or runs. */
  private takeBack(vaultId: string, chatId: string, ids: Set<string>): Turn[] {
    const c = this.v.get(vaultId)!;
    const taken = c.queue.filter((t) => t.chatId === chatId && ids.has(t.id));
    if (!taken.length) return [];
    c.queue = c.queue.filter((t) => !taken.includes(t));
    void this.saveQueue(vaultId);
    this.emitQueue(vaultId, chatId);
    if (this.turnState(vaultId, chatId) === 'idle') {
      this.emit(vaultId, chatId, { type: 'turn', state: 'idle' });
      this.endStreams(vaultId, chatId);
    }
    return taken;
  }

  /** A queued prompt with its files as composer chips; a file gone meanwhile is left out. */
  private async returned(vaultId: string, t: Turn): Promise<ReturnedPrompt> {
    const attachments: ReturnedPrompt['attachments'] = [];
    for (const path of t.attachments ?? []) {
      try {
        const abs = await this.vaults.rawFile(vaultId, path);
        const version = await versionOfFile(abs);
        if (version !== null) attachments.push({ path, version, mime: uploadMime(path), size: (await stat(abs)).size });
      } catch {
        // gone or not a vault file: nothing to give back
      }
    }
    return { id: t.id, text: t.text, attachments };
  }

  /** Takes one queued prompt back before it runs (#155): the composer gets it to edit, or ✕ deletes its files. */
  async unqueue(vaultId: string, chatId: string, id: string): Promise<ReturnedPrompt> {
    await this.chats(vaultId);
    const [t] = this.takeBack(vaultId, chatId, new Set([id]));
    if (!t) throw new HttpError(404, 'That message is no longer waiting: it has started or was removed.', 'not-queued');
    return this.returned(vaultId, t);
  }

  /**
   * Send now: the queued prompt goes to the front of its chat's queue and the chat's running turn is interrupted, so it
   * runs next. The other queued prompts stay. What the AI wrote so far stays in the chat, so it knows where it was.
   */
  async sendNow(vaultId: string, chatId: string, id: string): Promise<void> {
    await this.chats(vaultId);
    const c = this.v.get(vaultId)!;
    const t = c.queue.find((q) => q.chatId === chatId && q.id === id);
    if (!t) throw new HttpError(404, 'That message is no longer waiting: it has started or was removed.', 'not-queued');
    c.queue = [t, ...c.queue.filter((q) => q !== t)];
    void this.saveQueue(vaultId);
    this.emitQueue(vaultId, chatId);
    const running = c.running.get(chatId);
    if (running?.holding && !running.started) running.superseded = true;
    else if (running?.holding || c.adopted?.ids.has(chatId)) await this.harness.abort(this.dir(vaultId), chatId);
  }

  /** opencode names new sessions "New session - <date>"; name the chat after its first prompt (the UI cuts it with CSS; the cap only guards pasted walls of text). */
  private async titleFromFirstPrompt(vaultId: string, chatId: string, text: string) {
    const dir = this.dir(vaultId);
    const s = (await this.harness.listSessions(dir).catch(() => [])).find((x) => x.id === chatId);
    if (!s || !/^New session/.test(s.title)) return;
    const title = text.replace(/\s+/g, ' ').trim();
    await this.harness.setTitle(dir, chatId, title.length > 500 ? `${title.slice(0, 499)}…` : title).catch(() => undefined);
  }

  /** What a queued turn waits for: a sync (pull/commit/…), or other chats' turns that a sync waits for. */
  private queuedEvent(vaultId: string): ChatEvent {
    const c = this.v.get(vaultId);
    const turnAhead = Boolean([...(c?.running.values() ?? [])].some((r) => r.holding) || c?.adopted || this.vaults.lock(vaultId).busy === 'turn');
    return { type: 'turn', state: 'queued', waiting: turnAhead ? 'turn' : 'sync' };
  }

  /**
   * Stop: ends the chat's running turn and hands back all its queued prompts (#155), so none starts after a Stop
   * and none is lost: the client puts them back into the composer.
   */
  async abort(vaultId: string, chatId: string): Promise<{ restored: ReturnedPrompt[] }> {
    await this.chats(vaultId);
    const c = this.v.get(vaultId)!;
    const taken = this.takeBack(vaultId, chatId, new Set(c.queue.filter((t) => t.chatId === chatId).map((t) => t.id)));
    const reserved = c.running.get(chatId);
    const running = reserved?.holding ? reserved : null;
    if (running && !running.prompted) {
      // Out of the queue, not at opencode yet (open page, attachment check): it never goes there, and comes back too.
      running.aborted = true;
      if (running.turn) taken.unshift(running.turn);
    } else if (running) {
      running.aborted = true;
      // The lock is released once opencode reports the session idle.
      await this.harness.abort(this.dir(vaultId), chatId);
    } else if (c.adopted?.ids.has(chatId)) await this.harness.abort(this.dir(vaultId), chatId);
    return { restored: await Promise.all(taken.map((t) => this.returned(vaultId, t))) };
  }

  /**
   * Streams the mapped events of the running or queued turn; ends when the turn is idle.
   * Returns an unsubscribe function.
   */
  stream(vaultId: string, chatId: string, send: Listener, end: () => void): () => void {
    const state = this.v.has(vaultId) ? this.turnState(vaultId, chatId) : 'idle';
    const running = this.v.get(vaultId)?.running.get(chatId);
    if (state === 'queued') send(this.queuedEvent(vaultId));
    else send({ type: 'turn', state, ...(state === 'running' && running?.readonly ? { readonly: true } : {}) });
    // The queue as it is now: a prompt may have started since the client loaded the chat (#155).
    if (state !== 'idle') send({ type: 'queue', queued: this.queuedOf(vaultId, chatId) });
    if (state === 'idle') {
      end();
      return () => undefined;
    }
    const c = this.v.get(vaultId)!;
    for (const e of c.live.get(chatId)?.values() ?? []) send(e);
    let set = c.listeners.get(chatId);
    if (!set) c.listeners.set(chatId, (set = new Set()));
    const l: Listener = (e) => {
      send(e);
      if (e.type === 'turn' && e.state === 'idle') {
        set!.delete(l);
        end();
      }
    };
    set.add(l);
    return () => set!.delete(l);
  }

  // ---- turn lifecycle ----

  /**
   * The lock for a chat's next turn. Next to running turns it joins them: no pull (it needs the vault to itself) and
   * no skill refresh (it would end their sessions). Otherwise, or when a pull or commit waits, it takes its place in
   * line, pulls and keeps the lock shared.
   */
  private async turnLock(vaultId: string, c: VaultChats): Promise<Release> {
    const lock = this.vaults.lock(vaultId);
    const joined = lock.holds('turn') && !c.tidying ? lock.tryShared('turn') : null;
    if (joined) return joined;
    return lock.exclusiveThenShared('turn', async () => {
      await this.vaults.pullUnlocked(vaultId);
      // After the pull and the agents move, before the prompt: no turn runs in this vault now.
      // A running commit-message proposal would be cut off: the next listing refreshes instead.
      if (!this.vaults.isProposing(vaultId))
        await this.refreshSkills(vaultId).catch((e) => console.warn(`skill refresh ${vaultId}:`, (e as Error).message));
    });
  }

  /** Starts the oldest queued prompt of a chat without a running turn, then the next chat's. */
  private async kick(vaultId: string) {
    const c = this.v.get(vaultId);
    if (!c || c.starting) return;
    const next = c.queue.find((t) => !c.running.has(t.chatId) && !c.adopted?.ids.has(t.chatId));
    if (!next) return;
    const { chatId } = next;
    // Reserve the chat's slot before awaiting anything, so a second kick doesn't start a turn too.
    c.starting = true;
    const running: Running = { chatId, release: () => undefined, started: false, readonly: false, startedAt: Date.now(), holding: false, children: new Set() };
    c.running.set(chatId, running);
    try {
      running.release = await this.turnLock(vaultId, c);
    } catch (e) {
      c.starting = false;
      c.running.delete(chatId);
      // Stop, Edit or ✕ may have taken it back while it waited for the lock: then the error is nobody's.
      const i = c.queue.indexOf(next);
      if (i >= 0) {
        c.queue.splice(i, 1);
        void this.saveQueue(vaultId);
        this.emitQueue(vaultId, chatId, next.id);
        this.emit(vaultId, chatId, { type: 'error', message: `pull before the turn failed: ${(e as Error).message}` });
        this.finish(vaultId, chatId);
      }
      return void this.kick(vaultId);
    }
    c.starting = false;
    // The chat's first prompt now: the one it started for may have been taken back or overtaken (send now) meanwhile.
    const turn = c.queue.find((t) => t.chatId === chatId);
    if (!turn) {
      running.release();
      c.running.delete(chatId);
      return void this.kick(vaultId);
    }
    c.queue.splice(c.queue.indexOf(turn), 1);
    void this.saveQueue(vaultId);
    running.holding = true;
    running.turn = turn;
    this.emitQueue(vaultId, turn.chatId, turn.id);
    // The next chat needn't wait for this one.
    void this.kick(vaultId);
    // A prompt sent while its chat was busy brings its open page now (#155).
    if (turn.openPage !== undefined)
      await (turn.openPage ? writeOpenPage(this.vaults.vaultsPath(), turn.chatId, turn.openPage) : removeOpenPage(this.vaults.vaultsPath(), turn.chatId)).catch(() => undefined);
    // The pull may just have brought in opencode project config (#27): never send it the dir.
    const unsafe = this.vaults.harnessConfigIn(vaultId);
    if (unsafe) {
      this.emit(vaultId, turn.chatId, { type: 'error', message: unsafeMessage(unsafe) });
      return this.endTurn(vaultId, turn.chatId);
    }
    // Checked now, not at prompt time: a file may be discarded while the turn waits.
    try {
      for (const path of turn.attachments ?? []) await this.vaults.checkAttachment(vaultId, path);
    } catch (e) {
      this.emit(vaultId, turn.chatId, { type: 'error', message: (e as Error).message });
      return this.endTurn(vaultId, turn.chatId);
    }
    // A command turn: `/name` of one of the vault's commands; any other text is a plain turn.
    let instructions: string | undefined;
    try {
      instructions = await this.instructionsFor(vaultId, turn.text);
    } catch (e) {
      this.emit(vaultId, turn.chatId, { type: 'error', message: (e as Error).message });
      return this.endTurn(vaultId, turn.chatId);
    }
    // Stopped while it got ready: Stop already handed the prompt back.
    if (running.aborted) return this.endTurn(vaultId, turn.chatId);
    running.prompted = true;
    running.readonly = this.vaults.isConflict(vaultId);
    running.startedAt = Date.now();
    running.tabId = turn.tabId;
    this.emit(vaultId, turn.chatId, { type: 'turn', state: 'running', ...(running.readonly ? { readonly: true } : {}) });
    const settings = this.store.get().settings;
    try {
      await this.harness.prompt(this.dir(vaultId), turn.chatId, {
        text: turn.text,
        agent: running.readonly ? 'vault-readonly' : 'vault',
        model: settings.model,
        // Sent with every turn, `false` included: opencode keeps the rule on the session. A session rule beats
        // the agent's, so save_url (it writes) is sent false in a read-only turn.
        tools: { websearch: settings.webAccess, webfetch: settings.webAccess, save_url: settings.webAccess && !running.readonly },
        ...(instructions ? { instructions } : {}),
        localTime: localTimeLine(new Date(), turn.timeZone, turn.locale),
        ...(turn.attachments?.length ? { files: turn.attachments.map((path) => ({ path, mime: uploadMime(path), url: pathToFileURL(posix.join(this.dir(vaultId), path)).href })) } : {}),
      });
      running.sent = true;
      this.startPoll(vaultId);
      // Stopped while the prompt call was on its way: opencode may not have been busy yet when Stop aborted.
      if (running.aborted) await this.harness.abort(this.dir(vaultId), turn.chatId).catch(() => undefined);
    } catch (e) {
      this.emit(vaultId, turn.chatId, { type: 'error', message: (e as Error).message });
      this.endTurn(vaultId, turn.chatId);
    }
  }

  /** The vault's command list: vault skills first, then app skills, each A–Z. */
  async commands(vaultId: string): Promise<Command[]> {
    await this.chats(vaultId);
    // Disposing must never hit a turn: refresh only while no turn runs or is about to start, holding the
    // lock shared so none can start meanwhile (saves and the background fetch may go on). A pull or commit
    // (e.g. the pull on vault open) is short and may bring skills: wait for it, without queueing for the lock.
    const lock = this.vaults.lock(vaultId);
    for (const end = Date.now() + SYNC_WAIT_MS; lock.busy === 'sync' && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
    const c = this.v.get(vaultId);
    const release = lock.busy === 'none' && !c?.running.size && !c?.adopted && !this.vaults.isProposing(vaultId) ? lock.tryShared('refresh') : null;
    if (release) {
      try {
        await this.refreshSkills(vaultId);
      } catch {
        // opencode down: the listing below reports it
      } finally {
        release();
      }
    }
    let list;
    try {
      list = await this.vaultCommands(vaultId);
    } catch (e) {
      if (!(await this.harness.health().catch(() => false))) throw aiUnavailable();
      throw e;
    }
    const rank = (c: Command) => (c.source === 'vault' ? 0 : 1);
    return list
      .map(({ name, description, source, replaces }): Command => ({ name, description, source, ...(replaces ? { replaces } : {}) }))
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  /**
   * opencode's command list for the vault, with the rule on a name clash applied: the vault skill wins.
   * opencode's own pick between a vault skill and an app skill of the same name isn't stable, so the
   * vault's skill is read from its skill folder here and replaces the app's entry.
   */
  private async vaultCommands(vaultId: string): Promise<(HarnessCommand & { replaces?: true })[]> {
    const list = await this.harness.commands(this.dir(vaultId));
    // App skills' names: the vaults dir itself never holds vault skills (security.md).
    const app = new Set((await this.harness.commands(this.harnessVaultsDir).catch(() => [])).filter((c) => c.source === 'app').map((c) => c.name));
    const own = await this.vaultSkills(vaultId);
    return list.map((c) => {
      if (!app.has(c.name)) return c;
      const mine = own.get(c.name);
      if (c.source === 'app' && !mine) return c;
      return { ...(mine ?? c), source: 'vault' as const, replaces: true as const };
    });
  }

  /** Skills in the vault root's skill folder, read the way opencode reads them (frontmatter `name`, `description`; the body). */
  private async vaultSkills(vaultId: string): Promise<Map<string, HarnessCommand>> {
    const base = join(this.vaults.vaultRootDir(vaultId), '.agents/skills');
    const out = new Map<string, HarnessCommand>();
    for (const folder of await readdir(base).catch(() => [] as string[])) {
      const text = await readFile(join(base, folder, 'SKILL.md'), 'utf8').catch(() => null);
      if (text === null) continue;
      const { field, body } = readFrontmatter(text);
      const name = field('name') || folder;
      out.set(name, { name, description: field('description') ?? '', source: 'vault', template: `${body}\n\nBase directory for this skill: ${posix.join(this.dir(vaultId), '.agents/skills', folder)}` });
    }
    return out;
  }

  /**
   * Refreshes opencode's skill list when a SKILL.md changed since the last refresh (pull, edit, agents
   * move). The caller holds the vault lock, so no turn starts meanwhile. The first check after a start counts as changed.
   */
  private async refreshSkills(vaultId: string) {
    const files = await this.skillFiles(vaultId);
    const stamp = (await Promise.all(files.map(async (f) => {
      const st = await stat(f).catch(() => null);
      return `${f}:${st?.mtimeMs}:${st?.size}`;
    }))).sort().join('\n');
    if (this.stamps.get(vaultId) === stamp) return;
    await this.harness.refresh(this.dir(vaultId));
    this.stamps.set(vaultId, stamp);
  }

  /** `SKILL.md` files under `.agents/skills/` in the vault root and each folder up to the clone root (where opencode looks). */
  private async skillFiles(vaultId: string): Promise<string[]> {
    const root = this.vaults.vaultRootDir(vaultId);
    const segs = this.vaults.getVault(vaultId).root.split('/').filter(Boolean);
    const dirs = segs.map((_, i) => join(root, ...segs.slice(i).map(() => '..'))).concat(root);
    const out: string[] = [];
    for (const d of dirs) {
      const base = join(d, '.agents/skills');
      const entries = await readdir(base, { recursive: true }).catch(() => [] as string[]);
      for (const e of entries) if (e === 'SKILL.md' || e.endsWith('/SKILL.md')) out.push(join(base, e));
    }
    return out;
  }

  /** The hidden instructions of a command turn, or undefined for a plain turn. */
  private async instructionsFor(vaultId: string, text: string): Promise<string | undefined> {
    const parsed = parseCommand(text);
    if (!parsed) return undefined;
    const cmd = (await this.vaultCommands(vaultId)).find((c) => c.name === parsed.name);
    if (!cmd) return undefined;
    // An app skill is self-contained; its base directory is outside the vault.
    const template = cmd.source === 'app' ? withoutBaseDir(cmd.template) : cmd.template;
    return commandInstructions(cmd.name, expandCommand(template, parsed.args));
  }

  private endTurn(vaultId: string, chatId: string) {
    const c = this.v.get(vaultId);
    const running = c?.running.get(chatId);
    if (!c || !running) return;
    const { release, interrupted, children } = running;
    c.running.delete(chatId);
    // While other turns run, the pages they may be writing stay where they are; the last one to end tidies for all.
    const last = this.vaults.lock(vaultId).count('turn') <= 1;
    const pages = last ? [...c.edited].filter((p) => /\.md$/i.test(p)) : [];
    if (last) c.edited.clear();
    // Under the turn lock still, so no next turn writes while pages move.
    if (pages.length) {
      c.tidying = true;
      void this.vaults.tidyAttachments(vaultId, pages)
        .catch((e: Error) => console.warn(`tidy attachments ${vaultId}:`, e.message))
        .finally(() => { c.tidying = false; release(); });
    } else release();
    const calls = this.vaults.browserCalls;
    if (last) void calls.closeVault(vaultId).catch(() => undefined);
    else for (const id of [chatId, ...children]) void calls.removeChat(vaultId, id).catch(() => undefined);
    if (interrupted)
      this.emit(vaultId, chatId, { type: 'error', message: 'The AI service restarted during this turn, so the answer may be incomplete. Send the prompt again.' });
    this.finish(vaultId, chatId);
    void this.kick(vaultId);
    // After the 2nd turn a title, every 10th a drift check (#148); never holds up the next turn.
    void this.titles.afterTurn(vaultId, chatId, Date.now());
  }

  /** A chat's turn ended: idle, or queued while more of its prompts wait for their start (#155; its streams go on). */
  private finish(vaultId: string, chatId: string) {
    const queue = this.v.get(vaultId)?.queue ?? [];
    if (queue.some((t) => t.chatId === chatId)) this.emit(vaultId, chatId, { type: 'turn', state: 'queued', waiting: 'sync' });
    else {
      this.emit(vaultId, chatId, { type: 'turn', state: 'idle' });
      this.endStreams(vaultId, chatId);
    }
    this.stopPollIfIdle(vaultId);
  }

  private endStreams(vaultId: string, chatId: string) {
    this.v.get(vaultId)?.listeners.delete(chatId);
  }

  private startPoll(vaultId: string) {
    const c = this.v.get(vaultId);
    if (!c || c.poll) return;
    c.poll = setInterval(() => void this.resync(vaultId), POLL_MS);
  }

  private stopPollIfIdle(vaultId: string) {
    const c = this.v.get(vaultId);
    if (c && !c.running.size && !c.adopted && c.poll) {
      clearInterval(c.poll);
      c.poll = undefined;
    }
  }

  /** Reconciles with opencode's busy list (missed idle events, adopted turns after restart). */
  private async resync(vaultId: string) {
    const c = this.v.get(vaultId);
    if (!c) return;
    let busy: string[];
    try {
      busy = await this.harness.busySessions(this.dir(vaultId));
    } catch {
      return;
    }
    if (c.adopted) for (const id of [...c.adopted.ids]) if (!busy.includes(id)) this.endAdopted(vaultId, id);
    for (const r of c.running.values()) if (r.sent && !r.started && busy.includes(r.chatId)) this.turnBusy(vaultId, r);
    for (const r of [...c.running.values()]) if ((r.started || r.sent) && !busy.includes(r.chatId) && Date.now() - r.startedAt > POLL_MS) this.endTurn(vaultId, r.chatId);
    this.stopPollIfIdle(vaultId);
  }

  /** opencode works on the turn, so it has the prompt: a message sent now may interrupt it from here on. */
  private turnBusy(vaultId: string, r: Running) {
    r.started = true;
    if (!r.superseded) return;
    r.superseded = false;
    void this.harness.abort(this.dir(vaultId), r.chatId).catch(() => undefined);
  }

  private endAdopted(vaultId: string, chatId: string) {
    const c = this.v.get(vaultId);
    if (!c?.adopted?.ids.delete(chatId)) return;
    void this.vaults.browserCalls.removeChat(vaultId, chatId).catch(() => undefined);
    if (c.adopted.ids.size === 0) {
      c.adopted.release();
      c.adopted = null;
    }
    this.finish(vaultId, chatId);
    void this.kick(vaultId);
  }

  private onEvent(vaultId: string, e: HarnessEvent) {
    const c = this.v.get(vaultId);
    if (!c) return;
    switch (e.type) {
      case 'file-edited':
        if (c.running.size) c.edited.add(e.path);
        void this.vaults.markAiTouched(vaultId, [e.path]).catch(() => undefined);
        return;
      case 'status':
        if (!e.sessionId) {
          // The harness stream dropped and reconnects (opencode restart?).
          for (const r of c.running.values()) if (r.holding) r.interrupted = true;
          return void this.resync(vaultId);
        }
        if (e.state === 'idle' && c.adopted?.ids.has(e.sessionId)) return this.endAdopted(vaultId, e.sessionId);
        {
          const r = c.running.get(e.sessionId);
          if (e.state === 'busy' && r) this.turnBusy(vaultId, r);
          else if (e.state === 'idle' && r?.started) this.endTurn(vaultId, e.sessionId);
        }
        return;
      case 'message':
        return this.emit(vaultId, e.sessionId, { type: 'message', message: e.message });
      case 'part':
        if (e.part.type === 'tool' && e.part.call.browser && e.part.call.callId) void this.browserCall(vaultId, e.sessionId, e.part.call, e.part.call.callId);
        return this.emit(vaultId, e.sessionId, { type: 'part', messageId: e.messageId, part: e.part });
      case 'text-delta':
        return this.emit(vaultId, e.sessionId, { type: 'text-delta', messageId: e.messageId, partId: e.partId, delta: e.delta });
      case 'error':
        if (!e.aborted) this.emit(vaultId, e.sessionId, { type: 'error', message: e.message, ...(e.origin ? { origin: e.origin } : {}) });
        return;
    }
  }

  /**
   * A browser tool's part (#151): running → ask the turn's tab; done → the call is over. `sessionId` is a chat, or a
   * subagent's session (`task`), whose call belongs to its chat's turn. An adopted turn (backend restart) has no tab.
   */
  private async browserCall(vaultId: string, sessionId: string, call: ToolCall, callId: string) {
    if (call.status === 'pending') return;
    if (call.status !== 'running') return this.vaults.browserCalls.close(vaultId, sessionId, callId);
    const c = this.v.get(vaultId);
    if (!c) return;
    let turn = c.running.get(sessionId) ?? [...c.running.values()].find((r) => r.children.has(sessionId));
    if (!turn && !c.adopted?.ids.has(sessionId)) {
      const chatId = await this.harness.rootSession(this.dir(vaultId), sessionId).catch(() => sessionId);
      turn = c.running.get(chatId);
      // Its turn ended meanwhile: nobody waits for the answer.
      if (!turn && !c.adopted?.ids.has(chatId)) return;
      turn?.children.add(sessionId);
    }
    this.vaults.browserCalls.open({ vaultId, chatId: sessionId, callId, tool: call.tool, input: {}, tabId: turn?.tabId ?? null });
  }

  private emit(vaultId: string, chatId: string, e: ChatEvent) {
    this.keepLive(vaultId, chatId, e);
    for (const l of [...(this.v.get(vaultId)?.listeners.get(chatId) ?? [])]) l(e);
  }

  private keepLive(vaultId: string, chatId: string, e: ChatEvent) {
    const c = this.v.get(vaultId);
    if (!c) return;
    if (e.type === 'turn') return void c.live.delete(chatId);
    if (e.type === 'part' && (e.part.type === 'text' || e.part.type === 'reasoning') && (c.running.has(chatId) || c.adopted?.ids.has(chatId))) {
      let parts = c.live.get(chatId);
      if (!parts) c.live.set(chatId, (parts = new Map()));
      parts.set(e.part.id, e);
    } else if (e.type === 'text-delta') {
      // A part whose start was missed (backend restart) stays out: half a text must not replace what the client has.
      const known = c.live.get(chatId)?.get(e.partId);
      if (known && 'text' in known.part) c.live.get(chatId)!.set(e.partId, { ...known, part: { ...known.part, text: known.part.text + e.delta } });
    }
  }

  vaultRemoved(vaultId: string) {
    const c = this.v.get(vaultId);
    if (!c) return;
    c.unsubscribe();
    clearInterval(c.poll);
    this.v.delete(vaultId);
  }
}

export const aiUnavailable = () => new HttpError(503, 'The AI service is not reachable right now. Try again in a moment.', 'ai-unavailable');

const unsafeMessage = (found: string) =>
  `Chat is disabled for this vault: it contains "${found}", opencode project config that would run code on the server. Remove it from the repo to use chat.`;
