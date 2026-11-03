import { Module } from '@nestjs/common';
import { QuizModule } from '../quiz/quiz.module';
import { StudioService } from './studio.service';
import { StudioController } from './studio.controller';

@Module({
  imports: [QuizModule],
  controllers: [StudioController],
  providers: [StudioService],
  exports: [StudioService],
})
export class StudioModule {}
