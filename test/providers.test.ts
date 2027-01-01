/**
 * Every provider, against a local server that records what it was sent.
 *
 * This proves the request and response shapes that the providers document. It
 * does not prove that a provider accepts them; only a real key can do that.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { makeModelClassifier } from '../src/classify-model.ts';
import { makeCheckedClassifier } from '../src/classify-check.ts';
import { loadConfig } from '../src/config.ts';
import { CHANGES, readJevAnswer } from '../src/jev.ts';
import { type ModelConfig, PROVIDERS, type ProviderId, chat, resolveModelConfig } from '../src/model.ts';
import type { ClassifyInput } from '../src/types.ts';

type Seen = { path: string; headers: IncomingHttpHeaders; body: Record<string, any> };

let server: Server;
let base: string;
let seen: Seen[] = [];
let reply: { status: number; json: unknown } = { status: 200, json: {} };
const saved = { ...process.env };

before(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', headers: req.headers, body: JSON.parse(text) });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  process.env = saved;
  server.close();
});

beforeEach(() => {
  seen = [];
  process.env = { ...saved };
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('LINEWHY_') || name.endsWith('_API_KEY')) delete process.env[name];
  }
});

function config(id: ProviderId): ModelConfig {
  const key = PROVIDERS[id].envKey;
  if (key !== null) process.env[key] = 'test-key';
  const cfg = resolveModelConfig(id) as ModelConfig;
  return { ...cfg, maxAttempts: 1, provider: { ...cfg.provider, baseUrl: base } };
}

const VERDICT = '{"kind":"cosmetic","confidence":0.9,"reason":"Only spaces changed."}';
const chatReply = (content: string) => ({ status: 200, json: { choices: [{ message: { content } }] } });

const INPUT: ClassifyInput = {
  commit: {
    sha: 'a'.repeat(40),
    short: 'aaaaaaa',
    parents: ['b'],
    author: 'Test Author',
    date: '2026-01-01T00:00:00Z',
    subject: 'chore: format',
    hunks: [{ file: 'a.js', header: '@@ -1 +1 @@', removed: ['  x(1)'], added: ['    x(1)'] }],
  },
  shape: { filesChanged: 1, renames: 0, isMerge: false, isRoot: false },
  target: { file: 'a.js', start: 1, end: 1 },
};

const CHAT: ProviderId[] = ['groq', 'cerebras', 'gemini', 'openrouter', 'openai', 'mistral', 'deepseek', 'xai'];
for (const id of CHAT) {
  test(`${id}: sends a chat request and reads the verdict`, async () => {
    reply = chatReply(VERDICT);
    const verdict = await makeModelClassifier(config(id))(INPUT);
    assert.equal(verdict.kind, 'cosmetic');
    assert.equal(verdict.source, 'model');

    const [{ path, headers, body }] = seen as [Seen];
    assert.equal(path, '/chat/completions');
    assert.equal(headers.authorization, 'Bearer test-key');
    assert.equal(body['model'], PROVIDERS[id].defaultModel);
    assert.equal('temperature' in body, PROVIDERS[id].reasons !== true);
  });
}

test('openai: uses max_completion_tokens, because max_tokens is rejected', async () => {
  reply = chatReply(VERDICT);
  await chat({ system: 's', user: 'u' }, config('openai'));
  assert.equal(seen[0]?.body['max_completion_tokens'], 16_000);
  assert.equal('max_tokens' in (seen[0]?.body ?? {}), false);
});

test('claude: uses its own request shape and skips the thinking blocks', async () => {
  reply = {
    status: 200,
    json: {
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '{"kind":"semantic"}' }, { type: 'text', text: VERDICT }],
      usage: { input_tokens: 5, output_tokens: 7 },
    },
  };
  const verdict = await makeModelClassifier(config('claude'))(INPUT);
  assert.equal(verdict.kind, 'cosmetic');

  const [{ path, headers, body }] = seen as [Seen];
  assert.equal(path, '/messages');
  assert.equal(headers['x-api-key'], 'test-key');
  assert.ok(headers['anthropic-version']);
  assert.equal(typeof body['system'], 'string');
  assert.deepEqual(body['messages'].map((m: { role: string }) => m.role), ['user']);
  for (const field of ['temperature', 'response_format', 'thinking']) assert.equal(field in body, false);
});

test('claude: a refusal is an error, not an answer', async () => {
  reply = { status: 200, json: { stop_reason: 'refusal', content: [] } };
  await assert.rejects(chat({ system: 's', user: 'u' }, config('claude')), /declined/);
});

test('jev: asks one question and adds up the probabilities of a side', async () => {
  reply = {
    status: 200,
    json: { answers: { change: { type: 'choice', choice: 'layout', probabilities: { layout: 0.6, rename: 0.3, logic: 0.1 } } } },
  };
  const verdict = await makeModelClassifier(config('jev'))(INPUT);
  assert.equal(verdict.kind, 'cosmetic');
  assert.ok(Math.abs(verdict.confidence - 0.9) < 1e-9);
  assert.equal(verdict.signals[0]?.detail, 'only the layout changed');

  const [{ path, headers, body }] = seen as [Seen];
  assert.equal(path, '/systemone');
  assert.equal(headers.authorization, 'Bearer test-key');
  assert.deepEqual(body['state']['new_lines_ignoring_spaces'], []);
  assert.equal(body['questions']['change']['type'], 'choice');
  assert.deepEqual(Object.keys(body['questions']['change']['criteria']), Object.keys(CHANGES));
});

const jev = (probabilities: Record<string, number>) => readJevAnswer({ answers: { change: { probabilities } } });

test('jev: stops when it is not sure enough to go past a commit', () => {
  const unsure = jev({ layout: 0.6, logic: 0.4 });
  assert.equal(unsure.kind, 'semantic');
  assert.match(unsure.reason, /^probably only the layout changed, but not sure/);
});

test('jev: small doubts on one side beat one larger answer on the other', () => {
  assert.equal(jev({ rename: 0.4, value: 0.2, condition: 0.2, logic: 0.2 }).kind, 'semantic');
});

test('jev: an answer without probabilities is an error', () => {
  assert.throws(() => jev({}), /no probabilities/);
  assert.throws(() => readJevAnswer(null), /no probabilities/);
});

test('jev: heuristics answer when the request fails', async () => {
  reply = { status: 401, json: { error: 'bad key' } };
  const fallback = async () => ({ kind: 'semantic' as const, confidence: 1, signals: [] });
  const verdict = await makeModelClassifier(config('jev'), { fallback })(INPUT);
  assert.equal(verdict.source, 'model-fallback');
  assert.equal(seen.length, 1);
});

test('check: jev gives a second opinion and the first judge still decides', async () => {
  reply = { status: 200, json: { answers: { change: { probabilities: { layout: 0.95, logic: 0.05 } } } } };
  const decide = async () => ({ kind: 'semantic' as const, confidence: 0.6, signals: [] });
  const verdict = await makeCheckedClassifier({
    decide,
    check: makeModelClassifier(config('jev')),
    by: 'Jev',
  })(INPUT);
  assert.equal(verdict.kind, 'semantic');
  assert.deepEqual(verdict.check, { by: 'Jev', kind: 'cosmetic', confidence: 0.95, detail: 'only the layout changed' });
});

test('check: a check that fails is reported, and does not lose the answer', async () => {
  reply = { status: 401, json: {} };
  const decide = async () => ({ kind: 'cosmetic' as const, confidence: 1, signals: [] });
  const verdict = await makeCheckedClassifier({
    decide,
    check: makeModelClassifier(config('jev')),
    by: 'Jev',
  })(INPUT);
  assert.equal(verdict.kind, 'cosmetic');
  assert.match((verdict.check as { error: string }).error, /401/);
});

test('check: the model name of the first provider is not sent to the second', () => {
  process.env['LINEWHY_MODEL'] = 'some-chat-model';
  process.env['TYPESAFE_API_KEY'] = 'k';
  assert.equal(resolveModelConfig('jev', undefined, '')?.model, 'jev-latest');
});

test('jev: cannot be used to explain code', async () => {
  await assert.rejects(chat({ system: 's', user: 'u' }, config('jev')), /cannot write text/);
});

test('custom: an address and a model are enough, a key is optional', async () => {
  process.env['LINEWHY_BASE_URL'] = `${base}/v1/`;
  assert.throws(() => resolveModelConfig(), /needs a model name/);

  process.env['LINEWHY_MODEL'] = 'my-model';
  reply = chatReply(VERDICT);
  await chat({ system: 's', user: 'u' }, resolveModelConfig() as ModelConfig);
  assert.equal(seen[0]?.path, '/v1/chat/completions');
  assert.equal(seen[0]?.headers.authorization, undefined);
  assert.equal(seen[0]?.body['model'], 'my-model');
});

test('resolve: common other names work, unknown names do not', () => {
  process.env['ANTHROPIC_API_KEY'] = 'k';
  assert.equal(resolveModelConfig('anthropic')?.provider.id, 'claude');
  for (const name of ['nope', 'constructor']) {
    assert.throws(() => resolveModelConfig(name), /unknown provider/);
  }
});

test('resolve: a key in the config file beats a key in the environment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'linewhy-config-'));
  try {
    const file = join(dir, '.env');
    writeFileSync(file, 'ANTHROPIC_API_KEY=mine\n');
    process.env['GROQ_API_KEY'] = 'for-another-tool';
    const loaded = loadConfig([file]);
    assert.equal(loaded.provider, 'claude');
    assert.equal(resolveModelConfig(undefined, loaded.provider)?.provider.id, 'claude');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
