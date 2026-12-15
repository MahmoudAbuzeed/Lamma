import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CRON_LOCK, PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { coded } from '../i18n';
import { openSecret, sealSecret } from '../common/utils/secret-box';
import {
  APPLE_CHALLENGE_TTL_SECONDS,
  AppleChallengeStore,
} from './apple-challenge.store';
import {
  AppleIdTokenVerifier,
  type AppleIdTokenProfile,
} from './apple-id-token.verifier';
import { AppleTokenClient } from './apple-token.client';

/**
 * On once every iOS build in use sends a challenge and an authorization code:
 * a sign-in without them is refused, and so is deleting an Apple account whose
 * token Apple could not be asked to revoke. Read with isExplicitlyEnabled
 * (missing → off).
 */
export const APPLE_CHALLENGE_REQUIRED_FLAG = 'apple_challenge_required';

/**
 * What became of Apple's side of a deleted account. `pending`: Apple did not
 * confirm, and the sweep keeps asking. `no_token`: an account from before
 * codes were exchanged, deleted without a confirmation from the player.
 */
export type AppleRevocation =
  'revoked' | 'pending' | 'no_token' | 'not_configured';

const SEAL_PURPOSE = 'apple-refresh-token';
const SWEEP_BATCH = 25;
const GIVE_UP_AFTER_MS = 30 * 24 * 3600 * 1000;

interface LeftBehind {
  appleId: string;
  clientId: string;
  refreshToken: string;
  pendingSince: Date | null;
}

/**
 * Sign in with Apple beyond the identity token: the challenge a token is
 * bound to, the refresh token Apple gives for the sign-in's code, and its
 * revocation when the account is deleted (App Store guideline 5.1.1(v)).
 */
@Injectable()
export class AppleAccountService {
  private readonly logger = new Logger(AppleAccountService.name);
  /** The iOS app: what a code is exchanged under when no token names an app. */
  private readonly appClientId: string;

  constructor(
    private prisma: PrismaService,
    private flags: FeatureFlagService,
    private challenges: AppleChallengeStore,
    private verifier: AppleIdTokenVerifier,
    private apple: AppleTokenClient,
    config: ConfigService,
  ) {
    this.appClientId =
      [
        ...(config.get<string>('APPLE_BUNDLE_ID') || '').split(','),
        config.get<string>('APPLE_CLIENT_ID') || '',
      ]
        .map((id) => id.trim())
        .find(Boolean) ?? '';
  }

  private get required(): boolean {
    return this.flags.isExplicitlyEnabled(APPLE_CHALLENGE_REQUIRED_FLAG);
  }

  async challenge() {
    return {
      ...(await this.challenges.issue()),
      expiresInSeconds: APPLE_CHALLENGE_TTL_SECONDS,
    };
  }

  /**
   * Proves an identity token. With a challenge id the token must carry that
   * challenge's nonce, and the challenge is spent whatever the outcome.
   */
  async verify(dto: {
    identityToken: string;
    fullName?: string;
    challengeId?: string;
    authorizationCode?: string;
  }): Promise<AppleIdTokenProfile> {
    if (this.required && (!dto.challengeId || !dto.authorizationCode)) {
      throw new BadRequestException(coded('APPLE_CHALLENGE_REQUIRED'));
    }
    const expected = dto.challengeId
      ? await this.challenges.consume(dto.challengeId)
      : null;
    if (dto.challengeId && !expected) {
      throw new UnauthorizedException(coded('APPLE_CHALLENGE_INVALID'));
    }

    const profile = await this.verifier.verify(dto.identityToken, dto.fullName);
    if (expected) {
      if (profile.nonce !== expected) {
        throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
      }
    } else if (profile.nonce) {
      // A token signed over a nonce was made for a challenge. Sent without
      // one it may be somebody else's token, taken and played again.
      throw new BadRequestException(coded('APPLE_CHALLENGE_REQUIRED'));
    }
    return profile;
  }

