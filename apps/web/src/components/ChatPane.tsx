import { isPdf, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, WARN_UPLOAD_BYTES, type ChatEvent, type ChatMessage, type ChatPart, type ChatSummary, type Command, type QueuedPrompt, type ReturnedPrompt, type ToolCall } from '@karpathy/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorText } from '../lib/api';
import { prepare } from '../lib/attach';
import { loadChips, localStamp, saveChips, type Chip, type ChipDraft } from '../lib/chips';
import { chipCommands, filterCommands, paletteQuery, recentCommands, recordCommand } from '../lib/commands';
import { readSelectionText, selectionCopier } from '../lib/copy-select';
import { mountEmbed } from '../lib/embed';
import { mediaKind } from '../lib/media';
import { adoptStarted, applyChatEvent, attachWarning, changedPaths, errorLine, isAcceptKey, lastContext, newOpens, nextSuggestion, opensFromEvent, opensFromLoad, settlePending, toolHref, toolLabel, turnAnnouncement, turns, userCount, visibleQueued, withReturned, type ChatError, type ChatView, type PendingPrompt, type Turn } from '../lib/chat';
import { readNdjson } from '../lib/ndjson';
import { chatTime } from '../lib/time';
import { useApp } from '../store';
import { AttachButton } from './AttachButton';
import { ContextMeter } from './ContextMeter';
import { Icon } from './Icon';
import { Ghost } from './Suggestion';
import { Markdown } from './NotePane';
import { VaultSwitcher } from './VaultSwitcher';

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => {
  const t = setTimeout(r, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); r(); });
});

/** Loads a chat and, while its turn isn't idle, follows the live stream (reattaching on drops). */
function useChat(vaultId: string, chatId: string) {
  const [chat, setChat] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const app = useApp();
  const ui = useRef(app);
  ui.current = app;
  /** The AI's open requests of this chat: only a live one moves the UI, once (lib/chat.ts). */
  const opens = useRef(newOpens());
  /** A chat stream is being read: what the server does from now on reaches this chat, or the reload after it ends. */
  const streamOpen = useRef(false);

  const show = useCallback((path: string | null) => {
    const a = ui.current;
    if (!path || a.activeId !== vaultId) return;
    if (a.isEditing()) a.toast(`AI opened ${path}`);
    else void a.openNote(path);
  }, [vaultId]);
  // Outside the wide layout the note covers the chat (phone tab, tablet overlay): wait for the turn's end.
  const defer = () => !ui.current.wide;

  const attach = useCallback(async () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    for (let attempt = 0; !c.signal.aborted; attempt++) {
      try {
        const d = await api.chat(vaultId, chatId);
        if (c.signal.aborted) return;
        setError(null);
        // Messages still on their way (local id until their POST answers) stay: the server may not have them yet.
        setChat((prev) => ({ ...d, queued: [...(d.queued ?? []), ...(prev?.queued.filter((q) => q.id.startsWith('local-')) ?? [])], readonly: d.turn === 'idle' ? undefined : prev?.readonly }));
        // A reload after a dropped stream also picks up opens that completed in the gap.
        show(opensFromLoad(opens.current, d.messages, d.turn, defer()));
        if (d.turn === 'idle') return;
        const res = await api.chatStream(vaultId, chatId, c.signal);
        attempt = 0;
        streamOpen.current = true;
        try {
          await readNdjson<ChatEvent>(res, (e) => { setChat((v) => v && applyChatEvent(v, e)); show(opensFromEvent(opens.current, e, defer())); });
        } finally {
          streamOpen.current = false;
        }
        // Stream ended: the turn went idle (or the connection dropped) — reload and check.
      } catch (e) {
        if (c.signal.aborted || (e instanceof ApiError && e.status < 500)) {
          if (!c.signal.aborted) setError(errorText(e));
          return;
        }
        await sleep(Math.min(15_000, 1000 * 2 ** attempt), c.signal);
      }
    }
  }, [vaultId, chatId, show]);

  useEffect(() => {
    setChat(null);
    void attach();
    const wake = () => document.visibilityState === 'visible' && void attach();
    document.addEventListener('visibilitychange', wake);
    return () => { ctrl.current?.abort(); document.removeEventListener('visibilitychange', wake); };
  }, [attach]);

  /**
   * After a prompt's POST: follows the chat unless a stream is being read. A stream that is open now either still
   * delivers the prompt's turn or ends into a reload made after the POST; without one, the turn may have started
   * after the last reload found the chat idle (#155).
   */
  const follow = useCallback(() => { if (!streamOpen.current) void attach(); }, [attach]);

  return { chat, setChat, error, follow };
}

