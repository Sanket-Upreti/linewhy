/**
 * A minimal model client. Most providers speak the OpenAI-compatible
 * `/chat/completions` shape. Claude has its own, and Jev does not chat at all:
 * it picks an answer from a list (see `jev.ts`).
 *
 * Deliberately raw `fetch` rather than an SDK. The whole point of v0.2 is to
 * learn what the request and response actually look like, where a small model
 * breaks its output contract, and what a 429 from a free tier does to a loop.
 * An SDK would hide all three. It also keeps runtime dependencies at zero.
 */

export type ProviderId =
  | 'groq'
  | 'cerebras'
  | 'gemini'
  | 'openrouter'
  | 'openai'
  | 'claude'
  | 'mistral'
  | 'deepseek'
  | 'xai'
  | 'jev'
  | 'custom'
  | 'ollama'
  | 'mock';

export type ProviderPreset = {
  id: ProviderId;
  label: string;
  baseUrl: string;
  /** Environment variable holding the key, or null when none is needed. */
  envKey: string | null;
  /** Null when there is no sensible default, so the user has to name one. */
  defaultModel: string | null;
  note: string;
  /** Request shape. OpenAI-compatible chat when left out. */
  api?: 'claude' | 'jev';
  /**
   * The model thinks before it answers. It then needs room and time for that,
   * and it usually rejects a temperature.
   */
  reasons?: true;
  /** OpenAI's own reasoning models reject `max_tokens`. */
  tokenField?: 'max_completion_tokens';
};

/**
 * Model ids drift faster than anything else here. Override with LINEWHY_MODEL
 * rather than editing this table, and check the provider's model list if a
 * request comes back 404.
 */
export const PROVIDERS: Record<ProviderId, ProviderPreset> = {
  groq: {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    // Groq dropped every Llama chat model; llama-3.3-70b-versatile 404s.
    // gpt-oss-120b is the strongest general model left on the free tier and,
    // unlike qwen3.6-27b, keeps its chain of thought in a separate
    // `reasoning` field instead of emitting <think> blocks into content.
    defaultModel: 'openai/gpt-oss-120b',
    note: 'free tier, very fast — the best default for a loop',
  },
  cerebras: {
    id: 'cerebras',
    label: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    envKey: 'CEREBRAS_API_KEY',
    defaultModel: 'gpt-oss-120b',
    note: 'free tier, fast',
  },
  gemini: {
    id: 'gemini',
    label: 'Google AI Studio',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKey: 'GEMINI_API_KEY',
    // A floating alias on purpose. Google retires dated Gemini ids fast --
    // gemini-2.0-flash was already 404 by the time this was first used, and
    // 2.5-flash is closed to new keys -- so a pinned id here ages into a bug.
    //
    // Lite rather than full flash because the free quota is per model, and
    // gemini-flash-latest currently allows twenty requests per DAY, which one
    // eval run exhausts. A weaker model you can actually call beats a better
    // one you cannot. Override with --model when the quota is not the binding
    // constraint.
    defaultModel: 'gemini-flash-lite-latest',
    note: 'free tier, generous daily quota',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
    // A router over whatever is free today. Single free models disappear.
    defaultModel: 'openrouter/free',
    note: 'many models behind one key; the free router picks a model for you',
    reasons: true,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    defaultModel: 'gpt-6-luna',
    note: 'paid; the default is the low-cost model',
    reasons: true,
    tokenField: 'max_completion_tokens',
  },
  claude: {
    id: 'claude',
    label: 'Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    envKey: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-opus-5-6',
    note: 'paid; --model claude-haiku-5-5 costs much less',
    api: 'claude',
    reasons: true,
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    envKey: 'MISTRAL_API_KEY',
    defaultModel: 'mistral-large-latest',
    note: 'paid',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    envKey: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-flash',
    note: 'paid, low cost',
    reasons: true,
  },
  xai: {
    id: 'xai',
    label: 'xAI',
    baseUrl: 'https://api.x.ai/v1',
    envKey: 'XAI_API_KEY',
    defaultModel: 'grok-4.7',
    note: 'paid',
    reasons: true,
  },
  jev: {
    id: 'jev',
    label: 'Jev',
    baseUrl: 'https://api.typesafe.ai/v1',
    envKey: 'TYPESAFE_API_KEY',
    defaultModel: 'jev-latest',
    note: 'paid, very low cost; decides, but cannot write, so not for `what`',
    api: 'jev',
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    baseUrl: '', // LINEWHY_BASE_URL
    envKey: 'LINEWHY_API_KEY',
    defaultModel: null,
    note: 'any other service or local server with an OpenAI-compatible API',
    reasons: true,
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    envKey: null,
    defaultModel: 'qwen2.5-coder:3b',
    note: 'offline and unlimited; small models fail loudly, which is useful',
  },
  mock: {
    id: 'mock',
    label: 'Mock',
    baseUrl: '',
    envKey: null,
    defaultModel: 'mock',
    note: 'no network — exercises the harness without spending quota',
  },
};

