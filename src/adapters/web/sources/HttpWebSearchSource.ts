import { AttestError } from "@core/errors";
import {
  areCredentialsComplete,
  extractSiteFilters,
  recencyFloor,
  removeTemporalWords,
  sanitizeWebTerm,
  stripTemporalNoise,
  validWebHosts,
  type WebQuery,
} from "@core/web";
import type { WebSourceActivation } from "@core/web";
import { SearchProviderResult, WebSearchOptions, WebSearchSource } from "@application/ports";
import type { PluginRequestLogger } from "@adapters/settings/debugLogger";
import {
  CompiledWebQuery,
  sanitizeParsedResults,
  WebSourceDefinition,
  WebSourceQueryInput,
  WebSourceRequest,
} from "./types";
import { fetchTransportOrUnavailable, scheduleTimeout, sha256Hex } from "@shared";

export interface HttpWebSearchSourceOptions {
  activation?: WebSourceActivation;
  credentials?: Record<string, string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  defaultResultLimit?: number;
  logger?: PluginRequestLogger;
  now?: () => Date;
}

export type WebSourceFailureReason =
  | "not-configured"
  | "unauthorized"
  | "rate-limited"
  | "payment-required"
  | "http"
  | "timeout"
  | "network"
  | "bad-response";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RESULT_LIMIT = 5;
const HARD_RESULT_LIMIT = 25;

export class HttpWebSearchSource implements WebSearchSource {
  readonly descriptor;
  readonly activation: WebSourceActivation;

  private readonly definition: WebSourceDefinition;
  private readonly credentials: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly defaultResultLimit: number;
  private readonly logger?: PluginRequestLogger;
  private readonly now: () => Date;

  constructor(definition: WebSourceDefinition, options: HttpWebSearchSourceOptions = {}) {
    this.definition = definition;
    this.descriptor = definition.descriptor;
    this.activation = options.activation ?? "auto";
    this.credentials = options.credentials ?? {};
    this.fetchImpl = fetchTransportOrUnavailable(options.fetch);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultResultLimit = options.defaultResultLimit ?? DEFAULT_RESULT_LIMIT;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  async search(query: string, options: WebSearchOptions = {}): Promise<SearchProviderResult[]> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      return [];
    }
    if (!areCredentialsComplete(this.descriptor, this.credentials)) {
      throw this.failure("not-configured", "is not configured.");
    }

    const compiled = this.compile(options);
    const prepared = compiled ?? this.prepareText(trimmedQuery, options);
    const domains = [...(prepared.domains ?? [])];

    const input: WebSourceQueryInput = {
      query: prepared.query,
      limit: clampLimit(options.limit, this.defaultResultLimit),
      credentials: this.credentials,
      ...(options.recency
        ? {
            recency: options.recency,
            freshFrom: recencyFloor(options.recency, this.now()).toISOString(),
          }
        : {}),
      ...(options.language ? { language: options.language } : {}),
      ...(domains.length > 0 ? { domains } : {}),
      ...(compiled ? { structured: options.structured } : {}),
    };

    const body = await this.execute(
      withQueryParams(this.definition.buildRequest(input), compiled?.params),
      options.timeoutMs,
      options.signal,
    );
    let parsed;
    try {
      parsed = sanitizeParsedResults(this.definition.parseResponse(body, input));
    } catch (error) {
      throw this.failure("bad-response", "returned an unexpected response.", error);
    }

