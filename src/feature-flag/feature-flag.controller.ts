import { Controller, Get } from '@nestjs/common';
import { CallRoomsService } from '../livekit/call-rooms.service';
import {
  PHONE_AUTH_FLAG,
  PhoneCodeService,
} from '../phone-code/phone-code.service';
import { FeatureFlagService } from './feature-flag.service';
import { ROOM_LOBBY_FLAG } from '../room/room.service';

export const VOICE_CALLS_FLAG = 'voice_calls';
export const AFLAM_FLAG = 'aflam';

interface PublicFlag {
  key: string;
  enabled: boolean;
  label: string;
  category: string;
}

@Controller('feature-flags')
export class FeatureFlagController {
  constructor(
    private featureFlagService: FeatureFlagService,
    private calls: CallRoomsService,
    private phoneCodes: PhoneCodeService,
  ) {}

  @Get()
  async getAll() {
    const flags: PublicFlag[] = (await this.featureFlagService.getAll()).map(
      (f) => ({
        key: f.key,
        enabled: f.enabled,
        label: f.label,
        category: f.category,
      }),
    );
    // Not stored switches alone: each also needs a service behind it, so a
    // row an admin turned on still reads off where that service is missing.
    const computed: Array<{
      key: string;
      label: string;
      enabled: (stored: PublicFlag | undefined) => boolean;
    }> = [
      {
        key: VOICE_CALLS_FLAG,
        label: 'Voice and video calls (LiveKit configured)',
        enabled: (stored) =>
          stored?.enabled !== false && this.calls.isConfigured(),
      },
      {
        key: PHONE_AUTH_FLAG,
        label: 'Phone sign-in (code sender configured)',
        // Fail-closed like the routes: a missing row is off.
        enabled: (stored) =>
          stored?.enabled === true && this.phoneCodes.canSend(),
      },
      {
        key: AFLAM_FLAG,
        label: 'Aflam: two-team film charades over video',
        // Played on camera, so it is off where there is no call to join.
        enabled: (stored) =>
          stored?.enabled === true && this.calls.isConfigured(),
      },
      {
        key: ROOM_LOBBY_FLAG,
        label: 'Rooms on home: listed private rooms take join requests',
        // Fail-closed like the routes: a missing row is off.
        enabled: (stored) => stored?.enabled === true,
      },
    ];
    for (const flag of computed) {
      const at = flags.findIndex((f) => f.key === flag.key);
      const stored = at === -1 ? undefined : flags[at];
      const value: PublicFlag = {
        key: flag.key,
        enabled: flag.enabled(stored),
        label: stored?.label ?? flag.label,
        category: stored?.category ?? 'modules',
      };
      if (at === -1) flags.push(value);
      else flags[at] = value;
    }
    return flags;
  }
}
