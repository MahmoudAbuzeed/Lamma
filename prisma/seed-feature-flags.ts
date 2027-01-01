/**
 * Upserted on `key` so a re-seed never overrides a flag toggled from the admin
 * console. Code reads flags with isEnabled() (missing → ON) unless noted.
 */
import { PrismaClient } from '@prisma/client';

interface FeatureFlagSeed {
  key: string;
  label: string;
  category: string;
  enabled: boolean;
}

export const FEATURE_FLAGS: FeatureFlagSeed[] = [
  // Product surfaces
  { key: 'rooms', label: 'Live rooms', category: 'modules', enabled: true },
  {
    key: 'video_rooms',
    label: 'Video in rooms (audio-only when off)',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'public_rooms',
    label: 'Public room lobby',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'reactions',
    label: 'Reactions thrown at players in a room',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'showdown',
    label: 'Showdown 1v1',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'studio',
    label: 'Creator studio',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'mode_builder',
    label: 'User-authored modes',
    category: 'modules',
    enabled: true,
  },
  { key: 'playlists', label: 'Playlists', category: 'modules', enabled: true },
  {
    key: 'daily_dose',
    label: 'Daily Dose',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'leagues',
    label: 'Weekly leagues',
    category: 'modules',
    enabled: true,
  },
  { key: 'badges', label: 'Badges', category: 'modules', enabled: true },
  {
    key: 'push',
    label: 'Push notifications',
    category: 'modules',
    enabled: true,
  },
  {
    key: 'guest_play',
    label: 'Guest play before sign-up',
    category: 'modules',
    enabled: true,
  },
  // Every code sent is paid for: read with isExplicitlyEnabled (missing → OFF).
  // Turned on once an SMS or WhatsApp sender is set up (docs/GO_LIVE.md).
  {
    key: 'phone_auth',
    label: 'Phone sign-in (code by SMS or WhatsApp)',
    category: 'modules',
    enabled: false,
  },
  // Shipped ahead of the app's screens: read with isExplicitlyEnabled (missing → OFF).
  {
    key: 'aflam',
    label: 'Aflam: two-team film charades over video',
    category: 'modules',
    enabled: false,
  },
  {
    key: 'team_play',
    label: 'Teams: two teams, one answer each, locked by the captain',
    category: 'modules',
    enabled: false,
  },
  {
    key: 'room_lobby',
    label: 'Rooms on home: listed private rooms take join requests',
    category: 'modules',
    enabled: false,
  },
  // «فوازير لمّة»: read with isExplicitlyEnabled. Off until the riddles have been
  // read and the month is near.
  {
    key: 'ramadan_nights',
    label: 'Ramadan nights: one riddle a night',
    category: 'games',
    enabled: false,
  },
  // Games shelf: read with isExplicitlyEnabled (missing → OFF). On from the
  // start, because only an app that has the shelf asks for them (`GET /games`).
  {
    key: 'game_where_is_it',
    label: 'Game: Where is it? (photo, pin on the globe)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'game_hidden_picture',
    label: 'Game: Hidden picture (tiles lift off a photo)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'game_quick_eye',
    label: 'Game: Quick Eye (one picture on both cards)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'game_spot_difference',
    label: 'Game: Spot the difference (two real photos)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'game_memory_pairs',
    label: 'Game: Memory (a picture and its riddle)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'game_draw_guess',
    label: 'Game: Draw and guess (a secret word, drawn live)',
    category: 'games',
    enabled: true,
  },
  {
    key: 'room_evening',
    label: 'Game night: four short games in a row with one table',
    category: 'games',
    enabled: true,
  },
  {
    key: 'score_dares',
    label: 'Dares: send a finished round to a friend to beat',
    category: 'games',
    enabled: true,
  },
  // AI
  {
    key: 'ai_enabled',
    label: 'AI provider (master kill-switch)',
    category: 'ai',
    enabled: true,
  },
  {
    key: 'ai_drafts',
    label: 'AI quiz drafting in the studio',
    category: 'ai',
    enabled: true,
  },
  {
    key: 'ai_host',
    label: 'AI host lines and voice',
    category: 'ai',
    enabled: true,
  },
  {
    key: 'ai_pre_review',
    label: 'AI pre-review before Quiz Lab',
    category: 'ai',
    enabled: true,
  },
  {
    key: 'ai_referee',
    label: 'AI referee for disputed answers',
    category: 'ai',
    enabled: true,
  },
  // Spends money without a creator prompt: read with isExplicitlyEnabled (missing → OFF).
  {
    key: 'ai_packs',
    label: 'AI packs ("surprise me" bundles)',
    category: 'ai',
    enabled: false,
  },
  // Inputs and media
  {
    key: 'handwriting_input',
    label: 'Handwriting answers',
    category: 'inputs',
    enabled: true,
  },
  {
    key: 'voice_input',
    label: 'Voice answers',
    category: 'inputs',
    enabled: true,
  },
  {
    key: 'audio_prompts',
    label: 'Audio prompts in quizzes',
    category: 'inputs',
    enabled: true,
  },
  {
    key: 'video_prompts',
    label: 'Video prompts in quizzes (v1.1)',
    category: 'inputs',
    enabled: false,
  },
  // Monetization: everything off until phase 1 (isExplicitlyEnabled, fail-closed)
  {
    key: 'subscription',
    label: 'Payments and subscriptions',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'payment_revenuecat',
    label: 'Store purchases via RevenueCat',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'payment_paymob',
    label: 'Paymob (EGP)',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'coins_store',
    label: 'Coin store (cosmetics)',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'occasion_kit',
    label: 'Occasion kit: a private pack dressed for one person (bought once)',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'game_sets',
    label: 'Extra premium sets of the games, opened by a pass or Pro',
    category: 'payments',
    enabled: false,
  },
  {
    key: 'gifting',
    label: 'Room gifting',
    category: 'payments',
    enabled: false,
  },
  // Anti-abuse
  {
    key: 'signup_block_disposable',
    label: 'Block disposable emails',
    category: 'anti_abuse',
    enabled: true,
  },
  {
    key: 'signup_ip_velocity',
    label: 'Signup IP velocity limit',
    category: 'anti_abuse',
    enabled: true,
  },
  {
    // The apps have no Turnstile widget: on, every email sign-up from them is
    // refused. Their anti-bot check is `signup_pow`.
    key: 'signup_captcha',
    label: 'Signup CAPTCHA (Turnstile, web only: blocks sign-up in the apps)',
    category: 'anti_abuse',
    enabled: false,
  },
  {
    key: 'signup_pow',
    label: 'Signup proof-of-work',
    category: 'anti_abuse',
    enabled: true,
  },
  // Read with isExplicitlyEnabled (missing → OFF). Turned on once no iOS build
  // from before the challenge is in use: those builds cannot sign in after.
  {
    key: 'apple_challenge_required',
    label:
      'Sign in with Apple: refuse a sign-in without a challenge and code (old iOS builds stop working)',
    category: 'anti_abuse',
    enabled: false,
  },
];

export async function seedFeatureFlags(prisma: PrismaClient): Promise<void> {
  for (const flag of FEATURE_FLAGS) {
    await prisma.featureFlag.upsert({
      where: { key: flag.key },
      update: { label: flag.label, category: flag.category },
      create: {
        key: flag.key,
        label: flag.label,
        description: `Controls: ${flag.label.toLowerCase()}`,
        enabled: flag.enabled,
        category: flag.category,
      },
    });
  }
  console.log(`Seeded ${FEATURE_FLAGS.length} feature flags`);
}
