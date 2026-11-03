import { Module } from '@nestjs/common';
import { CurationService } from './curation.service';
import {
  AdminCurationController,
  CurationController,
  ReportController,
} from './curation.controller';

@Module({
  controllers: [CurationController, ReportController, AdminCurationController],
  providers: [CurationService],
  exports: [CurationService],
})
export class CurationModule {}