/** Names that people reasonably try. */
const ALIASES: Record<string, ProviderId> = {
  anthropic: 'claude',
  google: 'gemini',
  grok: 'xai',
  typesafe: 'jev',
};

/**
 * Auto-detection order, free tiers first. Ollama is excluded: we cannot probe
 * it cheaply. Custom is excluded: its address decides, not its key.
 */
const DETECT_ORDER: ProviderId[] = [
  'groq', 'cerebras', 'gemini', 'openrouter',
  'openai', 'claude', 'mistral', 'deepseek', 'xai', 'jev',
];

type Env = Record<string, string | undefined>;

/** The first provider whose key is set in `env`. */
export function detectProvider(env: Env): ProviderId | undefined {
  return DETECT_ORDER.find((id) => (env[PROVIDERS[id].envKey as string] ?? '') !== '');
}

export type ModelConfig = {
  provider: ProviderPreset;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
  maxAttempts: number;
};

export class ModelError extends Error {
  status: number | undefined;
  retriable: boolean;
  constructor(message: string, opts: { status?: number; retriable?: boolean } = {}) {
    super(message);
    this.name = 'ModelError';
    this.status = opts.status;
    this.retriable = opts.retriable ?? false;
  }
}

/**
 * Work out which provider to talk to.
 *
 * Explicit `--provider` wins, then LINEWHY_PROVIDER, then LINEWHY_BASE_URL, then
 * the provider whose key is in linewhy's config file, then whichever key is in
 * the environment. Returns null when nothing is configured, so callers can
 * fall back to the heuristics instead of failing.
 */
export function resolveModelConfig(
  explicit?: string,
  fromFile?: ProviderId,
  modelName = process.env['LINEWHY_MODEL'],
): ModelConfig | null {
  const baseUrl = (process.env['LINEWHY_BASE_URL'] ?? '').replace(/\/+$/, '');
  const requested =
    explicit ??
    (process.env['LINEWHY_PROVIDER'] || (baseUrl === '' ? fromFile : 'custom'));

  let preset: ProviderPreset | undefined;
  if (requested !== undefined && requested !== '') {
    preset = Object.hasOwn(PROVIDERS, requested)
      ? PROVIDERS[requested as ProviderId]
      : PROVIDERS[ALIASES[requested] as ProviderId];
    if (!preset) {
      throw new ModelError(
        `unknown provider '${requested}' — try one of: ${Object.keys(PROVIDERS).join(', ')}`,
      );
    }
  } else {
    const found = detectProvider(process.env);
    if (found === undefined) return null;
    preset = PROVIDERS[found];
  }

  if (preset.id === 'custom') {
    if (baseUrl === '') {
      throw new ModelError('the custom provider needs LINEWHY_BASE_URL, for example http://localhost:1234/v1');
    }
    preset = { ...preset, baseUrl, label: `Custom (${baseUrl})` };
  }

  const apiKey = preset.envKey === null ? null : (process.env[preset.envKey] ?? '');
  // A local server often has no key.
  if (apiKey === '' && preset.id !== 'custom') {
    throw new ModelError(`${preset.label} needs ${preset.envKey} in the environment`);
  }

  const model = modelName || preset.defaultModel;
  if (model === null) {
    throw new ModelError(`${preset.label} needs a model name: pass --model or set LINEWHY_MODEL`);
  }

  return {
    provider: preset,
    model,
    apiKey: apiKey === '' ? null : apiKey,
    timeoutMs: Number(process.env['LINEWHY_TIMEOUT_MS'] ?? (preset.reasons ? 90_000 : 30_000)),
    maxAttempts: Number(process.env['LINEWHY_MAX_ATTEMPTS'] ?? 3),
  };
}

export type ChatRequest = {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
};

