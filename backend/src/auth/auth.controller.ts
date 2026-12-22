import {
  Controller,
  Post,
  Body,
  Get,
  Patch,
  Param,
  UseGuards,
  Request,
  Req,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtAuthGuard } from './auth.guard';
import { RolesGuard } from './roles.guard';
import { Roles } from './roles.decorator';
import { loginSource } from './login-throttle';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  async login(@Body() loginDto: LoginDto, @Req() req: any) {
    return this.authService.login(loginDto, loginSource(req), req.staffRemote);
  }

  @Post('login-pin')
  async loginWithPin(@Body('pin') pin: string, @Req() req: any) {
    return this.authService.loginWithPin(pin, loginSource(req), req.staffRemote);
  }

  /** Login page: who the visitor is to Cloudflare Access and the shop user linked to that e-mail (docs/google-login.md). */
  @Get('remote-identity')
  remoteIdentity(@Req() req: any) {
    return this.authService.remoteIdentity(req.staffRemote);
  }

  /** Sign in as the user linked to the verified Cloudflare Access e-mail (Google login at the gate). */
  @Post('login-google')
  loginWithGoogle(@Req() req: any) {
    return this.authService.loginWithGoogle(req.staffRemote);
  }

  // Creating users is an admin-only action (the endpoint used to be public and accepted any role).
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('register')
  async register(@Body() registerDto: RegisterDto) {
    return this.authService.register(registerDto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  getProfile(@Request() req: any) {
    return this.authService.getProfile(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  changePassword(@Request() req: any, @Body() body: { currentPassword?: string; newPassword?: string; newPin?: string }) {
    return this.authService.changeOwnCredentials(req.user.id, body, loginSource(req));
  }

  @UseGuards(JwtAuthGuard)
  @Get('default-pin')
  async defaultPin(@Request() req: any) {
    return { hasDefaultPin: await this.authService.hasDefaultPin(req.user.id) };
  }

  // Admin User Management Endpoints
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Get('users')
  getAllUsers() {
    return this.authService.getAllUsers();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('users/:id')
  updateUser(@Param('id') id: string, @Body() body: any) {
    return this.authService.updateUser(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('users/:id/toggle-active')
  toggleUserActive(@Param('id') id: string) {
    return this.authService.toggleUserActive(id);
  }
}