function ToolChip({ call, open, onToggle }: { call: ToolCall; open: boolean; onToggle(): void }) {
  const { openNote } = useApp();
  const label = toolLabel(call);
  const href = toolHref(call);
  // Failed and denied steps open their error on tap: touch devices can't show a tooltip (#63).
  if (call.status === 'denied' || call.status === 'error') {
    const icon = call.status === 'denied' ? <Icon n="nosign" size={14} /> : <span className="err"><Icon n="xmark" size={14} /></span>;
    return (
      <button className={`tc ${call.status}`} data-testid="tool-chip" data-status={call.status} data-writes={String(call.writes)} data-path={call.path}
        aria-expanded={open} onClick={onToggle} title={label}>
        {icon}<span className="tc-t">{label}</span>
      </button>
    );
  }
  if (call.opens && call.status === 'completed' && call.path)
    return <button className="tc ed" data-testid="tool-chip" data-status="completed" data-writes="false" data-opens="true" data-path={call.path} title={`opened ${call.path}`} onClick={() => void openNote(call.path!)}><Icon n="arrow_up_right_square" size={14} /><span className="tc-t">opened {call.path}</span></button>;
  if (call.writes && call.status === 'completed' && call.path)
    return <button className="tc ed" data-testid="tool-chip" data-status="completed" data-writes="true" data-path={call.path} title={`changed ${call.path}`} onClick={() => void openNote(call.path!)}><Icon n="pencil" size={14} /><span className="tc-t">changed {call.path}</span></button>;
  // A link offer (open_url): an action chip; the page opens only on the user's tap (a page can't open a tab by itself).
  if (href && call.tool === 'open_url')
    return <a className="tc ed" href={href} target="_blank" rel="noopener noreferrer" data-testid="tool-chip" data-status="completed" data-writes="false" data-opens-url="true" title={call.url}><Icon n="arrow_up_right_square" size={14} /><span className="tc-t">{label}</span></a>;
  if (href)
    return <a className="tc" href={href} target="_blank" rel="noopener noreferrer" data-testid="tool-chip" data-status="completed" data-writes="false" title={call.url}><span className="ok"><Icon n="checkmark" size={14} /></span><span className="tc-t">{label}</span></a>;
  const icon = call.status === 'completed' ? <span className="ok"><Icon n="checkmark" size={14} /></span> : <span className="spin" />;
  return <span className="tc" data-testid="tool-chip" data-status={call.status} data-writes={String(call.writes)} data-path={call.path} title={call.tool === 'webfetch' && call.url ? call.url : label}>{icon}<span className="tc-t">{label}</span></span>;
}

