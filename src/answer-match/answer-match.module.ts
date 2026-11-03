import { Global, Module } from '@nestjs/common';
import { AnswerMatchService } from './answer-match.service';

@Global()
@Module({
  providers: [AnswerMatchService],
  exports: [AnswerMatchService],
})
export class AnswerMatchModule {}
