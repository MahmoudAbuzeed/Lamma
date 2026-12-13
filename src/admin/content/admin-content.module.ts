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
import { AdminQuestionController } from './admin-question.controller';
import { AdminQuestionService } from './admin-question.service';
import { CatalogFiles } from './catalog-files';

/** Quizzes, house packs, catalogue questions, studio helpers and uploads for the admin pages. */
@Module({
  imports: [QuizModule, CurationModule, StudioModule, MediaModule, AdminModule],
  controllers: [
    AdminQuizController,
    AdminQuestionController,
    AdminStudioController,
  ],
  providers: [
    AdminQuizService,
    AdminQuestionService,
    AdminMediaService,
    CatalogFiles,
  ],
})
export class AdminContentModule {}