export type ChatResult = {
  text: string;
  ms: number;
  model: string;
  promptTokens: number | undefined;
  completionTokens: number | undefined;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type RetryInfo = {
  provider: string;
  /**
   * `retry` is reactive: a request already failed and we are backing off.
   * `pace` is proactive: nothing has failed, we are waiting for budget so that
   * nothing has to.
   */
  kind: 'retry' | 'pace';
  /** 1-based index of the attempt that just failed. Meaningless for a pace. */
  attempt: number;
  maxAttempts: number;
  waitMs: number;
  status: number | undefined;
  reason: string;
};

/**
 * Backoff used to be invisible, which made a throttled run and a hung one look
 * identical from outside: no output, no explanation, just a process sitting
 * there. On a free tier that is the normal case, not the exceptional one, so it
 * has to be observable.
 */
let retryListener: ((info: RetryInfo) => void) | null = null;

export function onRetry(fn: ((info: RetryInfo) => void) | null): void {
  retryListener = fn;
}

/** Totals for the process, so a footer can say how much of a run was waiting. */
export const retryStats = { retries: 0, waitedMs: 0, paces: 0, pacedMs: 0 };

export function resetRetryStats(): void {
  retryStats.retries = 0;
  retryStats.waitedMs = 0;
  retryStats.paces = 0;
  retryStats.pacedMs = 0;
  budgets.clear();
  lastRequestAt.clear();
  minInterval.clear();
}

/** Writes one line per wait to stderr, leaving stdout clean for --json. */
export function reportRetriesToStderr(): void {
  onRetry((info) => {
    const secs = (info.waitMs / 1000).toFixed(1);
    process.stderr.write(
      info.kind === 'pace'
        ? `linewhy: ${info.reason} — pausing ${secs}s for refill\n`
        : `linewhy: ${info.reason} — waiting ${secs}s, then attempt ${info.attempt + 1}/${info.maxAttempts}\n`,
    );
  });
}

/**
 * Proactive pacing from the provider's own accounting.
 *
 * Groq's free tier is 12k tokens per minute, and one classification costs
 * somewhere over a thousand, so a descent that fires as fast as it walks burns
 * the budget in seconds and then pays a full minute for it. Every response
 * already says how much is left and when it refills; reading that and pausing
 * a second or two *before* running out is strictly cheaper than being refused
 * and backing off afterwards.
 *
 * The headers are an OpenAI convention, so this works for every provider that
 * sends them and does nothing at all for the ones that do not.
 */
type Budget = {
  remainingTokens: number | null;
  /** Milliseconds after `observedAt` at which the token bucket refills. */
  resetMs: number | null;
  observedAt: number;
  /** What the last call actually cost, used to predict the next one. */
  lastCostTokens: number | null;
};

const budgets = new Map<string, Budget>();

/** Assumed cost of a call before one has been observed. */
const DEFAULT_COST_TOKENS = 1500;

/**
 * Does this 429 body describe a per-day quota rather than a per-minute one?
 *
 * The distinction decides whether waiting is worth anything. Providers phrase
 * it differently and neither phrasing is in a header: Groq writes "tokens per
 * day (TPD)" with spaces, Google writes
 * "GenerateRequestsPerDayPerProjectPerModel-FreeTier" without any. An earlier
 * spaced-only pattern matched Groq and silently missed Google entirely.
 */
export function isDailyLimit(detail: string): boolean {
  return /\bper.?day\b|PerDay|\bTPD\b|\bRPD\b/i.test(detail);
}

/**
 * Providers report reset windows as a compound duration: "2h8m9.599s",
 * "185ms", "7.66s". A bare number means seconds.
 */
export function parseResetDuration(text: string | null): number | null {
  if (text === null) return null;
  const t = text.trim();
  if (t === '') return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 1000;

  let ms = 0;
  let matched = false;
  // `ms` has to be tried before `m`, or "185ms" reads as 185 minutes.
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const n = Number(m[1]);
    if (m[2] === 'ms') ms += n;
    else if (m[2] === 's') ms += n * 1000;
    else if (m[2] === 'm') ms += n * 60_000;
    else ms += n * 3_600_000;
  }
  return matched ? ms : null;
}

