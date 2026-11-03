import { Module } from '@nestjs/common';
import { RoomModule } from '../room/room.module';
import { ShowdownService } from './showdown.service';

@Module({
  imports: [RoomModule],
  providers: [ShowdownService],
  exports: [ShowdownService],
})
export class ShowdownModule {}
