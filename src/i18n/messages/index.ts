import { namespace } from '../translator';
import { auth } from './auth';
import { decor } from './decor';
import { errors } from './errors';
import { host } from './host';
import { link } from './link';
import { mail } from './mail';
import { media } from './media';
import { missions } from './missions';
import { modes } from './modes';
import { push } from './push';
import { referee } from './referee';
import { sms } from './sms';

export const MESSAGES = {
  ...namespace('errors', errors),
  ...namespace('auth', auth),
  ...namespace('push', push),
  ...namespace('mail', mail),
  ...namespace('host', host),
  ...namespace('modes', modes),
  ...namespace('referee', referee),
  ...namespace('media', media),
  ...namespace('link', link),
  ...namespace('missions', missions),
  ...namespace('sms', sms),
  ...namespace('decor', decor),
};

export type MessageKey = keyof typeof MESSAGES;
export { errors } from './errors';
export type { ErrorCode } from './errors';
