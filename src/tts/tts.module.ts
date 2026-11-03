import { Global, Module } from '@nestjs/common';
import { TtsService } from './tts.service';
import { SttService } from './stt.service';

@Global()
@Module({
  providers: [TtsService, SttService],
  exports: [TtsService, SttService],
})
export class TtsModule {}
