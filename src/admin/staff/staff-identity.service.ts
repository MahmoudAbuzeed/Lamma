import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { coded } from '../../i18n';
import type { ArchitectoAdminClaims } from './architecto-admin.verifier';
import {
  ARCHITECTO_PROVIDER,
  STAFF_EMAIL_DOMAIN,
  STAFF_SIGNUP_SOURCE,
} from './staff.constants';

/** lastSeenAt is written at most this often, not on every admin request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const NAME_MAX = 80;

const LINK_SELECT = {
  id: true,
  email: true,
  lastSeenAt: true,
  user: {
    select: {
      id: true,
      email: true,
      name: true,
      isAdmin: true,
      isGuest: true,
      isBanned: true,
      banReason: true,
      locale: true,
      trustLevel: true,
    },
  },
} satisfies Prisma.StaffIdentitySelect;

type Link = Prisma.StaffIdentityGetPayload<{ select: typeof LINK_SELECT }>;

/** Staff users' handles and addresses derive from the provider's subject. */
export function staffHandle(subject: string): {
  username: string;
  email: string;
} {
  const digest = createHash('sha256')
    .update(`${ARCHITECTO_PROVIDER}:${subject}`)
    .digest('hex');
  return {
    username: `staff_${digest.slice(0, 10)}`,
    email: `${ARCHITECTO_PROVIDER}-${digest.slice(0, 24)}@${STAFF_EMAIL_DOMAIN}`,
  };
}

/**
 * Maps an Architecto admin to its own Lamma user, created on first use:
 * an admin with a password nobody knows, so it can never sign into the app.
 */
@Injectable()
export class StaffIdentityService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(claims: ArchitectoAdminClaims): Promise<AuthUser> {
    const link = (await this.find(claims.sub)) ?? (await this.create(claims));
    const { user } = link;
    if (user.isBanned) {
      throw new ForbiddenException(
        user.banReason
          ? coded('ACCOUNT_SUSPENDED_REASON', { reason: user.banReason })
          : coded('ACCOUNT_SUSPENDED'),
      );
    }
    const name = claims.name.slice(0, NAME_MAX);
    await this.touch(link, claims.email, name);
    return {
      id: user.id,
      email: user.email,
      name,
      isAdmin: user.isAdmin,
      isGuest: user.isGuest,
      locale: user.locale,
      trustLevel: user.trustLevel,
    };
  }

  private find(subject: string): Promise<Link | null> {
    return this.prisma.staffIdentity.findUnique({
      where: { provider_subject: { provider: ARCHITECTO_PROVIDER, subject } },
      select: LINK_SELECT,
    });
  }

  private async create(claims: ArchitectoAdminClaims): Promise<Link> {
    const { username, email } = staffHandle(claims.sub);
    const password = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
    try {
      return await this.prisma.staffIdentity.create({
        data: {
          provider: ARCHITECTO_PROVIDER,
          subject: claims.sub,
          email: claims.email,
          user: {
            create: {
              email,
              normalizedEmail: email,
              password,
              name: claims.name.slice(0, NAME_MAX),
              username,
              locale: 'en',
              isAdmin: true,
              isEmailVerified: true,
              trustLevel: 3,
              signupSource: STAFF_SIGNUP_SOURCE,
            },
          },
        },
        select: LINK_SELECT,
      });
    } catch (err) {
      // Two first requests at once: the other one created it.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const existing = await this.find(claims.sub);
        if (existing) return existing;
      }
      throw err;
    }
  }

  private async touch(link: Link, email: string, name: string) {
    const stale = Date.now() - link.lastSeenAt.getTime() > TOUCH_INTERVAL_MS;
    if (!stale && link.email === email && link.user.name === name) return;
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.staffIdentity.update({
        where: { id: link.id },
        data: { email, lastSeenAt: now },
      }),
      this.prisma.user.update({
        where: { id: link.user.id },
        data: { name, lastSeenAt: now },
      }),
    ]);
  }
}
