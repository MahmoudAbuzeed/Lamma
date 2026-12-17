import { Module } from '@nestjs/common';
import { RoomModule } from '../room/room.module';
import { LivekitModule } from '../livekit/livekit.module';
import { ShowdownModule } from '../showdown/showdown.module';
import { ModerationService } from './moderation.service';
import {
  ModerationController,
  MyWarningsController,
} from './moderation.controller';

@Module({
  imports: [RoomModule, LivekitModule, ShowdownModule],
  controllers: [ModerationController, MyWarningsController],
  providers: [ModerationService],
  exports: [ModerationService],
})
export class ModerationModule {}
