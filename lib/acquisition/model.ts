export const ACQUISITION_CATEGORIES = [
  { id: "platform_shutdown", label: "Plateforme en fermeture", description: "Migration de site avec fermeture confirmée" },
  { id: "site_issues", label: "Site vieillissant ou défectueux", description: "Défauts observés et documentés" },
  { id: "no_professional_site", label: "Entreprise sans site", description: "Présence professionnelle sans site identifiable" },
  { id: "agency_partner", label: "Agence partenaire", description: "Sous-traitance et collaborations" },
  { id: "digital_needs", label: "Automatisation et besoins numériques", description: "Besoins métier étayés par des sources" },
  { id: "zone_company", label: "Entreprise de la zone", description: "Entreprise active trouvée par le balayage complet d'une zone (registre Sirene)" },
  { id: "prescriber", label: "Prescripteur pour un client", description: "Entreprise susceptible de recommander le client (architecte, syndic, agence…), issue du registre Sirene" },
] as const;

export type AcquisitionCategory = (typeof ACQUISITION_CATEGORIES)[number]["id"];
export type AcquisitionStage = "discovered" | "verified" | "qualified" | "draft_ready" | "approved" | "contacted" | "responded" | "won" | "lost" | "excluded";
export const ACQUISITION_STAGES: Record<AcquisitionStage, string> = {
  discovered: "Découvert", verified: "Vérifié", qualified: "Qualifié", draft_ready: "Brouillon prêt",
  approved: "Approuvé", contacted: "Contacté", responded: "Réponse reçue", won: "Client",
  lost: "Sans suite", excluded: "Exclu",
};
export type AcquisitionWorkspace = {
  id: string; client_id: string | null; label: string; is_internal: boolean;
  discovery_enabled: boolean; sending_enabled: boolean; emergency_stop: boolean;
  daily_send_limit: number; timezone: string;
  send_paused_reason?: string | null; send_paused_at?: string | null;
  /** Cycle mensuel automatique (migration 20261240000000). */
  autopilot_enabled?: boolean; autopilot_follow_up?: boolean;
};
/** Lot d'envoi d'une période de 30 jours (migration 20261240000000). */
export type AcquisitionSendBatch = {
  id: string; workspace_id: string; period_start: string; period_end: string;
  status: "pending_review" | "approved" | "cancelled"; auto_approve_at: string;
  approved_at: string | null; approved_by: string | null; follow_up: boolean; planned_count: number; created_at: string;
};
export type AcquisitionProspect = {
  id: string; workspace_id: string; company_name: string; website: string | null;
  category: AcquisitionCategory; stage: AcquisitionStage; score: number | null;
  source_url: string | null; source_checked_at: string | null; explanation: string | null;
  created_at: string;
  data_source?: "manual" | "sirene"; siren?: string | null; naf_code?: string | null; segment?: string | null;
  address?: string | null; postal_code?: string | null; city?: string | null; distance_km?: number | null;
  employee_range?: string | null; is_sole_proprietor?: boolean;
  places_website?: string | null; places_phone?: string | null; places_enriched_at?: string | null;
  osm_website?: string | null; osm_phone?: string | null; bodacc_created_on?: string | null; bodacc_url?: string | null;
  contact_email?: string | null; contact_email_source?: string | null; website_status?: string | null; legal_id_confirmed?: boolean | null;
  email_check_status?: string | null; email_check_detail?: string | null; email_checked_at?: string | null;
};
export type AcquisitionDiscoveryRun = {
  id: string; workspace_id: string; trade_profile: string; place: string; radius_km: number;
  status: "queued" | "running" | "enriching" | "succeeded" | "failed" | "cancelled"; found_count: number; inserted_count: number;
  error: string | null; created_at: string;
  mode?: "prescribers" | "zone"; phase?: string; progress?: Record<string, unknown>; options?: Record<string, unknown>;
};
export type AcquisitionMessage = {
  id: string; workspace_id: string; prospect_id: string; recipient_email: string;
  subject: string; body_text: string; state: string; created_at: string;
  scheduled_for?: string | null; sent_at?: string | null; approved_at?: string | null; last_error?: string | null; cancelled_reason?: string | null;
  step?: number; parent_message_id?: string | null; replied_at?: string | null; reply_kind?: string | null; reply_excerpt?: string | null; draft_source?: string;
  facts?: { label: string; statement: string; sourceUrl: string }[];
  batch_id?: string | null;
};
export type AcquisitionSender = {
  id: string; workspace_id: string; address: string; provider: string;
  status: string; daily_limit: number;
};
export type AcquisitionTemplate = {
  id: string; workspace_id: string; category: AcquisitionCategory; name: string;
  subject_template: string; body_template: string; enabled: boolean;
};
