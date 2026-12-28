// Charge un module TypeScript du dépôt dans un contexte isolé, avec des dépendances simulées.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

export function loadTs(path, mocks = {}, globals = {}) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  const container = { exports };
  vm.runInNewContext(code, {
    exports, module: container, console, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, AbortSignal, setTimeout, clearTimeout, Promise, structuredClone, Intl, Date, Math, JSON,
    crypto: globalThis.crypto, performance, Buffer, process: { env: {} },
    ...globals,
    require: (name) => {
      if (name === "server-only") return {};
      if (Object.hasOwn(mocks, name)) return mocks[name];
      // Charte du harness : module pur, chargé tel quel (cadre de mission ajouté aux appels IA).
      if (name === "@/lib/harness/charter") return loadTs("lib/harness/charter.ts");
      // Catalogues purs du Directeur (écrans affichables) et du lancement manuel.
      // Texte lu à voix haute : module pur.
      if (name === "@/lib/voice/spoken") return loadTs("lib/voice/spoken.ts");
      if (name === "@/lib/assistant/voice-confirm") return loadTs("lib/assistant/voice-confirm.ts");
      if (name === "@/lib/assistant/todo-voice") return loadTs("lib/assistant/todo-voice.ts");
      if (name === "@/lib/assistant/screens") return loadTs("lib/assistant/screens.ts");
      if (name === "@/lib/launch/catalog") return loadTs("lib/launch/catalog.ts");
      // Lectures de l'Agent Rapport (audience, Lighthouse, contenus) : module pur sans import.
      if (name === "@/lib/reports/insights") return loadTs("lib/reports/insights.ts");
      // Agent Bilan client (bilan du mois) et couverture des agents : modules purs.
      if (name === "@/lib/reports/bilan") return loadTs("lib/reports/bilan.ts", { "./documents/model": loadTs("lib/reports/documents/model.ts") });
      // Paiements Qonto (audit du jour) : module pur.
      if (name === "@/lib/finance/qonto-payments") return loadTs("lib/finance/qonto-payments.ts");
      if (name === "@/lib/agents/coverage") return loadTs("lib/agents/coverage.ts");
      // DataForSEO : règles pures du budget ; le journal (base) n'est fourni réel que si un test le demande.
      if (name === "@/lib/dataforseo/budget") return loadTs("lib/dataforseo/budget.ts", { "@/lib/ai/budget": loadTs("lib/ai/budget.ts", { "@/lib/scheduler/recurrence": loadTs("lib/scheduler/recurrence.ts") }) });
      if (name === "@/lib/dataforseo/ledger") return { dataForSeoMeter: () => undefined };
      // Alertes de recul (incidents) : sans effet sauf si un test fournit les siennes.
      if (name === "./alerts" || name === "@/lib/competitor-ranks/alerts") return { alertRankDrops: async () => ({ alerts: 0, resolved: 0 }) };
      // Notifications de défaillance par service : sans effet sauf si un test fournit la sienne.
      if (name === "@/lib/notifications/alerts") return { notifyServiceAlert: async () => true, serviceAlertHref: () => "/notifications" };
      // Audit du jour : module pur (texte du push).
      if (name === "@/lib/agency/daily-audit") return loadTs("lib/agency/daily-audit.ts");
      // Classement quotidien par mot clé : règles pures (texte du push) ; le service est absent sauf si un test fournit le sien.
      if (name === "@/lib/keyword-ranking/model") return loadTs("lib/keyword-ranking/model.ts", { "@/lib/local-competition/model": loadTs("lib/local-competition/model.ts") });
      if (name === "@/lib/keyword-ranking/service") return { productionKeywordRankingDeps: () => null, runKeywordRankingTick: async () => ({ posted: 0, searches: 0, collected: 0, waiting: 0, failed: 0, alerts: 0 }) };
      // Agent Stratège concurrence : règles pures ; le dernier plan (base) est absent sauf si un test fournit le sien.
      if (name === "@/lib/competitor-strategy/model") return loadTs("lib/competitor-strategy/model.ts");
      if (name === "@/lib/competitor-strategy/service") return { latestStrategy: async () => null };
      if (["zod", "react", "react/jsx-runtime", "node:crypto"].includes(name)) return require(name);
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return container.exports;
}

/** Charge les modules purs du registre (catalogue services + registre agents). */
export function loadRegistry() {
  const services = loadTs("lib/services/catalog.ts");
  const registry = loadTs("lib/agents/registry.ts", { "@/lib/services/catalog": services });
  return { services, registry };
}
