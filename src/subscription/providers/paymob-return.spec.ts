import * as crypto from 'crypto';
import { paymobReturn } from './paymob-return';

const SECRET = 'hmac-secret';

/** The redirect of Paymob's own HMAC page, with a payment that went through. */
const PAID: Record<string, string> = {
  amount_cents: '100000',
  created_at: '2024-06-13T11:33:44.592345',
  currency: 'EGP',
  error_occured: 'false',
  has_parent_transaction: 'false',
  id: '192036465',
  integration_id: '4097558',
  is_3d_secure: 'true',
  is_auth: 'false',
  is_capture: 'false',
  is_refunded: 'false',
  is_standalone_payment: 'true',
  is_voided: 'false',
  order: '217503754',
  owner: '302852',
  pending: 'false',
  'source_data.pan': '2346',
  'source_data.sub_type': 'MasterCard',
  'source_data.type': 'card',
  success: 'true',
};

/** The string Paymob's page builds from that redirect. */
const JOINED =
  '1000002024-06-13T11:33:44.592345EGPfalsefalse1920364654097558truefalsefalsefalsetruefalse217503754302852false2346MasterCardcardtrue';

const sign = (joined: string, secret = SECRET) =>
  crypto.createHmac('sha512', secret).update(joined).digest('hex');

describe('paymobReturn', () => {
  it('tells a signed, paid redirect', () => {
    expect(paymobReturn({ ...PAID, hmac: sign(JOINED) }, SECRET)).toBe('paid');
  });

  it('reads the order id under either name, and the signature in any case', () => {
    const { order, ...rest } = PAID;
    expect(
      paymobReturn(
        { ...rest, order_id: order, hmac: sign(JOINED).toUpperCase() },
        SECRET,
      ),
    ).toBe('paid');
  });

  it('tells a payment still being confirmed from one that failed', () => {
    const joined = (pending: string) =>
      JOINED.replace('302852false', `302852${pending}`).replace(
        /true$/,
        'false',
      );
    expect(
      paymobReturn(
        {
          ...PAID,
          pending: 'true',
          success: 'false',
          hmac: sign(joined('true')),
        },
        SECRET,
      ),
    ).toBe('pending');
    expect(
      paymobReturn(
        { ...PAID, success: 'false', hmac: sign(joined('false')) },
        SECRET,
      ),
    ).toBe('failed');
  });

  it('says nothing about a redirect it cannot trust', () => {
    // No secret here, no signature there, another secret, a changed field.
    expect(paymobReturn({ ...PAID, hmac: sign(JOINED) }, '')).toBe('unknown');
    expect(paymobReturn(PAID, SECRET)).toBe('unknown');
    expect(paymobReturn({ ...PAID, hmac: sign(JOINED, 'other') }, SECRET)).toBe(
      'unknown',
    );
    expect(
      paymobReturn({ ...PAID, amount_cents: '1', hmac: sign(JOINED) }, SECRET),
    ).toBe('unknown');
    expect(paymobReturn({ success: 'true', hmac: 'abc' }, SECRET)).toBe(
      'unknown',
    );
    expect(paymobReturn({}, SECRET)).toBe('unknown');
  });

  it('ignores a parameter sent twice or as an object', () => {
    expect(
      paymobReturn(
        { ...PAID, success: ['true', 'true'], hmac: sign(JOINED) },
        SECRET,
      ),
    ).toBe('unknown');
    expect(paymobReturn({ hmac: { a: '1' } }, SECRET)).toBe('unknown');
  });
});
