import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class FeatureFlagService implements OnModuleInit {
  private readonly logger = new Logger(FeatureFlagService.name);
  private cache = new Map<string, boolean>();
  // Cross-instance convergence: with multiple tasks, an admin toggle only
  // updates the acting instance's cache. A short lazy TTL re-reads from the DB
  // so every instance converges within ~TTL of any change. Reads stay sync (the
  // refresh is fire-and-forget); the acting instance is still instantly correct
  // via update().
  private static readonly TTL_MS = 30_000;
  private lastLoadedAt = 0;
  private refreshing = false;

  constructor(private prisma: PrismaService) {}

  async onModuleInit() {
    await this.refreshCache();
  }

  /** Fire-and-forget re-read if the cache is older than TTL. Non-blocking. */
  private maybeRefresh(): void {
    if (this.refreshing) return;
    if (Date.now() - this.lastLoadedAt < FeatureFlagService.TTL_MS) return;
    this.refreshing = true;
    void this.refreshCache()
      .catch((err: Error) =>
        this.logger.warn(`Feature flag refresh failed: ${err.message}`),
      )
      .finally(() => {
        this.refreshing = false;
      });
  }

  async getAll() {
    return this.prisma.featureFlag.findMany({
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
  }

  async update(key: string, enabled: boolean) {
    const flag = await this.prisma.featureFlag.update({
      where: { key },
      data: { enabled },
    });
    this.cache.set(key, enabled);
    this.logger.log(`Feature flag "${key}" set to ${enabled}`);
    return flag;
  }

  isEnabled(key: string): boolean {
    this.maybeRefresh();
    return this.cache.get(key) ?? true;
  }

  /**
   * Fail-closed variant: returns true ONLY if the flag exists and is explicitly
   * enabled. Use for kill-switches (e.g. payments) where an unknown/missing flag
   * must be treated as OFF rather than defaulting to on.
   */
  isExplicitlyEnabled(key: string): boolean {
    this.maybeRefresh();
    return this.cache.get(key) === true;
  }

  async refreshCache() {
    const flags = await this.prisma.featureFlag.findMany();
    this.cache.clear();
    for (const f of flags) {
      this.cache.set(f.key, f.enabled);
    }
    this.lastLoadedAt = Date.now();
    this.logger.log(`Feature flag cache refreshed: ${flags.length} flags`);
  }
}
