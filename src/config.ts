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

import { PROVIDERS, type ProviderId, detectProvider } from './model.ts';

type Env = Record<string, string | undefined>;

export function configPath(env: Env = process.env): string {
  const base = env['XDG_CONFIG_HOME'] || join(homedir(), '.config');
  return join(base, 'linewhy', '.env');
}

/**
 * Copy config files into `env`, and report whether a model was asked for.
 *
 * Variables that are already set win, and earlier files win over later ones.
 * `provider` is the one whose key is in a file. It is reported separately so
 * that a key for another provider in the environment is not used in its place.
 */
export function loadConfig(
  files: string[],
  env: Env = process.env,
): { modelRequested: boolean; provider: ProviderId | undefined } {
  const inFiles: Env = {};

  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue; // No config file is the normal case.
    }
    for (const [name, value] of Object.entries(parseEnv(text))) {
      if (value === undefined || value === '') continue;
      inFiles[name] ??= value;
      if ((env[name] ?? '') === '') env[name] = value;
    }
  }

  const provider = detectProvider(inFiles);
  const named = (env['LINEWHY_PROVIDER'] || env['LINEWHY_BASE_URL'] || '') !== '';
  return { modelRequested: provider !== undefined || named, provider };
}

/** The first provider key that is set, for telling the user it was not used. */
export function unusedKey(env: Env = process.env): { name: string; provider: ProviderId } | undefined {
  const provider = detectProvider(env);
  return provider && { name: PROVIDERS[provider].envKey as string, provider };
}
