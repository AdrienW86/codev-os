import "server-only";
// Adaptateurs OpenAI (Chat Completions) et Anthropic (Messages), sans SDK : appels HTTPS via la liste
// blanche de providerJson. Les clés restent côté serveur ; aucune n'est journalisée ni renvoyée.
import { providerJson, type FetchLike } from "@/lib/providers/api";
import { ProviderError } from "@/lib/providers/errors";
import { ANTHROPIC_AGENT_MODEL, acceptsServerFallbacks, anthropicBilledInput, rejectsForcedToolUse, type AiEffort } from "@/lib/ai/models";
import type { AIProvider, AIResponse, AIUsage, ChatMessage, ToolCall, ToolResultMessage, ToolSpec } from "@/lib/ai/types";

type Env = Record<string, string | undefined>;
const MAX_TOKENS = 800;
const outputBudget = (requested: number | undefined) => Math.min(Math.max(Math.round(requested ?? MAX_TOKENS), 200), 8000);
/** Une sortie plus longue demande plus de temps : 30 s par défaut, jusqu’à 90 s pour 8000 jetons. */
const timeoutFor = (tokens: number) => Math.min(90_000, Math.max(30_000, tokens * 12));

function parseArguments(raw: unknown) {
  if (typeof raw !== "string") return raw ?? {};
  try { return JSON.parse(raw); } catch { return { __invalid: true }; }
}

/** Jetons facturés renvoyés par le fournisseur ; absents ou invalides : aucune mesure inventée. */
function usageOf(input: unknown, output: unknown): { usage?: AIUsage } {
  return Number.isInteger(input) && Number.isInteger(output) && (input as number) >= 0 && (output as number) >= 0 ? { usage: { inputTokens: input as number, outputTokens: output as number } } : {};
}

/** Modèles de raisonnement OpenAI (gpt-5*, o1/o3/o4…) : température non réglable. */
export const isOpenAIReasoningModel = (model: string) => /^(o\d|gpt-5)/i.test(model);

export function createOpenAIProvider(apiKey: string, model: string, fetchImpl?: FetchLike): AIProvider {
  return {
    id: "openai", model,
    async ping(signal) {
      await providerJson("openai", `https://api.openai.com/v1/models/${encodeURIComponent(model)}`, { fetchImpl, signal, timeoutMs: 10_000, headers: { Authorization: `Bearer ${apiKey}` } });
    },
    async complete({ system, messages, tools, toolChoice = "auto", toolResults = [], signal, maxTokens }) {
      const budget = outputBudget(maxTokens);
      const pending = toolResults.length ? [
        { role: "assistant", content: null, tool_calls: toolResults.map(({ call }) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } })) },
        ...toolResults.map(({ call, result }) => ({ role: "tool", tool_call_id: call.id, content: result })),
      ] : [];
      const data = await providerJson<{ usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }; choices?: { message?: { content?: unknown; tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] } }[] }>("openai", "https://api.openai.com/v1/chat/completions", {
        method: "POST", fetchImpl, signal, timeoutMs: timeoutFor(budget),
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          // max_completion_tokens : accepté par tous les modèles de chat actuels (max_tokens est refusé par gpt-5 / o*).
          model, max_completion_tokens: isOpenAIReasoningModel(model) ? budget * 4 : budget,
          ...(isOpenAIReasoningModel(model) ? {} : { temperature: 0.2 }),
          messages: [{ role: "system", content: system }, ...messages, ...pending],
          ...(tools.length ? { tools: tools.map((tool) => ({ type: "function", function: tool })), tool_choice: toolChoice, parallel_tool_calls: false } : {}),
        }),
      });
      const message = data.choices?.[0]?.message;
      if (!message) throw new ProviderError("openai", "malformed");
      const toolCalls: ToolCall[] = (message.tool_calls ?? []).flatMap((call) => typeof call.function?.name === "string" ? [{ id: String(call.id ?? call.function.name), name: call.function.name, arguments: parseArguments(call.function.arguments) }] : []);
      return { text: typeof message.content === "string" ? message.content : "", toolCalls, ...usageOf(data.usage?.prompt_tokens, data.usage?.completion_tokens) };
    },
  };
}

/**
 * Blocs bruts de chaque réponse Claude (réflexion comprise), rattachés à l'appel d'outil qu'ils contiennent : renvoyés
 * tels quels au tour suivant, comme l'exige la réflexion adaptative (un tour d'outil sans sa réflexion est refusé).
 */
const anthropicTurns = new WeakMap<ToolCall, unknown[]>();

/**
 * Claude (Messages API). effort : niveau de réflexion de la famille de l'agent (lib/ai/models.ts) ; absent, celui du
 * modèle. Repli serveur en cas de refus de sécurité (modèles qui l'acceptent), cache du préfixe (consignes + outils)
 * pour les appels répétés, refus et sortie tronquée signalés comme des erreurs du fournisseur (jamais une analyse vide).
 */
