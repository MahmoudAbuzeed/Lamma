import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { CommunityModule } from '../../community/community.module';
import { RoomModule } from '../../room/room.module';
import { PushModule } from '../../push/push.module';
import { AdminOpsController } from './admin-ops.controller';
import { AdminOpsService } from './admin-ops.service';
import { AdminPushService } from './admin-push.service';

/** Account actions, comments, daily quiz, badges, subscriptions, live rooms and push. */
@Module({
  imports: [AuthModule, CommunityModule, RoomModule, PushModule],
  controllers: [AdminOpsController],
  providers: [AdminOpsService, AdminPushService],
})
export class AdminOpsModule {}
