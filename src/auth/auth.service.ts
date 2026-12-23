import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MailService } from '../mail/mail.service';
import { AuditService } from '../audit/audit.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { TurnstileService } from '../common/captcha/turnstile.service';
import { PowService } from '../common/captcha/pow.service';
import { runInBackground } from '../common/utils/run-in-background';
import { normalizeEmail } from '../common/utils/normalize-email';
import { emailHash, hashIp, phoneHash } from '../common/utils/hash';
import {
  isPlaceholderEmail,
  phonePlaceholderEmail,
  realEmail,
} from '../common/utils/placeholder-email';
import { maskPhone } from '../common/utils/phone';
import {
  IdentitySource,
  isIdentityBanned,
} from '../moderation/banned-identity';
import { isDisposableEmail } from '../common/utils/disposable-email';
import { coded, DEFAULT_LOCALE, Locale, t } from '../i18n';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { GuestDto } from './dto/guest.dto';
import { accountEmail } from './dto/account-email';
import type { AppleRevocation } from './apple-account.service';
import { GuestUpgradeDto } from './dto/guest-upgrade.dto';
import { MediaService } from '../media/media.service';
import { canonicalCountry } from '../content-policy/palestine';
import {
  OTP_LOCK_MINUTES,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  sixDigits,
} from './otp';

export interface RequestContext {
  ip?: string;
  userAgent?: string;
  /** Resolved from Accept-Language; the sign-up default when the body has no locale. */
  locale?: Locale;
}

/**
 * New accounts one IP may make in 24 hours. A home, a campus or a mobile
 * carrier puts many people behind one address, so the default is generous;
 * guests are not counted at all (see `createGuest`).
 */
const maxSignupsPerIp24h = () =>
  Number(process.env.MAX_SIGNUPS_PER_IP_24H || 20);
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MINUTES = 15;

/** Holds the time of the last logout-everywhere; tokens issued before it are dead. */
export const sessionsRevokedKey = (userId: string) => `auth:revoked:${userId}`;

/** A guest's email sign-up, held until its code is confirmed. */
export const guestUpgradeKey = (userId: string) =>
  `auth:guest-upgrade:${userId}`;

interface PendingGuestUpgrade {
  email: string;
  normalizedEmail: string;
  /** bcrypt hash */
  password: string;
  name: string;
  locale: string;
  /** Set only when the request named one; the guest's own locale stays otherwise. */
  newLocale?: string;
  country?: string;
  signupSource?: string;
  otp: string;
}

const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  phone: true,
  name: true,
  username: true,
  avatarUrl: true,
  bio: true,
  locale: true,
  country: true,
  timezone: true,
  isAdmin: true,
  isSuperAdmin: true,
  isGuest: true,
  isEmailVerified: true,
  trustLevel: true,
  xp: true,
  coins: true,
  pushEnabled: true,
  leaguesEnabled: true,
  createdAt: true,
  subscription: {
    select: { planSlug: true, status: true, currentPeriodEnd: true },
  },
} satisfies Prisma.UserSelect;

type PublicUserRow = Prisma.UserGetPayload<{
  select: typeof PUBLIC_USER_SELECT;
}>;