export function createAnthropicProvider(apiKey: string, model: string, fetchImpl?: FetchLike, options: { effort?: AiEffort } = {}): AIProvider {
  const forcedToolRejected = rejectsForcedToolUse(model);
  const fallbacks = acceptsServerFallbacks(model);
  return {
    id: "anthropic", model,
    async ping(signal) {
      await providerJson("anthropic", `https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`, { fetchImpl, signal, timeoutMs: 10_000, headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } });
    },
    async complete({ system, messages, tools, toolChoice = "auto", toolResults = [], signal, maxTokens }) {
      const budget = outputBudget(maxTokens);
      // Un tour par appel d'outil : la réponse d'origine (réflexion + appel), puis son résultat.
      const pending = toolResults.flatMap(({ call, result }) => [
        { role: "assistant", content: anthropicTurns.get(call) ?? [{ type: "tool_use", id: call.id, name: call.name, input: call.arguments ?? {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: result }] },
      ]);
      // Réflexion adaptative toujours active sur les modèles récents : la sortie couvre réflexion + réponse.
      const maxOutput = Math.min(budget * 4, 32000);
      type AnthropicResponse = { stop_reason?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown }; content?: { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown }[] };
      const send = (strictTools: boolean) => providerJson<AnthropicResponse>("anthropic", "https://api.anthropic.com/v1/messages", {
        method: "POST", fetchImpl, signal, timeoutMs: Math.min(180_000, timeoutFor(maxOutput)),
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", ...(fallbacks ? { "anthropic-beta": "server-side-fallback-2026-07-01" } : {}), "Content-Type": "application/json" },
        body: JSON.stringify({
          // Pas de température : refusée (400) par les modèles Claude actuels.
          model, max_tokens: maxOutput, system,
          // Préfixe stable (outils + consignes) mis en cache : une relance corrective ou un tour d'outil le relit à 10 % du prix.
          cache_control: { type: "ephemeral" },
          ...(options.effort ? { output_config: { effort: options.effort } } : {}),
          ...(fallbacks ? { fallbacks: "default" } : {}),
          messages: [...messages, ...pending],
          ...(tools.length ? {
            tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, ...(tool.strict && strictTools ? { strict: true } : {}) })),
            // Appel forcé refusé par Opus 5.5 / Sonnet 5.5 / Fable 5.x : « auto » + consigne ; un seul appel par tour.
            tool_choice: { type: toolChoice === "required" && !forcedToolRejected ? "any" : "auto", disable_parallel_tool_use: true },
          } : {}),
        }),
      });
      const strict = tools.some((tool) => tool.strict);
      let data: AnthropicResponse;
      try { data = await send(true); }
      catch (error) {
        // Schéma strict refusé (400 invalid_request) : un seul nouvel essai sans « strict ». La forme de la sortie reste
        // vérifiée par l'appelant (validation Zod / domaine), jamais acceptée telle quelle.
        if (!strict || !(error instanceof ProviderError) || error.kind !== "rejected" || error.status !== 400) throw error;
        console.warn("[anthropic] strict tool schema rejected, retrying without strict", { model, code: error.code });
        data = await send(false);
      }
      if (!Array.isArray(data.content)) throw new ProviderError("anthropic", "malformed");
      // Refus de sécurité final (après repli) ou sortie coupée : un appel d'outil tronqué ne doit jamais être lu.
      if (data.stop_reason === "refusal") throw new ProviderError("anthropic", "rejected", 200, "refusal");
      if (data.stop_reason === "max_tokens") throw new ProviderError("anthropic", "malformed", 200, "max_tokens");
      const text = data.content.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string).join("\n");
      const toolCalls: ToolCall[] = data.content.flatMap((block) => block.type === "tool_use" && typeof block.name === "string" ? [{ id: String(block.id ?? block.name), name: block.name, arguments: block.input ?? {} }] : []);
      for (const call of toolCalls) anthropicTurns.set(call, data.content);
      return { text, toolCalls, ...usageOf(anthropicBilledInput(data.usage), data.usage?.output_tokens) };
    },
  };
}

/**
 * Choix du fournisseur : AI_PROVIDER=openai|anthropic s'il est configuré, sinon le premier disponible (Claude d'abord).
 * Les appels faits pour un client activé sur Claude passent sur Claude via meteredProvider (lib/ai/metered.ts).
 * `null` : aucun fournisseur → l'orchestrateur utilise l'analyseur d'intentions déterministe.
 */
export function selectAIProvider(env: Env = process.env, fetchImpl?: FetchLike): AIProvider | null {
  const openai = env.OPENAI_API_KEY?.trim();
  const anthropic = env.ANTHROPIC_API_KEY?.trim();
  const preferred = env.AI_PROVIDER?.trim().toLowerCase();
  const build = (id: "openai" | "anthropic") => id === "openai"
    ? (openai ? createOpenAIProvider(openai, env.ASSISTANT_OPENAI_MODEL?.trim() || "gpt-4.1-mini", fetchImpl) : null)
    : (anthropic ? createAnthropicProvider(anthropic, env.ASSISTANT_ANTHROPIC_MODEL?.trim() || ANTHROPIC_AGENT_MODEL, fetchImpl) : null);
  if (preferred === "openai" || preferred === "anthropic") return build(preferred) ?? build(preferred === "openai" ? "anthropic" : "openai");
  return build("anthropic") ?? build("openai");
}

export type { AIResponse, ChatMessage, ToolSpec, ToolResultMessage };
