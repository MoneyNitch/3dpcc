const errorTypes = new Set(["TypeError", "AbortError", "TimeoutError", "AuthorizationResponseError",
  "ResponseBodyError", "OperationProcessingError"]);

export function logOidcFailure(stage: "config" | "input" | "discovery" | "exchange" | "identity" | "adapter", error: unknown): void {
  const name = error instanceof Error && errorTypes.has(error.name) ? error.name : "Error";
  console.error("OIDC operation failed", { stage, type: name });
}
