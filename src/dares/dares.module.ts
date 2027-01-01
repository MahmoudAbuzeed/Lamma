import { Global, Module } from '@nestjs/common';
import { BoardsModule } from '../boards/boards.module';
import { ModeModule } from '../mode/mode.module';
import { QuizModule } from '../quiz/quiz.module';
import { DareStore } from './dare.store';
import { DaresController } from './dares.controller';
import { DaresService } from './dares.service';

/** The quizzes and the board games write down an answer to a dare themselves. */
@Global()
@Module({ providers: [DareStore], exports: [DareStore] })
export class DareStoreModule {}

@Module({
  imports: [QuizModule, BoardsModule, ModeModule],
  controllers: [DaresController],
  providers: [DaresService],
})
export class DaresModule {}