/** One row of chips; a tapped failed chip shows its error under the row. */
function ToolRow({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = tools.find((t) => t.id === open);
  return (
    <div className="tcs">
      {tools.map((t) => <ToolChip key={t.id} call={t} open={open === t.id} onToggle={() => setOpen(open === t.id ? null : t.id)} />)}
      {shown && <div className="tc-msg" data-testid="tool-error" role="status">{shown.error || 'No error details.'}</div>}
    </div>
  );
}

function Parts({ parts }: { parts: ChatPart[] }) {
  const out: React.ReactNode[] = [];
  let tools: ToolCall[] = [];
  const flushTools = (key: string) => {
    if (tools.length) out.push(<ToolRow key={key} tools={tools} />);
    tools = [];
  };
  parts.forEach((p, i) => {
    if (p.type === 'tool') { tools.push(p.call); return; }
    if (p.type === 'file') return;
    flushTools(`t${i}`);
    if (p.type === 'reasoning') out.push(<details key={p.id} className="reason"><summary>Thinking</summary><div>{p.text}</div></details>);
    else out.push(<Markdown key={p.id} text={p.text} className="atext" base="" />);
  });
  flushTools('end');
  return <>{out}</>;
}

/** A vault file shown with the shared embed code: an image through /raw, a PDF as a file card, the missing card once it is gone. */
function FileEmbed({ path, present }: { path: string; present?: boolean }) {
  const { activeId, toast, paths, openNote, mediaEpoch } = useApp();
  const host = useRef<HTMLSpanElement>(null);
  // The file list is empty until it has loaded: only then can a file be missing. `present`: known to exist (just uploaded).
  const known = present || (paths.length === 0 ? null : paths.includes(path));
  useLayoutEffect(() => {
    if (!host.current || !activeId || known === null) return;
    const kind = mediaKind(path);
    return mountEmbed(host.current, !known ? { state: 'missing', target: path } : kind ? { state: 'media', path, kind } : { state: 'file', path },
      { vault: activeId, toast, onOpen: (p) => void openNote(p) });
  }, [path, known, activeId, mediaEpoch, toast, openNote]);
  return <span className="embed" ref={host} />;
}

/** The model the chat's last reply ran with. */
const lastModel = (messages: ChatMessage[]) => [...messages].reverse().find((m) => m.role === 'assistant' && m.model)?.model;

/** A failed turn's pill: which tool was running, or the model, then the error (#169). */
function ErrorPill({ e, model }: { e: ChatError; model?: string }) {
  const line = errorLine(e, model);
  return (
    <div className="form-error" data-testid="chat-error" data-origin={e.origin?.kind} {...(e.origin?.kind === 'tool' ? { 'data-tool': e.origin.tool } : {})}>
      {line.source && <b className="err-src">{line.source}: </b>}{line.message}
    </div>
  );
}

/** A user prompt, or one assistant turn: all its steps under one header (#63). */
function Message({ t, model }: { t: Turn; model: string }) {
  const { openNote } = useApp();
  if (t.role === 'user') {
    const files = t.message.parts.flatMap((p) => (p.type === 'file' ? [p.path] : []));
    const text = t.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    return (
      <div className="u">
        {files.length > 0 && <div className="u-files">{files.map((f) => <FileEmbed key={f} path={f} />)}</div>}
        {text}
      </div>
    );
  }
  const changed = changedPaths(t.parts);
  return (
    <div className="a" data-testid="assistant-message">
      <div className="who"><img src="/icon-192.png" alt="" />karpathy.app · {t.model?.split('/').pop() ?? model}</div>
      <Parts parts={t.parts} />
      {t.errors.map((e, i) => <ErrorPill key={i} e={e} model={t.model ?? model} />)}
      {changed.length > 0 && (
        <div className="changed" data-testid="turn-changed">
          <span>{changed.length === 1 ? 'Changed' : `${changed.length} pages changed`}</span>
          {changed.map((p) => (
            <button key={p} className="link" data-testid="open-changed" data-path={p} title={p} onClick={() => void openNote(p)}>
              <Icon n="arrow_up_right_square" size={14} />{p.split('/').pop()}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** An unsent attachment: its thumbnail or name and size, a warning if the model can't read it, and ✕. */
function ChipView({ chip, model, onRemove }: { chip: Chip; model: string; onRemove(): void }) {
  const { settings } = useApp();
  const pdf = isPdf(chip.path);
  const warning = attachWarning(settings?.modelInput, chip.path, model);
  const name = chip.path.split('/').pop()!;
  const size = chip.size >= 1024 * 1024 ? `${Math.round(chip.size / 2 ** 20)} MB` : chip.size >= 1024 ? `${Math.round(chip.size / 1024)} KB` : `${chip.size} B`;
  return (
    <div className="achip" data-testid="attach-chip" data-path={chip.path} title={chip.path}>
      {pdf ? <span className="achip-doc"><Icon n="doc" size={20} /><span><b>{name}</b><small>{size}</small></span></span> : <FileEmbed path={chip.path} present />}
      {warning && <small className="achip-warn">{warning}</small>}
      <button className="achip-x" aria-label={`Remove ${name}`} data-testid="attach-chip-remove" onClick={onRemove}><Icon n="xmark" size={12} /></button>
    </div>
  );
}

const sourceText = (c: Command) => (c.source === 'vault' ? 'from this vault' : 'built into karpathy.app');

/** The command palette over the composer: vault skills, then app skills; the composer keeps focus. */
function Palette({ items, active, onPick }: { items: Command[]; active: number; onPick(c: Command): void }) {
  const groups = [['vault', 'This vault'], ['app', 'karpathy.app']] as const;
  return (
    <div className="palette" id="command-palette" role="listbox" aria-label="Commands" data-testid="command-palette">
      {groups.map(([source, title]) => {
        const rows = items.filter((c) => c.source === source);
        if (!rows.length) return null;
        return (
          <div key={source} role="group" aria-label={title} data-testid={`command-group-${source}`}>
            <div className="pal-h" aria-hidden>{title}</div>
            {rows.map((c) => {
              const i = items.indexOf(c);
              return (
                // Picked on pointer down: a click would first blur the composer.
                <div key={c.name} id={`cmd-${c.name}`} role="option" aria-selected={i === active} className={`pal-row${i === active ? ' on' : ''}`}
                  data-command={c.name} onPointerDown={(e) => { e.preventDefault(); onPick(c); }}>
                  <div className="pal-t"><span className="pal-n">/{c.name}</span><span className="cmd-tag">{c.source}</span></div>
                  {c.description && <div className="pal-d">{c.description}</div>}
                  {c.replaces && <div className="pal-w">Replaces karpathy.app's /{c.name}; rename it in .agents/skills/ to get both.</div>}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** A command name at the start of a message that the vault knows: `/query what is X` → `query`. */
const sentCommand = (text: string, list: Command[] | null) => {
  const name = /^\/([A-Za-z0-9][\w.:-]*)(?:\s|$)/.exec(text)?.[1];
  return name && list?.some((c) => c.name === name) ? name : null;
};

function Conversation({ vaultId, chatId }: { vaultId: string; chatId: string }) {
  const { settings, setSettings, conflict, online, toast, paths, refreshFiles, commandsNonce, openPage, chatTitle } = useApp();
  const { chat, setChat, error, follow } = useChat(vaultId, chatId);
  // A drift check's suggested title (#148): the load has it; a chat-title event of this chat replaces it.
  const [titleSuggestion, setTitleSuggestion] = useState<string | null>(null);
  const loadedSuggestion = chat?.titleSuggestion;
  useEffect(() => { setTitleSuggestion(loadedSuggestion ?? null); }, [loadedSuggestion]);
  useEffect(() => { if (chatTitle?.chatId === chatId) setTitleSuggestion(chatTitle.titleSuggestion ?? null); }, [chatTitle, chatId]);
  const answerSuggestion = async (call: Promise<void>) => {
    setTitleSuggestion(null);
    try { await call; } catch (e) { toast(errorText(e)); }
  };
  // How full the context is after the newest reply (#140).
  const ctx = useMemo(() => (chat ? lastContext(chat.messages) : null), [chat]);
  // Copy on select (#144) in the messages, as in the note's Read mode; on the focusable scroller, so shift+arrows reach it.
  // Not in the composer, where you select to replace.
  const copy = useMemo(() => selectionCopier(() => toast('Copied')), [toast]);
  const copySelection = (e: { currentTarget: Element }) => copy(readSelectionText(e.currentTarget));
  // The vault's commands, for the palette and the chips. Optional: without it the composer works as before.
  const [commands, setCommands] = useState<Command[] | null>(null);
  const loadCommands = useCallback(() => {
    // A failed load counts as no commands, so the chip row's reserved space goes away.
    api.commands(vaultId).then(setCommands).catch(() => setCommands((c) => c ?? []));
  }, [vaultId]);
  useEffect(() => { if (online) loadCommands(); }, [loadCommands, online, commandsNonce]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [paletteActive, setPaletteActive] = useState(0);
  const [paletteClosed, setPaletteClosed] = useState<string | null>(null);
  // What the model reads (for the chips' warning) may have changed since the app loaded.
  useEffect(() => { api.settings().then(setSettings).catch(() => undefined); }, [setSettings]);
  const [text, setText] = useState('');
  // Files for the next message, uploaded already; remembered on this device until sent.
  const [draft, setDraftState] = useState<ChipDraft>(() => loadChips(vaultId, chatId));
  const draftRef = useRef(draft);
  const setDraft = (d: ChipDraft) => { draftRef.current = d; setDraftState(d); saveChips(vaultId, chatId, d); };
  const [uploading, setUploading] = useState(0);
  // A remembered chip whose file is gone (discarded, deleted) is dropped, once, when the file list is known.
  const checked = useRef(false);
  useEffect(() => {
    const d = draftRef.current;
    if (checked.current || !paths.length) return;
    checked.current = true;
    const keep = d.chips.filter((c) => paths.includes(c.path));
    if (keep.length !== d.chips.length) setDraft({ chips: keep, folder: keep.length ? d.folder : null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths]);
  const addFiles = async (files: File[], fromCamera: boolean) => {
    if (draftRef.current.chips.length + files.length > MAX_ATTACHMENTS) { toast(`At most ${MAX_ATTACHMENTS} files per message`); return; }
    setUploading((n) => n + files.length);
    for (const file of files) {
      try {
        const { blob, name } = await prepare(file, fromCamera);
        if (blob.size > MAX_ATTACHMENT_BYTES) { toast(`${file.name} is too large to send to the AI; attach it in a note instead`); continue; }
        if (blob.size > WARN_UPLOAD_BYTES && !confirm(`${file.name} adds ${Math.round(blob.size / 2 ** 20)} MB to the vault’s git history for good, even if you delete it later. Upload anyway?`)) continue;
        const d = draftRef.current;
        const r = await api.upload(vaultId, name, d.folder ? { source: d.folder } : { source: 'new', at: localStamp(new Date()) }, blob);
        const cur = draftRef.current;
        setDraft({ chips: [...cur.chips, { path: r.path, version: r.version, mime: blob.type, size: r.size }], folder: r.path.split('/')[1]! });
        void refreshFiles();
      } catch (e) {
        toast(`${file.name}: ${errorText(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  /** ✕: the upload is new and uncommitted, so its file is deleted (and its folder once empty, by the server). */
  const removeChip = async (chip: Chip) => {
    try {
      await api.deleteFile(vaultId, chip.path, chip.version);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) { toast(errorText(e)); return; }
    }
    const keep = draftRef.current.chips.filter((c) => c.path !== chip.path);
    setDraft({ chips: keep, folder: keep.length ? draftRef.current.folder : null });
    void refreshFiles();
  };
  const [pending, setPending] = useState<PendingPrompt | null>(null);
  // Stop reads the pending bubble as it is when its answer comes.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  /** While a Stop is under way: pending texts that went back meanwhile, put into the composer with its answer, oldest first. */
  const stopping = useRef<{ id?: string; text: string }[] | null>(null);
  /** A pending prompt that never ran goes back into the composer, before what is typed there. */
  const giveBack = (p: PendingPrompt) => {
    if (stopping.current) stopping.current.push({ id: p.id, text: p.text });
    else setText((t) => withReturned(t, draftRef.current, [{ id: '', text: p.text, attachments: [] }]).text);
  };
  const scroller = useRef<HTMLDivElement>(null);
  const model = (settings?.model ?? '').split('/').pop() ?? '';
  const busy = chat?.turn === 'queued' || chat?.turn === 'running';
  const hasDraft = !!text.trim() || draft.chips.length > 0;
  // The AI's suggested next prompt (#145): ghost text while the composer is empty and no turn runs.
  const suggestion = useMemo(() => (chat && !busy && !pending ? nextSuggestion(chat.messages, chat.turn) : null), [chat, busy, pending]);
  const ghost = online && suggestion && !text ? suggestion : null;
  // Screen readers hear turn changes and the finished reply, not every streamed delta (issue #45).
  const [said, setSaid] = useState('');
  const prevTurn = useRef<ChatView['turn'] | undefined>(undefined);
  useEffect(() => {
    if (!chat) return;
    const a = turnAnnouncement(prevTurn.current, chat);
    prevTurn.current = chat.turn;
    if (a) setSaid(a);
  }, [chat]);

  // Follows the reply only while the list is at the end: scrolled up, the user reads (#173). `atEnd` changes on a
  // scroll, never because the text grew.
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const onScroll = (e: { currentTarget: Element }) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    const gap = scrollHeight - clientHeight - scrollTop;
    // Only a move up leaves the end: text may have grown before the event of our own scroll to the end arrives. A move
    // down needn't hit the end exactly, since a fast reply grows under it.
    if (scrollTop < lastTop.current) atEnd.current = gap <= 4;
    else if (gap <= 150) atEnd.current = true;
    lastTop.current = scrollTop;
  };
  useEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [chat, pending]);
  // A list that was at the end stays there when its width changes and the text reflows (#105);
  // one scrolled up keeps its position.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Was it at the end before this resize? scrollTop is unchanged by a reflow, so compare with the previous sizes.
    // A scroll event may be delivered after a resize already changed the layout: then its sizes are not "before".
    let last = { h: el.scrollHeight, ch: el.clientHeight, w: el.offsetWidth };
    const measure = () => { last = { h: el.scrollHeight, ch: el.clientHeight, w: el.offsetWidth }; };
    const syncHeight = () => { if (el.offsetWidth === last.w) last = { ...last, h: el.scrollHeight, ch: el.clientHeight }; };
    el.addEventListener('scroll', syncHeight, { passive: true });
    const ro = new ResizeObserver(() => {
      if (last.h - last.ch - el.scrollTop <= 4) el.scrollTop = el.scrollHeight;
      measure();
    });
    // The list's own box and whatever it holds (a banner, the messages) all change its scroll height.
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    const mo = new MutationObserver((ms) => { ms.forEach((m) => m.addedNodes.forEach((n) => n instanceof Element && ro.observe(n))); syncHeight(); });
    mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); el.removeEventListener('scroll', syncHeight); };
  }, []);
  useEffect(() => {
    if (!chat) return;
    // A queued prompt that started shows as the pending bubble until the server has its message (#155); one that
    // never ran (its turn failed before it reached the AI, or was stopped) goes back into the composer.
    const adopted = adoptStarted(pending, chat);
    if (adopted) {
      setChat((c) => c && { ...c, started: undefined });
      if (adopted.restore) giveBack(adopted.restore);
    }
    const p = adopted?.pending ?? pending;
    if (!p) return;
    const r = settlePending(p, chat);
    if (r === 'drop') setPending(null);
    else if (r === 'restore') { setPending(null); giveBack(p); }
    else if (r !== pending) setPending(r);
  }, [chat, pending, setChat]);
  /** Queued prompts taken back (Stop, Edit): into the composer, before what is typed there, their files into the chips. */
  const takeBack = (back: ReturnedPrompt[]) => {
    if (!back.length) return;
    // What is typed now (the answer may come after more typing), not when Stop or Edit was tapped.
    setText((now) => withReturned(now, draftRef.current, back).text);
    setDraft(withReturned('', draftRef.current, back).draft);
    requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.style.height = '';
      el.style.height = `${Math.min(120, el.scrollHeight)}px`;
    });
  };
  /** Send now: interrupts the reply; the queued prompt runs next. One that started meanwhile needs nothing. */
  const sendNow = async (id: string) => {
    try { await api.sendNow(vaultId, chatId, id); } catch (e) { if (!(e instanceof ApiError && e.code === 'not-queued')) toast(errorText(e)); }
  };
  /** Edit: the queued prompt leaves the queue for the composer (#155). */
  const editQueued = async (q: QueuedPrompt) => {
    try { takeBack([await api.unqueue(vaultId, chatId, q.id)]); } catch (e) { toast(errorText(e)); }
  };
  /** ✕: the queued prompt is dropped; its uploads are new and uncommitted, so their files go too (as a chip's ✕). */
  const removeQueued = async (q: QueuedPrompt) => {
    try {
      const back = await api.unqueue(vaultId, chatId, q.id);
      setChat((c) => c && { ...c, queued: c.queued.filter((x) => x.id !== q.id) });
      for (const a of back.attachments) await api.deleteFile(vaultId, a.path, a.version).catch(() => undefined);
      if (back.attachments.length) void refreshFiles();
    } catch (e) { toast(errorText(e)); }
  };

  const query = paletteQuery(text);
  const paletteItems = query !== null && commands && paletteClosed !== text ? filterCommands(commands, query) : [];
  const paletteOpen = paletteItems.length > 0;
  // A pulled skill shows without a reload: the list is reloaded each time the palette opens.
  const paletteWanted = query !== null;
  useEffect(() => { if (paletteWanted) loadCommands(); }, [paletteWanted, loadCommands]);
  useEffect(() => setPaletteActive(0), [query]);
  /** Puts `/name ` in front of the composer's text, focused, cursor at the end; sends nothing. */
  const putCommand = (c: Command, rest: string) => {
    const next = `/${c.name} ${rest}`;
    setText(next);
    requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };
  /** Puts the suggestion in the composer, focused, cursor at the end; sends nothing. */
  const acceptGhost = () => {
    if (!ghost) return;
    setText(ghost);
    requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(ghost.length, ghost.length);
      el.style.height = '';
      el.style.height = `${Math.min(120, el.scrollHeight)}px`;
    });
  };
  const onComposerKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (ghost && isAcceptKey(e)) { e.preventDefault(); acceptGhost(); return; }
    if (paletteOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = paletteItems.length;
        setPaletteActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        putCommand(paletteItems[Math.min(paletteActive, paletteItems.length - 1)]!, '');
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setPaletteClosed(text);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(e.ctrlKey || e.metaKey); }
  };

  /** Prompts go to the server one after the other, in the order sent; a busy chat's prompt waits behind its turn (#155). */
  const sendChain = useRef<Promise<void>>(Promise.resolve());
  const localIds = useRef(0);
  /** `now` (Ctrl/Cmd+Enter): a busy chat's reply is interrupted and this message runs next. */
  const send = (now = false) => {
    const t = text.trim();
    const sending = draftRef.current;
    if ((!t && !sending.chips.length) || uploading) return;
    atEnd.current = true;
    setText('');
    // The box shrinks back to one row (a long prompt had grown it), so the next ghost text sits in a one-line box.
    if (composer.current) composer.current.style.height = '';
    setDraft({ chips: [], folder: null });
    const cmd = sentCommand(t, commands);
    if (cmd) recordCommand(vaultId, cmd);
    const attachments = sending.chips.map((c) => c.path);
    const page = openPage();
    // An idle chat's prompt shows as the pending bubble until the server has its message (as before #155); a busy
    // chat's as a queued bubble. Either is shown at once; the server's id replaces the local one.
    const asPending = !busy && !pending;
    const local = `local-${++localIds.current}`;
    if (asPending) setPending({ id: local, text: t, attachments, userCount: userCount(chat), sent: false, ran: false });
    else setChat((c) => c && { ...c, queued: [...c.queued, { id: local, text: t, ...(attachments.length ? { attachments } : {}) }] });
    sendChain.current = sendChain.current.then(async () => {
      try {
        const { id } = await api.prompt(vaultId, chatId, t, attachments, page);
        if (asPending) setPending((p) => p && p.id === local ? { ...p, id, sent: true } : p);
        setChat((c) => c && {
          ...c,
          queued: c.queued.some((q) => q.id === id) ? c.queued.filter((q) => q.id !== local) : c.queued.map((q) => (q.id === local ? { ...q, id } : q)),
          turn: c.turn === 'idle' ? 'queued' : c.turn,
        });
        follow();
        if (now && !asPending) await sendNow(id);
      } catch (e) {
        if (asPending) setPending((p) => (p?.id === local ? null : p));
        setChat((c) => c && { ...c, queued: c.queued.filter((q) => q.id !== local) });
        setText((now) => withReturned(now, draftRef.current, [{ id: '', text: t, attachments: [] }]).text);
        setDraft({ chips: [...sending.chips, ...draftRef.current.chips], folder: draftRef.current.folder ?? sending.folder });
        toast(errorText(e));
      }
    });
  };
  /** Stop: ends the running turn; the chat's queued prompts come back into the composer (#155). */
  const stop = async () => {
    const held: { id?: string; text: string }[] = [];
    stopping.current = held;
    let restored: ReturnedPrompt[] = [];
    try {
      // A message still on its way would land on the stopped chat and run: it comes back with the others.
      await sendChain.current;
      restored = (await api.abort(vaultId, chatId))?.restored ?? [];
      setChat((c) => c && { ...c, queued: [] });
    } catch (e) { toast(errorText(e)); }
    stopping.current = null;
    // The pending bubble's text goes back by itself when its turn goes idle without having run (settlePending): from
    // here only its files. One that went back during the Stop is the oldest, so it goes first.
    const pendingIds = new Set([...held.map((h) => h.id), pendingRef.current?.id]);
    takeBack([...held.map((h) => ({ id: '', text: h.text, attachments: [] })), ...restored.map((b) => (pendingIds.has(b.id) ? { ...b, text: '' } : b))]);
  };

  return (
    <>
      <div className="sr-only" aria-live="polite" data-testid="chat-live">{said}</div>
      <div className="scroll" ref={scroller} onScroll={onScroll} tabIndex={0} role="region" aria-label="Messages" onMouseUp={copySelection}
        onTouchEnd={copySelection} onKeyUp={(e) => { if (e.shiftKey && !e.metaKey && !e.ctrlKey) copySelection(e); }}>
        {(chat?.readonly || conflict) && <div className="banner warn" data-testid="chat-readonly">The vault is in conflict — the AI can only read, not change notes, until it is resolved.</div>}
        <div className="msgs" data-testid="chat-messages">
          {!chat && !error && <div className="day">Loading…</div>}
          {error && <div className="form-error">{error}</div>}
          {chat && !chat.messages.length && !pending && !chat.queued.length && <div className="day">New chat · ask about this vault</div>}
          {chat && !chat.messages.length && !pending && !chat.queued.length && !!commands?.length && (
            <div className="cmd-chips" data-testid="command-chips">
              {chipCommands(commands, recentCommands(vaultId)).map((c) => (
                <button key={c.name} className="cmd-chip" data-testid="command-chip" title={`${c.description ? `${c.description} — ` : ''}${sourceText(c)}`}
                  onClick={() => putCommand(c, text)}>
                  {c.source === 'app' && <img src="/icon-192.png" alt="" />}/{c.name}
                </button>
              ))}
            </div>
          )}
          {/* While the list loads (a fresh vault's first listing can take seconds), keep the chip row's space:
              chips arriving late would otherwise grow the list and move it. */}
          {chat && !chat.messages.length && !pending && !chat.queued.length && commands === null && online && (
            <div className="cmd-chips" aria-hidden="true" data-testid="command-chips-loading">
              <span className="cmd-chip" style={{ visibility: 'hidden' }}>/</span>
            </div>
          )}
          {chat && turns(chat.messages).map((t) => <Message key={t.id} t={t} model={model} />)}
          {pending && (
            <div className="u pending" data-testid="chat-pending">
              {!!pending.attachments?.length && <div className="u-files">{pending.attachments.map((f) => <FileEmbed key={f} path={f} present />)}</div>}
              {pending.text}
            </div>
          )}
          {chat?.turn === 'running' && <div className="turn-state"><span className="spin" />Working…</div>}
          {chat && visibleQueued(chat.queued, pending).map((q) => (
            <div key={q.id} className="u pending queued" data-testid="queued-prompt" data-id={q.id}>
              {!!q.attachments?.length && <div className="u-files">{q.attachments.map((f) => <FileEmbed key={f} path={f} present />)}</div>}
              <span data-testid="chat-pending">{q.text}</span>
              <div className="q-acts">
                <span className="q-tag">Queued</span>
                {/* Not before the server has it (its id). */}
                <button className="ib sm" aria-label="Send queued message now" title="Send now: interrupts the reply" data-testid="queued-now" disabled={q.id.startsWith('local-')} onClick={() => void sendNow(q.id)}><Icon n="arrow_up_circle" size={17} /></button>
                <button className="ib sm" aria-label="Edit queued message" title="Edit: back into the message box" data-testid="queued-edit" disabled={q.id.startsWith('local-')} onClick={() => void editQueued(q)}><Icon n="pencil" size={15} /></button>
                <button className="ib sm" aria-label="Remove queued message" title="Remove" data-testid="queued-remove" disabled={q.id.startsWith('local-')} onClick={() => void removeQueued(q)}><Icon n="xmark" size={15} /></button>
              </div>
            </div>
          ))}
          {chat?.turn === 'queued' && <div className="turn-state" data-testid="chat-queued"><span className="spin" />{chat.waiting === 'sync' ? 'Waiting for sync…' : 'Waiting for other chat…'}</div>}
          {chat?.error && <ErrorPill e={{ message: chat.error, ...(chat.errorOrigin ? { origin: chat.errorOrigin } : {}) }} model={lastModel(chat.messages) ?? model} />}
        </div>
      </div>
      <div className="comp">
        {titleSuggestion && (
          <div className="title-suggest" data-testid="chat-title-suggestion">
            <span>Rename this chat to “{titleSuggestion}”?</span>
            <button className="btn sm" data-testid="chat-title-rename" onClick={() => void answerSuggestion(api.renameChat(vaultId, chatId, titleSuggestion))}>Rename</button>
            <button className="btn g sm" data-testid="chat-title-keep" onClick={() => void answerSuggestion(api.keepChatTitle(vaultId, chatId))}>Keep</button>
          </div>
        )}
        {ctx && <ContextMeter usage={ctx.usage} variant="full" {...(ctx.model ? { model: ctx.model } : {})} />}
        {paletteOpen && <Palette items={paletteItems} active={paletteActive} onPick={(c) => putCommand(c, '')} />}
        {(draft.chips.length > 0 || uploading > 0) && (
          <div className="achips" data-testid="attach-chips">
            {draft.chips.map((c) => <ChipView key={c.path} chip={c} model={model} onRemove={() => void removeChip(c)} />)}
            {uploading > 0 && <div className="achip up"><span className="spin" />Uploading…</div>}
          </div>
        )}
        <div className="inrow">
          {online && !conflict && <AttachButton testid="chat-attach" multiple up onFiles={(f, cam) => void addFiles(f, cam)} />}
          <div className="inwrap">
            <textarea ref={composer} data-testid="chat-composer" rows={1} placeholder={ghost ? '' : online ? 'Ask about your vault…' : 'Chat needs a connection'}
              value={text} disabled={!online} aria-label="Message"
              aria-autocomplete="list" aria-controls={paletteOpen ? 'command-palette' : undefined}
              aria-activedescendant={paletteOpen ? `cmd-${paletteItems[Math.min(paletteActive, paletteItems.length - 1)]!.name}` : undefined}
              onChange={(e) => { setText(e.target.value); e.target.style.height = ''; e.target.style.height = `${Math.min(120, e.target.scrollHeight)}px`; }}
              onKeyDown={onComposerKey} />
            <Ghost text={ghost} onAccept={acceptGhost} />
          </div>
          {/* While the AI works, the composer stays usable (#155): Send queues the next message, Stop is always there. */}
          {busy && <button className="send stop" data-testid="chat-stop" aria-label="Stop" onClick={() => void stop()}><Icon n="stop_fill" size={16} /></button>}
          {(!busy || hasDraft) && <button className="send" data-testid="chat-send" aria-label={busy ? 'Queue message' : 'Send'} title={busy ? 'Sends when the AI is done · Ctrl/⌘+Enter: interrupt and send now' : undefined}
            disabled={!hasDraft || uploading > 0 || !online} onClick={() => send()}><Icon n="arrow_up" size={20} /></button>}
        </div>
      </div>
    </>
  );
}

function ChatList({ vaultId }: { vaultId: string }) {
  const { setChatId, toast, online, phone, chatTitle } = useApp();
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.chats(vaultId).then((c) => { setChats(c); setError(null); })
      .catch((e) => setError(e instanceof ApiError && e.status === 503 ? 'The AI chat is not available on this server yet.' : errorText(e)));
  }, [vaultId]);
  useEffect(() => { if (online) load(); }, [load, online, chatTitle]);
  // Refresh the running/queued markers until every chat is idle.
  const busy = chats?.some((c) => c.turn !== 'idle');
  useEffect(() => {
    if (!busy || !online) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy, online, load]);
  const remove = async (c: ChatSummary) => {
    if (!confirm(`Delete chat “${c.title || 'Untitled'}”?`)) return;
    try { await api.deleteChat(vaultId, c.id); load(); } catch (e) { toast(errorText(e)); }
  };
  return (
    <div className="scroll">
      {phone && <VaultSwitcher />}
      {!online && <div className="empty">Chat needs a connection.</div>}
      {online && error && <div className="empty" data-testid="chat-unavailable">{error}</div>}
      {chats && !chats.length && <div className="empty">No chats in this vault yet.</div>}
      {chats && chats.length > 0 && (
        <div className="grp">
          {chats.map((c) => (
            <div className="row" key={c.id}>
              <button className="row-main" data-testid="chat-item" onClick={() => setChatId(c.id)}>
                <span className="ic"><Icon n="bubble_left" size={20} /></span>
                <span className="nm-wrap"><span className="nm" title={c.title || undefined}>{c.title || 'Untitled chat'}</span>{c.context && <ContextMeter usage={c.context} variant="bar" />}</span>
                {c.turn !== 'idle' && <span className={`turn-mark ${c.turn}`} data-testid="chat-turn" data-turn={c.turn}>{c.turn === 'running' ? 'Running' : 'Queued'}</span>}
                <span className="cnt">{chatTime(c.lastEntryAt ?? c.updatedAt)}</span>
              </button>
              <button className="ib sm danger" title="Delete chat" data-testid="chat-delete" onClick={() => void remove(c)}><Icon n="trash" size={17} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Shown while a new chat is being created: nothing typed here can reach the chat just left (#62). */
function Starting() {
  return (
    <>
      <div className="scroll"><div className="msgs" data-testid="chat-messages"><div className="day">Starting new chat…</div></div></div>
      <div className="comp">
        <div className="inrow">
          <textarea data-testid="chat-composer" rows={1} placeholder="Starting new chat…" disabled />
          <button className="send" data-testid="chat-send" aria-label="Send" disabled><Icon n="arrow_up" size={20} /></button>
        </div>
      </div>
    </>
  );
}

export function ChatPane({ inert }: { inert?: boolean }) {
  const { activeId, chatId, setChatId, usable, settings, phone, setChatOpen, toast } = useApp();
  const [starting, setStarting] = useState(false);
  const vault = useRef(activeId);
  vault.current = activeId;
  /** Cleanup of the chat left for a new one; the chat list waits for it. */
  const cleaning = useRef<Promise<void>>(Promise.resolve());
  /** A chat that never got a message (e.g. its only prompt was stopped while queued) is deleted. */
  const dropIfEmpty = async (vaultId: string, id: string) => {
    try {
      const d = await api.chat(vaultId, id);
      if (!d.messages.length && d.turn === 'idle') await api.deleteChat(vaultId, id);
    } catch { /* best effort */ }
  };
  const leave = async () => {
    await cleaning.current;
    if (chatId && activeId) await dropIfEmpty(activeId, chatId);
    setChatId(null);
  };
  // The new chat replaces the old one at once; the old one is cleaned up behind it.
  const newChat = async () => {
    const v = activeId;
    if (!v || starting) return;
    const prev = chatId;
    setStarting(true);
    try {
      const { chatId: id } = await api.newChat(v);
      if (vault.current !== v) return;
      setChatId(id);
      if (prev) cleaning.current = dropIfEmpty(v, prev);
    } catch (e) { toast(errorText(e)); } finally { setStarting(false); }
  };
  return (
    <aside className="pane always" id="chat" inert={inert} aria-label="AI chat">
      <header className="bar">
        {chatId || starting
          ? <button className="ib back" data-testid="chat-back" disabled={starting} onClick={() => void leave()}><Icon n="chevron_left" size={24} /><span>Chats</span></button>
          : <span className="bar-title">Chats</span>}
        <div className="ctitle">{(chatId || starting) && <span className="model">{(settings?.model ?? '').split('/').pop()}</span>}</div>
        <span className="sp" />
        <button className="ib" title="New chat" data-testid="new-chat" disabled={!usable || starting} onClick={() => void newChat()}><Icon n="square_pencil" /></button>
        {!phone && <button className="ib" title="Close chat" onClick={() => setChatOpen(false)}><Icon n="xmark" /></button>}
      </header>
      {!usable || !activeId ? <div className="scroll"><div className="empty">Open a vault to chat about it.</div></div>
        : starting ? <Starting />
          : chatId ? <Conversation key={chatId} vaultId={activeId} chatId={chatId} /> : <ChatList vaultId={activeId} />}
    </aside>
  );
}
