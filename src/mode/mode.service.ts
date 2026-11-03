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
import { ModeRules, mergeRules, validateRuleCombination } from './mode-rules';
import { CreateModeDto, UpdateModeDto } from './dto/mode.dto';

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

  /** Official modes first, then published community modes. */
  async list(format?: QuizFormat) {
    const where: Prisma.ModeWhereInput = {
      status: 'PUBLISHED',
      ...(format && { applicableFormats: { has: format } }),
    };
    return this.prisma.mode.findMany({
      where,
      select: MODE_SELECT,
      orderBy: [
        { isOfficial: 'desc' },
        { plays: 'desc' },
        { createdAt: 'asc' },
      ],
      take: 100,
    });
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
      throw new NotFoundException('Mode not found');
    return mode;
  }

  async getBySlugOrId(ref: string) {
    const mode = await this.prisma.mode.findFirst({
      where: { OR: [{ id: ref }, { slug: ref }], status: 'PUBLISHED' },
      select: MODE_SELECT,
    });
    if (!mode) throw new NotFoundException('Mode not found');
    return mode;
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
    if (errors.length) {
      throw new BadRequestException({
        message: 'Invalid mode rules',
        code: 'INVALID_MODE',
        errors,
      });
    }
    return rules;
  }

  rulesOf(mode: { rules: Prisma.JsonValue }): ModeRules {
    return mergeRules(mode.rules as Parameters<typeof mergeRules>[0]);
  }

  async create(userId: string, dto: CreateModeDto) {
    if (!this.flags.isEnabled('mode_builder')) {
      throw new ForbiddenException('The mode builder is currently unavailable');
    }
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
      throw new NotFoundException('Mode not found');
    if (mode.isOfficial || mode.authorId !== userId)
      throw new ForbiddenException('Not your mode');
    return mode;
  }

  async update(userId: string, id: string, dto: UpdateModeDto) {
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
    await this.ownedBy(userId, id);
    return this.prisma.mode.update({
      where: { id },
      data: { status: 'PUBLISHED' },
      select: MODE_SELECT,
    });
  }

  async remove(userId: string, id: string) {
    await this.ownedBy(userId, id);
    await this.prisma.mode.update({
      where: { id },
      data: { status: 'REMOVED' },
    });
    return { removed: true };
  }
}
