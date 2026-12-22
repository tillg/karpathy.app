// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, renderApp, setViewport, VAULT } from '../test/fake-api';
import { ChatPane } from './ChatPane';

beforeEach(() => {
  setViewport(false);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

const CHATS = `/api/vaults/${VAULT}/chats`;
const running = (more: object = {}) => ({ id: 'c1', title: 'T', turn: 'running', queued: [], messages: [
  { id: 'u1', role: 'user', createdAt: 1, parts: [{ type: 'text', id: 'p', text: 'first' }] },
  { id: 'a1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', id: 'pa', text: 'Hello' }] },
], ...more });

async function openRunning(routes: Record<string, unknown> = {}, more: object = {}) {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const api = fakeApi({ routes: {
    [`GET ${CHATS}`]: [{ id: 'c1', title: 'T', updatedAt: 1, turn: 'running' }],
    [`GET ${CHATS}/c1`]: running(more),
    [`GET ${CHATS}/c1/stream`]: () => new Response(new ReadableStream({ start: (c) => { ctrl = c; } })),
    ...routes,
  } });
  renderApp(<ChatPane />);
  fireEvent.click(await screen.findByTestId('chat-item'));
  await screen.findByTestId('chat-stop');
  await waitFor(() => expect(ctrl).toBeTruthy());
  const delta = async (text: string) => {
    act(() => ctrl.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: 'text-delta', messageId: 'a1', partId: 'pa', delta: text })}\n`)));
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain(text.trim()));
  };
  return { api, delta };
}

describe('scrolling while the AI replies (#173)', () => {
  // jsdom has no layout: a 1000 px list in a 200 px box, growing with each delta.
  let height = 1000;
  beforeEach(() => {
    height = 1000;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 200);
  });
  const scroller = () => screen.getByRole('region', { name: 'Messages' });
  const scrollTo = (top: number) => { scroller().scrollTop = top; fireEvent.scroll(scroller()); };

  it('scrolled up, new text leaves the position alone; back at the end, it follows again', async () => {
    const { delta } = await openRunning();
    scrollTo(800);
    height = 1100;
    await delta(' one');
    expect(scroller().scrollTop).toBe(1100); // jsdom doesn't clamp: scrolled to scrollHeight
    scrollTo(300);
    height = 1200;
    await delta(' two');
    expect(scroller().scrollTop).toBe(300);
    scrollTo(1000);
    height = 1300;
    await delta(' three');
    expect(scroller().scrollTop).toBe(1300);
  });

  it('near the end, the direction counts: down follows again (the text grows under the scroll), up lets go', async () => {
    const { delta } = await openRunning();
    scrollTo(800);
    scrollTo(740);
    height = 1050;
    await delta(' one');
    expect(scroller().scrollTop).toBe(740);
    scrollTo(750); // 100 px short of the new end
    height = 1100;
    await delta(' two');
    expect(scroller().scrollTop).toBe(1100);
  });

  it('sending a message goes to the end', async () => {
    await openRunning({ [`POST ${CHATS}/c1/prompt`]: { queued: true, id: 'q1' } });
    scrollTo(800);
    scrollTo(300);
    fireEvent.change(screen.getByTestId('chat-composer'), { target: { value: 'next' } });
    fireEvent.keyDown(screen.getByTestId('chat-composer'), { key: 'Enter' });
    await screen.findByTestId('queued-prompt');
    expect(scroller().scrollTop).toBe(1000);
  });
});

describe('send now', () => {
  it.each([['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }]])('%s+Enter while the AI works queues the message and sends it now', async (_n, mod) => {
    const { api } = await openRunning({ [`POST ${CHATS}/c1/prompt`]: { queued: true, id: 'q1' }, [`POST ${CHATS}/c1/queue/q1/now`]: undefined });
    fireEvent.change(screen.getByTestId('chat-composer'), { target: { value: 'stop that, do this' } });
    fireEvent.keyDown(screen.getByTestId('chat-composer'), { key: 'Enter', ...mod });
    await waitFor(() => expect(api.calls.map((c) => c.call).filter((c) => c.startsWith('POST') && c.includes('/c1/'))).toEqual([`POST ${CHATS}/c1/prompt`, `POST ${CHATS}/c1/queue/q1/now`]));
  });

  it('plain Enter only queues', async () => {
    const { api } = await openRunning({ [`POST ${CHATS}/c1/prompt`]: { queued: true, id: 'q1' } });
    fireEvent.change(screen.getByTestId('chat-composer'), { target: { value: 'later' } });
    fireEvent.keyDown(screen.getByTestId('chat-composer'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('queued-prompt').getAttribute('data-id')).toBe('q1'));
    expect(api.calls.some((c) => c.call.endsWith('/now'))).toBe(false);
  });

  it('a queued bubble has a Send now button (touch devices have no Ctrl+Enter)', async () => {
    const { api } = await openRunning({ [`POST ${CHATS}/c1/queue/q7/now`]: undefined }, { queued: [{ id: 'q7', text: 'waiting' }] });
    fireEvent.click(await screen.findByTestId('queued-now'));
    await waitFor(() => expect(api.calls.some((c) => c.call === `POST ${CHATS}/c1/queue/q7/now`)).toBe(true));
  });

  it('a message that started meanwhile is no error', async () => {
    const { api } = await openRunning({ [`POST ${CHATS}/c1/queue/q7/now`]: () => new Response(JSON.stringify({ error: 'gone', code: 'not-queued' }), { status: 404 }) }, { queued: [{ id: 'q7', text: 'waiting' }] });
    fireEvent.click(await screen.findByTestId('queued-now'));
    await waitFor(() => expect(api.calls.some((c) => c.call.endsWith('/now'))).toBe(true));
    expect(screen.queryByText('gone')).toBeNull();
  });
});
