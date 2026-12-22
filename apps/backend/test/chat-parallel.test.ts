import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatEvent } from '@karpathy/shared';
import { ChatService } from '../src/chat.js';
import { OpencodeHarness } from '../src/harness/opencode.js';
import { makeApp, TOKEN } from './app-helpers.js';
import { makeRemote, sh } from './helpers.js';
import { DEAD_MODEL, HANGING_MODEL, startOpencode, testDir } from './opencode-container.js';

// #174: chats of one vault run side by side. A real opencode container; HANGING_MODEL never answers, so a turn runs
// until it is stopped, without an LLM.

let oc: Awaited<ReturnType<typeof startOpencode>>;
const base = testDir('chat-parallel');
const vaultsDir = join(base, 'vaults');

beforeAll(async () => {
  oc = await startOpencode(vaultsDir, {}, undefined, { hanging: true });
}, 90_000);
afterAll(() => oc?.stop());

async function setup() {
  const remote = await makeRemote({ 'Home.md': '# Home\n', 'Other.md': 'other\n' }, { name: `p${Math.random().toString(36).slice(2, 7)}` });
  const t = await makeApp(remote.remoteBase, { dirs: { config: join(base, `config-${Math.random()}`), vaults: vaultsDir } });
  await t.store.update((c) => { c.settings.model = HANGING_MODEL; });
  const harness = new OpencodeHarness(oc.url, oc.password);
  const chat = new ChatService(t.vaults, t.store, harness, '/vaults');
  const { createApp } = await import('../src/app.js');
  const app = createApp({ token: TOKEN, vaults: t.vaults, store: t.store, chat, opencodeHealthy: () => harness.health() });
  const id = await t.addVault(remote.repo, { name: remote.repo.split('/')[1] });
  const request = (await import('supertest')).default;
  const post = (p: string, body?: object) => request(app).post(`/api/vaults/${id}${p}`).set({ Authorization: `Bearer ${TOKEN}` }).send(body);
  const newChat = async () => (await post('/chats')).body.chatId as string;
  const send = async (chatId: string, text: string) => (await post(`/chats/${chatId}/prompt`, { text })).body.id as string;
  const state = (chatId: string) => chat.turnState(id, chatId);
  /** The chat's turn runs, and opencode has it. */
  const running = (chatId: string) => expect.poll(async () => state(chatId) === 'running' && (await harness.busySessions(chat.dir(id))).includes(chatId), { timeout: 15_000 }).toBe(true);
  const idle = (chatId: string) => expect.poll(() => state(chatId), { timeout: 15_000 }).toBe('idle');
  const stop = (chatId: string) => post(`/chats/${chatId}/abort`);
  const userTexts = async (chatId: string) => (await harness.messages(chat.dir(id), chatId)).filter((m) => m.role === 'user').map((m) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
  return { ...t, id, chat, harness, remote, post, newChat, send, state, running, idle, stop, userTexts };
}

describe('chats of one vault run side by side (#174)', () => {
  it('a second and a third chat run while the first one does; stopping one leaves the others running', async () => {
    const t = await setup();
    const [a, b, c] = [await t.newChat(), await t.newChat(), await t.newChat()];
    // Sent at once: none may wait for the turn of another.
    await Promise.all([t.send(a, 'a'), t.send(b, 'b'), t.send(c, 'c')]);
    await Promise.all([t.running(a), t.running(b), t.running(c)]);
    await t.stop(b);
    await t.idle(b);
    expect([t.state(a), t.state(c)]).toEqual(['running', 'running']);
    expect(t.vaults.lock(t.id).holds('turn')).toBe(true);
    await t.stop(a);
    await t.stop(c);
    await Promise.all([t.idle(a), t.idle(c)]);
    await expect.poll(() => t.vaults.lock(t.id).isFree).toBe(true);
  }, 60_000);

  it('a turn that joins a running one does not pull; the next one with the vault to itself does', async () => {
    const t = await setup();
    const [a, b] = [await t.newChat(), await t.newChat()];
    await t.send(a, 'a');
    await t.running(a);
    await t.remote.obsidianPush({ 'Other.md': 'remote change\n' });
    const head = () => sh(t.vaults.vaultRootDir(t.id), 'rev-parse', 'HEAD').trim();
    const before = head();
    await t.send(b, 'b');
    await t.running(b);
    expect(head()).toBe(before);
    await t.stop(a);
    await t.stop(b);
    await Promise.all([t.idle(a), t.idle(b)]);
    await t.send(b, 'again');
    await t.running(b);
    expect(head()).toBe(sh(t.remote.bare, 'rev-parse', 'main').trim());
    await t.stop(b);
    await t.idle(b);
  }, 60_000);

  it('a commit waits for the running turns and goes before a chat that asks later', async () => {
    const t = await setup();
    const [a, b] = [await t.newChat(), await t.newChat()];
    await t.send(a, 'a');
    await t.running(a);
    let synced = false;
    const sync = t.vaults.lock(t.id).withExclusive(async () => { synced = true; });
    await t.send(b, 'b');
    await new Promise((r) => setTimeout(r, 300));
    expect([synced, t.state(b)]).toEqual([false, 'queued']);
    await t.stop(a);
    await sync;
    await t.running(b);
    await t.stop(b);
    await t.idle(b);
  }, 60_000);

  it('pictures move only when the last running turn ends, for the pages of all of them', async () => {
    const t = await setup();
    const tidied: string[][] = [];
    const tidy = t.vaults.tidyAttachments.bind(t.vaults);
    t.vaults.tidyAttachments = (id, pages) => { tidied.push(pages); return tidy(id, pages); };
    const [a, b] = [await t.newChat(), await t.newChat()];
    await t.send(a, 'a');
    await t.send(b, 'b');
    await Promise.all([t.running(a), t.running(b)]);
    (t.chat as unknown as { onEvent(v: string, e: object): void }).onEvent(t.id, { type: 'file-edited', path: 'Home.md' });
    await t.stop(a);
    await t.idle(a);
    expect(tidied).toEqual([]);
    await t.stop(b);
    await t.idle(b);
    await expect.poll(() => tidied).toEqual([['Home.md']]);
  }, 60_000);

  it("a turn's end leaves the browser calls of the other running chat alone", async () => {
    const t = await setup();
    const [a, b] = [await t.newChat(), await t.newChat()];
    await t.send(a, 'a');
    await t.send(b, 'b');
    await Promise.all([t.running(a), t.running(b)]);
    for (const chatId of [a, b]) t.vaults.browserCalls.open({ vaultId: t.id, chatId, callId: 'c', tool: 'user_location', input: {}, tabId: null });
    await t.stop(a);
    await t.idle(a);
    await expect.poll(() => t.vaults.browserCalls.pending(t.id).map((c) => c.chatId)).toEqual([b]);
    await t.stop(b);
    await t.idle(b);
  }, 60_000);

  it("a subagent's browser call goes to the tab of the chat it works for", async () => {
    const t = await setup();
    const [a, b] = [await t.newChat(), await t.newChat()];
    await t.post(`/chats/${a}/prompt`, { text: 'a', tabId: 'tab-aaaaaaaa' });
    await t.post(`/chats/${b}/prompt`, { text: 'b', tabId: 'tab-bbbbbbbb' });
    await Promise.all([t.running(a), t.running(b)]);
    const { createOpencodeClient } = await import('@opencode-ai/sdk/v2/client');
    const { basicAuth } = await import('../src/harness/opencode.js');
    const raw = createOpencodeClient({ baseUrl: oc.url, headers: basicAuth(oc.password) });
    const child = (await raw.session.create({ directory: t.chat.dir(t.id), parentID: a, title: 'child' })).data!.id;
    (t.chat as unknown as { onEvent(v: string, e: object): void }).onEvent(t.id, { type: 'part', sessionId: child, messageId: 'm',
      part: { type: 'tool', id: 'p', call: { id: 'p', tool: 'user_location', status: 'running', writes: false, opens: false, browser: true, callId: 'c1' } } });
    await expect.poll(() => t.vaults.browserCalls.pending(t.id)).toMatchObject([{ chatId: child, tabId: 'tab-aaaaaaaa' }]);
    // It ends with its chat's turn.
    await t.stop(a);
    await t.idle(a);
    await expect.poll(() => t.vaults.browserCalls.pending(t.id)).toEqual([]);
    await t.stop(b);
    await t.idle(b);
  }, 60_000);
});

describe('coming back to a chat that is still answering', () => {
  it('a new stream first gets the text streamed so far, which opencode stores only once the part is complete', async () => {
    const t = await setup();
    const a = await t.newChat();
    await t.send(a, 'a');
    await t.running(a);
    const event = (e: object) => (t.chat as unknown as { onEvent(v: string, e: object): void }).onEvent(t.id, { sessionId: a, messageId: 'm', ...e });
    event({ type: 'part', part: { type: 'text', id: 'p', text: '' } });
    event({ type: 'text-delta', partId: 'p', delta: 'Once upon ' });
    event({ type: 'text-delta', partId: 'p', delta: 'a time' });
    const got: ChatEvent[] = [];
    t.chat.stream(t.id, a, (e) => got.push(e), () => undefined);
    event({ type: 'text-delta', partId: 'p', delta: '.' });
    expect(got.slice(-2)).toEqual([
      { type: 'part', messageId: 'm', part: { type: 'text', id: 'p', text: 'Once upon a time' } },
      { type: 'text-delta', messageId: 'm', partId: 'p', delta: '.' },
    ]);
    await t.stop(a);
    await t.idle(a);
  }, 60_000);
});

describe('send now: a queued message interrupts the reply', () => {
  it('ends the running turn, runs the message next and leaves the other queued ones waiting', async () => {
    const t = await setup();
    const [a, other] = [await t.newChat(), await t.newChat()];
    await t.send(other, 'other');
    await t.send(a, 'long');
    await Promise.all([t.running(a), t.running(other)]);
    const got: ChatEvent[] = [];
    t.chat.stream(t.id, a, (e) => got.push(e), () => undefined);
    const later = await t.send(a, 'later');
    const urgent = await t.send(a, 'urgent');
    expect((await t.post(`/chats/${a}/queue/${urgent}/now`)).status).toBe(204);
    await expect.poll(() => t.userTexts(a), { timeout: 15_000 }).toEqual(['long', 'urgent']);
    // The interrupted turn's second idle event must not end the new one.
    await new Promise((r) => setTimeout(r, 1000));
    await t.running(a);
    expect((await t.chat.get(t.id, a)).queued).toEqual([{ id: later, text: 'later' }]);
    expect(t.state(other)).toBe('running');
    expect(got.some((e) => e.type === 'error')).toBe(false);
    expect((await t.post(`/chats/${a}/queue/${urgent}/now`)).body.code).toBe('not-queued');
    await t.stop(a);
    await t.stop(other);
    await Promise.all([t.idle(a), t.idle(other)]);
  }, 60_000);

  it('a turn not yet at opencode is not lost: its message goes there, then the urgent one', async () => {
    const t = await setup();
    const a = await t.newChat();
    await mkdir(join(t.vaults.vaultRootDir(t.id), 'Sources/upload-s'), { recursive: true });
    await writeFile(join(t.vaults.vaultRootDir(t.id), 'Sources/upload-s/a.png'),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    let reached = false;
    const check = t.vaults.checkAttachment.bind(t.vaults);
    t.vaults.checkAttachment = async (id, path) => { reached = true; await gate; return check(id, path); };
    await t.post(`/chats/${a}/prompt`, { text: 'first', attachments: ['Sources/upload-s/a.png'] });
    await expect.poll(() => reached).toBe(true);
    const urgent = await t.send(a, 'urgent');
    expect((await t.post(`/chats/${a}/queue/${urgent}/now`)).status).toBe(204);
    go();
    await expect.poll(() => t.userTexts(a), { timeout: 15_000 }).toEqual(['first', 'urgent']);
    await t.stop(a);
    await t.idle(a);
  }, 60_000);

  it('fast turns still end by themselves (dead model)', async () => {
    const t = await setup();
    await t.store.update((c) => { c.settings.model = DEAD_MODEL; });
    const a = await t.newChat();
    await t.send(a, 'one');
    await t.send(a, 'two');
    await expect.poll(() => t.userTexts(a), { timeout: 20_000 }).toEqual(['one', 'two']);
    await t.idle(a);
  }, 60_000);
});
