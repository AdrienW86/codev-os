// Retours de connexion des fournisseurs (Meta, Google, TikTok, Snapchat) : la route revérifie l'état signé avant tout.
const OAUTH_CALLBACK = /^\/api\/(publications\/oauth\/(meta|google-business-profile|tiktok|snapchat)|integrations\/(search-console|google-analytics))\/callback$/;

/** Same-origin cockpit destinations only, including a push deep link after sign-in or an OAuth callback. */
export function cockpitReturnPath(input: unknown) {
  if (typeof input !== "string" || !input.startsWith("/") || input.startsWith("//") || input.includes("\\")) return "/dashboard";
  const url = new URL(input, "https://cockpit.invalid");
  if (url.origin !== "https://cockpit.invalid") return "/dashboard";
  if (!OAUTH_CALLBACK.test(url.pathname) && !/^\/(dashboard|notifications|advertising|reports|agents|clients|projects|work|tasks|agenda|settings|publications|acquisition|recommendations|actions)(\/|$)/.test(url.pathname)) return "/dashboard";
  return `${url.pathname}${url.search}`;
}
