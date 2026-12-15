import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { PhoneAuthService } from './phone-auth.service';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';
import { AppleAccountService } from './apple-account.service';
import { GoogleMobileDto } from './dto/google-mobile.dto';
import { AppleMobileDto } from './dto/apple-mobile.dto';
import { PhoneStartDto, PhoneVerifyDto } from './dto/phone.dto';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { GuestDto } from './dto/guest.dto';
import {
  GuestUpgradeDto,
  GuestUpgradeVerifyDto,
} from './dto/guest-upgrade.dto';
import type { AuthUser } from './strategies/jwt.strategy';
import {
  EmailOnlyDto,
  LogoutDto,
  RefreshDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto/otp.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { localeOf } from '../i18n';

// User ids are public, so a guestUserId in the body proves nothing: the guest
// is carried over only when the request also carries that guest's bearer.
function provenGuestId(
  user: AuthUser | undefined,
  guestUserId: string | undefined,
): string | undefined {
  return guestUserId && user?.isGuest && user.id === guestUserId
    ? guestUserId
    : undefined;
}

function ctxOf(req: Request) {
  return {
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    locale: localeOf(req),
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private phoneAuth: PhoneAuthService,
    private googleIdTokenVerifier: GoogleIdTokenVerifier,
    private appleAccounts: AppleAccountService,
  ) {}

  @Throttle({
    short: { limit: 3, ttl: 10_000 },
    long: { limit: 10, ttl: 3_600_000 },
  })
  @Post('register')
  @ApiOperation({ summary: 'Email registration; sends a 6-digit OTP' })
  register(@Body() dto: RegisterDto, @Req() req: Request) {
    return this.authService.register(dto, ctxOf(req));
  }

  @Throttle({ long: { limit: 60, ttl: 3_600_000 } })
  @Get('pow/challenge')
  @ApiOperation({
    summary: 'Proof-of-work signup challenge (or {enabled:false})',
  })
  getPowChallenge() {
    return this.authService.getPowChallenge();
  }

  @Throttle({
    short: { limit: 5, ttl: 60_000 },
    long: { limit: 40, ttl: 3_600_000 },
  })
  @Post('verify-otp')
  @ApiOperation({ summary: 'Verify the signup OTP; returns tokens' })
  verifyOtp(@Body() dto: VerifyOtpDto, @Req() req: Request) {
    return this.authService.verifyOtp(dto.email, dto.otp, ctxOf(req));
  }

  @Throttle({
    short: { limit: 2, ttl: 60_000 },
    long: { limit: 8, ttl: 3_600_000 },
  })
  @Post('resend-otp')
  resendOtp(@Body() dto: EmailOnlyDto, @Req() req: Request) {
    return this.authService.resendOtp(dto.email, localeOf(req));
  }

  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    long: { limit: 60, ttl: 3_600_000 },
  })
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.authService.login(dto, ctxOf(req));
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Exchange a refresh token for a new token pair' })
  refresh(@Body() dto: RefreshDto) {
    return this.authService.refreshToken(dto.refreshToken);
  }

  // Roomy on purpose: everyone at a party opens the app on the same Wi-Fi in
  // the same minute.
  @Throttle({
    short: { limit: 20, ttl: 60_000 },
    long: { limit: 100, ttl: 3_600_000 },
  })
  @Post('guest')
  @ApiOperation({ summary: 'Create a guest session (play before signing up)' })
  guest(@Body() dto: GuestDto, @Req() req: Request) {
    return this.authService.createGuest(dto, ctxOf(req));
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({
    short: { limit: 3, ttl: 10_000 },
    long: { limit: 10, ttl: 3_600_000 },
  })
  @Post('guest/upgrade')
  @ApiOperation({
    summary: 'A guest signs up with email; sends a 6-digit OTP',
  })
  guestUpgrade(
    @CurrentUser() user: AuthUser,
    @Body() dto: GuestUpgradeDto,
    @Req() req: Request,
  ) {
    return this.authService.requestGuestUpgrade(user, dto, ctxOf(req));
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({
    short: { limit: 5, ttl: 60_000 },
    long: { limit: 40, ttl: 3_600_000 },
  })
  @Post('guest/upgrade/verify')
  @ApiOperation({
    summary: 'Confirm the OTP; the guest becomes an account with the same id',
  })
  guestUpgradeVerify(
    @CurrentUser('id') userId: string,
    @Body() dto: GuestUpgradeVerifyDto,
    @Req() req: Request,
  ) {
    return this.authService.confirmGuestUpgrade(userId, dto.otp, ctxOf(req));
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({
    short: { limit: 2, ttl: 60_000 },
    long: { limit: 8, ttl: 3_600_000 },
  })
  @Post('guest/upgrade/resend')
  guestUpgradeResend(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.authService.resendGuestUpgrade(user, localeOf(req));
  }

  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    long: { limit: 30, ttl: 3_600_000 },
  })
  @Post('google/mobile')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Native Google Sign-In with an ID token' })
  async googleMobile(
    @Body() dto: GoogleMobileDto,
    @Req() req: Request,
    @CurrentUser() user?: AuthUser,
  ) {
    const profile = await this.googleIdTokenVerifier.verify(dto.idToken);
    return this.authService.googleLogin(
      profile,
      ctxOf(req),
      provenGuestId(user, dto.guestUserId),
      dto.ageConfirmed,
    );
  }

  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    long: { limit: 60, ttl: 3_600_000 },
  })
  @Post('apple/challenge')
  @ApiOperation({
    summary:
      'Sign in with Apple: a single-use challenge whose nonce the app hands to Apple',
  })
  appleChallenge() {
    return this.appleAccounts.challenge();
  }

  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    long: { limit: 30, ttl: 3_600_000 },
  })
  @Post('apple/mobile')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary:
      'Sign in with Apple: identity token, bound to a challenge, and the authorization code',
  })
  async appleMobile(
    @Body() dto: AppleMobileDto,
    @Req() req: Request,
    @CurrentUser() user?: AuthUser,
  ) {
    const profile = await this.appleAccounts.verify(dto);
    const session = await this.authService.appleLogin(
      profile,
      ctxOf(req),
      provenGuestId(user, dto.guestUserId),
      dto.ageConfirmed,
    );
    await this.appleAccounts.keep(
      session.user.id,
      profile,
      dto.authorizationCode,
    );
    return session;
  }

  // Register, login and resend in one, and everyone behind one carrier
  // address shares the bucket.
  @Get('phone/countries')
  @ApiOperation({
    summary:
      'Phone sign-in: the channel a code goes on and the countries a number may be from',
  })
  phoneCountries(@Req() req: Request) {
    return this.phoneAuth.countryList(localeOf(req));
  }

  @Throttle({
    short: { limit: 3, ttl: 60_000 },
    long: { limit: 10, ttl: 3_600_000 },
  })
  @Post('phone/start')
  @ApiOperation({
    summary:
      'Phone sign-in: sends a 6-digit code to the number by SMS or on WhatsApp',
  })
  phoneStart(@Body() dto: PhoneStartDto, @Req() req: Request) {
    return this.phoneAuth.start(dto, ctxOf(req));
  }

  @Throttle({
    short: { limit: 5, ttl: 60_000 },
    long: { limit: 40, ttl: 3_600_000 },
  })
  @Post('phone/verify')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary:
      'Confirm the code; signs in, or creates the account for a new number',
  })
  phoneVerify(
    @Body() dto: PhoneVerifyDto,
    @Req() req: Request,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.phoneAuth.verify(
      dto,
      ctxOf(req),
      provenGuestId(user, dto.guestUserId),
    );
  }

  @Throttle({
    short: { limit: 2, ttl: 60_000 },
    long: { limit: 8, ttl: 3_600_000 },
  })
  @Post('forgot-password')
  forgotPassword(@Body() dto: EmailOnlyDto, @Req() req: Request) {
    return this.authService.forgotPassword(dto.email, localeOf(req));
  }

  @Throttle({
    short: { limit: 5, ttl: 60_000 },
    long: { limit: 20, ttl: 3_600_000 },
  })
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.authService.resetPassword(
      dto.email,
      dto.code,
      dto.password,
      localeOf(req),
    );
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('logout')
  @ApiOperation({
    summary: 'Revoke this refresh token, or every session with everywhere=true',
  })
  logout(@CurrentUser('id') userId: string, @Body() dto: LogoutDto) {
    return this.authService.logout(userId, dto.refreshToken, !!dto.everywhere);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('me')
  getMe(@CurrentUser('id') userId: string) {
    return this.authService.getProfile(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Patch('me')
  updateProfile(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(userId, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('account')
  @ApiOperation({
    summary:
      'Delete the account; an Apple account has its Sign in with Apple revoked first',
  })
  async deleteAccount(
    @CurrentUser('id') userId: string,
    @Body() dto: DeleteAccountDto,
    @Req() req: Request,
  ) {
    const apple = await this.appleAccounts.revokeForDeletion(
      userId,
      dto.appleAuthorizationCode,
    );
    return this.authService.deleteAccount(userId, ctxOf(req), apple);
  }
}
