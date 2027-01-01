import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { BoardsController } from './boards.controller';
import { BoardsService } from './boards.service';

@Module({
  imports: [MediaModule],
  controllers: [BoardsController],
  providers: [BoardsService],
})
export class BoardsModule {}
