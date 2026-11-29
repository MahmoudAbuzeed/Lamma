import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { MonetizationReportService } from './monetization-report.service';

@Module({
  controllers: [AnalyticsController],
  providers: [MonetizationReportService],
})
export class AnalyticsModule {}
