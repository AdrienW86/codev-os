"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useRef } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { SignOutButton } from "@clerk/nextjs";

// Navigation V5 (2026-12-10) : six entrées essentielles, « À faire » regroupe tout ce qui attend l'administrateur et la
// fiche client ses services. Les outils transverses restent à un clic, repliés, chacun avec sa propre icône ;
// aucune page retirée (historiques et veille sont reliés depuis « À faire »).
type NavGroup = "Essentiel" | "Outils";
type NavEntry = { href: string; label: string; icon: IconName; group: NavGroup; matches?: string[] };
const navigation: NavEntry[] = [
  { href: "/dashboard", label: "À faire", icon: "home", group: "Essentiel", matches: ["/notifications", "/audit", "/validation", "/work", "/tasks", "/recommendations", "/actions", "/news"] },
  { href: "/clients", label: "Clients", icon: "clients", group: "Essentiel", matches: ["/projects"] },
  { href: "/publications", label: "Publications", icon: "publications", group: "Essentiel" },
  { href: "/lancer", label: "Lancer une action", icon: "send", group: "Essentiel" },
  { href: "/reports", label: "Rapports", icon: "reports", group: "Essentiel" },
  { href: "/settings", label: "Paramètres", icon: "settings", group: "Essentiel" },
  { href: "/leads", label: "Demandes de devis", icon: "mail", group: "Outils" },
  { href: "/signatures", label: "Documents à signer", icon: "check", group: "Outils" },
  { href: "/avis", label: "Avis Google", icon: "target", group: "Outils" },
  { href: "/advertising", label: "Campagnes publicitaires", icon: "ads", group: "Outils" },
  { href: "/analytics", label: "Données et performances", icon: "analytics", group: "Outils" },
  { href: "/performance", label: "Audits de sites", icon: "monitor", group: "Outils" },
  { href: "/acquisition", label: "Prospection", icon: "users", group: "Outils" },
  { href: "/agenda", label: "Agenda", icon: "calendar", group: "Outils" },
  { href: "/studio", label: "Studio vidéo", icon: "content", group: "Outils" },
  { href: "/finance", label: "Prestations & Finance", icon: "file", group: "Outils" },
  { href: "/agents", label: "Agents", icon: "agents", group: "Outils" },
];

const within = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
const linkClass = (active: boolean) => `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${active ? "bg-accent/12 font-medium text-foreground ring-1 ring-accent/25 ring-inset" : "text-muted hover:bg-surface-raised hover:text-foreground"}`;
const subClass = (active: boolean) => `ml-9 block rounded-lg px-3 py-1.5 text-xs transition-colors ${active ? "font-medium text-foreground" : "text-muted hover:bg-surface-raised hover:text-foreground"}`;

function NavigationLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const isActive = ({ href, matches = [] }: NavEntry) => within(pathname, href) || matches.some((path) => within(pathname, path));
  // Un outil n'est jamais signalé deux fois : un outil actif n'allume que lui-même.
  const essentials = navigation.filter((entry) => entry.group === "Essentiel");
  const tools = navigation.filter((entry) => entry.group === "Outils");
  const toolOpen = tools.some((entry) => within(pathname, entry.href));
  const entry = (item: NavEntry) => {
    const active = item.group === "Outils" ? within(pathname, item.href) : isActive(item);
    return (
      <Fragment key={item.href}>
        <Link href={item.href} onClick={onNavigate} aria-current={pathname === item.href ? "page" : active ? "location" : undefined} className={linkClass(active)}>
          <Icon name={item.icon} width={18} height={18} className={active ? "text-accent-hover" : undefined} />
          {item.label}
        </Link>
        {/* Raccourcis sous Publications : calendrier et supervision (validations, erreurs, comptes, photos, agent). */}
        {item.href === "/publications" && (
          <>
            <Link href="/publications/published" onClick={onNavigate} aria-current={within(pathname, "/publications/published") ? "page" : undefined} data-published-shortcut="sidebar" className={subClass(within(pathname, "/publications/published"))}>Calendrier</Link>
            <Link href="/publications/supervision" onClick={onNavigate} aria-current={within(pathname, "/publications/supervision") ? "page" : undefined} data-supervision-shortcut="sidebar" className={subClass(within(pathname, "/publications/supervision"))}>Supervision</Link>
          </>
        )}
      </Fragment>
    );
  };
  return (
    <nav aria-label="Navigation principale" className="space-y-1">
      {essentials.map(entry)}
      <details className="group pt-4" open={toolOpen || undefined} data-nav-tools>
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg px-3 py-2 text-[11px] font-semibold tracking-[0.14em] text-muted/80 uppercase hover:text-foreground" data-nav-group>
          Tous les outils
          <span aria-hidden className="transition-transform group-open:rotate-90">›</span>
        </summary>
        <div className="mt-1 space-y-1">{tools.map(entry)}</div>
      </details>
    </nav>
  );
}

