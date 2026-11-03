import { Global, Module } from '@nestjs/common';
import { MediaService } from './media.service';
import { MediaController } from './media.controller';
import { FilesController } from './files.controller';

@Global()
@Module({
  controllers: [MediaController, FilesController],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
