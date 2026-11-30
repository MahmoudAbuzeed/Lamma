import {
  ArgumentsHost,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { coded } from '../../i18n';

jest.mock('@sentry/nestjs', () => ({ captureException: jest.fn() }));

function run(
  exception: unknown,
  headers: Record<string, string> = {},
  user?: { locale?: string },
) {
  const json = jest.fn();
  const type = jest.fn().mockReturnValue({ json });
  const status = jest.fn().mockReturnValue({ type });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ url: '/api/x', method: 'GET', headers, user }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return {
    status: status.mock.calls[0][0] as number,
    type: type.mock.calls[0][0] as string,
    body: json.mock.calls[0][0] as Record<string, unknown>,
  };
}

describe('AllExceptionsFilter', () => {
  it('answers JSON even when the handler had set another content type', () => {
    expect(run(new NotFoundException()).type).toBe('application/json');
  });

  it('translates a coded exception into the saved locale', () => {
    const { status, body } = run(
      new BadRequestException(coded('ROOM_SIZE_PLAN', { max: 8 })),
      { 'accept-language': 'en' },
      { locale: 'ar-EG' },
    );
    expect(status).toBe(400);
    expect(body.code).toBe('ROOM_SIZE_PLAN');
    expect(body.locale).toBe('ar-EG');
    expect(body.message).toBe('الروم بياخد لحد 8 لاعيبة على خطتك الحالية.');
    expect(body.params).toEqual({ max: 8 });
  });

  it('uses the header before sign-in and a status fallback for Nest defaults', () => {
    const { body } = run(new UnauthorizedException(), {
      'accept-language': 'en-US,en;q=0.8',
    });
    expect(body.code).toBe('UNAUTHORIZED');
    expect(body.message).toBe('Sign in to continue.');
    expect(body.locale).toBe('en');
  });

  it('shapes validation errors and translates known constraint codes', () => {
    const { body } = run(
      new BadRequestException(
        coded('VALIDATION', undefined, {
          details: ['PASSWORD_TOO_SHORT', 'email must be an email'],
        }),
      ),
      {},
      { locale: 'ar' },
    );
    expect(body.code).toBe('VALIDATION');
    expect(body.message).toBe('يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
    expect(body.details).toEqual([
      'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.',
      'email must be an email',
    ]);
  });

  it('passes a custom English string through and keeps the error phrase', () => {
    const { body } = run(
      new NotFoundException('Legacy text'),
      {},
      { locale: 'ar' },
    );
    expect(body.code).toBe('NOT_FOUND');
    expect(body.message).toBe('Legacy text');
    expect(body.error).toBe('Not Found');
  });

  it('forwards structured errors[]', () => {
    const problems = [{ path: '/items/0', message: 'bad' }];
    const { body } = run(
      new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, { errors: problems }),
      ),
    );
    expect(body.errors).toEqual(problems);
    expect(body.message).toBe('محتوى الكويز فيه مشاكل لازم تتصلح.');
  });

  it('never leaks an unexpected error', () => {
    const { status, body } = run(
      new Error('db password is hunter2'),
      {},
      { locale: 'en' },
    );
    expect(status).toBe(500);
    expect(body.code).toBe('INTERNAL');
    expect(body.message).toBe(
      'Something went wrong on our side. Try again shortly.',
    );
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });
});
