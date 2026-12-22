import { Module } from '@nestjs/common';
import { RoomModule } from '../room/room.module';
import { LivekitModule } from '../livekit/livekit.module';
import { ShowdownModule } from '../showdown/showdown.module';
import { CallRoomsModule } from '../livekit/call-rooms.module';
import { ModerationService } from './moderation.service';
import { RoomWatchService } from './room-watch.service';
import {
  ModerationController,
  MyWarningsController,
} from './moderation.controller';

@Module({
  imports: [RoomModule, LivekitModule, CallRoomsModule, ShowdownModule],
  controllers: [ModerationController, MyWarningsController],
  providers: [ModerationService, RoomWatchService],
  exports: [ModerationService, RoomWatchService],
})
export class ModerationModule {}
