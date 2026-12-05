import { Global, Module } from '@nestjs/common';
import { PhoneCodeService } from './phone-code.service';

@Global()
@Module({
  providers: [PhoneCodeService],
  exports: [PhoneCodeService],
})
export class PhoneCodeModule {}
