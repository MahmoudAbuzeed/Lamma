import { generateKeyPairSync } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';
import {
  decodePem,
  getPrivateKey,
  getPublicJwk,
  getPublicKey,
} from './jwt-keys.util';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

describe('decodePem', () => {
  it.each([undefined, ''])(
    'throws with the label when the value is %j',
    (v) => {
      expect(() => decodePem(v, 'JWT_PUBLIC_KEY')).toThrow(
        'JWT_PUBLIC_KEY is not set',
      );
    },
  );

  it('returns a raw PEM trimmed', () => {
    expect(decodePem(`\n  ${publicKey}  \n`, 'k')).toBe(publicKey.trim());
  });

  it('decodes a base64-encoded PEM, ignoring surrounding whitespace', () => {
    const b64 = Buffer.from(privateKey).toString('base64');
    expect(decodePem(b64, 'k')).toBe(privateKey);
    expect(decodePem(`  ${b64}\n`, 'k')).toBe(privateKey);
  });
});

describe('key helpers', () => {
  it('derives a signing JWK and caches it per kid', async () => {
    const jwk = await getPublicJwk(publicKey, 'kid-1');
    expect(jwk).toMatchObject({
      kty: 'RSA',
      kid: 'kid-1',
      alg: 'RS256',
      use: 'sig',
    });
    expect(jwk).not.toHaveProperty('d');
    expect(await getPublicJwk(publicKey, 'kid-1')).toBe(jwk);
    const other = await getPublicJwk(publicKey, 'kid-2');
    expect(other.kid).toBe('kid-2');
    expect(other.n).toBe(jwk.n);
  });

  it('imports keys that sign and verify an RS256 token', async () => {
    const priv = await getPrivateKey(decodePem(privateKey, 'priv'));
    const pub = await getPublicKey(
      decodePem(Buffer.from(publicKey).toString('base64'), 'pub'),
    );
    const token = await new SignJWT({ sub: 'u1' })
      .setProtectedHeader({ alg: 'RS256' })
      .sign(priv);
    const { payload } = await jwtVerify(token, pub);
    expect(payload.sub).toBe('u1');
    expect(await getPrivateKey(privateKey)).toBe(priv);
    expect(await getPublicKey(publicKey)).toBe(pub);
  });
});