function recordBudget(providerId: string, headers: Headers, costTokens: number | null): void {
  const remainingRaw = headers.get('x-ratelimit-remaining-tokens');
  const remaining = remainingRaw === null ? Number.NaN : Number(remainingRaw);
  const resetMs = parseResetDuration(headers.get('x-ratelimit-reset-tokens'));
  if (!Number.isFinite(remaining) && resetMs === null) return;

  const previous = budgets.get(providerId);
  budgets.set(providerId, {
    remainingTokens: Number.isFinite(remaining) ? remaining : null,
    resetMs,
    observedAt: Date.now(),
    lastCostTokens: costTokens ?? previous?.lastCostTokens ?? null,
  });
}

/** Waits for the token bucket to refill if the next call would not fit in it. */
async function pace(cfg: ModelConfig): Promise<void> {
  // Learned spacing first: it applies to providers that publish no budget at
  // all, which is exactly the case recordBudget cannot help with.
  const gap = minInterval.get(cfg.provider.id);
  const last = lastRequestAt.get(cfg.provider.id);
  if (gap !== undefined && last !== undefined) {
    const waitMs = last + gap - Date.now();
    if (waitMs > 0) {
      retryStats.paces += 1;
      retryStats.pacedMs += waitMs;
      retryListener?.({
        provider: cfg.provider.label,
        kind: 'pace',
        attempt: 0,
        maxAttempts: cfg.maxAttempts,
        waitMs,
        status: undefined,
        reason: `${cfg.provider.label} needs ${(gap / 1000).toFixed(0)}s between requests`,
      });
      await sleep(waitMs);
    }
  }

  const budget = budgets.get(cfg.provider.id);
  if (budget?.remainingTokens == null || budget.resetMs === null) return;

  const cost = budget.lastCostTokens ?? DEFAULT_COST_TOKENS;
  if (budget.remainingTokens >= cost) return;

  const waitMs = budget.observedAt + budget.resetMs - Date.now();
  if (waitMs <= 0) return;

  retryStats.paces += 1;
  retryStats.pacedMs += waitMs;
  retryListener?.({
    provider: cfg.provider.label,
    kind: 'pace',
    attempt: 0,
    maxAttempts: cfg.maxAttempts,
    waitMs,
    status: undefined,
    reason: `${cfg.provider.label} token budget low (${budget.remainingTokens} left, next call ~${cost})`,
  });
  await sleep(waitMs);
  // Spent: the next response will replace this with a fresh reading.
  budgets.delete(cfg.provider.id);
}

/**
 * Free tiers rate-limit aggressively and say so precisely. Honouring
 * Retry-After is the difference between a loop that finishes and one that
 * spends its budget being told to go away.
 */
function backoffMs(attempt: number, retryAfter: string | null, rateLimited: boolean): number {
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 60_000);
  }
  // A 429 with no guidance still means "you are going too fast", and the unit
  // of a per-minute quota is a minute. Google sends neither Retry-After nor
  // rate-limit headers on its OpenAI-compatible endpoint, so half a second
  // then a second then giving up -- the transient-error schedule -- never
  // clears anything. Start where the quota window actually is.
  if (rateLimited) return Math.min(2 ** attempt * 15_000, 60_000);

  // A 5xx or a dropped socket is different: usually momentary, worth a quick
  // retry, not worth a minute.
  return Math.min(2 ** attempt * 500, 8_000);
}

/**
 * Spacing learned from being refused.
 *
 * Some providers publish their budget (see recordBudget) and some just say no.
 * For the second kind the only signal is the 429 itself, so a rate limit with
 * no metadata attached teaches a minimum gap between requests, and subsequent
 * calls hold to it rather than rediscovering the limit every time. Sequential
 * pacing beats a burst-and-retry cycle when the window is per-minute.
 */
const MIN_INTERVAL_AFTER_429_MS = 12_000;
const lastRequestAt = new Map<string, number>();
const minInterval = new Map<string, number>();

function learnInterval(providerId: string): void {
  const current = minInterval.get(providerId) ?? 0;
  if (current === 0) minInterval.set(providerId, MIN_INTERVAL_AFTER_429_MS);
}

async function backoff(
  cfg: ModelConfig,
  attempt: number,
  retryAfter: string | null,
  status: number | undefined,
  reason: string,
): Promise<void> {
  const waitMs = backoffMs(attempt, retryAfter, status === 429);
  retryStats.retries += 1;
  retryStats.waitedMs += waitMs;
  retryListener?.({
    provider: cfg.provider.label,
    kind: 'retry',
    attempt: attempt + 1,
    maxAttempts: cfg.maxAttempts,
    waitMs,
    status,
    reason,
  });
  await sleep(waitMs);
}

