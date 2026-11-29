import { Controller, Get } from '@nestjs/common';
import { CallRoomsService } from '../livekit/call-rooms.service';
import { FeatureFlagService } from './feature-flag.service';

export const VOICE_CALLS_FLAG = 'voice_calls';

@Controller('feature-flags')
export class FeatureFlagController {
  constructor(
    private featureFlagService: FeatureFlagService,
    private calls: CallRoomsService,
  ) {}

  @Get()
  async getAll() {
    const flags = (await this.featureFlagService.getAll()).map((f) => ({
      key: f.key,
      enabled: f.enabled,
      label: f.label,
      category: f.category,
    }));
    // Not a stored switch: calls need a LiveKit server, so a row an admin
    // turned on still reads off where none is configured.
    const stored = flags.find((f) => f.key === VOICE_CALLS_FLAG);
    const voiceCalls = {
      key: VOICE_CALLS_FLAG,
      enabled: stored?.enabled !== false && this.calls.isConfigured(),
      label: stored?.label ?? 'Voice and video calls (LiveKit configured)',
      category: stored?.category ?? 'modules',
    };
    return stored
      ? flags.map((f) => (f === stored ? voiceCalls : f))
      : [...flags, voiceCalls];
  }
}
