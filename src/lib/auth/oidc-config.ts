export interface OidcSettings {
  origin: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  clientAuth: "client_secret_basic" | "client_secret_post" | "none";
  autoProvision: boolean;
}

function booleanEnv(value: string | undefined, name: string): boolean {
  if (!value || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`${name} must be true or false.`);
}

export function oidcSettings(env: Record<string, string | undefined> = process.env): OidcSettings | null {
  if (!booleanEnv(env.OIDC_ENABLED, "OIDC_ENABLED")) return null;
  const { OIDC_ORIGIN: origin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret } = env;
  const clientAuth = env.OIDC_CLIENT_AUTH || "client_secret_basic";
  if (!["client_secret_basic", "client_secret_post", "none"].includes(clientAuth) ||
      !origin || !issuer || !clientId || (clientAuth !== "none" && !clientSecret)) throw new Error("Incomplete OIDC configuration.");
  const base = new URL(origin);
  if (base.origin !== origin || base.username || base.password ||
      (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))) {
    throw new Error("OIDC_ORIGIN must be an HTTPS origin (HTTP is allowed only on localhost).");
  }
  const provider = new URL(issuer);
  if (provider.protocol !== "https:" || provider.username || provider.password || issuer.includes("?") || issuer.includes("#") || issuer.trim() !== issuer) {
    throw new Error("OIDC_ISSUER must be an exact HTTPS issuer URL.");
  }
  return { origin, issuer, clientId, clientSecret, clientAuth: clientAuth as OidcSettings["clientAuth"],
    autoProvision: booleanEnv(env.OIDC_AUTO_PROVISION, "OIDC_AUTO_PROVISION") };
}

export function requireOidcOrigin(request: Request, origin: string): void {
  if (request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new Error("Invalid origin.");
  }
}
