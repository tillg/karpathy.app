import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { loadSettings, renderOpencodeProviders } from '@karpathy/settings';
import { basicAuth } from '../src/harness/opencode.js';

// Real opencode container for integration tests (no mocks). The vaults dir must be under the
// repo (Rancher Desktop shares /Users) and is mounted at /vaults, as in compose.
const REPO = resolve(import.meta.dirname, '../../..');
/**
 * The image built from deploy/opencode/Dockerfile, so tests load the same config and tools as prod. Tagged
 * per checkout: parallel runs in two worktrees must not overwrite each other's image (a CI prebuild under
 * another tag is still a layer-cache hit).
 */
export const IMAGE = `kai-test-opencode-${createHash('sha1').update(REPO).digest('hex').slice(0, 8)}`;
const NET = 'kai-test-net';
/**
 * On the test-only provider `dead`, whose base URL is opencode's own port: opencode answers the chat request
 * with 401 (its server password), so every turn fails fast and non-retryably, offline (no model server, no key).
 */
export const DEAD_MODEL = 'dead/kai-no-such-model';
/** A second dead model, to observe a model switch without an LLM. */
export const DEAD_MODEL_2 = 'dead/kai-no-such-model-2';
const DEAD_BASE_URL = 'http://127.0.0.1:4096/no-such-provider/v1';
/**
 * A model whose provider accepts the request and never answers, so a turn runs until it is stopped (parallel turns,
 * send now). Only with `startOpencode`'s `hanging` option.
 */
export const HANGING_MODEL = 'hanging/kai-never-answers';
const HANGING_PORT = 4999;
export const TEST_ROOT = resolve(REPO, 'tmp/test-run');

const OPENROUTER_KEY_FILE = join(REPO, 'deploy/secrets/openrouter_api_key');

