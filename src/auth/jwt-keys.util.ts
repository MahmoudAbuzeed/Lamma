// Utilities for loading RS256 keys from env and deriving a JWK for the JWKS endpoint.
// Keys are base64-encoded PEMs in env to survive docker/k8s env handling.

import {
  exportJWK,
  importSPKI,
  importPKCS8,
  type JWK,
  type KeyLike,
} from 'jose';

export function decodePem(envValue: string | undefined, label: string): string {
  if (!envValue) {
    throw new Error(`${label} is not set`);
  }
  const trimmed = envValue.trim();
  // Allow either a raw PEM or a base64-encoded PEM.
  if (trimmed.includes('BEGIN')) {
    return trimmed;
  }
  return Buffer.from(trimmed, 'base64').toString('utf8');
}

let cachedJwk: JWK | null = null;

export async function getPublicJwk(
  publicPem: string,
  kid: string,
): Promise<JWK> {
  if (cachedJwk && cachedJwk.kid === kid) return cachedJwk;
  const key = await importSPKI(publicPem, 'RS256', { extractable: true });
  const jwk = await exportJWK(key);
  jwk.kid = kid;
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  cachedJwk = jwk;
  return jwk;
}

let cachedPrivateKey: KeyLike | null = null;
export async function getPrivateKey(privatePem: string): Promise<KeyLike> {
  if (cachedPrivateKey) return cachedPrivateKey;
  cachedPrivateKey = await importPKCS8(privatePem, 'RS256');
  return cachedPrivateKey;
}

let cachedPublicKey: KeyLike | null = null;
export async function getPublicKey(publicPem: string): Promise<KeyLike> {
  if (cachedPublicKey) return cachedPublicKey;
  cachedPublicKey = await importSPKI(publicPem, 'RS256');
  return cachedPublicKey;
}
