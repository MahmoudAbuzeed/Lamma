import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { runInBackground } from './run-in-background';

jest.mock('@sentry/nestjs', () => ({
  captureException: jest.fn(),
}));

const captureExceptionMock = Sentry.captureException as jest.MockedFunction<
  typeof Sentry.captureException
>;

describe('runInBackground', () => {
  let logger: Logger;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logger = new Logger('Test');
    warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    captureExceptionMock.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const flush = (): Promise<void> =>
    new Promise<void>((resolve) => setImmediate(resolve));

  it('returns void synchronously and does not throw', () => {
    const result = runInBackground(Promise.reject(new Error('boom')), 'test');
    expect(result).toBeUndefined();
  });

  it('does not log when the promise resolves', async () => {
    runInBackground(Promise.resolve('ok'), 'test', { logger });
    await flush();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('logs at warn level by default when the promise rejects', async () => {
    const err = new Error('boom');
    runInBackground(Promise.reject(err), 'gamification.updateStreak', {
      logger,
    });
    await flush();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[gamification.updateStreak]'),
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it('logs at error level when level is "error"', async () => {
    const err = new Error('serious');
    runInBackground(Promise.reject(err), 'audit.write', {
      logger,
      level: 'error',
    });
    await flush();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[audit.write]'),
      err.stack,
    );
  });

  it('reports rejections to Sentry with a context tag', async () => {
    const err = new Error('observable');
    runInBackground(Promise.reject(err), 'mail.sendOtp', { logger });
    await flush();
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenCalledWith(err, {
      tags: { background_context: 'mail.sendOtp' },
    });
  });

  it('handles non-Error rejection values', async () => {
    // Use a deferred Promise to reject with a non-Error value without
    // tripping `prefer-promise-reject-errors` on `Promise.reject(string)`.
    let triggerReject: (reason: unknown) => void = () => {};
    const failing = new Promise<never>((_, reject) => {
      triggerReject = reject;
    });
    triggerReject('string failure');
    runInBackground(failing, 'edge.case', { logger });
    await flush();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('string failure'),
    );
    expect(captureExceptionMock).toHaveBeenCalledWith('string failure', {
      tags: { background_context: 'edge.case' },
    });
  });

  it('uses the default logger when no logger is provided', async () => {
    const defaultWarnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    runInBackground(Promise.reject(new Error('default-logger')), 'no.logger');
    await flush();
    expect(defaultWarnSpy).toHaveBeenCalled();
    defaultWarnSpy.mockRestore();
  });
});
