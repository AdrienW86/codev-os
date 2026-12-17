// Temps minimal (ms) qu'il faut à chaque étape du planificateur : s'il reste moins dans le passage (maxDuration),
// l'étape est sautée (« skipped ») plutôt que coupée. Partagé par le passage et par l'Agent Audit application, qui
// signale les étapes dont la durée réelle dépasse leur réserve.
import type { SchedulerStepName } from "./heartbeat";

export const STEP_MINIMUM_MS: Record<SchedulerStepName, number> = {
  whatsapp_exports: 0, automations: 0, publication_auto_approval: 10_000, publication_delivery_prepare: 20_000, publication_delivery_send: 60_000, qonto_payments: 25_000, billing_followup: 10_000, daily_audit: 20_000, push: 10_000, harness_control: 30_000, auto_decisions: 15_000, monthly_client_reports: 30_000, leads: 20_000, acquisition_send: 20_000, acquisition_writer: 55_000,
  search_console: 60_000, google_analytics: 60_000, local_seo: 50_000, local_competition: 40_000, local_geogrid: 60_000, competitor_strategy: 40_000, ai_mode: 60_000, google_reviews: 60_000, competitor_watch: 70_000, ai_architect: 60_000, app_audit: 40_000, lighthouse: 70_000, site_health: 110_000, conversion_tracking: 60_000, gbp_profile: 60_000, social_comments: 60_000, social_replies: 60_000, local_citations: 60_000, signatures: 15_000, page_optimization: 60_000, client_onboarding: 15_000, whatsapp: 75_000, visual_agent: 60_000, media_intelligence: 60_000, publication_preparation: 120_000, publication_photo: 130_000, publication_stats: 45_000, blog_agent: 60_000, acquisition_discovery: 40_000, video_agent: 90_000,
};
