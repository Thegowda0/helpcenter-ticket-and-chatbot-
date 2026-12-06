export interface AiPromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiResponseGenerator {
  generate(messages: AiPromptMessage[]): Promise<string>;
}

export interface OpenAiCompatibleConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export class AiProviderError extends Error {
  constructor(readonly code: string, message = code) {
    super(message);
    this.name = "AiProviderError";
  }
}

/** OpenAI-compatible adapter. The endpoint must be explicitly configured by the operator. */
export function createOpenAiCompatibleGenerator(
  config: OpenAiCompatibleConfig,
  fetcher: typeof fetch = fetch,
): AiResponseGenerator {
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new AiProviderError("invalid_provider_endpoint");
  }
  if (!config.apiKey.trim() || !config.model.trim()) {
    throw new AiProviderError("provider_not_configured");
  }

  return {
    async generate(messages) {
      let response: Response;
      try {
        response = await fetcher(endpoint.toString(), {
          method: "POST",
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: config.model,
            messages: [
              {
                role: "system",
                content: "You are the customer support assistant for this HelpCenter. Be accurate, concise, and helpful. Do not claim to have accessed order, account, payment, or private customer records unless that information is present in the conversation context. If information is missing, ask a focused question or explain how the customer can reach a human support agent.",
              },
              ...messages,
            ],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(Math.max(5000, Math.min(60000, config.timeoutMs ?? 25000))),
        });
      } catch {
        throw new AiProviderError("provider_network_error");
      }
      if (response.status === 429) throw new AiProviderError("provider_rate_limited");
      if (response.status >= 500) throw new AiProviderError("provider_unavailable");
      if (!response.ok) throw new AiProviderError("provider_rejected_request");
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new AiProviderError("provider_invalid_response");
      }
      const content = (payload as {
        choices?: Array<{ message?: { content?: unknown } }>;
      })?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim() || content.length > 20000) {
        throw new AiProviderError("provider_invalid_response");
      }
      return content.trim();
    },
  };
}

export function isAiProviderConfigured(env: AiProviderEnvironment): boolean {
  return Boolean(env.AI || (env.AI_API_BASE_URL?.trim() && env.AI_API_KEY?.trim() && env.AI_MODEL?.trim()));
}

export interface WorkersAiBinding {
  run(model: string, input: {
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    temperature?: number;
    max_tokens?: number;
  }): Promise<unknown>;
}

export const DEFAULT_WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";

const SUPPORT_SYSTEM_PROMPT =
  "You are the customer support assistant for this HelpCenter. Be accurate, concise, and helpful. " +
  "Do not claim to have accessed order, account, payment, or private customer records unless that information " +
  "is present in the conversation context. If information is missing, ask a focused question or explain how " +
  "the customer can reach a human support agent.";

/** Native Cloudflare Workers AI adapter: no third-party API key is required. */
export function createWorkersAiGenerator(
  binding: WorkersAiBinding,
  model = DEFAULT_WORKERS_AI_MODEL,
): AiResponseGenerator {
  if (!binding || typeof binding.run !== "function" || !model.trim()) {
    throw new AiProviderError("provider_not_configured");
  }
  return {
    async generate(messages) {
      let result: unknown;
      try {
        result = await binding.run(model, {
          messages: [
            { role: "system", content: SUPPORT_SYSTEM_PROMPT },
            ...messages,
          ],
          temperature: 0.2,
          max_tokens: 900,
        });
      } catch {
        throw new AiProviderError("provider_unavailable");
      }
      const payload = result && typeof result === "object"
        ? result as { response?: unknown; result?: { response?: unknown } }
        : {};
      const content = typeof payload.response === "string"
        ? payload.response
        : payload.result?.response;
      if (typeof content !== "string" || !content.trim() || content.length > 20000) {
        throw new AiProviderError("provider_invalid_response");
      }
      return content.trim();
    },
  };
}

export interface AiProviderEnvironment {
  AI?: WorkersAiBinding;
  AI_API_BASE_URL?: string;
  AI_API_KEY?: string;
  AI_MODEL?: string;
}

export function createConfiguredAiGenerator(env: AiProviderEnvironment): AiResponseGenerator {
  if (env.AI) {
    return createWorkersAiGenerator(env.AI, env.AI_MODEL || DEFAULT_WORKERS_AI_MODEL);
  }
  if (isAiProviderConfigured(env)) {
    return createOpenAiCompatibleGenerator({
      endpoint: env.AI_API_BASE_URL!,
      apiKey: env.AI_API_KEY!,
      model: env.AI_MODEL!,
    });
  }
  throw new AiProviderError("provider_not_configured");
}
