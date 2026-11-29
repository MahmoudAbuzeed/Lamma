import { IsBoolean } from 'class-validator';

export class SetCapabilityDto {
  @IsBoolean() enabled: boolean;
}

export class PaymentsPreviewDto {
  @IsBoolean() enabled: boolean;
}
