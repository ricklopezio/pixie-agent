import type { PoolConfig } from 'pg';

/** A private CA is optional; when supplied, certificate and hostname verification stay enabled. */
export function postgresConfig(connectionString: string, ca?: string): PoolConfig {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('PostgreSQL connection URL required');
  if (ca) {
    if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw new Error('PIXIE_DATABASE_CA_CERT must contain a PEM certificate');
    if (url.searchParams.get('sslmode') === 'disable' || url.searchParams.has('sslcert') || url.searchParams.has('sslkey')) {
      throw new Error('Private CA configuration conflicts with connection URL SSL settings');
    }
    // pg's URL parser replaces explicit ssl options if these parameters remain.
    url.searchParams.delete('sslmode');
    url.searchParams.delete('sslrootcert');
  }
  return {connectionString:url.href, max:10, connectionTimeoutMillis:3000, query_timeout:3000,
    ...(ca ? {ssl:{ca,rejectUnauthorized:true}} : {})};
}
