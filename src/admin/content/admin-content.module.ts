import { Module } from '@nestjs/common';
import { QuizModule } from '../../quiz/quiz.module';
import { CurationModule } from '../../curation/curation.module';
import { StudioModule } from '../../studio/studio.module';
import { MediaModule } from '../../media/media.module';
import { AdminModule } from '../admin.module';
import { AdminQuizController } from './admin-quiz.controller';
import { AdminQuizService } from './admin-quiz.service';
import { AdminStudioController } from './admin-studio.controller';
import { AdminMediaService } from './admin-media.service';

/** Quizzes, house packs, studio helpers and uploads for the admin pages. */
@Module({
  imports: [QuizModule, CurationModule, StudioModule, MediaModule, AdminModule],
  controllers: [AdminQuizController, AdminStudioController],
  providers: [AdminQuizService, AdminMediaService],
})
export class AdminContentModule {}
