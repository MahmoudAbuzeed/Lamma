import { createTranslator } from './translator';
import { MESSAGES } from './messages';

export * from './locale';
export * from './request-locale';
export * from './decorators';
export * from './errors';
export {
  defineMessages,
  interpolate,
  namespace,
  createTranslator,
} from './translator';
export type { Vars, Messages, LocalizedText } from './translator';
export { MESSAGES } from './messages';
export type { MessageKey } from './messages';

const translator = createTranslator(MESSAGES);

/** Translate a known key; the key itself comes back when it is unknown. */
export const t = translator.t;
/** Translate when the key exists, otherwise undefined. */
export const tryT = translator.tryT;
export const hasMessage = translator.has;
