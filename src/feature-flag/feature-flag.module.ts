import { Global, Module } from '@nestjs/common';
import { CallRoomsModule } from '../livekit/call-rooms.module';
import { FeatureFlagService } from './feature-flag.service';
import { FeatureFlagController } from './feature-flag.controller';

@Global()
@Module({
  imports: [CallRoomsModule],
  controllers: [FeatureFlagController],
  providers: [FeatureFlagService],
  exports: [FeatureFlagService],
})
export class FeatureFlagModule {}
