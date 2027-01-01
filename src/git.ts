/**
 * Git plumbing.
 *
 * Deliberately raw `git` invocations rather than a wrapper library: the whole
 * product depends on flags most wrappers hide (-L, -S, -C, --follow), and the
 * output formats are the thing being engineered here.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import type { Commit, CommitShape, Hunk, Target } from './types.ts';

const run = promisify(execFile);

/**
 * Field and record separators for --format output.
 *
 * These are written as git's own `%xNN` escapes rather than literal control
 * bytes: `execFile` refuses to pass a NUL through argv, and letting git expand
 * them keeps the argument printable when you copy a failing command by hand.
 */
const FMT_FIELD = '%x1f';
const FMT_RECORD = '%x1e';
const FIELD = '\x1f';
const RECORD = '\x1e';

export class GitError extends Error {
  stderr: string;
  constructor(message: string, stderr: string) {
    super(message);
    this.name = 'GitError';
    this.stderr = stderr;
  }
}

/**
 * Settings that would change the output this file parses.
 *
 * Without `core.quotePath=false`, `ls-files` quotes and escapes a path that has
 * a non-ASCII letter, and the next command cannot find the file.
 */
const STABLE_CONFIG = ['-c', 'core.quotePath=false', '-c', 'log.showSignature=false'];

/** The same, for commands that print a patch. Flags win over any user config. */
const STABLE_PATCH = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

export async function git(args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await run('git', [...STABLE_CONFIG, ...args], {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      encoding: 'utf8',
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string; code?: string };

    // Node raises ENOENT with the same "spawn git ENOENT" text whether the git
    // binary is missing or `cwd` does not exist. The second is far more common
    // -- a typo'd -C -- and reads like git is not installed. Tell them apart.
    if (e.code === 'ENOENT') {
      if (!existsSync(cwd)) throw new GitError(`no such directory: ${cwd}`, '');
      throw new GitError('git is not installed, or not on PATH', '');
    }

    const stderr = (e.stderr ?? '').trim();
    throw new GitError(stderr || e.message || `git ${args[0]} failed`, stderr);
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  const out = await git(['rev-parse', '--show-toplevel'], cwd);
  return out.trim();
}

/**
 * Resolve a user-supplied path to one relative to the repo root, and verify
 * git actually tracks it. An untracked file has no history to descend.
 */
export async function resolveTracked(pathArg: string, cwd: string): Promise<string> {
  // Run from the user's cwd so relative paths resolve the way they typed them;
  // --full-name hands back a path relative to the repo root regardless.
  const out = await git(['ls-files', '--full-name', '--error-unmatch', '--', pathArg], cwd);
  const rel = out.split('\n')[0]?.trim();
  if (!rel) throw new GitError(`'${pathArg}' is not tracked by git`, '');
  return rel;
}

export async function fileLineCount(file: string, root: string): Promise<number> {
  const out = await git(['show', `HEAD:${file}`], root);
  const lines = out.split('\n');
  // A trailing newline produces a final empty element that is not a real line.
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
}

export async function readLines(target: Target, root: string): Promise<string[]> {
  const out = await git(['show', `HEAD:${target.file}`], root);
  return out.split('\n').slice(target.start - 1, target.end);
}

/**
 * The whole file at HEAD. `linewhy what` needs surrounding context, not a slice.
 *
 * HEAD rather than the working tree, for the same reason line numbers are
 * validated against HEAD: every other answer this tool gives is about
 * committed history, and silently mixing in uncommitted edits would make the
 * line numbers in one part of the output disagree with another.
 */
export async function readFileAtHead(file: string, root: string): Promise<string[]> {
  const out = await git(['show', `HEAD:${file}`], root);
  const lines = out.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * The commits that touched a line range, newest first.
 *
 * `git log -L` does the hard part for us: it remaps the range as lines shift
 * between commits and follows the content through moves. It terminates at the
 * commit that introduced the lines, which is why "history exhausted" is a
 * normal outcome rather than an error.
 */
export async function lineHistory(target: Target, root: string, limit: number): Promise<Commit[]> {
  const format = [FMT_RECORD + '%H', '%P', '%an', '%aI', '%s'].join(FMT_FIELD);
  const stdout = await git(
    [
      'log',
      ...STABLE_PATCH,
      '-L',
      `${target.start},${target.end}:${target.file}`,
      `--max-count=${limit}`,
      `--format=${format}`,
    ],
    root,
  );

  const commits: Commit[] = [];
  for (const chunk of stdout.split(RECORD)) {
    if (chunk.trim() === '') continue;

    const nl = chunk.indexOf('\n');
    const headerLine = nl === -1 ? chunk : chunk.slice(0, nl);
    const body = nl === -1 ? '' : chunk.slice(nl + 1);

    const [sha = '', parents = '', author = '', date = '', ...rest] = headerLine.split(FIELD);
    if (sha === '') continue;

    commits.push({
      sha,
      short: sha.slice(0, 7),
      // A subject containing our separator would land in `rest`; rejoin it.
      subject: rest.join(FIELD),
      parents: parents.trim() === '' ? [] : parents.trim().split(' '),
      author,
      date,
      hunks: parseHunks(body),
    });
  }
  return commits;
}

/**
 * Pull the +/- lines out of a patch. Only the hunks `git log -L` emitted are
 * present, so everything here already overlaps the traced range.
 */
export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let file = '';
  let current: Hunk | null = null;

  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // "diff --git a/old/path b/new/path" — take the post-image path.
      const match = /^diff --git a\/(?:.+) b\/(.+)$/.exec(line);
      if (match?.[1] !== undefined) file = match[1];
      if (current) hunks.push(current);
      current = null;
      continue;
    }

    if (line.startsWith('@@')) {
      if (current) hunks.push(current);
      current = { file, header: line, added: [], removed: [] };
      continue;
    }
    // Between "diff --git" and the first "@@" are file markers, not content.
    // Position is the only safe test for them: a removed SQL or Lua comment
    // arrives as "--- text", which looks exactly like a marker.
    if (!current) continue;

    if (line.startsWith('+')) current.added.push(line.slice(1));
    else if (line.startsWith('-')) current.removed.push(line.slice(1));
    // Context lines (' ') and "\ No newline at end of file" are not changes.
  }
  if (current) hunks.push(current);
  return hunks;
}

/**
 * Coarse shape of a commit: how wide it is and whether it is mostly moving
 * files around. Cheap enough to fetch per layer at these depths.
 */
export async function commitShape(commit: Commit, root: string): Promise<CommitShape> {
  const isMerge = commit.parents.length > 1;
  const isRoot = commit.parents.length === 0;

  // `git show` on a merge prints no diff by default, which is fine: the merge
  // signal already fires and the file list would be meaningless anyway.
  const stdout = isMerge
    ? ''
    : await git(['show', '--format=', '--name-status', '-M', commit.sha], root);

  let filesChanged = 0;
  let renames = 0;
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    filesChanged += 1;
    if (line.startsWith('R')) renames += 1;
  }

  return { filesChanged, renames, isMerge, isRoot };
}
