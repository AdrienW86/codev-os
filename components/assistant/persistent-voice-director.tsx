"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { AssistantCommandPanel } from "@/components/dashboard/assistant-command-box";
import { useAssistant, type AssistantSession } from "@/components/assistant/use-assistant";
import { Icon } from "@/components/ui/icon";

/** Ce que fait la voix en ce moment, en quelques mots (affiché même panneau fermé). */
export function voiceActivity(session: Pick<AssistantSession, "speaking" | "pending" | "voice">): string {
  if (session.speaking) return "Je réponds… touchez pour passer";
  if (session.voice.state === "recording") return "Je vous écoute…";
  if (session.voice.state === "requesting") return "Ouverture du micro…";
  if (session.voice.state === "transcribing" || session.voice.state === "responding" || session.pending) return "Je réfléchis…";
  return session.voice.continuous ? "Conversation vocale active" : "";
}

/**
 * One persistent assistant instance in the authenticated layout.
 * Visual collapse only: voice session and conversation do not unmount on route change.
 * The round mic button starts a hands-free conversation without opening the panel; when the voice
 * navigates to another screen the panel folds to show it, and a status pill keeps the conversation visible.
 */
export function PersistentVoiceDirector() {
  const pathname = usePathname();
  const session = useAssistant();
  const [panel, setPanel] = useState({ pathname, expanded: false });
  // Derive visibility from the current route without a synchronous effect update.
  const expanded = panel.pathname === pathname && panel.expanded;
  const activity = voiceActivity(session);
  const listening = session.voice.continuous || session.voice.state !== "idle";

  return (
    <aside aria-label="Directeur opérationnel IA" className="pointer-events-none fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-40 lg:bottom-[max(1rem,env(safe-area-inset-bottom))] w-[min(28rem,calc(100vw-2rem))]">
      <div id="persistent-voice-panel" className={expanded
        ? "pointer-events-auto mb-3 max-h-[min(70dvh,42rem)] overflow-y-auto rounded-2xl border border-border bg-surface shadow-2xl"
        : "hidden"}>
        <AssistantCommandPanel session={session} suggestions={[]} />
      </div>
      <div className="flex items-center justify-end gap-2">
        {activity && !expanded && (
          <button type="button" onClick={() => session.speaking ? session.skipSpeech() : setPanel({ pathname, expanded: true })}
            className="pointer-events-auto min-h-12 min-w-0 truncate rounded-full border border-accent/40 bg-surface px-4 text-sm text-foreground shadow-xl">
            <span aria-hidden="true" className={`mr-2 inline-block h-2 w-2 rounded-full ${session.voice.state === "recording" ? "animate-pulse bg-danger" : "bg-accent"}`} />
            {activity}
          </button>
        )}
        <button type="button" onClick={session.toggleContinuous} disabled={!listening && (session.pending || session.speaking)} aria-pressed={listening}
          aria-label={listening ? "Arrêter la conversation vocale" : "Parler au directeur IA"}
          className={`pointer-events-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full border shadow-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 ${listening ? "animate-pulse border-danger/60 bg-danger/15 text-danger" : "border-accent/35 bg-surface text-accent hover:border-accent/65"}`}>
          <Icon name={listening ? "voice" : "mic"} width={20} height={20} />
        </button>
        <button type="button"
          aria-expanded={expanded} aria-controls="persistent-voice-panel"
          aria-label={expanded ? "Réduire le directeur IA" : "Ouvrir le directeur IA"}
          onClick={() => setPanel({ pathname, expanded: !expanded })}
          className="pointer-events-auto inline-flex min-h-12 items-center gap-2.5 rounded-full border border-accent/35 bg-surface px-4 py-3 text-sm font-medium text-foreground shadow-xl backdrop-blur transition-colors hover:border-accent/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          <Icon name="agents" width={18} height={18} className="text-accent" />
          <span className={expanded ? undefined : "sr-only sm:not-sr-only"}>{expanded ? "Réduire" : "Directeur IA"}</span>
        </button>
      </div>
      <p className="sr-only" aria-live="polite">Écran actuel : {pathname}</p>
    </aside>
  );
}
