import { io, Socket } from 'socket.io-client';
import type { TestApp } from './app';

export interface RecordedEvent {
  event: string;
  payload: any;
  at: number;
}

export interface GameClient {
  socket: Socket;
  events: RecordedEvent[];
  hello: any;
  /** Emits with an ack and resolves with the ack body. */
  emit(event: string, body?: object): Promise<any>;
  /** Resolves with the first recorded payload (past or future) matching. */
  waitFor(
    event: string,
    pred?: (payload: any) => boolean,
    timeoutMs?: number,
  ): Promise<any>;
  /** Forgets recorded events so the next waitFor only sees new ones. */
  clear(): void;
  close(): void;
}

/**
 * Connects to `/game` and resolves after `hello` (the connect ack arrives
 * before auth finishes, so room:join must wait for it). Every event is
 * recorded with onAny.
 */
export function connect(
  t: TestApp | string,
  token: string | undefined,
  opts: { useHeader?: boolean; timeoutMs?: number } = {},
): Promise<GameClient> {
  const base = typeof t === 'string' ? t : t.baseUrl;
  return new Promise((resolveP, reject) => {
    const socket = io(`${base}/game`, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      ...(opts.useHeader
        ? { extraHeaders: token ? { authorization: `Bearer ${token}` } : {} }
        : { auth: token ? { token } : {} }),
    });
    const events: RecordedEvent[] = [];
    socket.onAny((event: string, payload: unknown) =>
      events.push({ event, payload, at: Date.now() }),
    );
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket hello timeout'));
    }, opts.timeoutMs ?? 10_000);
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.on('disconnect', (reason) => {
      clearTimeout(timer);
      reject(new Error(`disconnected before hello: ${reason}`));
    });
    socket.once('hello', (hello: unknown) => {
      clearTimeout(timer);
      socket.off('disconnect');
      const c: GameClient = {
        socket,
        events,
        hello,
        emit: (event, body = {}) =>
          new Promise((r) =>
            socket.emit(event, body, (ack: unknown) => r(ack)),
          ),
        waitFor: (event, pred = () => true, timeoutMs = 15_000) =>
          new Promise((r, rej) => {
            const match = (e: RecordedEvent) =>
              e.event === event && pred(e.payload);
            const found = events.find(match);
            if (found) return r(found.payload);
            const t0 = Date.now();
            const iv = setInterval(() => {
              const f = events.find(match);
              if (f) {
                clearInterval(iv);
                r(f.payload);
              } else if (Date.now() - t0 > timeoutMs) {
                clearInterval(iv);
                rej(
                  new Error(
                    `timeout waiting for ${event}; saw ${events.map((e) => e.event).join(',')}`,
                  ),
                );
              }
            }, 25);
          }),
        clear: () => {
          events.length = 0;
        },
        close: () => socket.close(),
      };
      resolveP(c);
    });
  });
}

/**
 * Connects expecting the server to refuse: resolves with the error event or
 * disconnect reason instead of hello.
 */
export function connectRejected(
  t: TestApp,
  token: string | undefined,
): Promise<{ event: string; payload: any }> {
  return new Promise((resolveP, reject) => {
    const socket = io(`${t.baseUrl}/game`, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: token ? { token } : {},
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('expected rejection, got nothing'));
    }, 10_000);
    const done = (event: string, payload: any) => {
      clearTimeout(timer);
      // close() fires 'disconnect' synchronously, so settle first.
      resolveP({ event, payload });
      socket.close();
    };
    socket.on('hello', () => {
      clearTimeout(timer);
      socket.close();
      reject(new Error('expected rejection, got hello'));
    });
    socket.on('error', (p: unknown) => done('error', p));
    socket.on('connect_error', (e) => done('connect_error', e.message));
    socket.on('disconnect', (reason) => done('disconnect', reason));
  });
}