/** Enough for a model to think and still answer. Unused tokens cost nothing. */
const REASONING_MAX_TOKENS = 16_000;

export async function chat(req: ChatRequest, cfg: ModelConfig): Promise<ChatResult> {
  if (cfg.provider.id === 'mock') return mockChat(req);
  if (cfg.provider.api === 'jev') {
    throw new ModelError(
      'Jev chooses between answers and cannot write text. Use another provider for this command',
    );
  }

  // 300 was sized for models that answer directly. A reasoning model spends
  // this budget thinking and emits nothing, which Groq's JSON validator
  // rejects as a 400 with an empty `failed_generation` -- it looks like a
  // prompt bug and is really a truncation. The cap only bounds a runaway;
  // an answer that fits still costs what it costs.
  const maxTokens =
    Number(process.env['LINEWHY_MAX_TOKENS'] ?? 0) ||
    (cfg.provider.reasons ? REASONING_MAX_TOKENS : (req.maxTokens ?? 1200));

  return cfg.provider.api === 'claude'
    ? claudeChat(req, cfg, maxTokens)
    : openAiChat(req, cfg, maxTokens);
}

async function openAiChat(req: ChatRequest, cfg: ModelConfig, maxTokens: number): Promise<ChatResult> {
  const headers: Record<string, string> =
    cfg.apiKey === null ? {} : { authorization: `Bearer ${cfg.apiKey}` };

  const { json, ms } = await postJson(cfg, '/chat/completions', headers, {
    model: cfg.model,
    ...(cfg.provider.reasons ? {} : { temperature: req.temperature ?? 0 }),
    [cfg.provider.tokenField ?? 'max_tokens']: maxTokens,
    // Stricter json_schema support is uneven across providers, so the schema
    // lives in the prompt and is checked on our side.
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
  });

  const body = json as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    text: requireText(body.choices?.[0]?.message?.content, cfg),
    ms,
    model: cfg.model,
    promptTokens: body.usage?.prompt_tokens,
    completionTokens: body.usage?.completion_tokens,
  };
}

async function claudeChat(req: ChatRequest, cfg: ModelConfig, maxTokens: number): Promise<ChatResult> {
  const { json, ms } = await postJson(
    cfg,
    '/messages',
    { 'x-api-key': cfg.apiKey ?? '', 'anthropic-version': '2026-10-21' },
    {
      model: cfg.model,
      max_tokens: maxTokens,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
    },
  );

  const body = json as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  if (body.stop_reason === 'refusal') {
    throw new ModelError(`${cfg.provider.label} declined to answer about this code`);
  }
  // Thinking arrives as its own blocks, so keep only the answer.
  const text = (body.content ?? [])
    .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('');
  return {
    text: requireText(text, cfg),
    ms,
    model: cfg.model,
    promptTokens: body.usage?.input_tokens,
    completionTokens: body.usage?.output_tokens,
  };
}

function requireText(text: unknown, cfg: ModelConfig): string {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new ModelError(`${cfg.provider.label} returned an empty completion`);
  }
  return text;
}

