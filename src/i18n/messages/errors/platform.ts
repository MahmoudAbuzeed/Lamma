import { defineMessages } from '../../translator';

/** Subscriptions, payments and plan limits. */
export const platformErrors = defineMessages({
  PAYMENTS_OFF: {
    'ar-EG': 'الدفع مش متاح دلوقتي.',
    ar: 'المدفوعات غير متاحة حاليًا.',
    en: 'Payments are not available.',
  },
  MANAGE_IN_STORE: {
    'ar-EG': 'اشتراكك بيتدار من متجر التطبيقات.',
    ar: 'يُدار اشتراكك من متجر التطبيقات.',
    en: 'Manage this subscription in the app store.',
  },
  UPGRADE_REQUIRED: {
    'ar-EG': 'الميزة دي للمشتركين في برو.',
    ar: 'هذه الميزة متاحة لمشتركي برو.',
    en: 'Upgrade to Pro to continue.',
  },
  PREMIUM_REQUIRED: {
    'ar-EG': 'الباقة دي مميزة: اشترك في برو علشان تلعبها.',
    ar: 'هذه الباقة مميزة: اشترك في برو لتلعبها.',
    en: 'This is a premium pack: upgrade to Pro to play it.',
  },
  CHECKOUT_TARGET_REQUIRED: {
    'ar-EG': 'اختار خطة أو تذكرة الأول.',
    ar: 'اختر خطة أو تذكرة أولًا.',
    en: 'planSlug or passSlug required.',
  },
  PLAN_NOT_FOUND: {
    'ar-EG': 'الخطة دي مش موجودة.',
    ar: 'هذه الخطة غير موجودة.',
    en: 'Invalid plan.',
  },
  PASS_NOT_FOUND: {
    'ar-EG': 'التذكرة دي مش موجودة.',
    ar: 'هذه التذكرة غير موجودة.',
    en: 'Invalid pass.',
  },
  NO_ACTIVE_SUBSCRIPTION: {
    'ar-EG': 'مفيش اشتراك شغال دلوقتي.',
    ar: 'لا يوجد اشتراك نشط.',
    en: 'No active subscription.',
  },
  PAYMENT_PROVIDER_UNKNOWN: {
    'ar-EG': 'وسيلة الدفع دي مش معروفة: {id}',
    ar: 'مزوّد الدفع غير معروف: {id}',
    en: 'Unknown payment provider: {id}',
  },
  PAYMENT_PROVIDER_NOT_CONFIGURED: {
    'ar-EG': 'وسيلة الدفع دي مش متظبطة ({key}).',
    ar: 'مزوّد الدفع غير مُعدّ ({key}).',
    en: 'Payment provider is not configured ({key}).',
  },
  PAYMENT_PROVIDER_FAILED: {
    'ar-EG': 'وسيلة الدفع مردتش بشكل صحيح. جرب تاني بعد شوية.',
    ar: 'لم يستجب مزوّد الدفع بشكل صحيح. حاول مرة أخرى لاحقًا.',
    en: 'The payment provider did not respond correctly. Try again shortly.',
  },
  STORE_PURCHASE_ONLY: {
    'ar-EG': 'الشراء بيتم من داخل التطبيق عن طريق المتجر.',
    ar: 'تتم عمليات الشراء من داخل التطبيق عبر المتجر.',
    en: 'Store purchases are completed in-app.',
  },
  WEBHOOK_PROVIDER_UNKNOWN: {
    'ar-EG': 'مصدر الويب هوك مش معروف: {provider}',
    ar: 'مصدر الويب هوك غير معروف: {provider}',
    en: 'Unknown webhook provider: {provider}',
  },
  WEBHOOK_EMPTY: {
    'ar-EG': 'محتوى الويب هوك فاضي.',
    ar: 'محتوى الويب هوك فارغ.',
    en: 'Empty webhook body.',
  },
  WEBHOOK_SIGNATURE_INVALID: {
    'ar-EG': 'توقيع الويب هوك مش صحيح.',
    ar: 'توقيع الويب هوك غير صالح.',
    en: 'Invalid webhook signature.',
  },
  CAPABILITY_UNKNOWN: {
    'ar-EG': 'الصلاحية دي مش معروفة.',
    ar: 'هذه الميزة غير معروفة.',
    en: 'Unknown capability.',
  },
  PUSH_UNAVAILABLE: {
    'ar-EG': 'الإشعارات مش شغالة دلوقتي.',
    ar: 'الإشعارات غير متاحة حاليًا.',
    en: 'Push notifications are not available right now.',
  },
  PUSH_BROADCAST_RECENT: {
    'ar-EG': 'اتبعت إشعار للكل من شوية؛ استنى ١٠ دقايق.',
    ar: 'أُرسل إشعار للجميع منذ قليل؛ انتظر ١٠ دقائق.',
    en: 'A broadcast went out a few minutes ago; wait 10 minutes.',
  },
  LIVEKIT_JOIN_ROOM_FIRST: {
    'ar-EG': 'ادخل الروم الأول.',
    ar: 'انضم إلى الغرفة أولًا.',
    en: 'Join the room first.',
  },
});
