import { Module } from '@nestjs/common';
import { CurationModule } from '../curation/curation.module';
import { PackService } from './pack.service';
import { PackGeneratorService } from './pack-generator.service';
import { PackLimitsService } from './pack-limits.service';
import { AdminPackController, PackController } from './pack.controller';

@Module({
  imports: [CurationModule],
  controllers: [PackController, AdminPackController],
  providers: [PackService, PackGeneratorService, PackLimitsService],
  exports: [PackService],
})
export class PackModule {}
