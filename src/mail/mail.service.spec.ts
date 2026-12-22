import * as nodemailer from 'nodemailer';
import { MailService } from './mail.service';
import { makeConfig } from '../../test/kit/mocks';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

describe('MailService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const sendMail = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => {
    fetchMock.mockReset();
    sendMail.mockReset().mockResolvedValue({});
    (nodemailer.createTransport as jest.Mock)
      .mockReset()
      .mockReturnValue({ sendMail });
  });

  const BASE = {
    MAIL_FROM: 'no-reply@lamma.game',
    MAIL_FROM_NAME: 'Lamma',
    APP_LINK_BASE: 'https://lamma.game',
  };
  const make = (env: Record<string, unknown> = {}) =>
    new MailService(makeConfig({ ...BASE, ...env }) as any);
  const ok = () =>
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.resolve({ id: 'email_1' }),
    });

  it('sends through Resend when its key is set, even with SMTP configured', async () => {
    ok();
    await make({
      RESEND_API_KEY: 're_key',
      SMTP_HOST: 'smtp.example.org',
    }).sendOtpEmail('player@gmail.com', 'Sara', '123456', 'en');

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.from).toBe('"Lamma" <no-reply@lamma.game>');
    expect(body.to).toEqual(['player@gmail.com']);
    expect(body.subject).toContain('123456');
    expect(body.html.replace(/<[^>]+>/g, '')).toContain('123456');
    expect(body.text).toContain('123456');
  });

  it('shows pictures from the link host, each named by the hash of its file', async () => {
    ok();
    await make({
      RESEND_API_KEY: 're_key',
      APP_LINK_BASE: 'https://lamma.game/',
    }).sendWelcomeEmail('player@gmail.com', 'Sara', 'ar-EG');

    const { html } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(html).toMatch(
      /src="https:\/\/lamma\.game\/site\/mail\/nour-celebrate\.gif\?v=[0-9a-f]{10}"/,
    );
    expect(html).toMatch(
      /src="https:\/\/lamma\.game\/site\/mail\/mark\.png\?v=[0-9a-f]{10}"/,
    );
    expect(html).toMatch(
      /url\(https:\/\/lamma\.game\/site\/fonts\/readex-pro-arabic-wght-normal\.woff2\?v=[0-9a-f]{10}\)/,
    );
    expect(html).toContain('href="https://lamma.game"');
    expect(html).not.toContain('lamma.game//');
  });

  it('sends the team notice in English to CONTACT_EMAIL, and nothing without one', async () => {
    ok();
    const user = { name: 'Sara', email: 'sara@gmail.com', method: 'apple' };
    await make({ RESEND_API_KEY: 're_key' }).sendNewUserNotificationEmail(user);
    expect(fetchMock).not.toHaveBeenCalled();

    await make({
      RESEND_API_KEY: 're_key',
      CONTACT_EMAIL: 'team@lamma.game',
    }).sendNewUserNotificationEmail(user);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.to).toEqual(['team@lamma.game']);
    expect(body.html).toContain('<html lang="en" dir="ltr">');
    expect(body.html).toContain('Signed up with Apple');
    expect(body.html).toContain('/site/mail/nour-cheer.gif');
  });

  it('mails a report to REPORT_EMAIL, else CONTACT_EMAIL, else nobody', async () => {
    ok();
    const report = {
      targetType: 'ROOM',
      target: 'Sara',
      reason: 'harassment',
      reporter: 'Omar',
    };
    const to = async (env: Record<string, string>) => {
      fetchMock.mockClear();
      await make({
        RESEND_API_KEY: 're_key',
        ...env,
      }).sendReportNotificationEmail(report);
      const call = fetchMock.mock.calls[0];
      return call ? JSON.parse(call[1].body).to : null;
    };
    expect(await to({})).toBeNull();
    expect(await to({ CONTACT_EMAIL: 'team@lamma.game' })).toEqual([
      'team@lamma.game',
    ]);
    expect(
      await to({
        CONTACT_EMAIL: 'team@lamma.game',
        REPORT_EMAIL: 'reports@lamma.game',
      }),
    ).toEqual(['reports@lamma.game']);
  });

  it('logs instead of sending when no transport is set', async () => {
    const service = make();
    const log = jest
      .spyOn((service as any).logger, 'log')
      .mockImplementation(() => undefined);
    await service.sendOtpEmail('player@gmail.com', 'Sara', '654321');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[MAIL-DRY]'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('code=654321'));
  });

  it.each([
    'tester1@dev.local',
    'a@b.test',
    'a@example.com',
    'a@mail.example.org',
    'a@x.invalid',
    'a@localhost',
  ])('never sends to %s, which cannot receive mail', async (to) => {
    const service = make({ RESEND_API_KEY: 're_key' });
    const log = jest
      .spyOn((service as any).logger, 'log')
      .mockImplementation(() => undefined);
    await service.sendPasswordResetCodeEmail(to, 'Sara', '111222');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('code=111222'));
  });

  it('sends to a real domain that merely looks like a reserved one', async () => {
    ok();
    await make({ RESEND_API_KEY: 're_key' }).sendWelcomeEmail(
      'a@test.com',
      'Sara',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects when the provider refuses, so the caller can report it', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      headers: new Headers(),
      json: () =>
        Promise.resolve({ name: 'validation_error', message: 'not verified' }),
    });
    await expect(
      make({ RESEND_API_KEY: 're_key' }).sendOtpEmail(
        'player@gmail.com',
        'Sara',
        '123456',
      ),
    ).rejects.toThrow('Resend 403 validation_error: not verified');
  });

  describe('over SMTP', () => {
    it('turns TLS on when the validated config holds SMTP_SECURE=true', async () => {
      await make({
        SMTP_HOST: 'smtp.example.org',
        SMTP_PORT: 465,
        SMTP_SECURE: true,
        SMTP_USER: 'u',
        SMTP_PASS: 'p',
      }).sendOtpEmail('player@gmail.com', 'Sara', '123456');

      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        host: 'smtp.example.org',
        port: 465,
        secure: true,
        auth: { user: 'u', pass: 'p' },
      });
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: '"Lamma" <no-reply@lamma.game>',
          to: 'player@gmail.com',
        }),
      );
    });

    it('reads a raw string flag too', () => {
      make({ SMTP_HOST: 'smtp.example.org', SMTP_SECURE: 'true' });
      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ secure: true }),
      );
    });

    it('leaves TLS to nodemailer and skips auth when neither is set', () => {
      make({ SMTP_HOST: 'smtp.example.org' });
      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        host: 'smtp.example.org',
        port: 587,
      });
    });

    it('rejects when the SMTP server refuses', async () => {
      sendMail.mockRejectedValue(new Error('535 auth failed'));
      await expect(
        make({ SMTP_HOST: 'smtp.example.org' }).sendWelcomeEmail(
          'player@gmail.com',
          'Sara',
        ),
      ).rejects.toThrow('535 auth failed');
    });
  });
});
