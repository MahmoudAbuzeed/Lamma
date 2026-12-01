import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import { acceptedIssuers } from './jwt-issuer';

describe('acceptedIssuers', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const sign = (iss: string) =>
    jwt.sign({ sub: 'u1' }, privateKey, { algorithm: 'RS256', issuer: iss });
  const verify = (token: string) =>
    jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: acceptedIssuers('https://api.lamma.game'),
    });

  it('accepts the issuer URL and its bare host', () => {
    expect(acceptedIssuers('https://api.lamma.game')).toEqual([
      'https://api.lamma.game',
      'api.lamma.game',
    ]);
    expect(() => verify(sign('https://api.lamma.game'))).not.toThrow();
    expect(() => verify(sign('api.lamma.game'))).not.toThrow();
  });

  it('still refuses any other issuer', () => {
    expect(() => verify(sign('https://evil.example'))).toThrow(/issuer/);
    expect(() => verify(sign('lamma.game'))).toThrow(/issuer/);
  });

  it('passes a value that is not a URL, or none, through', () => {
    expect(acceptedIssuers('lamma')).toBe('lamma');
    expect(acceptedIssuers(undefined)).toBeUndefined();
    expect(acceptedIssuers('')).toBeUndefined();
  });
});
