import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RoomModule } from '../room/room.module';
import { ShowdownModule } from '../showdown/showdown.module';
import { ModerationModule } from '../moderation/moderation.module';
import { GameGateway } from './game.gateway';

@Module({
  imports: [AuthModule, RoomModule, ShowdownModule, ModerationModule],
  providers: [GameGateway],
})
export class GameModule {}
