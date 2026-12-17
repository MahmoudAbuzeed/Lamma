import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController } from './admin.controller';
import { HouseAuthorService } from './house-author.service';
import { ModerationModule } from '../moderation/moderation.module';

@Module({
  imports: [ModerationModule],
  controllers: [AdminController],
  providers: [AdminService, HouseAuthorService],
  exports: [HouseAuthorService],
})
export class AdminModule {}