  /**
   * Trades the sign-in's authorization code for Apple's refresh token and
   * keeps it for the day the account is deleted. Never fails a sign-in: an
   * account left without a token is asked to confirm with Apple at deletion.
   */
  async keep(
    userId: string,
    profile: Pick<AppleIdTokenProfile, 'appleId' | 'clientId'>,
    authorizationCode?: string,
  ): Promise<void> {
    if (!authorizationCode || !this.apple.configured) return;
    try {
      const res = await this.apple.exchange(
        authorizationCode,
        profile.clientId,
      );
      if (!res.ok) {
        this.logger.warn(`Apple code not exchanged at sign-in: ${res.reason}`);
        return;
      }
      if (res.appleId !== profile.appleId) {
        this.logger.warn(
          'Apple code of another user than the identity token: not kept',
        );
        return;
      }
      await this.save(
        userId,
        profile.appleId,
        profile.clientId,
        res.refreshToken,
      );
    } catch (err) {
      this.logger.warn(
        `Apple refresh token not kept: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Ends Apple's side of an account that is about to be deleted; null for an
   * account Apple never signed in. Throws, before anything is deleted, only
   * where the app can put it right: a confirmation Apple does not accept, or
   * one that is needed and missing.
   */
  async revokeForDeletion(
    userId: string,
    authorizationCode?: string,
  ): Promise<AppleRevocation | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { appleId: true },
    });
    if (!user?.appleId) return null;
    if (!this.apple.configured) return 'not_configured';

    let kept = await this.prisma.appleCredential.findUnique({
      where: { appleId: user.appleId },
    });
    if (authorizationCode) {
      const clientId = kept?.clientId ?? this.appClientId;
      const res = await this.apple.exchange(authorizationCode, clientId);
      if (res.ok && res.appleId === user.appleId) {
        kept = await this.save(
          userId,
          user.appleId,
          clientId,
          res.refreshToken,
        );
      } else if (!kept) {
        throw !res.ok && res.reason === 'unavailable'
          ? new ServiceUnavailableException(coded('APPLE_UNAVAILABLE'))
          : new BadRequestException(coded('APPLE_CODE_INVALID'));
      }
    }

    const token = kept ? openSecret(kept.refreshToken, SEAL_PURPOSE) : null;
    if (!kept || token === null) {
      if (this.required) {
        throw new ConflictException(coded('APPLE_CONFIRM_REQUIRED'));
      }
      return 'no_token';
    }

    if (await this.apple.revoke(token, kept.clientId)) {
      await this.prisma.appleCredential.deleteMany({
        where: { appleId: kept.appleId },
      });
      return 'revoked';
    }
    // The row has no foreign key: it outlives the account, and the sweep
    // asks Apple again until it confirms.
    await this.prisma.appleCredential.update({
      where: { appleId: kept.appleId },
      data: { pendingSince: new Date() },
    });
    return 'pending';
  }

  /**
   * Revokes the tokens of accounts that are gone: a deletion Apple did not
   * confirm at the time. An Apple user who has an account again is left
   * alone, since revoking would end the sign-in they have just made.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async revokeLeftBehind(): Promise<void> {
    if (!this.apple.configured) return;
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.APPLE_REVOKE_SWEEP,
      async () => {
        const rows = await this.prisma.$queryRaw<LeftBehind[]>`
          SELECT c."appleId", c."clientId", c."refreshToken", c."pendingSince"
          FROM "AppleCredential" c
          WHERE NOT EXISTS (
            SELECT 1 FROM "User" u
            WHERE u."id" = c."userId" OR u."appleId" = c."appleId"
          )
          ORDER BY c."pendingSince" ASC NULLS FIRST
          LIMIT ${SWEEP_BATCH}
        `;
        for (const row of rows) await this.revokeOne(row);
      },
    );
  }

  private async revokeOne(row: LeftBehind): Promise<void> {
    const token = openSecret(row.refreshToken, SEAL_PURPOSE);
    const revoked =
      token !== null && (await this.apple.revoke(token, row.clientId));
    const givenUp =
      token === null ||
      (row.pendingSince !== null &&
        Date.now() - row.pendingSince.getTime() > GIVE_UP_AFTER_MS);

    if (revoked || givenUp) {
      if (!revoked) {
        this.logger.error(
          token === null
            ? 'An Apple refresh token cannot be opened (sealed under another pepper): dropped without a revocation'
            : 'Apple has not confirmed a revocation for 30 days: token dropped',
        );
      }
      await this.prisma.appleCredential.deleteMany({
        where: { appleId: row.appleId },
      });
    } else if (row.pendingSince === null) {
      await this.prisma.appleCredential.update({
        where: { appleId: row.appleId },
        data: { pendingSince: new Date() },
      });
    }
  }

  private save(
    userId: string,
    appleId: string,
    clientId: string,
    refreshToken: string,
  ) {
    const data = {
      userId,
      clientId,
      refreshToken: sealSecret(refreshToken, SEAL_PURPOSE),
      pendingSince: null,
    };
    return this.prisma.appleCredential.upsert({
      where: { appleId },
      create: { appleId, ...data },
      update: data,
    });
  }
}
