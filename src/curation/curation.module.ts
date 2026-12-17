import { Module } from '@nestjs/common';
import { CurationService } from './curation.service';
import { ModerationModule } from '../moderation/moderation.module';
import {
  AdminCurationController,
  CurationController,
  ReportController,
} from './curation.controller';

@Module({
  imports: [ModerationModule],
  controllers: [CurationController, ReportController, AdminCurationController],
  providers: [CurationService],
  exports: [CurationService],
})
export class CurationModule {}
