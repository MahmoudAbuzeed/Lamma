import { Module } from '@nestjs/common';
import { RoomModule } from '../room/room.module';
import { CallRoomsModule } from './call-rooms.module';
import { LivekitService } from './livekit.service';
import { LivekitController } from './livekit.controller';

@Module({
  imports: [RoomModule, CallRoomsModule],
  controllers: [LivekitController],
  providers: [LivekitService],
  exports: [LivekitService],
})
export class LivekitModule {}
