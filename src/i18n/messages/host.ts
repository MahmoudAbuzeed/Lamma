import { defineMessages } from '../translator';

/** Strings around the AI host that are not scripted lines. */
export const host = defineMessages({
  name: { 'ar-EG': 'المضيف', ar: 'المضيف', en: 'Host' },
  // What the host calls a team that chose no name: its colour in the app.
  'team.red': { 'ar-EG': 'الفريق الأحمر', ar: 'الفريق الأحمر', en: 'Red team' },
  'team.blue': {
    'ar-EG': 'الفريق الأزرق',
    ar: 'الفريق الأزرق',
    en: 'Blue team',
  },
});
