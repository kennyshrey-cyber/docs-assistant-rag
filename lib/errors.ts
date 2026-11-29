/**
 * A dependency (database, embedding model, Anthropic API, webhook) failed
 * after retries. The API routes turn this into a 503 with a message a staff
 * member can act on, and never leak internal details.
 */

export type Dependency = "database" | "embeddings" | "anthropic" | "webhook";

const USER_MESSAGES: Record<Dependency, string> = {
  database:
    "The document database is not reachable right now, so I can't look anything up. Please try again in a few minutes. If it keeps happening, tell the duty manager.",
  embeddings:
    "The search service is not available right now, so I can't look anything up. Please try again in a few minutes.",
  anthropic:
    "The AI service is busy or unavailable right now. Please try again in a minute.",
  webhook: "The task was saved, but the notification service did not respond.",
};

export class DependencyError extends Error {
  readonly dependency: Dependency;

  constructor(dependency: Dependency, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DependencyError";
    this.dependency = dependency;
  }

  get userMessage(): string {
    return USER_MESSAGES[this.dependency];
  }
}

export function userMessageFor(dependency: Dependency): string {
  return USER_MESSAGES[dependency];
}