function Brand() {
  return (
    <Link href="/dashboard" aria-label="CODE-V OS — accueil" className="flex items-center gap-3">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-strong text-lg font-bold text-accent-foreground shadow-[0_6px_18px_-8px] shadow-accent/60">V</span>
      <span className="font-semibold tracking-tight">CODE-V <span className="font-normal text-muted">OS</span></span>
    </Link>
  );
}

export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col overflow-y-auto border-r border-border bg-surface p-5 lg:flex">
      <Brand />
      <div className="mt-10">
        <NavigationLinks />
      </div>
    </aside>
  );
}

export function MobileNavigation() {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={ref}
      id="mobile-menu"
      className="border-b border-border bg-surface lg:hidden"
      onKeyDown={(event) => {
        if (event.key === "Escape" && ref.current) {
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between p-4">
        <span className="font-semibold">CODE-V <span className="text-muted">OS</span></span>
        <span className="flex items-center gap-2">
          <span className="rounded-lg border border-border-strong bg-surface-raised/40 px-3 py-2 text-xs">Menu</span>
        </span>
      </summary>
      <div className="px-4 pb-4">
        <NavigationLinks onNavigate={() => { if (ref.current) ref.current.open = false; }} />
        {/* L'en-tête (cloche, compte) n'est pas affiché sur téléphone : la déconnexion reste ici. */}
        <SignOutButton redirectUrl="/sign-in"><button type="button" className="mt-4 w-full rounded-lg border border-border px-3 py-2.5 text-left text-sm text-muted hover:text-foreground">Déconnexion</button></SignOutButton>
      </div>
    </details>
  );
}

// Barre d'onglets du téléphone (V5) : 3 destinations du quotidien plus le menu complet. « À faire » porte la pastille des
// alertes non lues (la cloche de l'en-tête n'est plus affichée sur téléphone). Les relances se font depuis le point à
// régler lui-même, sur « À faire » ; « Lancer une action » reste dans le menu.
const tabs: { href: string; label: string; icon: IconName; prefix: string }[] = [
  { label: "À faire", href: "/dashboard", icon: "home", prefix: "/dashboard" },
  { label: "Clients", href: "/clients", icon: "clients", prefix: "/clients" },
  { label: "Calendrier", href: "/publications/published", icon: "calendar", prefix: "/publications/published" },
];
export function MobileTabBar({ alerts = null }: { alerts?: number | null }) {
  const pathname = usePathname();
  const openMenu = () => {
    const menu = document.getElementById("mobile-menu") as HTMLDetailsElement | null;
    if (!menu) return;
    menu.open = true; window.scrollTo({ top: 0, behavior: "smooth" }); menu.querySelector("summary")?.focus();
  };
  const item = "flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[11px]";
  return (
    <nav aria-label="Navigation rapide" data-mobile-tabbar className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      {tabs.map((tab) => {
        const active = within(pathname, tab.prefix);
        const badge = tab.href === "/dashboard" && alerts ? alerts : 0;
        return <Link key={tab.href} href={tab.href} aria-current={active ? "page" : undefined} aria-label={badge ? `${tab.label} : ${badge} alerte${badge > 1 ? "s" : ""} non lue${badge > 1 ? "s" : ""}` : undefined} className={`${item} ${active ? "font-semibold text-accent-hover" : "text-muted"}`}>
          <span className="relative"><Icon name={tab.icon} width={20} height={20} />{badge > 0 && <span data-tab-badge className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-accent-strong px-1 text-[10px] leading-4 font-semibold text-accent-foreground tabular-nums">{badge > 99 ? "99+" : badge}</span>}</span>{tab.label}</Link>;
      })}
      <button type="button" onClick={openMenu} className={`${item} text-muted`} aria-controls="mobile-menu"><Icon name="menu" width={20} height={20} />Menu</button>
    </nav>
  );
}
