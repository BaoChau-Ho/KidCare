import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { LoginDto } from './dto/login.dto';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LoginThrottleService, tooManyLoginAttempts } from './login-throttle.service';
import type { AuthenticatedRequest } from './jwt-auth.guard';
import {
  CheckSetupTokenDto,
  SetPasswordDto,
} from './dto/set-password.dto';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly loginThrottle: LoginThrottleService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const key = this.loginThrottle.key(dto.email, request.ip);
    const blockedFor = this.loginThrottle.blockedFor(key);
    if (blockedFor !== null) {
      response.setHeader('Retry-After', String(blockedFor));
      throw tooManyLoginAttempts(blockedFor);
    }
    try {
      const result = await this.authService.login(dto);
      this.loginThrottle.reset(key);
      return result;
    } catch (error) {
      // Chỉ đếm sai email/mật khẩu; tài khoản chờ duyệt hay bị khóa (403) không phải dò mật khẩu.
      if (error instanceof UnauthorizedException) this.loginThrottle.recordFailure(key);
      throw error;
    }
  }

  @Get('set-password/check')
  checkSetupToken(@Query() dto: CheckSetupTokenDto) {
    return this.authService.checkSetupToken(dto.token);
  }

  @Post('set-password')
  @HttpCode(HttpStatus.OK)
  setPassword(@Body() dto: SetPasswordDto) {
    return this.authService.setPassword(dto);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: AuthenticatedRequest) {
    return request.user;
  }
}

