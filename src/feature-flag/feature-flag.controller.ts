import { Controller, Get } from '@nestjs/common';
import { FeatureFlagService } from './feature-flag.service';

@Controller('feature-flags')
export class FeatureFlagController {
  constructor(private featureFlagService: FeatureFlagService) {}

  @Get()
  async getAll() {
    const flags = await this.featureFlagService.getAll();
    return flags.map((f) => ({
      key: f.key,
      enabled: f.enabled,
      label: f.label,
      category: f.category,
    }));
  }
}
