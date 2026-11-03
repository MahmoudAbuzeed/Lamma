import { Global, Module } from '@nestjs/common';
import { RoomModule } from '../room/room.module';
import { GamificationService } from './gamification.service';
import { GamificationController } from './gamification.controller';
import { StreakService } from './streak.service';
import { LeagueService } from './league.service';
import { BadgeService } from './badge.service';
import { DailyService } from './daily.service';

@Global()
@Module({
  imports: [RoomModule],
  controllers: [GamificationController],
  providers: [
    GamificationService,
    StreakService,
    LeagueService,
    BadgeService,
    DailyService,
  ],
  exports: [
    GamificationService,
    StreakService,
    LeagueService,
    BadgeService,
    DailyService,
  ],
})
export class GamificationModule {}
