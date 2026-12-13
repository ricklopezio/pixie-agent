/** Standalone Render runtime with Supabase identity; legacy proxy deployments remain supported. */
export function validateDeployment(env: NodeJS.ProcessEnv) {
  if (env.PIXIE_DEPLOYMENT_MODE !== "hybrid") return;
  for (const key of ["GATEWAY_DEV_TOKEN", "GATEWAY_CLIENT_TOKEN", "GATEWAY_OTHER_CLIENT_TOKEN", "GATEWAY_OWNER_TOKEN"]) {
    if (!env[key] || env[key]!.length < 32 || env[key]!.includes("token-local")) throw new Error(`${key} must be a strong installation key`);
  }
  if (new Set([env.GATEWAY_DEV_TOKEN, env.GATEWAY_CLIENT_TOKEN, env.GATEWAY_OTHER_CLIENT_TOKEN, env.GATEWAY_OWNER_TOKEN]).size !== 4) throw new Error("Installation keys must be distinct");
  if (!/^[a-f0-9]{64}$/i.test(env.PIXIE_SECRET_ENCRYPTION_KEY ?? "")) throw new Error("Hybrid deployment requires secret encryption");
  for (const key of ["SUPABASE_URL", "SUPABASE_PUBLIC_KEY", "SUPABASE_OWNER_ID", "GATEWAY_DATA_DIR"]) {
    if (!env[key]) throw new Error(`Hybrid deployment requires ${key}`);
  }
}
