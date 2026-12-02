export const QUEUES = {
  MEDIA: 'media-process',
  PRE_REVIEW: 'pre-review',
  AI_DRAFT: 'ai-draft',
  MATCH_PHASE: 'match-phase',
  BADGE: 'badge-eval',
  PUSH: 'push',
  RECAP: 'match-recap',
  SHOWDOWN: 'showdown',
  AI_PACK: 'ai-pack',
  BROADCAST: 'push-broadcast',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
