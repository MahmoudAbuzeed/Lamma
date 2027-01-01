import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import {
  AdminRiddlesController,
  RiddlesController,
} from './riddles.controller';
import { RiddlesService } from './riddles.service';

@Module({
  imports: [MediaModule],
  controllers: [RiddlesController, AdminRiddlesController],
  providers: [RiddlesService],
})
export class RiddlesModule {}
