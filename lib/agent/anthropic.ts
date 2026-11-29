import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config";
import { DependencyError } from "../errors";
import type { Logger } from "../logger";
import { withRetry } from "../retry";
import type { CreateMessage } from "./agent";

/** 408, 409, 429, 5xx (including 529 overloaded), timeouts and network errors are worth retrying. */
export function isRetryableAnthropicError(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return true; // includes APIConnectionTimeoutError
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    return status === 408 || status === 409 || status === 429 || status >= 500;
  }
  return false;
}

/**
 * Real Messages API call with our own retry policy (the SDK's built-in
 * retries are turned off so every attempt is logged in one place).
 */
export function createAnthropicMessage(logger: Logger, client?: Anthropic): CreateMessage {
  if (!client && !config.anthropicApiKey) {
    throw new DependencyError("anthropic", "ANTHROPIC_API_KEY is not set");
  }
  const anthropic = client ?? new Anthropic({ apiKey: config.anthropicApiKey, maxRetries: 0, timeout: config.anthropicTimeoutMs });
  const model = config.anthropicModel;

  return async ({ system, messages, tools }) => {
    try {
      return await withRetry(
        () =>
          anthropic.beta.messages.create({
            model,
            max_tokens: 4096,
            system,
            messages,
            tools,
            // Chat answers are short lookups, so low effort keeps latency and cost down.
            output_config: { effort: "low" },
            // If a safety classifier declines, the API retries on a fallback model inside the same call.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          }),
        {
          retries: 3,
          baseDelayMs: 500,
          maxDelayMs: 8_000,
          isRetryable: isRetryableAnthropicError,
          onRetry: ({ attempt, delayMs, error }) =>
            logger.warn("anthropic.retry", {
              attempt,
              delayMs,
              status: error instanceof Anthropic.APIError ? error.status : undefined,
              error,
            }),
        },
      );
    } catch (error) {
      // Outages, rate limits and auth problems (bad or revoked key) all mean the
      // AI service is unusable right now. A 400 means our request is wrong, so
      // it is left as a normal error and logged as a bug.
      const status = error instanceof Anthropic.APIError ? error.status : undefined;
      if (isRetryableAnthropicError(error) || status === 401 || status === 403) {
        throw new DependencyError("anthropic", `Anthropic API unavailable (status ${status ?? "network"})`, { cause: error });
      }
      throw error;
    }
  };
}
