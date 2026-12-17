import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/require-admin";
import { Header } from "@/components/layout/header";
import { MobileNavigation, MobileTabBar, Sidebar } from "@/components/layout/navigation";
import { SimulationBanner } from "@/components/simulation/simulation-banner";
import { SimulationProvider } from "@/components/simulation/simulation-provider";
import { getActiveScenario } from "@/lib/simulation/server";
import { FlashRegion } from "@/components/ui/flash";
import { PwaStatus } from "@/components/layout/pwa-status";
import { unreadNotificationCount } from "@/lib/notifications/service";
import { PersistentVoiceDirector } from "@/components/assistant/persistent-voice-director";

export default async function CockpitLayout({ children }: { children: ReactNode }) {
  await requireAdmin();
  const scenario = await getActiveScenario();
  const alerts = scenario ? null : await unreadNotificationCount().catch(() => null);
  return (
    <SimulationProvider scenarioId={scenario?.id ?? null}>
      <a href="#main-content" className="sr-only fixed top-4 left-4 z-50 rounded-lg bg-accent-strong p-3 text-accent-foreground focus:not-sr-only">Aller au contenu</a>
      <Sidebar />
      <div className="min-h-screen lg:pl-60">
        <MobileNavigation />
        <Header simulation={Boolean(scenario)} />
        <SimulationBanner />
        <div className="px-5 sm:px-8"><PwaStatus /></div>
        <main id="main-content" tabIndex={-1} className="mx-auto max-w-7xl px-5 pt-8 pb-28 sm:px-8 sm:pt-10 lg:pb-10">
          {children}
          <footer className="mt-12 flex flex-wrap justify-between gap-2 border-t border-border pt-5 text-xs text-muted">
            <span>CODE-V OS</span>
            <span>Google Ads en lecture seule · Actions externes désactivées</span>
          </footer>
        </main>
      </div>
      <MobileTabBar alerts={alerts} />
      <PersistentVoiceDirector />
      <FlashRegion />
    </SimulationProvider>
  );
}