    const retrievedAt = this.now().toISOString();
    return parsed.slice(0, input.limit).map((result, index) => ({
      source: {
        id: `web:${result.url}`,
        kind: "web" as const,
        title: result.title,
        url: result.url,
        snippet: result.snippet,
        retrievedAt,
        wasContentFetched: result.extractedText !== undefined,
      },
      ...(result.extractedText ? { extractedText: result.extractedText } : {}),
      rank: index + 1,
      query: trimmedQuery,
    }));
  }

  /** True when the request compiled from `options.structured` still carries each of its `any` alternatives. */
  keepsEveryAlternative(options: WebSearchOptions): boolean {
    const { structured } = options;
    if (!structured || !this.definition.compileQuery) {
      return false;
    }
    const compiled = JSON.stringify(this.compile(options));
    return structured.any.every((_, dropped) => {
      const any = structured.any.filter((_, index) => index !== dropped);
      const without = this.compile({ ...options, structured: { ...structured, any } });
      return JSON.stringify(without) !== compiled;
    });
  }

  /** Translates the structured query into the source's syntax, when there is one and the source can. */
  private compile({ structured, recency }: WebSearchOptions): CompiledWebQuery | undefined {
    if (!structured || !this.definition.compileQuery) {
      return undefined;
    }
    return this.definition.compileQuery(recency ? withoutTemporalNoise(structured) : structured);
  }

  private prepareText(text: string, { recency }: WebSearchOptions): CompiledWebQuery {
    let query = text;
    let domains: string[] = [];
    if (this.definition.supportsSiteOperator !== true) {
      const extracted = extractSiteFilters(text);
      query = extracted.query.length > 0 ? extracted.query : text;
      domains = validWebHosts(extracted.domains);
    }
    return { query: recency ? stripTemporalNoise(query) : query, domains };
  }

  /**
   * Identifies the endpoint host and credentials this source queries with, so cached results are
   * not served after either changes. Only a hash leaves the source; no credential value does.
   */
  cacheFingerprint(): string {
    const credentials = Object.keys(this.credentials)
      .sort()
      .map((name) => [name, this.credentials[name]]);
    return sha256Hex(JSON.stringify([this.endpointHost(), credentials]));
  }

  private endpointHost(): string {
    try {
      const probe = this.definition.buildRequest({
        query: "probe",
        limit: 1,
        credentials: this.credentials,
      });
      return new URL(probe.url).host;
    } catch {
      return "";
    }
  }

  private async execute(
    request: ReturnType<WebSourceDefinition["buildRequest"]>,
    timeoutOverrideMs: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const controller = new AbortController();
    const timeoutMs =
      typeof timeoutOverrideMs === "number" && timeoutOverrideMs > 0
        ? timeoutOverrideMs
        : this.timeoutMs;
    const timeout = scheduleTimeout(() => controller.abort(), timeoutMs);
    const abortFromCaller = (): void => controller.abort();
    if (signal?.aborted === true) {
      controller.abort();
    } else {
      signal?.addEventListener("abort", abortFromCaller, { once: true });
    }
    const context = {
      url: request.url,
      method: request.method ?? "GET",
      headers: request.headers ?? {},
    };

    try {
      this.logger?.logRequest(context);
      const fetchImpl = this.fetchImpl;
      const response = await fetchImpl(request.url, {
        method: context.method,
        headers: context.headers,
        ...(request.body !== undefined ? { body: request.body } : {}),
        signal: controller.signal,
      });
      this.logger?.logResponse({
        ...context,
        status: response.status,
        statusText: response.statusText,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw this.httpFailure(response.status);
      }
      return await response.text();
    } catch (error) {
      if (error instanceof AttestError) {
        this.logger?.logError(error, context);
        throw error;
      }
      const wrapped = isAbortError(error)
        ? this.failure("timeout", "timed out.", error)
        : this.failure("network", "request failed.", error);
      this.logger?.logError(wrapped, context);
      throw wrapped;
    } finally {
      timeout.cancel();
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }

  private httpFailure(status: number): AttestError {
    if (status === 401 || status === 403) {
      return this.failure("unauthorized", `rejected the credentials (HTTP ${status}).`, undefined, {
        status,
      });
    }
    if (status === 429) {
      return this.failure("rate-limited", "rate limit exceeded (HTTP 429).", undefined, { status });
    }
    if (status === 402) {
      return this.failure(
        "payment-required",
        "needs payment: the quota or balance is used up (HTTP 402).",
        undefined,
        { status },
      );
    }
    return this.failure("http", `returned HTTP ${status}.`, undefined, { status });
  }

  /** All failures share WEB_SEARCH_FAILED; details.reason carries the machine-readable cause. */
  private failure(
    reason: WebSourceFailureReason,
    suffix: string,
    cause?: unknown,
    details?: Record<string, unknown>,
  ): AttestError {
    return new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: `${this.descriptor.label} ${suffix}`,
      ...(cause !== undefined ? { cause } : {}),
      details: { sourceId: this.descriptor.id, reason, ...details },
    });
  }
}

/**
 * Removes dates from the positive terms and drops the terms that held nothing else. A query that
 * would be left without any positive term is returned unchanged.
 */
function withoutTemporalNoise(query: WebQuery): WebQuery {
  const strip = (terms: readonly string[]) =>
    terms.map((term) => sanitizeWebTerm(removeTemporalWords(term))).filter(Boolean);
  const all = strip(query.all);
  const any = strip(query.any);
  const phrases = strip(query.phrases);
  return all.length + any.length + phrases.length > 0 ? { ...query, all, any, phrases } : query;
}

function withQueryParams(
  request: WebSourceRequest,
  params: CompiledWebQuery["params"],
): WebSourceRequest {
  if (!params) {
    return request;
  }
  const url = new URL(request.url);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  return { ...request, url: url.toString() };
}

function clampLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.min(Math.floor(value), HARD_RESULT_LIMIT));
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
