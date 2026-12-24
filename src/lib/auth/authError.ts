const authErrorBrand = Symbol.for("3d-pcc.auth-error");
export class AuthError extends Error {
  readonly [authErrorBrand] = true;
  constructor(public status: number, public code: string) { super(code); this.name = "AuthError"; }
}
// Bundlers may duplicate this module across server chunks, so instanceof is not reliable.
export function isAuthError(error: unknown): error is AuthError {
  return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[authErrorBrand] === true;
}
