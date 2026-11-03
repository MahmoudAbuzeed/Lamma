import { Module } from '@nestjs/common';
import { ModeModule } from '../mode/mode.module';
import { QuizService } from './quiz.service';
import {
  MePlaysController,
  QuizController,
  StudioController,
} from './quiz.controller';

@Module({
  imports: [ModeModule],
  controllers: [QuizController, StudioController, MePlaysController],
  providers: [QuizService],
  exports: [QuizService],
})
export class QuizModule {}
