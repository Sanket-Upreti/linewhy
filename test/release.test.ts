/**
 * What a stranger's computer does that the author's does not.
 *
 * Each case is a bug that existed when linewhy ran on only one machine: git
 * settings that change the output being parsed, file names outside ASCII, text
 * from a repository that acts on the terminal, and a key that was exported for
 * some other tool.
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig, unusedKey } from '../src/config.ts';
import { lineHistory, parseHunks, resolveTracked } from '../src/git.ts';
import { printable } from '../src/render.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
let repo = '';

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });

function commit(file: string, text: string, subject: string): void {
  writeFileSync(join(repo, file), text);
  git('add', '.');
  git('commit', '-qm', subject);
}

/** Run the real CLI with no config file and only the keys the test sets. */
function linewhy(args: string[], env: Record<string, string> = {}): string {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/_API_KEY$|^LINEWHY_/.test(name)),
  );
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...clean, XDG_CONFIG_HOME: join(repo, 'no-config'), ...env },
  });
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'linewhy-test-'));
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  commit('café.js', 'const limit = 10;\n', 'feat: limit the list');
  commit('café.js', '  const limit = 10;\n', 'Indent \x1b[31mthe list');
});

after(() => rmSync(repo, { recursive: true, force: true }));

test('git: a file name with a non-ASCII letter resolves', async () => {
  assert.equal(await resolveTracked('café.js', repo), 'café.js');
});

test('git: user diff and colour settings do not change what is parsed', async () => {
  const target = { file: 'café.js', start: 1, end: 1 };
  const plain = await lineHistory(target, repo, 5);
  git('config', 'color.ui', 'always');
  git('config', 'color.diff', 'always');
  git('config', 'diff.noprefix', 'true');
  git('config', 'log.showSignature', 'true');
  assert.deepEqual(await lineHistory(target, repo, 5), plain);
  assert.equal(plain[0]?.hunks[0]?.file, 'café.js');
});

test('parseHunks: a removed SQL comment is content, not a file marker', () => {
  const [hunk] = parseHunks(
    [
      'diff --git a/q.sql b/q.sql',
      '--- a/q.sql',
      '+++ b/q.sql',
      '@@ -1,1 +1,1 @@',
      '--- only active users',
      '+  -- only active users',
    ].join('\n'),
  );
  assert.deepEqual(hunk?.removed, ['-- only active users']);
  assert.deepEqual(hunk?.added, ['  -- only active users']);
});

test('parseHunks: markers of a second file do not join the first hunk', () => {
  const hunks = parseHunks(
    ['diff --git a/a b/a', '@@ -1 +1 @@', '+one', 'diff --git a/b b/b', '--- a/b', '+++ b/b', '@@ -1 +1 @@', '+two'].join('\n'),
  );
  assert.deepEqual(hunks.map((h) => [h.file, h.added, h.removed]), [['a', ['one'], []], ['b', ['two'], []]]);
});

test('printable: escape sequences and bidi overrides go, tabs and text stay', () => {
  assert.equal(printable('a\x1b[2Jb\u202ec\td — é'), 'a[2Jbc\td — é');
});

test('cli: a commit subject cannot send an escape sequence to the terminal', () => {
  const out = linewhy(['why', 'café.js:1']);
  assert.match(out, /Indent \[31mthe list/);
  assert.ok(!out.includes('\x1b'));
});

test('cli: the word why is optional', () => {
  assert.equal(linewhy(['café.js:1']), linewhy(['why', 'café.js:1']));
});

test('cli: a word that is not a target is a usage error', () => {
  assert.throws(() => linewhy(['hello']), /'hello' is not a <file>:<line> target/);
});

test('cli: a key exported for another tool does not turn a model on', () => {
  const out = linewhy(['why', 'café.js:1'], { GROQ_API_KEY: 'not-a-real-key' });
  assert.match(out, /heuristic \(GROQ_API_KEY is set but was not used/);
});

test('cli: a default run writes nothing into the repository', () => {
  linewhy(['why', 'café.js:1', '--provider', 'mock'], { LINEWHY_MOCK: 'always-semantic' });
  assert.equal(existsSync(join(repo, '.linewhy')), false);
});

test('cli: --check shows where a second judge disagrees', () => {
  const out = linewhy(['café.js:1', '--check', 'mock'], { LINEWHY_MOCK: 'always-semantic' });
  assert.match(out, /Mock disagrees and would stop here \(99%\)/);
  assert.match(out, /check: Mock agrees on 1 of 2 commits/);
  assert.match(out, /classifier: heuristic/);
});

test('cli: --classifier shadow still records disagreements', () => {
  linewhy(['why', 'café.js:1', '--provider', 'mock', '--classifier', 'shadow'], {
    LINEWHY_MOCK: 'always-semantic',
  });
  assert.equal(existsSync(join(repo, '.linewhy', 'disagreements.jsonl')), true);
});

test('config: a key in the config file requests a model, one in the environment does not', () => {
  const file = join(repo, 'config.env');
  writeFileSync(file, 'GROQ_API_KEY=from-file\nLINEWHY_MODEL=some-model\n');

  const env: Record<string, string | undefined> = { GEMINI_API_KEY: 'x' };
  assert.equal(loadConfig([], env).modelRequested, false);
  assert.deepEqual(unusedKey(env), { name: 'GEMINI_API_KEY', provider: 'gemini' });

  assert.equal(loadConfig([file], env).modelRequested, true);
  assert.equal(env['LINEWHY_MODEL'], 'some-model');
});

test('config: the environment wins over the file', () => {
  const file = join(repo, 'config.env');
  writeFileSync(file, 'GROQ_API_KEY=from-file\n');
  const env: Record<string, string | undefined> = { GROQ_API_KEY: 'from-env' };
  loadConfig([file], env);
  assert.equal(env['GROQ_API_KEY'], 'from-env');
});
