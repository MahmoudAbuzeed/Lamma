#!/usr/bin/env node
// Generate an RSA keypair for RS256 JWT signing.
// Prints base64-encoded PEMs ready to paste into JWT_PRIVATE_KEY / JWT_PUBLIC_KEY.
//
// Usage:
//   node scripts/gen-jwt-keys.mjs            # prints to stdout
//   node scripts/gen-jwt-keys.mjs --write    # also writes ./jwt-private.pem, ./jwt-public.pem

import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const kid = `trivia-${new Date().toISOString().slice(0, 7)}`;

const privateBase64 = Buffer.from(privateKey).toString('base64');
const publicBase64 = Buffer.from(publicKey).toString('base64');

if (process.argv.includes('--write')) {
  writeFileSync('./jwt-private.pem', privateKey);
  writeFileSync('./jwt-public.pem', publicKey);
  process.stderr.write('Wrote ./jwt-private.pem and ./jwt-public.pem (keep private key OUT of version control).\n');
}

process.stdout.write(`JWT_KEY_ID=${kid}\n`);
process.stdout.write(`JWT_PRIVATE_KEY=${privateBase64}\n`);
process.stdout.write(`JWT_PUBLIC_KEY=${publicBase64}\n`);
