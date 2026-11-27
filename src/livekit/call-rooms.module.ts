import { Module } from '@nestjs/common';
import { CallRoomsService } from './call-rooms.service';

@Module({
  providers: [CallRoomsService],
  exports: [CallRoomsService],
})
export class CallRoomsModule {}
