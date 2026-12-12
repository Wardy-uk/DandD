// The one place the Anthropic SDK is constructed. Everything else talks to an
// AiTransport, so tests inject a fake and never touch the network.
import Anthropic from '@anthropic-ai/sdk';

export type AiParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type AiMessage = Anthropic.Beta.Messages.BetaMessage;
export type AiMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type AiTool = Anthropic.Beta.Messages.BetaTool;
export type AiTextBlockParam = Anthropic.Beta.Messages.BetaTextBlockParam;
export type AiToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type AiToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;

export interface AiTransport {
  /** opts.timeoutMs: for a long call (phase 5c's mystery seed); otherwise the client's default. */
  create(params: AiParams, opts?: { timeoutMs?: number }): Promise<AiMessage>;
}

/**
 * The real transport, or null when no ANTHROPIC_API_KEY is set (then every
 * line comes from templates). The key is read by the SDK from the environment
 * and is never logged, stored or echoed by Quest.
 */
export function anthropicTransport(env: Record<string, string | undefined> = process.env): AiTransport | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ maxRetries: 1, timeout: 90_000 });
  return { create: (params, opts) => client.beta.messages.create(params, opts?.timeoutMs ? { timeout: opts.timeoutMs } : undefined) };
}

/** A short, key-free description of a failure for the log. */
export function describeError(err: unknown): string {
  if (err instanceof Anthropic.APIError) return `${err.constructor.name} ${err.status ?? ''}`.trim();
  if (err instanceof Error) return err.name;
  return 'unknown error';
}
