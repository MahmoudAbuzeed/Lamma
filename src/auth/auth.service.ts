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
import { emailHash, hashIp } from '../common/utils/hash';
import { isDisposableEmail } from '../common/utils/disposable-email';
import { DEFAULT_LOCALE } from '../common/constants/locales';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { GuestDto } from './dto/guest.dto';

export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

const MAX_SIGNUPS_PER_IP_24H = Number(process.env.MAX_SIGNUPS_PER_IP_24H || 5);
const OTP_MAX_ATTEMPTS = 5;
const OTP_LOCK_MINUTES = 15;
const OTP_TTL_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MINUTES = 15;

const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  username: true,
  avatarUrl: true,
  bio: true,
  locale: true,
  country: true,
  timezone: true,
  isAdmin: true,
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
  isEmailVerified: true,
  googleId: true,
  appleId: true,
  isGuest: true,
} satisfies Prisma.UserSelect;

function sixDigits(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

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
    if (count >= MAX_SIGNUPS_PER_IP_24H) {
      throw new ForbiddenException(
        'Too many accounts have been created from this network recently. Please try again later.',
      );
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
      throw new BadRequestException(
        'Please sign up with a permanent email address.',
      );
    }
  }

  // ─── Registration + OTP ───────────────────────────────────────────

  async register(dto: RegisterDto, ctx: RequestContext = {}) {
    const normalizedEmail = normalizeEmail(dto.email);

    if (!this.pow.verify(dto.powSolution)) {
      throw new BadRequestException(
        'Verification failed. Please retry the challenge.',
      );
    }
    if (!(await this.turnstile.verify(dto.turnstileToken, ctx.ip))) {
      throw new BadRequestException('CAPTCHA verification failed.');
    }
    this.assertNotDisposable(dto.email);
    await this.assertSignupVelocity(ctx.ip);

    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email: dto.email }, { normalizedEmail }] },
      select: { id: true },
    });
    if (existing) throw new ConflictException('Email already registered');

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const otp = sixDigits();

    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        normalizedEmail,
        password: hashedPassword,
        locale: dto.locale ?? DEFAULT_LOCALE,
        country: dto.country?.toUpperCase(),
        signupSource: dto.signupSource,
        ageConfirmedAt: dto.ageConfirmed ? new Date() : null,
        emailVerificationToken: otp,
        emailVerificationExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
      select: { id: true, email: true, name: true },
    });

    await this.recordSignupAttempt(normalizedEmail, true, ctx.ip);
    runInBackground(
      this.mailService.sendOtpEmail(user.email, user.name, otp),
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
      message:
        'Registration successful. Verify your email with the code we sent.',
      email: user.email,
      requiresVerification: true,
    };
  }

  async verifyOtp(email: string, otp: string, ctx: RequestContext = {}) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) throw new BadRequestException('Invalid or expired code');

    if (user.otpLockedUntil && user.otpLockedUntil > new Date()) {
      const mins = Math.ceil(
        (user.otpLockedUntil.getTime() - Date.now()) / 60000,
      );
      throw new ForbiddenException(
        `Too many incorrect codes. Try again in ${mins} minute(s).`,
      );
    }

    const valid =
      !!user.emailVerificationToken &&
      user.emailVerificationToken === otp &&
      !!user.emailVerificationExpiry &&
      user.emailVerificationExpiry >= new Date();

    if (!valid) {
      const attempts = user.failedOtpAttempts + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedOtpAttempts: attempts,
          ...(attempts >= OTP_MAX_ATTEMPTS && {
            otpLockedUntil: new Date(Date.now() + OTP_LOCK_MINUTES * 60_000),
          }),
        },
      });
      throw new BadRequestException('Invalid or expired code');
    }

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
      this.mailService.sendWelcomeEmail(user.email, user.name),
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

  async resendOtp(email: string) {
    const generic = {
      message: 'If an account exists, a new code has been sent.',
    };
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, isEmailVerified: true },
    });
    if (!user) return generic;
    if (user.isEmailVerified) return { message: 'Email is already verified' };

    const otp = sixDigits();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: otp,
        emailVerificationExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    runInBackground(
      this.mailService.sendOtpEmail(user.email, user.name, otp),
      'mail.sendOtpEmail.resend',
    );
    return generic;
  }

  // ─── Login / refresh ──────────────────────────────────────────────

  async login(dto: LoginDto, ctx: RequestContext = {}) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (!user || user.isGuest) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new ForbiddenException(
        `Account locked. Try again after ${mins} minute(s).`,
      );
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
          this.mailService.sendAccountLockedEmail(user.email, user.name),
          'mail.sendAccountLockedEmail',
        );
      }
      throw new UnauthorizedException('Invalid credentials');
    }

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
        this.mailService.sendOtpEmail(user.email, user.name, otp),
        'mail.sendOtpEmail.loginUnverified',
      );
      return {
        requiresVerification: true,
        email: user.email,
        message: 'Email not verified. A new code has been sent.',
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
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.typ !== 'refresh') {
      throw new UnauthorizedException('Not a refresh token');
    }
    if (
      payload.jti &&
      (await this.redis.client.exists(`auth:deny:${payload.jti}`))
    ) {
      throw new UnauthorizedException('Refresh token was revoked');
    }
    const revokedAt = Number(
      (await this.redis.client.get(`auth:revoked:${payload.sub}`)) ?? 0,
    );
    if (revokedAt && (payload.iat ?? 0) * 1000 < revokedAt) {
      throw new UnauthorizedException('Session was signed out');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, isBanned: true },
    });
    if (!user || user.isBanned) throw new UnauthorizedException();
    // Rotation: the token just used can never be used again.
    if (payload.jti) await this.denylist(payload.jti, payload.exp);
    return this.session(user.id, false);
  }

  private async denylist(jti: string, exp?: number) {
    const ttl = Math.max(60, (exp ?? 0) - Math.floor(Date.now() / 1000));
    await this.redis.client.set(`auth:deny:${jti}`, '1', 'EX', ttl);
  }

  /** Revoke one refresh token, or every refresh token issued so far. */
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
        `auth:revoked:${userId}`,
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
      throw new ForbiddenException('Guest play is disabled');
    }
    await this.assertSignupVelocity(ctx.ip);
    const id = crypto.randomUUID();
    const email = `guest+${id}@guest.invalid`;
    const user = await this.prisma.user.create({
      data: {
        id,
        email,
        normalizedEmail: email,
        password: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
        name: dto.name?.trim() || 'Guest',
        locale: dto.locale ?? DEFAULT_LOCALE,
        country: dto.country?.toUpperCase(),
        isGuest: true,
        isEmailVerified: true,
      },
      select: { id: true },
    });
    await this.recordSignupAttempt(email, true, ctx.ip);
    return this.session(user.id, true);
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
    if (!p.email) throw new BadRequestException('Account has no email');
    const normalizedEmail = normalizeEmail(p.email);
    const providerWhere =
      p.providerField === 'googleId'
        ? { googleId: p.providerId }
        : { appleId: p.providerId };

    let user = await this.prisma.user.findFirst({
      where: {
        OR: [providerWhere, { normalizedEmail }, { email: p.email }],
      },
      select: SOCIAL_SELECT,
    });

    let isNewUser = false;

    if (!user) {
      this.assertNotDisposable(p.email);

      // A guest who signs in keeps their id: progress, friends and rooms stay.
      const guest = guestUserId
        ? await this.prisma.user.findFirst({
            where: { id: guestUserId, isGuest: true },
            select: { id: true },
          })
        : null;

      if (guest) {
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
        await this.assertSignupVelocity(ctx.ip);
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
            isEmailVerified: true,
            ...(ageConfirmed && { ageConfirmedAt: new Date() }),
          },
          select: SOCIAL_SELECT,
        });
        await this.recordSignupAttempt(normalizedEmail, true, ctx.ip);
      }

      runInBackground(
        this.mailService.sendWelcomeEmail(p.email, p.name || 'there'),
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
      const patch: {
        isEmailVerified?: boolean;
        googleId?: string;
        appleId?: string;
      } = {};
      if (!user.isEmailVerified) patch.isEmailVerified = true;
      if (!user[p.providerField]) Object.assign(patch, providerWhere);
      if (Object.keys(patch).length > 0) {
        try {
          await this.prisma.user.update({
            where: { id: user.id },
            data: patch,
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

  // ─── Password reset (code based, no web link) ─────────────────────

  async forgotPassword(email: string) {
    const generic = {
      message: 'If an account exists, a reset code has been sent.',
    };
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, isGuest: true },
    });
    if (!user || user.isGuest) return generic;
    const code = sixDigits();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetToken: code,
        passwordResetExpiry: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    runInBackground(
      this.mailService.sendPasswordResetCodeEmail(user.email, user.name, code),
      'mail.sendPasswordResetCodeEmail',
    );
    return generic;
  }

  async resetPassword(email: string, code: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    const valid =
      user &&
      !user.isGuest &&
      user.passwordResetToken === code &&
      user.passwordResetExpiry &&
      user.passwordResetExpiry >= new Date();
    if (!valid) throw new BadRequestException('Invalid or expired code');

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: await bcrypt.hash(newPassword, 12),
        passwordResetToken: null,
        passwordResetExpiry: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
        isEmailVerified: true,
      },
    });
    runInBackground(
      this.mailService.sendPasswordChangedEmail(user.email, user.name),
      'mail.sendPasswordChangedEmail',
    );
    return { message: 'Password updated' };
  }

  // ─── Profile ──────────────────────────────────────────────────────

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PUBLIC_USER_SELECT,
    });
    if (!user) throw new UnauthorizedException();
    return this.toPublicUser(user);
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.username) {
      const taken = await this.prisma.user.findFirst({
        where: { username: dto.username, NOT: { id: userId } },
        select: { id: true },
      });
      if (taken) throw new ConflictException('Username is taken');
    }
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.username !== undefined && { username: dto.username }),
        ...(dto.avatarUrl !== undefined && { avatarUrl: dto.avatarUrl }),
        ...(dto.bio !== undefined && { bio: dto.bio }),
        ...(dto.locale !== undefined && { locale: dto.locale }),
        ...(dto.country !== undefined && {
          country: dto.country ? dto.country.toUpperCase() : null,
        }),
        ...(dto.timezone !== undefined && { timezone: dto.timezone }),
        ...(dto.pushEnabled !== undefined && { pushEnabled: dto.pushEnabled }),
        ...(dto.leaguesEnabled !== undefined && {
          leaguesEnabled: dto.leaguesEnabled,
        }),
      },
      select: PUBLIC_USER_SELECT,
    });
    return this.toPublicUser(user);
  }

  async deleteAccount(userId: string, ctx: RequestContext = {}) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, isGuest: true },
    });
    if (!user) throw new UnauthorizedException();

    if (!user.isGuest) {
      const hash = emailHash(user.email);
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

    await this.prisma.user.delete({ where: { id: userId } });

    runInBackground(
      this.auditService.log({
        action: 'user.deleted',
        resource: 'user',
        resourceId: userId,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      }),
      'audit.user.deleted',
    );
    if (!user.isGuest) {
      runInBackground(
        this.mailService.sendAccountDeletedEmail(user.email, user.name),
        'mail.sendAccountDeletedEmail',
      );
    }
    return { deleted: true };
  }

  // ─── Sessions ─────────────────────────────────────────────────────

  private toPublicUser(user: PublicUserRow) {
    return {
      ...user,
      email: user.isGuest ? null : user.email,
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
    if (!user) throw new UnauthorizedException();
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