/** One POST, with pacing and retries. Every provider goes through here. */
export async function postJson(
  cfg: ModelConfig,
  path: string,
  auth: Record<string, string>,
  payload: unknown,
): Promise<{ json: unknown; ms: number }> {
  const url = `${cfg.provider.baseUrl}${path}`;
  const headers = { 'content-type': 'application/json', ...auth };
  const body = JSON.stringify(payload);

  let lastError: ModelError | null = null;

  for (let attempt = 0; attempt < cfg.maxAttempts; attempt += 1) {
    // Before asking, not after being refused.
    await pace(cfg);
    lastRequestAt.set(cfg.provider.id, Date.now());

    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

      if (!res.ok) {
        // A 429 still carries the budget headers, and they are the most
        // accurate reading available -- that is the moment we know it is empty.
        recordBudget(cfg.provider.id, res.headers, null);
        const detail = (await res.text()).slice(0, 400);

        // A per-minute limit is worth waiting out; a per-day one is not. Groq
        // reports both as 429 with a short Retry-After, so a daily exhaustion
        // reads as "try again in 1m48s" and then refuses again, forever. The
        // budget headers do not distinguish them either -- they describe the
        // minute bucket, which is full and irrelevant. Only the body says.
        // A 429 carrying no guidance at all: remember to slow down, since
        // nothing in the response will tell us next time either.
        if (
          res.status === 429 &&
          res.headers.get('retry-after') === null &&
          res.headers.get('x-ratelimit-remaining-tokens') === null
        ) {
          learnInterval(cfg.provider.id);
        }

        const daily = res.status === 429 && isDailyLimit(detail);
        const retriable = !daily && (res.status === 429 || res.status >= 500);

        lastError = new ModelError(
          daily
            ? `${cfg.provider.label} daily quota exhausted — not retrying. ${detail}`
            : `${cfg.provider.label} returned ${res.status}: ${detail}`,
          { status: res.status, retriable },
        );
        if (!retriable) throw lastError;
        // No point sleeping off a Retry-After we will never act on -- with a
        // 429 that header can be a full minute.
        if (attempt === cfg.maxAttempts - 1) break;
        const label = res.status === 429 ? 'rate-limited' : `HTTP ${res.status}`;
        await backoff(
          cfg,
          attempt,
          res.headers.get('retry-after'),
          res.status,
          `${cfg.provider.label} ${label}`,
        );
        continue;
      }

      const json = (await res.json()) as { usage?: { total_tokens?: number } };

      // What this call actually cost is the best predictor of the next one:
      // every classification carries the same system prompt and a diff of
      // broadly similar size.
      recordBudget(cfg.provider.id, res.headers, json.usage?.total_tokens ?? null);

      return { json, ms: Date.now() - started };
    } catch (err) {
      if (err instanceof ModelError && !err.retriable) throw err;
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      const isNetwork = err instanceof TypeError;
      if (!isTimeout && !isNetwork && !(err instanceof ModelError)) throw err;

      lastError =
        err instanceof ModelError
          ? err
          : new ModelError(
              isTimeout
                ? `${cfg.provider.label} timed out after ${cfg.timeoutMs}ms`
                : `could not reach ${cfg.provider.label} at ${cfg.provider.baseUrl}`,
              { retriable: true },
            );
      if (attempt === cfg.maxAttempts - 1) break;
      await backoff(cfg, attempt, null, lastError.status, lastError.message);
    }
  }

  throw lastError ?? new ModelError(`${cfg.provider.label} failed after ${cfg.maxAttempts} tries`);
}

/**
 * A stand-in that never touches the network.
 *
 * It answers from the same evidence the real prompt carries, so the pipeline,
 * the parser and the eval harness can all be exercised without a key.
 *
 * LINEWHY_MOCK selects the failure being rehearsed:
 *   normal           plausible verdicts from the same evidence
 *   malformed        prose instead of JSON, to check the repair path repairs
 *   always-cosmetic  never stops, to check the depth cap holds
 *   always-semantic  stops immediately, to check shadow disagreements record
 */
async function mockChat(req: ChatRequest): Promise<ChatResult> {
  const mode = process.env['LINEWHY_MOCK'] ?? 'normal';
  await sleep(5);

  const fixed = (kind: 'cosmetic' | 'semantic'): ChatResult => ({
    text: JSON.stringify({ kind, confidence: 0.99, reason: `mock is pinned to ${kind}` }),
    ms: 5,
    model: 'mock',
    promptTokens: 0,
    completionTokens: 0,
  });

  if (mode === 'always-cosmetic') return fixed('cosmetic');
  if (mode === 'always-semantic') return fixed('semantic');

  if (mode === 'malformed') {
    return {
      text: 'Sure! I think this commit is cosmetic because it only reformats things.',
      ms: 5,
      model: 'mock',
      promptTokens: 0,
      completionTokens: 0,
    };
  }

  const novelSection = req.user.split('NOVEL LINES')[1] ?? '';
  const hasNovelCode = /^\s*\+/m.test(novelSection);
  const subject = /subject:\s*(.*)/.exec(req.user)?.[1] ?? '';
  const housekeeping = /^(chore|style|ci|build|docs|test)[(:]/i.test(subject);

  const kind = hasNovelCode && !housekeeping ? 'semantic' : 'cosmetic';
  const reason = hasNovelCode
    ? housekeeping
      ? 'housekeeping subject despite new lines in range'
      : 'new code appears in the traced range'
    : 'nothing new in the traced range';

  return {
    text: JSON.stringify({ kind, confidence: 0.8, reason }),
    ms: 5,
    model: 'mock',
    promptTokens: 0,
    completionTokens: 0,
  };
}
