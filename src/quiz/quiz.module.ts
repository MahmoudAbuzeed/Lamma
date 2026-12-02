import { Module } from '@nestjs/common';
import { ModeModule } from '../mode/mode.module';
import { QuizService } from './quiz.service';
import { QuizBankService } from './quiz-bank.service';
import {
  MePlaysController,
  QuizController,
  StudioController,
} from './quiz.controller';

@Module({
  imports: [ModeModule],
  controllers: [QuizController, StudioController, MePlaysController],
  providers: [QuizService, QuizBankService],
  exports: [QuizService, QuizBankService],
})
export class QuizModule {}