/** The OpenRouter key for the test model: the env's, else the dev secret file's. */
export function openrouterKey(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.OPENROUTER_API_KEY) return env.OPENROUTER_API_KEY;
  try {
    return readFileSync(OPENROUTER_KEY_FILE, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The @llm tier's models: always OpenRouter (every test runs there, locally and in CI). LLM_TEST_MODEL /
 * LLM_VISION_MODEL pick other OpenRouter models, else test.yaml's (= production's). Without a key it throws before
 * any container starts: no silent model, no auth error mid-turn.
 */
export function pickTestModels(
  env: Record<string, string | undefined>,
  deps: { openrouterKey: () => string | undefined },
): { model: string; vision: string } {
  if (!deps.openrouterKey()) throw new Error('no OpenRouter key: put it into deploy/secrets/openrouter_api_key (or OPENROUTER_API_KEY)');
  const test = loadSettings('test', { overlay: false }).ai;
  return { model: env.LLM_TEST_MODEL ?? test.model, vision: env.LLM_VISION_MODEL ?? test.vision_model! };
}

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function ensureNetwork() {
  try {
    docker('network', 'inspect', NET);
  } catch {
    // Test files run in parallel workers: another one may create it between our inspect and create.
    try {
      docker('network', 'create', NET);
    } catch (e) {
      if (!String((e as { stderr?: string }).stderr).includes('already exists')) throw e;
    }
  }
}

let built = false;
/** Builds the opencode image once per test process (layer-cached, so a no-op when nothing changed). */
function ensureImage() {
  if (built) return;
  try {
    docker('build', '-q', '-t', IMAGE, '-f', join(REPO, 'deploy/opencode/Dockerfile'), REPO);
  } catch (e) {
    // Parallel test files build the same image; the one that tags it second fails with "already exists".
    if (!String((e as { stderr?: string }).stderr).includes('already exists')) throw e;
  }
  built = true;
}

export const EGRESS = 'kai-test-egress';
/** A tiny internal HTTP server standing in for the backend: the egress proxy must refuse it. */
export const INTERNAL_TARGET = 'kai-test-target';
const EGRESS_IMAGE = 'kai-test-egress-img';
let egressBuilt = false;

/** Starts (or reuses) the egress proxy and the internal target on the test network. Returns the proxy's host port. */
export function ensureEgress(): number {
  ensureNetwork();
  if (!egressBuilt) {
    docker('build', '-q', '-t', EGRESS_IMAGE, '-f', join(REPO, 'deploy/egress/Dockerfile'), REPO);
    egressBuilt = true;
  }
  const status = (name: string) => {
    try {
      return docker('inspect', '-f', '{{.State.Status}}', name);
    } catch {
      return 'missing';
    }
  };
  const start = (name: string, ...args: string[]) => {
    // Only a dead container is replaced: any other state means another parallel worker owns it right now.
    if (!['missing', 'exited', 'dead'].includes(status(name))) return;
    if (status(name) !== 'missing') {
      try {
        docker('rm', '-f', name);
      } catch (e) {
        // Another parallel worker is removing the same dead container (first run after a Docker restart).
        if (!String((e as { stderr?: string }).stderr).includes('already in progress')) throw e;
      }
    }
    try {
      docker('run', '-d', '--name', name, '--network', NET, ...args);
    } catch (e) {
      const err = String((e as { stderr?: string }).stderr);
      if (!err.includes('is already in use') && !err.includes('removal of container')) throw e;
    }
  };
  // Waits until a container another worker may still be creating is running (CI pulls its image first).
  const running = (name: string) => {
    for (let i = 0; i < 120 && status(name) !== 'running'; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    if (status(name) !== 'running') throw new Error(`${name} is not running (${status(name)})`);
  };
  start(EGRESS, '--cap-drop', 'ALL', '-p', '127.0.0.1::3128', EGRESS_IMAGE);
  // The alpine base of the egress image (digest-pinned): a newer alpine has no httpd applet, the container exited,
  // its name stopped resolving, and the proxy answered 503 (DNS failure) instead of 403 (refused).
  const targetImage = 'alpine@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8';
  // Pulled up front: a `docker run` that pulls leaves a window in which parallel workers race on the name.
  docker('pull', '-q', targetImage);
  start(INTERNAL_TARGET, targetImage, 'sh', '-c', 'while true; do printf "HTTP/1.1 200 OK\\r\\n\\r\\ninternal" | nc -l -p 80; done');
  running(EGRESS);
  running(INTERNAL_TARGET);
  return Number(docker('port', EGRESS, '3128/tcp').split('\n')[0]!.split(':').pop());
}

/** The @llm tier's models (pickTestModels with the real key). */
export function testModels(): TestModels {
  return pickTestModels(process.env, { openrouterKey: () => openrouterKey() });
}
export type TestModels = ReturnType<typeof pickTestModels>;

/**
 * Starts opencode serving `vaultsDir` at /vaults. Without `models`, opencode has only the dead provider: turns
 * fail fast and deterministically, no model server or key needed. With `models` (testModels(), the @llm tier) it
 * also gets OpenRouter from deploy/settings/, as in production. `env` adds container env.
 */
export async function startOpencode(vaultsDir: string, env: Record<string, string> = {}, models?: TestModels, opts: { hanging?: boolean } = {}) {
  ensureImage();
  ensureEgress();
  await mkdir(vaultsDir, { recursive: true });
  const password = randomBytes(16).toString('hex');
  const authHeader = basicAuth(password);
  const authedFetch = (input: string, init: RequestInit = {}) => fetch(input, { ...init, headers: { ...authHeader, ...(init.headers as Record<string, string> | undefined) } });
  const name = `kai-test-oc-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
  // A fixed host port, so a stop/start (restart tests) keeps the URL.
  const hostPort = await freeHostPort();
  const id = (m: string) => m.split('/').slice(1).join('/');
  const model = (m: string) => ({ name: id(m), tool_call: true, limit: { context: 16384, output: 4096 } });
  // DEAD_MODEL_2 declares image input, so the settings can be seen reporting what a model reads.
  const dead = { npm: '@ai-sdk/openai-compatible', name: 'Dead (tests)', options: { baseURL: DEAD_BASE_URL },
    models: { [id(DEAD_MODEL)]: model(DEAD_MODEL), [id(DEAD_MODEL_2)]: { ...model(DEAD_MODEL_2), modalities: { input: ['text', 'image'], output: ['text'] } } } };
  const hanging = { npm: '@ai-sdk/openai-compatible', name: 'Hanging (tests)', options: { baseURL: `http://127.0.0.1:${HANGING_PORT}/v1` },
    models: { [id(HANGING_MODEL)]: model(HANGING_MODEL) } };
  const provider: Record<string, unknown> = { dead, ...(opts.hanging ? { hanging } : {}) };
  const containerEnv: Record<string, string> = { OPENCODE_MODEL: models?.model ?? DEAD_MODEL };
  // Secrets reach `docker run` through its own env and are passed by name, so they never show in a command line.
  const secretEnv: Record<string, string> = {};
  if (models) {
    // OpenRouter as in production: its ZDR routing from deploy/settings/, the key by name, through the egress proxy.
    const s = loadSettings('test', { overlay: false });
    Object.assign(provider, renderOpencodeProviders(s).provider);
    const key = openrouterKey()!;
    Object.assign(secretEnv, { OPENROUTER_API_KEY: key, VISION_API_KEY: key });
    // The look_at_image tool's vision model.
    Object.assign(containerEnv, { VISION_MODEL: id(models.vision), VISION_BASE_URL: 'https://openrouter.ai/api/v1' });
    const options = s.gateways.openrouter?.models?.[id(models.vision)]?.options;
    if (options) containerEnv.VISION_REQUEST_OPTIONS = JSON.stringify(options);
  }
  const providerCfg = { provider };
  execFileSync('docker', [
    'run', '-d', '--name', name, '--network', NET, '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '-p', `127.0.0.1:${hostPort}:4096`,
    '-e', 'HOME=/home/app', '-e', 'XDG_DATA_HOME=/data',
    '-e', `OPENCODE_SERVER_PASSWORD=${password}`,
    // All outbound HTTP goes through the egress proxy, as in compose; only loopback goes direct.
    '-e', `HTTP_PROXY=http://${EGRESS}:3128`, '-e', `HTTPS_PROXY=http://${EGRESS}:3128`,
    '-e', 'NO_PROXY=localhost,127.0.0.1,0.0.0.0',
    ...Object.keys(secretEnv).flatMap((k) => ['-e', k]),
    ...Object.entries({ ...containerEnv, ...env }).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-e', `OPENCODE_CONFIG_CONTENT=${JSON.stringify(providerCfg)}`,
    '--tmpfs', `/home/app:uid=${process.getuid?.() ?? 1000},gid=${process.getgid?.() ?? 1000},mode=0700`,
    '--tmpfs', `/data:uid=${process.getuid?.() ?? 1000},gid=${process.getgid?.() ?? 1000}`,
    '-v', `${vaultsDir}:/vaults`,
    IMAGE, 'serve', '--hostname', '0.0.0.0', '--port', '4096',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...secretEnv } });
  const url = `http://127.0.0.1:${hostPort}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const r = await authedFetch(`${url}/global/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) break;
    } catch {
      // starting
    }
    if (Date.now() > deadline) {
      const logs = docker('logs', name);
      docker('rm', '-f', name); // don't leak it
      // Up inside, unreachable from the host: Rancher Desktop's port forwarder died (every published port refuses).
      if (logs.includes('opencode server listening'))
        throw new Error(`opencode is up in the container, but ${url} doesn't answer from the host: Rancher Desktop's port forwarder? Restart it: rdctl shutdown && open -a "Rancher Desktop". Logs: ${logs}`);
      throw new Error(`opencode did not start: ${logs}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  // HANGING_MODEL's port: every connection is accepted and stays silent.
  if (opts.hanging) docker('exec', '-d', name, 'nc', '-lk', '-p', String(HANGING_PORT), '-e', 'sleep', '3600');
  return {
    url,
    name,
    /** The server password; the harness sends it as HTTP Basic auth (user `opencode`). */
    password,
    /** `fetch` with the Basic auth header, for tests that call opencode directly. */
    fetch: authedFetch,
    stop: () => void docker('rm', '-f', name),
    pause: () => void docker('stop', name),
    resume: () => void docker('start', name),
  };
}

/** The ingest image (deploy/ingest), per checkout like IMAGE. */
export const INGEST_IMAGE = `kai-test-ingest-${createHash('sha1').update(REPO).digest('hex').slice(0, 8)}`;
/** Internal network like compose's `internal`: no route out, only the egress proxy (also on NET) reaches the internet. */
const INGEST_NET = 'kai-test-ingest-net';

/** Starts the ingest container on INGEST_NET with compose's proxy env. Its build context needs ingest-email's source. */
export async function startIngest() {
  ensureEgress();
  const src = execFileSync(join(REPO, 'deploy/ingest/fetch-source.sh'), { encoding: 'utf8' }).trim();
  try {
    docker('build', '-q', '--build-context', `ingest_email=${src}`, '-t', INGEST_IMAGE, '-f', join(REPO, 'deploy/ingest/Dockerfile'), REPO);
  } catch (e) {
    if (!String((e as { stderr?: string }).stderr).includes('already exists')) throw e;
  }
  try { docker('network', 'create', '--internal', INGEST_NET); } catch (e) {
    if (!String((e as { stderr?: string }).stderr).includes('already exists')) throw e;
  }
  try { docker('network', 'connect', INGEST_NET, EGRESS); } catch (e) {
    if (!String((e as { stderr?: string }).stderr).includes('already exists')) throw e;
  }
  const name = `kai-test-ingest-${randomBytes(4).toString('hex')}`;
  const proxy = `http://${EGRESS}:3128`;
  // The loop idles without a config; the tests only exec into the container.
  docker('run', '-d', '--name', name, '--network', INGEST_NET, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '-e', `HTTP_PROXY=${proxy}`, '-e', `HTTPS_PROXY=${proxy}`, '-e', 'NO_PROXY=localhost,127.0.0.1', INGEST_IMAGE, 'sleep', 'infinity');
  return { name, stop: () => void docker('rm', '-f', name) };
}

/**
 * A free host port outside the OS's ephemeral range (49152+ on macOS). Ephemeral ports go to the tests'
 * own servers (supertest); a container port forwarded on one of them answered their requests with
 * opencode's 401/404 (flaky api tests).
 */
async function freeHostPort(): Promise<number> {
  const base = 42000;
  const start = Math.floor(Math.random() * 1000);
  for (let i = 0; i < 1000; i++) {
    const port = base + ((start + i) % 1000);
    const free = await new Promise<boolean>((resolve) => {
      const srv = createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error('no free host port in 42000–42999');
}

export function testDir(label: string) {
  return join(TEST_ROOT, `${label}-${process.pid}-${Date.now()}`);
}
