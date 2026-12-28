import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { isAuthorizedAdmin } from "@/lib/admin-policy";

export default clerkMiddleware(async (auth, request) => {
  const path = request.nextUrl.pathname;
  if (["/sw.js", "/offline.html", "/manifest.webmanifest", "/pwa/icon-192.png", "/pwa/icon-512.png", "/pwa/apple-touch-icon.png"].includes(path) && ["GET", "HEAD"].includes(request.method)) return;
  if (path === "/sign-up" || path.startsWith("/sign-up/")) {
    return NextResponse.redirect(new URL("/sign-in", request.url), 303);
  }
  if (path === "/sign-in" || path.startsWith("/sign-in/") || path === "/__clerk" || path.startsWith("/__clerk/")) return;
  // Le webhook vérifie la signature Meta sur le corps brut avant tout accès au stockage.
  if (path === "/api/webhooks/whatsapp") return;
  if (path === "/api/internal/whatsapp/process") return;
  // Webhook Resend : la route vérifie la signature Svix sur le corps brut avant tout accès au stockage.
  if (path === "/api/webhooks/resend" && request.method === "POST") return;
  // Désabonnement des destinataires d'e-mails (sans compte) : jeton signé vérifié par la route, une seule adresse.
  if (path === "/api/email/unsubscribe" && ["GET", "HEAD", "POST"].includes(request.method)) return;
  // Images de diffusion pour TikTok (jeton signé et daté, vérifié par la route ; aucune donnée sans jeton valide).
  if (path.startsWith("/api/publications/media/") && ["GET", "HEAD"].includes(request.method)) return;
  // API publique du blog des clients : lecture seule des articles publiés (aucune donnée privée), lue par leurs sites.
  if (path.startsWith("/api/public/blog/") && ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  // Données structurées publiques de l'entreprise d'un client (faits déjà visibles sur sa fiche Google), lues par son site.
  if (/^\/api\/public\/schema\/[0-9a-f-]{36}$/.test(path) && ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  // Formulaire de demande de devis des sites clients (Agent Leads) : clé du client, origine déclarée, limite de débit
  // vérifiées par la route ; dépôt seulement, aucune lecture.
  if (/^\/api\/public\/leads\/[0-9a-f-]{36}$/.test(path) && ["POST", "OPTIONS"].includes(request.method)) return;
  // Signature électronique des clients (Agent Documents à signer) : lien signé (HMAC) vérifié par la route, qui ne donne
  // accès qu'à son propre document ; GET affiche, POST enchaîne code par e-mail et signature.
  if (/^\/signer\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}(?:\/pdf)?$/.test(path) && ["GET", "HEAD", "POST"].includes(request.method)) return;
  // Autre exemption : le déclencheur planifié s'authentifie lui-même par CRON_SECRET (voir la route).
  if (path === "/api/internal/scheduler/tick") return;

  const { userId, isAuthenticated } = await auth();
  if (!isAuthenticated || !userId) {
    // Une page ouverte dans le navigateur (retour de connexion Meta, Google, TikTok… après un long passage chez le
    // fournisseur, quand la session courte de Clerk a expiré) repasse par la connexion puis revient à la même adresse,
    // au lieu d'afficher « Authentification requise ». Les appels de code vers /api/ gardent leur refus 401.
    const pageNavigation = request.method === "GET" && request.headers?.get("sec-fetch-dest") === "document" && request.headers?.get("sec-fetch-mode") === "navigate";
    if (request.method !== "GET" && request.method !== "HEAD" || !pageNavigation && (path.startsWith("/api/") || path.startsWith("/trpc/"))) {
      return new NextResponse("Authentification requise", { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const signIn = new URL("/sign-in", request.url);
    signIn.searchParams.set("redirect_url", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(signIn);
  }
  if (!isAuthorizedAdmin(userId)) {
    return new NextResponse("Accès refusé", { status: 403, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  }
});

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico$).*)",
    "/(api|trpc)(.*)",
    "/__clerk/:path*",
  ],
};
