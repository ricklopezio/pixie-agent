/** Build only explicitly supported server/build settings. Never forward the whole environment. */
export function renderEnvironment(env) {
  const required = ['SUPABASE_URL', 'SUPABASE_PUBLIC_KEY', 'SUPABASE_OWNER_ID',
    'PIXIE_PROXY_SECRET', 'BROWSERBASE_API_KEY', 'BROWSERBASE_PROJECT_ID', 'PIXIE_SECRET_ENCRYPTION_KEY'];
  for (const key of required) if (!env[key]) throw new Error(`Missing ${key}`);
  if (!/^[a-fA-F0-9]{64}$/.test(env.PIXIE_SECRET_ENCRYPTION_KEY)) {
    throw new Error('PIXIE_SECRET_ENCRYPTION_KEY must contain 64 hexadecimal characters');
  }
  const engine = env.GATEWAY_ENGINE ?? 'live';
  if (!['live', 'scripted'].includes(engine)) throw new Error('Unsupported GATEWAY_ENGINE');
  const decisionKey = env.TYPESAFE_API_KEY || env.JEV_API_KEY;
  if (engine === 'live' && !decisionKey) throw new Error('Live execution requires TYPESAFE_API_KEY or JEV_API_KEY');
  const store = env.PIXIE_EXECUTION_STORE || 'sqlite';
  if (!['sqlite', 'postgres'].includes(store)) throw new Error('Unsupported PIXIE_EXECUTION_STORE');
  if (store === 'postgres' && !env.PIXIE_DATABASE_URL) throw new Error('Postgres execution requires PIXIE_DATABASE_URL');
  const publicUrl = `${env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/pixie`;
  return Object.fromEntries(Object.entries({
    PIXIE_HOSTED: '1', GATEWAY_LOG: '0', GATEWAY_ENGINE: engine,
    SUPABASE_URL: env.SUPABASE_URL, SUPABASE_PUBLIC_KEY: env.SUPABASE_PUBLIC_KEY,
    SUPABASE_OWNER_ID: env.SUPABASE_OWNER_ID, SUPABASE_OPERATOR_IDS: env.SUPABASE_OPERATOR_IDS,
    SUPABASE_CLIENT_IDS: env.SUPABASE_CLIENT_IDS, SUPABASE_CLIENT_ACCOUNT_SCOPES: env.SUPABASE_CLIENT_ACCOUNT_SCOPES, PIXIE_PROXY_SECRET: env.PIXIE_PROXY_SECRET,
    PIXIE_SECRET_ENCRYPTION_KEY: env.PIXIE_SECRET_ENCRYPTION_KEY,
    PIXIE_MIGRATE_ACCOUNT_SECRETS: env.PIXIE_MIGRATE_ACCOUNT_SECRETS === '1' ? '1' : undefined,
    PIXIE_DATABASE_CA_CERT: store === 'postgres' ? env.PIXIE_DATABASE_CA_CERT : undefined,
    PIXIE_EXECUTION_STORE: store, PIXIE_DATABASE_URL: store === 'postgres' ? env.PIXIE_DATABASE_URL : undefined,
    BROWSERBASE_API_KEY: env.BROWSERBASE_API_KEY, BROWSERBASE_PROJECT_ID: env.BROWSERBASE_PROJECT_ID,
    TYPESAFE_API_KEY: decisionKey, FIREWORKS_API_KEY: env.FIREWORKS_API_KEY,
    GATEWAY_PUBLIC_URL: publicUrl, VITE_SUPABASE_URL: env.SUPABASE_URL,
    VITE_SUPABASE_PUBLIC_KEY: env.SUPABASE_PUBLIC_KEY, VITE_PIXIE_API_URL: publicUrl
  }).filter(([, value]) => value));
}
