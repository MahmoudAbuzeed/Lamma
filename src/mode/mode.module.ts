import { Module } from '@nestjs/common';
import { ModeService } from './mode.service';
import { GameModesController, ModeController } from './mode.controller';

@Module({
  controllers: [ModeController, GameModesController],
  providers: [ModeService],
  exports: [ModeService],
})
export class ModeModule {}
