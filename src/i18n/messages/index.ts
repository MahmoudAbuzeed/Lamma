import { namespace } from '../translator';
import { auth } from './auth';
import { errors } from './errors';
import { host } from './host';
import { mail } from './mail';
import { media } from './media';
import { modes } from './modes';
import { push } from './push';
import { referee } from './referee';

export const MESSAGES = {
  ...namespace('errors', errors),
  ...namespace('auth', auth),
  ...namespace('push', push),
  ...namespace('mail', mail),
  ...namespace('host', host),
  ...namespace('modes', modes),
  ...namespace('referee', referee),
  ...namespace('media', media),
};

export type MessageKey = keyof typeof MESSAGES;
export { errors } from './errors';
export type { ErrorCode } from './errors';
