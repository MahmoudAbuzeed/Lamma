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
    expect(body.html).toContain('123456');
    expect(body.text).toContain('123456');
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
