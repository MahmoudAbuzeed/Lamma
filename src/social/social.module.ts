import { Module } from '@nestjs/common';
import { SocialService } from './social.service';
import { SocialController } from './social.controller';
import { HeadToHeadService } from './head-to-head.service';
import { HeadToHeadController } from './head-to-head.controller';

@Module({
  controllers: [SocialController, HeadToHeadController],
  providers: [SocialService, HeadToHeadService],
  exports: [SocialService],
})
export class SocialModule {}
