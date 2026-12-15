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
import { AdminQuestionTransferService } from './admin-question-transfer.service';
import { CatalogFiles } from './catalog-files';
import { CatalogIndex } from './catalog-index';
import { AdminContentStatsController } from './admin-content-stats.controller';
import { AdminContentStatsService } from './admin-content-stats.service';

/** Quizzes, house packs, catalogue questions and their counts, studio helpers and uploads for the admin pages. */
@Module({
  imports: [QuizModule, CurationModule, StudioModule, MediaModule, AdminModule],
  controllers: [
    AdminQuizController,
    AdminQuestionController,
    AdminContentStatsController,
    AdminStudioController,
  ],
  providers: [
    AdminQuizService,
    AdminQuestionService,
    AdminQuestionTransferService,
    AdminContentStatsService,
    AdminMediaService,
    CatalogFiles,
    CatalogIndex,
  ],
})
export class AdminContentModule {}
