import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RoomModule } from '../room/room.module';
import { ShowdownModule } from '../showdown/showdown.module';
import { GameGateway } from './game.gateway';

@Module({
  imports: [AuthModule, RoomModule, ShowdownModule],
  providers: [GameGateway],
})
export class GameModule {}
