import { ValidationPipe } from '@nestjs/common';
import { accountEmail } from './account-email';
import { GuestUpgradeDto } from './guest-upgrade.dto';
import { LoginDto } from './login.dto';
import { EmailOnlyDto, ResetPasswordDto, VerifyOtpDto } from './otp.dto';
import { RegisterDto } from './register.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

const through = <T>(metatype: new () => T, body: object): Promise<T> =>
  pipe.transform(body, { type: 'body', metatype }) as Promise<T>;

const TYPED = '  Ahmed.Ali+Promo@Example.COM ';
const STORED = 'ahmed.ali+promo@example.com';

const signUp = {
  name: 'Ahmed',
  password: 'Passw0rd!',
  ageConfirmed: true,
};

describe('an account email', () => {
  it('is trimmed and lowercased, with dots and the +tag kept', () => {
    expect(accountEmail(TYPED)).toBe(STORED);
  });

  it.each<[string, new () => { email: string }, object]>([
    ['register', RegisterDto, signUp],
    ['guest upgrade', GuestUpgradeDto, signUp],
    ['login', LoginDto, { password: 'x' }],
    ['verify-otp', VerifyOtpDto, { otp: '123456' }],
    ['resend-otp and forgot-password', EmailOnlyDto, {}],
    [
      'reset-password',
      ResetPasswordDto,
      { code: '123456', password: 'Passw0rd!' },
    ],
  ])('reaches %s the way it is stored', async (_route, dto, rest) => {
    const body = await through(dto, { ...rest, email: TYPED });
    expect(body.email).toBe(STORED);
  });

  it.each([['not-an-email'], ['a@b'], [42], [undefined]])(
    'is still refused when it is %p',
    async (email) => {
      await expect(
        through(LoginDto, { email, password: 'x' }),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
});
