import { Global, Module } from '@nestjs/common';
import { OccasionController } from './occasion.controller';
import { OccasionService } from './occasion.service';
import { OccasionStore } from './occasion.store';

/** The packs and the rooms ask the store what a pack is dressed with. */
@Global()
@Module({
  controllers: [OccasionController],
  providers: [OccasionStore, OccasionService],
  exports: [OccasionStore],
})
export class OccasionModule {}