const SOCIAL_SELECT = {
  id: true,
  locale: true,
  isEmailVerified: true,
  googleId: true,
  appleId: true,
  isGuest: true,
  isBanned: true,
  banReason: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private mailService: MailService,
    private auditService: AuditService,
    private featureFlags: FeatureFlagService,
    private turnstile: TurnstileService,
    private pow: PowService,
    private media: MediaService,
  ) {}

  // ─── Anti-abuse ───────────────────────────────────────────────────

  getPowChallenge() {
    const challenge = this.pow.createChallenge();
    return challenge ? { enabled: true, challenge } : { enabled: false };
  }

  private async assertSignupVelocity(ip?: string): Promise<void> {
    if (!ip) return;
    if (!this.featureFlags.isEnabled('signup_ip_velocity')) return;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const count = await this.prisma.signupAttempt.count({
      where: { ipHash: hashIp(ip), succeeded: true, createdAt: { gte: since } },
    });
    if (count >= maxSignupsPerIp24h()) {
      throw new ForbiddenException(coded('SIGNUP_VELOCITY'));
    }
  }

  private async recordSignupAttempt(
    normalized: string,
    succeeded: boolean,
    ip?: string,
  ): Promise<void> {
    if (!ip) return;
    try {
      await this.prisma.signupAttempt.create({
        data: { ipHash: hashIp(ip), normalizedEmail: normalized, succeeded },
      });
    } catch {
      // Telemetry must never block a signup.
    }
  }

  private assertNotDisposable(email: string): void {
    if (!this.featureFlags.isEnabled('signup_block_disposable')) return;
    if (isDisposableEmail(email)) {
      throw new BadRequestException(coded('DISPOSABLE_EMAIL'));
    }
  }

  private assertNotBanned(user: {
    isBanned: boolean;
    banReason: string | null;
  }): void {
    if (!user.isBanned) return;
    throw new ForbiddenException(
      user.banReason
        ? coded('ACCOUNT_SUSPENDED_REASON', { reason: user.banReason })
        : coded('ACCOUNT_SUSPENDED'),
    );
  }

  /**
   * A new account, or a guest becoming one, with an email, number, Google or
   * Apple id that a banned account signs in with. Said the way a ban is, so
   * the refusal names no other account.
   */
  private async assertIdentityNotBanned(src: IdentitySource): Promise<void> {
    if (await isIdentityBanned(this.prisma, src))
      throw new ForbiddenException(coded('ACCOUNT_SUSPENDED'));
  }

  /**
   * No mailbox to prove or to write to: a guest, a phone sign-up, a system or
   * staff account. The open email routes treat one as if it did not exist.
   */
  private hasNoMailbox(user: { email: string; isGuest: boolean }): boolean {
    return user.isGuest || isPlaceholderEmail(user.email);
  }

  // The signup OTP and the password-reset code share one attempt counter, so
  // a guesser cannot get twice the attempts by alternating between them.
  private assertCodeNotLocked(user: { otpLockedUntil: Date | null }): void {
    if (user.otpLockedUntil && user.otpLockedUntil > new Date()) {
      const mins = Math.ceil(
        (user.otpLockedUntil.getTime() - Date.now()) / 60000,
      );
      throw new ForbiddenException(coded('OTP_LOCKED', { mins }));
    }
  }

  private async countFailedCode(userId: string): Promise<void> {
    const { failedOtpAttempts } = await this.prisma.user.update({
      where: { id: userId },
      data: { failedOtpAttempts: { increment: 1 } },
      select: { failedOtpAttempts: true },
    });
    if (failedOtpAttempts >= OTP_MAX_ATTEMPTS) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          otpLockedUntil: new Date(Date.now() + OTP_LOCK_MINUTES * 60_000),
        },
      });
    }
  }

  // ─── Registration + OTP ───────────────────────────────────────────

  async register(dto: RegisterDto, ctx: RequestContext = {}) {
    const normalizedEmail = normalizeEmail(dto.email);

    if (!this.pow.verify(dto.powSolution)) {
      throw new BadRequestException(coded('POW_FAILED'));
    }
    if (!(await this.turnstile.verify(dto.turnstileToken, ctx.ip))) {
      throw new BadRequestException(coded('CAPTCHA_FAILED'));
    }
    this.assertNotDisposable(dto.email);
    await this.assertSignupVelocity(ctx.ip);

    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email: dto.email }, { normalizedEmail }] },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException(coded('EMAIL_ALREADY_REGISTERED'));
    await this.assertIdentityNotBanned({ email: dto.email });

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const otp = sixDigits();
    const locale = dto.locale ?? ctx.locale ?? DEFAULT_LOCALE;

    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        normalizedEmail,
        password: hashedPassword,
        locale,
        country: canonicalCountry(dto.country),
        signupSource: dto.signupSource,
        ageConfirmedAt: dto.ageConfirmed ? new Date() : null,
        emailVerificationToken: otp,
        emailVerificationExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
      select: { id: true, email: true, name: true },
    });

    await this.recordSignupAttempt(normalizedEmail, true, ctx.ip);
    runInBackground(
      this.mailService.sendOtpEmail(user.email, user.name, otp, locale),
      'mail.sendOtpEmail.register',
    );
    runInBackground(
      this.auditService.log({
        userId: user.id,
        action: 'user.register',
        resource: 'user',
        resourceId: user.id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.register',
    );

    return {
      message: t(locale, 'auth.registered'),
      email: user.email,
      requiresVerification: true,
    };
  }

  async verifyOtp(email: string, otp: string, ctx: RequestContext = {}) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // An account with no mailbox holds a placeholder address, and a guest's
    // follows from its public id, so this open route must not count attempts
    // against one.
    if (!user || this.hasNoMailbox(user))
      throw new BadRequestException(coded('OTP_INVALID'));

    this.assertCodeNotLocked(user);

    const valid =
      !!user.emailVerificationToken &&
      user.emailVerificationToken === otp &&
      !!user.emailVerificationExpiry &&
      user.emailVerificationExpiry >= new Date();

    if (!valid) {
      await this.countFailedCode(user.id);
      throw new BadRequestException(coded('OTP_INVALID'));
    }
    // Only once the code is proven: before it, the answer would tell anyone
    // holding an address whether its account is banned.
    this.assertNotBanned(user);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        isEmailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiry: null,
        failedOtpAttempts: 0,
        otpLockedUntil: null,
      },
    });

    runInBackground(
      this.mailService.sendWelcomeEmail(user.email, user.name, user.locale),
      'mail.sendWelcomeEmail.verify',
    );
    runInBackground(
      this.mailService.sendNewUserNotificationEmail({
        name: user.name,
        email: user.email,
        method: 'email',
      }),
      'mail.sendNewUserNotificationEmail',
    );
    runInBackground(
      this.auditService.log({
        userId: user.id,
        action: 'user.email_verified',
        resource: 'user',
        resourceId: user.id,
        ipAddress: ctx.ip,
      }),
      'audit.user.email_verified',
    );

    return this.session(user.id, true);
  }

  async resendOtp(email: string, locale?: unknown) {
    const generic = { message: t(locale, 'auth.otp_resent') };
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        locale: true,
        isGuest: true,
        isEmailVerified: true,
      },
    });
    if (!user || this.hasNoMailbox(user)) return generic;
    if (user.isEmailVerified)
      return { message: t(locale, 'auth.email_already_verified') };

    const otp = sixDigits();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: otp,
        emailVerificationExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    runInBackground(
      this.mailService.sendOtpEmail(user.email, user.name, otp, user.locale),
      'mail.sendOtpEmail.resend',
    );
    return generic;
  }

  // ─── Login / refresh ──────────────────────────────────────────────

  async login(dto: LoginDto, ctx: RequestContext = {}) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (!user || this.hasNoMailbox(user)) {
      throw new UnauthorizedException(coded('INVALID_CREDENTIALS'));
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new ForbiddenException(coded('ACCOUNT_LOCKED', { mins }));
    }

    const ok = await bcrypt.compare(dto.password, user.password);
    if (!ok) {
      const attempts = user.failedLoginAttempts + 1;
      const locked = attempts >= LOGIN_MAX_ATTEMPTS;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: attempts,
          ...(locked && {
            lockedUntil: new Date(Date.now() + LOGIN_LOCK_MINUTES * 60_000),
          }),
        },
      });
      runInBackground(
        this.auditService.log({
          userId: user.id,
          action: locked ? 'user.account_locked' : 'user.login_failed',
          resource: 'user',
          resourceId: user.id,
          ipAddress: ctx.ip,
        }),
        'audit.user.login_failed',
      );
      if (locked) {
        runInBackground(
          this.mailService.sendAccountLockedEmail(
            user.email,
            user.name,
            { attempts: LOGIN_MAX_ATTEMPTS, minutes: LOGIN_LOCK_MINUTES },
            user.locale,
          ),
          'mail.sendAccountLockedEmail',
        );
      }
      throw new UnauthorizedException(coded('INVALID_CREDENTIALS'));
    }
    this.assertNotBanned(user);

    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
      });
    }

    if (!user.isEmailVerified) {
      const otp = sixDigits();
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerificationToken: otp,
          emailVerificationExpiry: new Date(Date.now() + OTP_TTL_MS),
        },
      });
      runInBackground(
        this.mailService.sendOtpEmail(user.email, user.name, otp, user.locale),
        'mail.sendOtpEmail.loginUnverified',
      );
      return {
        requiresVerification: true,
        email: user.email,
        message: t(ctx.locale, 'auth.email_unverified_code_sent'),
      };
    }

    runInBackground(
      this.auditService.log({
        userId: user.id,
        action: 'user.login',
        resource: 'user',
        resourceId: user.id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.login',
    );
    return this.session(user.id, true);
  }

  async refreshToken(refreshToken: string) {
    let payload: {
      sub: string;
      email: string;
      typ?: string;
      jti?: string;
      exp?: number;
      iat?: number;
    };
    try {
      payload = await this.jwtService.verifyAsync(refreshToken);
    } catch {
      throw new UnauthorizedException(coded('REFRESH_INVALID'));
    }
    if (payload.typ !== 'refresh') {
      throw new UnauthorizedException(coded('REFRESH_NOT_REFRESH'));
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, isBanned: true, banReason: true },
    });
    if (!user) throw new UnauthorizedException(coded('UNAUTHORIZED'));
    // Before the sign-out checks: a ban also signs the account out, and the
    // app must learn it was banned, not merely signed out.
    this.assertNotBanned(user);
    if (
      payload.jti &&
      (await this.redis.client.exists(`auth:deny:${payload.jti}`))
    ) {
      throw new UnauthorizedException(coded('REFRESH_REVOKED'));
    }
    const revokedAt = Number(
      (await this.redis.client.get(sessionsRevokedKey(payload.sub))) ?? 0,
    );
    if (revokedAt && (payload.iat ?? 0) * 1000 < revokedAt) {
      throw new UnauthorizedException(coded('SESSION_SIGNED_OUT'));
    }
    // Rotation: the token just used can never be used again.
    if (payload.jti) await this.denylist(payload.jti, payload.exp);
    return this.session(user.id, false);
  }

  private async denylist(jti: string, exp?: number) {
    const ttl = Math.max(60, (exp ?? 0) - Math.floor(Date.now() / 1000));
    await this.redis.client.set(`auth:deny:${jti}`, '1', 'EX', ttl);
  }

  /** Revoke one refresh token, or every token (access and refresh) issued so far. */
  async logout(userId: string, refreshToken?: string, everywhere = false) {
    if (refreshToken) {
      try {
        const payload = this.jwtService.decode<{
          sub?: string;
          jti?: string;
          exp?: number;
        } | null>(refreshToken);
        if (payload?.sub === userId && payload.jti) {
          await this.denylist(payload.jti, payload.exp);
        }
      } catch {
        // A malformed token has nothing to revoke.
      }
    }
    if (everywhere) {
      const refreshDays = 45 * 24 * 3600;
      await this.redis.client.set(
        sessionsRevokedKey(userId),
        String(Date.now()),
        'EX',
        refreshDays,
      );
    }
    runInBackground(
      this.auditService.log({
        userId,
        action: everywhere ? 'user.logout_all' : 'user.logout',
        resource: 'user',
        resourceId: userId,
      }),
      'audit.user.logout',
    );
    return { loggedOut: true, everywhere };
  }

  // ─── Guest sessions ───────────────────────────────────────────────

  async createGuest(dto: GuestDto, ctx: RequestContext = {}) {
    if (!this.featureFlags.isEnabled('guest_play')) {
      throw new ForbiddenException(coded('GUEST_PLAY_OFF'));
    }
    // No IP limit here: a table of friends on one Wi-Fi all start as guests.
    // The limit applies when a guest becomes an account; the route's own
    // throttle bounds how fast guests can be made.
    const id = crypto.randomUUID();
    const email = `guest+${id}@guest.invalid`;
    const locale = dto.locale ?? ctx.locale ?? DEFAULT_LOCALE;
    // A number keeps two unnamed guests at one table apart.
    const unnamed = `${locale.startsWith('ar') ? 'ضيف' : 'Guest'} ${crypto.randomInt(1000, 10000)}`;
    const user = await this.prisma.user.create({
      data: {
        id,
        email,
        normalizedEmail: email,
        password: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
        name: dto.name?.trim() || unnamed,
        locale,
        country: canonicalCountry(dto.country),
        isGuest: true,
        isEmailVerified: true,
      },
      select: { id: true },
    });
    return this.session(user.id, true);
  }

  // ─── Guest → email account ────────────────────────────────────────
  //
  // The guest row is untouched until the code is confirmed, so an abandoned
  // attempt leaves nothing behind and never reserves the email.

  private assertGuest(user: { isGuest: boolean }): void {
    if (!user.isGuest) throw new ForbiddenException(coded('NOT_A_GUEST'));
  }

  private async pendingGuestUpgrade(
    userId: string,
  ): Promise<PendingGuestUpgrade | null> {
    const raw = await this.redis.client.get(guestUpgradeKey(userId));
    return raw ? (JSON.parse(raw) as PendingGuestUpgrade) : null;
  }

  private async holdGuestUpgrade(
    userId: string,
    pending: PendingGuestUpgrade,
  ): Promise<void> {
    await this.redis.client.set(
      guestUpgradeKey(userId),
      JSON.stringify(pending),
      'EX',
      OTP_TTL_MS / 1000,
    );
  }

  async requestGuestUpgrade(
    user: { id: string; isGuest: boolean; locale: string },
    dto: GuestUpgradeDto,
    ctx: RequestContext = {},
  ) {
    this.assertGuest(user);
    this.assertNotDisposable(dto.email);
    await this.assertSignupVelocity(ctx.ip);
    const normalizedEmail = normalizeEmail(dto.email);
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email: dto.email }, { normalizedEmail }] },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException(coded('EMAIL_ALREADY_REGISTERED'));
    await this.assertIdentityNotBanned({ email: dto.email });

    const otp = sixDigits();
    const locale = dto.locale ?? ctx.locale ?? user.locale;
    await this.holdGuestUpgrade(user.id, {
      email: dto.email,
      normalizedEmail,
      password: await bcrypt.hash(dto.password, 12),
      name: dto.name,
      locale,
      newLocale: dto.locale,
      country: canonicalCountry(dto.country),
      signupSource: dto.signupSource,
      otp,
    });
    runInBackground(
      this.mailService.sendOtpEmail(dto.email, dto.name, otp, locale),
      'mail.sendOtpEmail.guestUpgrade',
    );
    return {
      message: t(locale, 'auth.registered'),
      email: dto.email,
      requiresVerification: true,
    };
  }

  async resendGuestUpgrade(
    user: { id: string; isGuest: boolean },
    locale?: unknown,
  ) {
    this.assertGuest(user);
    const generic = { message: t(locale, 'auth.otp_resent') };
    const pending = await this.pendingGuestUpgrade(user.id);
    if (!pending) return generic;
    pending.otp = sixDigits();
    await this.holdGuestUpgrade(user.id, pending);
    runInBackground(
      this.mailService.sendOtpEmail(
        pending.email,
        pending.name,
        pending.otp,
        pending.locale,
      ),
      'mail.sendOtpEmail.guestUpgradeResend',
    );
    return generic;
  }

  async confirmGuestUpgrade(
    userId: string,
    otp: string,
    ctx: RequestContext = {},
  ) {
    const guest = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isGuest: true, otpLockedUntil: true },
    });
    if (!guest?.isGuest) throw new ForbiddenException(coded('NOT_A_GUEST'));
    this.assertCodeNotLocked(guest);

    const pending = await this.pendingGuestUpgrade(userId);
    if (!pending || pending.otp !== otp) {
      await this.countFailedCode(userId);
      throw new BadRequestException(coded('OTP_INVALID'));
    }

    try {
      await this.prisma.user.update({
        where: { id: userId, isGuest: true },
        data: {
          email: pending.email,
          normalizedEmail: pending.normalizedEmail,
          password: pending.password,
          name: pending.name,
          ...(pending.newLocale && { locale: pending.newLocale }),
          ...(pending.country && { country: pending.country }),
          ...(pending.signupSource && { signupSource: pending.signupSource }),
          ageConfirmedAt: new Date(),
          isGuest: false,
          isEmailVerified: true,
          failedOtpAttempts: 0,
          otpLockedUntil: null,
        },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      // Someone registered the email while the code was in the inbox.
      if (code === 'P2002') {
        await this.redis.client.del(guestUpgradeKey(userId));
        throw new ConflictException(coded('EMAIL_ALREADY_REGISTERED'));
      }
      if (code === 'P2025') throw new ForbiddenException(coded('NOT_A_GUEST'));
      throw err;
    }
    await this.redis.client.del(guestUpgradeKey(userId));
    await this.recordSignupAttempt(pending.normalizedEmail, true, ctx.ip);

    runInBackground(
      this.mailService.sendWelcomeEmail(
        pending.email,
        pending.name,
        pending.locale,
      ),
      'mail.sendWelcomeEmail.guestUpgrade',
    );
    runInBackground(
      this.mailService.sendNewUserNotificationEmail({
        name: pending.name,
        email: pending.email,
        method: 'email',
      }),
      'mail.sendNewUserNotificationEmail',
    );
    runInBackground(
      this.auditService.log({
        userId,
        action: 'user.register',
        resource: 'user',
        resourceId: userId,
        metadata: { method: 'email', guestUpgrade: true },
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.guest_upgrade',
    );

    return this.session(userId, true);
  }

  // ─── Social sign-in ───────────────────────────────────────────────

  async googleLogin(
    profile: { email: string; name: string; googleId: string },
    ctx: RequestContext = {},
    guestUserId?: string,
    ageConfirmed?: boolean,
  ) {
    return this.socialLogin(
      {
        email: profile.email,
        name: profile.name,
        providerField: 'googleId',
        providerId: profile.googleId,
        method: 'google',
      },
      ctx,
      guestUserId,
      ageConfirmed,
    );
  }

  async appleLogin(
    profile: { email: string; name: string; appleId: string },
    ctx: RequestContext = {},
    guestUserId?: string,
    ageConfirmed?: boolean,
  ) {
    return this.socialLogin(
      {
        email: profile.email,
        name: profile.name,
        providerField: 'appleId',
        providerId: profile.appleId,
        method: 'apple',
      },
      ctx,
      guestUserId,
      ageConfirmed,
    );
  }

  private async socialLogin(
    p: {
      email: string;
      name: string;
      providerField: 'googleId' | 'appleId';
      providerId: string;
      method: 'google' | 'apple';
    },
    ctx: RequestContext,
    guestUserId?: string,
    ageConfirmed?: boolean,
  ) {
    p = { ...p, email: accountEmail(p.email) };
    const normalizedEmail = normalizeEmail(p.email);
    const providerWhere =
      p.providerField === 'googleId'
        ? { googleId: p.providerId }
        : { appleId: p.providerId };

    // The provider's id is who the user is: the email on a token can change,
    // be a relay address, or be missing for a user the provider already knows.
    let user = await this.prisma.user.findFirst({
      where: providerWhere,
      select: SOCIAL_SELECT,
    });
    if (!user) {
      if (!p.email) throw new BadRequestException(coded('SOCIAL_NO_EMAIL'));
      user = await this.prisma.user.findFirst({
        where: { OR: [{ normalizedEmail }, { email: p.email }] },
        select: SOCIAL_SELECT,
      });
    }

    let isNewUser = false;

    if (!user) {
      this.assertNotDisposable(p.email);
      await this.assertIdentityNotBanned({
        email: p.email,
        [p.providerField]: p.providerId,
      });

      // A guest who signs in keeps their id: progress, friends and rooms stay.
      const guest = guestUserId
        ? await this.prisma.user.findFirst({
            where: { id: guestUserId, isGuest: true },
            select: { id: true, isBanned: true, banReason: true },
          })
        : null;

      await this.assertSignupVelocity(ctx.ip);
      if (guest) {
        this.assertNotBanned(guest);
        user = await this.prisma.user.update({
          where: { id: guest.id },
          data: {
            email: p.email,
            normalizedEmail,
            name: p.name || p.email.split('@')[0],
            ...providerWhere,
            isGuest: false,
            isEmailVerified: true,
            ...(ageConfirmed && { ageConfirmedAt: new Date() }),
          },
          select: SOCIAL_SELECT,
        });
        isNewUser = true;
      } else {
        isNewUser = true;
        user = await this.prisma.user.create({
          data: {
            name: p.name || p.email.split('@')[0],
            email: p.email,
            normalizedEmail,
            ...providerWhere,
            password: await bcrypt.hash(
              crypto.randomBytes(32).toString('hex'),
              10,
            ),
            locale: ctx.locale ?? DEFAULT_LOCALE,
            isEmailVerified: true,
            ...(ageConfirmed && { ageConfirmedAt: new Date() }),
          },
          select: SOCIAL_SELECT,
        });
      }
      await this.recordSignupAttempt(normalizedEmail, true, ctx.ip);

      runInBackground(
        this.mailService.sendWelcomeEmail(
          p.email,
          p.name || 'there',
          user.locale,
        ),
        `mail.sendWelcomeEmail.${p.method}`,
      );
      runInBackground(
        this.mailService.sendNewUserNotificationEmail({
          name: p.name,
          email: p.email,
          method: p.method,
        }),
        'mail.sendNewUserNotificationEmail',
      );
    } else {
      this.assertNotBanned(user);
      // An unconfirmed email sign-up may have been made by someone else with
      // this address. The provider has just proven who owns it, so the
      // password typed at that sign-up must stop working.
      if (!user.isEmailVerified) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            isEmailVerified: true,
            password: await bcrypt.hash(
              crypto.randomBytes(32).toString('hex'),
              10,
            ),
          },
        });
      }
      if (!user[p.providerField]) {
        try {
          await this.prisma.user.update({
            where: { id: user.id },
            data: providerWhere,
          });
        } catch {
          // A provider-id clash is not expected; proceed with login.
        }
      }
    }

    runInBackground(
      this.auditService.log({
        userId: user.id,
        action: isNewUser ? 'user.register' : 'user.login',
        resource: 'user',
        resourceId: user.id,
        metadata: { method: p.method },
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.social',
    );

    const session = await this.session(user.id, true);
    return { ...session, isNewUser };
  }

  // ─── Phone sign-in ────────────────────────────────────────────────

  /**
   * Signs in the account that owns a number, or makes one. The caller has
   * already proven the number with a code (`PhoneAuthService.verify`).
   */
  async phoneLogin(
    p: {
      /** E.164. */
      phone: string;
      /** ISO 3166-1 alpha-2 region of the number. */
      country: string;
      name?: string;
      signupSource?: string;
    },
    ctx: RequestContext = {},
    guestUserId?: string,
  ) {
    let user = await this.prisma.user.findUnique({
      where: { phone: p.phone },
      select: SOCIAL_SELECT,
    });
    const isNewUser = !user;
    let carriedGuest = false;

    if (!user) {
      await this.assertIdentityNotBanned({ phone: p.phone });
      // A guest who signs in keeps their id: progress, friends and rooms stay.
      const guest = guestUserId
        ? await this.prisma.user.findFirst({
            where: { id: guestUserId, isGuest: true },
            select: { id: true, name: true, isBanned: true, banReason: true },
          })
        : null;

      await this.assertSignupVelocity(ctx.ip);
      const locale = ctx.locale ?? DEFAULT_LOCALE;
      // A number keeps two unnamed players apart, as it does for guests.
      const unnamed = `${locale.startsWith('ar') ? 'لاعب' : 'Player'} ${crypto.randomInt(1000, 10000)}`;
      const name = p.name?.trim() || guest?.name || unnamed;
      // Also replaces a guest's placeholder, which follows from its public id.
      const email = phonePlaceholderEmail();
      if (guest) {
        this.assertNotBanned(guest);
        carriedGuest = true;
        user = await this.prisma.user.update({
          where: { id: guest.id },
          data: {
            phone: p.phone,
            email,
            normalizedEmail: email,
            name,
            ...(p.signupSource && { signupSource: p.signupSource }),
            isGuest: false,
            isEmailVerified: true,
            ageConfirmedAt: new Date(),
          },
          select: SOCIAL_SELECT,
        });
      } else {
        user = await this.prisma.user.create({
          data: {
            name,
            phone: p.phone,
            email,
            normalizedEmail: email,
            password: await bcrypt.hash(
              crypto.randomBytes(32).toString('hex'),
              10,
            ),
            locale,
            country: p.country,
            signupSource: p.signupSource,
            isEmailVerified: true,
            ageConfirmedAt: new Date(),
          },
          select: SOCIAL_SELECT,
        });
      }
      await this.recordSignupAttempt(
        `phone:${phoneHash(p.phone)}`,
        true,
        ctx.ip,
      );
      runInBackground(
        this.mailService.sendNewUserNotificationEmail({
          name,
          phone: maskPhone(p.phone),
          method: 'phone',
        }),
        'mail.sendNewUserNotificationEmail',
      );
    } else {
      this.assertNotBanned(user);
    }

    runInBackground(
      this.auditService.log({
        userId: user.id,
        action: isNewUser ? 'user.register' : 'user.login',
        resource: 'user',
        resourceId: user.id,
        metadata: {
          method: 'phone',
          ...(carriedGuest && { guestUpgrade: true }),
        },
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.phone',
    );

    const session = await this.session(user.id, true);
    return { ...session, isNewUser };
  }

  // ─── Password reset (code based, no web link) ─────────────────────

  async forgotPassword(email: string, locale?: unknown) {
    const generic = { message: t(locale, 'auth.reset_code_sent') };
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        locale: true,
        isGuest: true,
      },
    });
    if (!user || this.hasNoMailbox(user)) return generic;
    const code = sixDigits();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetToken: code,
        passwordResetExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    runInBackground(
      this.mailService.sendPasswordResetCodeEmail(
        user.email,
        user.name,
        code,
        user.locale,
      ),
      'mail.sendPasswordResetCodeEmail',
    );
    return generic;
  }

  async resetPassword(
    email: string,
    code: string,
    newPassword: string,
    locale?: unknown,
  ) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || this.hasNoMailbox(user))
      throw new BadRequestException(coded('OTP_INVALID'));
    this.assertCodeNotLocked(user);

    const valid =
      !!user.passwordResetToken &&
      user.passwordResetToken === code &&
      !!user.passwordResetExpiry &&
      user.passwordResetExpiry >= new Date();
    if (!valid) {
      await this.countFailedCode(user.id);
      throw new BadRequestException(coded('OTP_INVALID'));
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: await bcrypt.hash(newPassword, 12),
        passwordResetToken: null,
        passwordResetExpiry: null,
        failedOtpAttempts: 0,
        otpLockedUntil: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
        isEmailVerified: true,
      },
    });
    runInBackground(
      this.mailService.sendPasswordChangedEmail(
        user.email,
        user.name,
        user.locale,
      ),
      'mail.sendPasswordChangedEmail',
    );
    return { message: t(locale, 'auth.password_updated') };
  }

  // ─── Profile ──────────────────────────────────────────────────────

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PUBLIC_USER_SELECT,
    });
    if (!user) throw new UnauthorizedException(coded('UNAUTHORIZED'));
    return this.toPublicUser(user);
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.username) {
      const taken = await this.prisma.user.findFirst({
        where: { username: dto.username, NOT: { id: userId } },
        select: { id: true },
      });
      if (taken) throw new ConflictException(coded('USERNAME_TAKEN'));
    }
    const avatar = await this.avatarPatch(userId, dto);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.username !== undefined && { username: dto.username }),
        ...avatar?.data,
        ...(dto.bio !== undefined && { bio: dto.bio }),
        ...(dto.locale !== undefined && { locale: dto.locale }),
        ...(dto.country !== undefined && {
          country: dto.country ? canonicalCountry(dto.country) : null,
        }),
        ...(dto.timezone !== undefined && { timezone: dto.timezone }),
        ...(dto.pushEnabled !== undefined && { pushEnabled: dto.pushEnabled }),
        ...(dto.leaguesEnabled !== undefined && {
          leaguesEnabled: dto.leaguesEnabled,
        }),
      },
      select: PUBLIC_USER_SELECT,
    });
    if (avatar?.replaced) {
      runInBackground(
        this.media.remove(userId, avatar.replaced),
        'media.removeOldAvatar',
      );
    }
    return this.toPublicUser(user);
  }

  /**
   * The picture columns to write, and the asset the new value replaces. A
   * picture is always an uploaded asset, so nothing unmoderated reaches the
   * players who see it.
   */
  private async avatarPatch(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<{
    data: { avatarMediaId: string | null; avatarUrl: string | null };
    replaced: string | null;
  } | null> {
    const clear = dto.avatarMediaId === null || dto.avatarUrl === null;
    if (!dto.avatarMediaId && !clear) return null;
    if (dto.avatarMediaId)
      await this.media.assertAvatarAsset(userId, dto.avatarMediaId);
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatarMediaId: true },
    });
    const next = dto.avatarMediaId ?? null;
    const previous = current?.avatarMediaId ?? null;
    return {
      data: {
        avatarMediaId: next,
        avatarUrl: next ? this.media.avatarUrl(next) : null,
      },
      replaced: previous && previous !== next ? previous : null,
    };
  }

  /**
   * A room is deleted with its host. Someone running another player's pinned
   * room while its owner is away must not take it along: the next player in it
   * takes over, or the owner when nobody is.
   */
  private async leavePinnedRooms(userId: string) {
    const rooms = await this.prisma.room.findMany({
      where: {
        hostUserId: userId,
        pinnedById: { not: null },
        NOT: { pinnedById: userId },
      },
      select: {
        id: true,
        pinnedById: true,
        members: {
          where: { leftAt: null, userId: { not: userId } },
          orderBy: { joinedAt: 'asc' },
          select: { userId: true, role: true },
        },
      },
    });
    for (const room of rooms ?? []) {
      const next =
        room.members.find((m) => m.role !== 'SPECTATOR') ?? room.members[0];
      await this.prisma.$transaction([
        this.prisma.room.update({
          where: { id: room.id },
          data: { hostUserId: next?.userId ?? room.pinnedById! },
        }),
        this.prisma.roomMember.updateMany({
          where: { roomId: room.id, userId: next?.userId ?? '' },
          data: { role: 'HOST' },
        }),
      ]);
    }
  }

  /**
   * `apple` is what became of the account's Sign in with Apple, decided
   * before this is called (`AppleAccountService.revokeForDeletion`).
   */
  async deleteAccount(
    userId: string,
    ctx: RequestContext = {},
    apple: AppleRevocation | null = null,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        phone: true,
        name: true,
        locale: true,
        isGuest: true,
      },
    });
    if (!user) throw new UnauthorizedException(coded('UNAUTHORIZED'));
    const mailbox = user.isGuest ? null : realEmail(user.email);

    if (!user.isGuest) {
      const hash =
        !mailbox && user.phone ? phoneHash(user.phone) : emailHash(user.email);
      await this.prisma.identityTombstone.upsert({
        where: { emailHash: hash },
        update: {
          deleteCount: { increment: 1 },
          lastDeletedAt: new Date(),
          lastIpHash: ctx.ip ? hashIp(ctx.ip) : undefined,
        },
        create: {
          emailHash: hash,
          deleteCount: 1,
          lastIpHash: ctx.ip ? hashIp(ctx.ip) : undefined,
        },
      });
    }

    await this.leavePinnedRooms(userId);
    await this.prisma.user.delete({ where: { id: userId } });

    runInBackground(
      this.auditService.log({
        action: 'user.deleted',
        resource: 'user',
        resourceId: userId,
        ...(apple && { metadata: { apple } }),
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.deleted',
    );
    if (mailbox) {
      runInBackground(
        this.mailService.sendAccountDeletedEmail(
          mailbox,
          user.name,
          user.locale,
        ),
        'mail.sendAccountDeletedEmail',
      );
    }
    return { deleted: true };
  }

  // ─── Sessions ─────────────────────────────────────────────────────

  private toPublicUser(user: PublicUserRow) {
    return {
      ...user,
      email: user.isGuest ? null : realEmail(user.email),
      subscription: user.subscription
        ? {
            planSlug: user.subscription.planSlug,
            status: user.subscription.status,
            currentPeriodEnd: user.subscription.currentPeriodEnd,
          }
        : null,
    };
  }

  private async session(userId: string, stampLogin: boolean) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PUBLIC_USER_SELECT,
    });
    if (!user) throw new UnauthorizedException(coded('UNAUTHORIZED'));
    const tokens = await this.generateTokens(user.id, user.email);
    if (stampLogin) {
      runInBackground(
        this.prisma.user.update({
          where: { id: userId },
          data: { lastLoginAt: new Date(), lastSeenAt: new Date() },
        }),
        'auth.stampLastLogin',
      );
    }
    return { user: this.toPublicUser(user), ...tokens };
  }

  private async generateTokens(userId: string, email: string) {
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { sub: userId, email, typ: 'access' },
        { expiresIn: this.configService.get('JWT_EXPIRATION', '6h') },
      ),
      this.jwtService.signAsync(
        { sub: userId, email, typ: 'refresh', jti: crypto.randomUUID() },
        { expiresIn: this.configService.get('JWT_REFRESH_EXPIRATION', '30d') },
      ),
    ]);
    return { accessToken, refreshToken };
  }
}
