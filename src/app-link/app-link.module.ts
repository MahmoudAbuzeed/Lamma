import { Module } from '@nestjs/common';
import { AppLinkController } from './app-link.controller';
import { AppLinkService } from './app-link.service';

@Module({
  controllers: [AppLinkController],
  providers: [AppLinkService],
})
export class AppLinkModule {}
