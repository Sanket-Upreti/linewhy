/**
 * Where keys come from, and whether the user gave them to linewhy.
 *
 * The distinction matters because a model classifier sends diffs to a third
 * party. A GROQ_API_KEY exported for some other tool is not permission to do
 * that with this repository, so finding one is not enough to turn a model on.
 * A key in linewhy's own config file is, and so is naming a provider.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

import { PROVIDERS } from './model.ts';

const KEY_NAMES = Object.values(PROVIDERS)
  .map((p) => p.envKey)
  .filter((name) => name !== null);

type Env = Record<string, string | undefined>;

export function configPath(env: Env = process.env): string {
  const base = env['XDG_CONFIG_HOME'] || join(homedir(), '.config');
  return join(base, 'linewhy', '.env');
}

/**
 * Copy config files into `env`, and report whether a model was asked for.
 *
 * Variables that are already set win, and earlier files win over later ones.
 */
export function loadConfig(files: string[], env: Env = process.env): { modelRequested: boolean } {
  let keyInFile = false;

  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue; // No config file is the normal case.
    }
    for (const [name, value] of Object.entries(parseEnv(text))) {
      if (value === undefined || value === '') continue;
      if (KEY_NAMES.includes(name)) keyInFile = true;
      if ((env[name] ?? '') === '') env[name] = value;
    }
  }

  return { modelRequested: keyInFile || (env['LINEWHY_PROVIDER'] ?? '') !== '' };
}

/** The first provider key that is set, for telling the user it was not used. */
export function unusedKey(env: Env = process.env): string | undefined {
  return KEY_NAMES.find((name) => (env[name] ?? '') !== '');
}
