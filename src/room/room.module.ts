import { Module } from '@nestjs/common';
import { ModeModule } from '../mode/mode.module';
import { CallRoomsModule } from '../livekit/call-rooms.module';
import { RoomService } from './room.service';
import { RoomSweepService } from './room-sweep.service';
import { RoomController } from './room.controller';
import { MatchState } from '../match/match-state';
import { MatchEngine } from '../match/match.engine';

@Module({
  imports: [ModeModule, CallRoomsModule],
  controllers: [RoomController],
  providers: [RoomService, RoomSweepService, MatchState, MatchEngine],
  exports: [RoomService, MatchState, MatchEngine],
})
export class RoomModule {}
