/** Explicit allowlist: deployment credentials never reach the runtime or browser bundle. */
export function personalRenderEnvironment(env) {
  const required = ['SUPABASE_URL','SUPABASE_PUBLIC_KEY','SUPABASE_OWNER_ID',
    'BROWSERBASE_API_KEY','BROWSERBASE_PROJECT_ID','PIXIE_SECRET_ENCRYPTION_KEY',
    'GATEWAY_OWNER_TOKEN','GATEWAY_DEV_TOKEN','GATEWAY_CLIENT_TOKEN','GATEWAY_OTHER_CLIENT_TOKEN'];
  for (const key of required) if (!env[key]) throw new Error(`Missing ${key}`);
  const values = Object.fromEntries(required.map(key => [key, env[key]]));
  for (const key of ['OPENAI_API_KEY','TYPESAFE_API_KEY','JEV_API_KEY','FIREWORKS_API_KEY','REDUCTO_API_KEY',
    'NOTTE_API_KEY','SMOL_CLOUD_TOKEN','TRACEROOT_API_KEY','TRACEROOT_HOST_URL',
    'SUPABASE_SECRET_KEY','PLAID_CLIENT_ID','PLAID_SANDBOX_SECRET','PLAID_SANDBOX_ACCESS_TOKEN']) {
    if (env[key]) values[key] = env[key];
  }
  return { ...values,
    NODE_ENV: 'production', PIXIE_DEPLOYMENT_MODE: 'hybrid', PIXIE_HOSTED: '0',
    GATEWAY_LOG: '0', GATEWAY_ENGINE: 'scripted', GATEWAY_ALLOW_LOOPBACK: '0', GATEWAY_HOST: '0.0.0.0',
    GATEWAY_DATA_DIR: '/var/data/pixie', PIXIE_EXECUTION_STORE: 'sqlite',
    PLAID_PROVIDER: env.PLAID_SANDBOX_ACCESS_TOKEN ? 'sandbox' : 'mock', PLAID_ENV: 'sandbox', PIXIE_STORAGE_BUCKET: 'pixie-personal-private',
    VITE_SUPABASE_URL: env.SUPABASE_URL, VITE_SUPABASE_PUBLIC_KEY: env.SUPABASE_PUBLIC_KEY,
    VITE_PIXIE_API_URL: ''
  };
}
