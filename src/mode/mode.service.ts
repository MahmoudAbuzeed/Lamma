import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuizFormat } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import {
  AFLAM_MODE_SLUG,
  ModeRules,
  TEAM_PLAY_FLAG,
  UNLISTED_MODE_SLUGS,
  isTeamPlay,
  mergeRules,
  validateRuleCombination,
} from './mode-rules';
import { CreateModeDto, UpdateModeDto } from './dto/mode.dto';
import { localizeMode } from './mode-i18n';
import { coded } from '../i18n';

const MODE_SELECT = {
  id: true,
  slug: true,
  name: true,
  description: true,
  isOfficial: true,
  rules: true,
  applicableFormats: true,
  status: true,
  plays: true,
  authorId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ModeSelect;

@Injectable()
export class ModeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly schema: JsonSchemaService,
  ) {}

  /** The modes to pick from: official ones first, then published community modes. */
  async list(format?: QuizFormat, locale?: unknown) {
    const where: Prisma.ModeWhereInput = {
      status: 'PUBLISHED',
      // A player's mode may have no slug, which `notIn` alone would drop.
      OR: [{ slug: null }, { slug: { notIn: [...UNLISTED_MODE_SLUGS] } }],
      ...(format && { applicableFormats: { has: format } }),
    };
    const rows = await this.prisma.mode.findMany({
      where,
      select: MODE_SELECT,
      orderBy: [
        { isOfficial: 'desc' },
        { plays: 'desc' },
        { createdAt: 'asc' },
      ],
      take: 100,
    });
    // Aflam is shown once its switch is on; `room:start` answers AFLAM_OFF until then.
    const aflam = this.flags.isExplicitlyEnabled('aflam');
    // The same for the modes two teams answer together: TEAMS_OFF until then.
    const teamPlay = this.flags.isExplicitlyEnabled(TEAM_PLAY_FLAG);
    return rows
      .filter((m) => aflam || m.slug !== AFLAM_MODE_SLUG)
      .filter((m) => teamPlay || !isTeamPlay(this.rulesOf(m)))
      .map((m) => localizeMode(m, locale));
  }

  async mine(userId: string) {
    return this.prisma.mode.findMany({
      where: { authorId: userId, status: { not: 'REMOVED' } },
      select: MODE_SELECT,
      orderBy: { updatedAt: 'desc' },
    });
  }

  async get(id: string) {
    const mode = await this.prisma.mode.findUnique({
      where: { id },
      select: MODE_SELECT,
    });
    if (!mode || mode.status === 'REMOVED')
      throw new NotFoundException(coded('MODE_NOT_FOUND'));
    return mode;
  }

  async getBySlugOrId(ref: string, locale?: unknown) {
    const mode = await this.prisma.mode.findFirst({
      where: { OR: [{ id: ref }, { slug: ref }], status: 'PUBLISHED' },
      select: MODE_SELECT,
    });
    if (!mode) throw new NotFoundException(coded('MODE_NOT_FOUND'));
    return localizeMode(mode, locale);
  }

  /** Merge over defaults, validate against the schema and the combination rules. */
  buildRules(
    partial: Record<string, unknown>,
    formats: QuizFormat[],
  ): ModeRules {
    const rules = mergeRules(partial);
    const schemaErrors = this.schema.validate('mode-rules', rules);
    const comboErrors = validateRuleCombination(rules, formats);
    const errors = [...schemaErrors, ...comboErrors];
    // Aflam plays no quiz, so no rule set a creator writes can turn it on.
    if (rules.aflam.enabled) errors.push('aflam is an official mode only');
    // Both belong to a game of the shelf, which explains itself to its players.
    if (rules.pictureCover || rules.tolerance.mapReachKm)
      errors.push('pictureCover and mapReachKm are for official modes only');
    if (rules.board) errors.push('board games are official modes only');
    // A mode nobody could start is not worth saving.
    if (isTeamPlay(rules) && !this.flags.isExplicitlyEnabled(TEAM_PLAY_FLAG))
      errors.push('captain-answer team modes are not available');
    if (errors.length) {
      throw new BadRequestException(
        coded('INVALID_MODE', undefined, { errors }),
      );
    }
    return rules;
  }

  rulesOf(mode: { rules: Prisma.JsonValue }): ModeRules {
    return mergeRules(mode.rules as Parameters<typeof mergeRules>[0]);
  }

  private assertBuilderOn() {
    if (!this.flags.isEnabled('mode_builder')) {
      throw new ForbiddenException(coded('MODE_BUILDER_OFF'));
    }
  }

  async create(userId: string, dto: CreateModeDto) {
    this.assertBuilderOn();
    const rules = this.buildRules(dto.rules, dto.applicableFormats);
    return this.prisma.mode.create({
      data: {
        authorId: userId,
        name: dto.name,
        description: dto.description,
        rules: rules as unknown as Prisma.InputJsonValue,
        applicableFormats: dto.applicableFormats,
        isOfficial: false,
        status: dto.publish ? 'PUBLISHED' : 'DRAFT',
      },
      select: MODE_SELECT,
    });
  }

  private async ownedBy(userId: string, id: string) {
    const mode = await this.prisma.mode.findUnique({
      where: { id },
      select: MODE_SELECT,
    });
    if (!mode || mode.status === 'REMOVED')
      throw new NotFoundException(coded('MODE_NOT_FOUND'));
    if (mode.isOfficial || mode.authorId !== userId)
      throw new ForbiddenException(coded('NOT_MODE_AUTHOR'));
    return mode;
  }

  async update(userId: string, id: string, dto: UpdateModeDto) {
    this.assertBuilderOn();
    const mode = await this.ownedBy(userId, id);
    const formats = dto.applicableFormats ?? mode.applicableFormats;
    const rules = dto.rules
      ? this.buildRules(dto.rules, formats)
      : this.buildRules(mode.rules as Record<string, unknown>, formats);
    return this.prisma.mode.update({
      where: { id },
      data: {
        ...(dto.name && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        rules: rules as unknown as Prisma.InputJsonValue,
        applicableFormats: formats,
      },
      select: MODE_SELECT,
    });
  }

  async publish(userId: string, id: string) {
    this.assertBuilderOn();
    await this.ownedBy(userId, id);
    return this.prisma.mode.update({
      where: { id },
      data: { status: 'PUBLISHED' },
      select: MODE_SELECT,
    });
  }

  async remove(userId: string, id: string) {
    this.assertBuilderOn();
    await this.ownedBy(userId, id);
    await this.prisma.mode.update({
      where: { id },
      data: { status: 'REMOVED' },
    });
    return { removed: true };
  }
}
