import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { JwtStrategy } from './jwt.strategy';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getJwtSecret } from './jwt-secret';

/**
 * How long a staff login lasts (owner 2026-12-10, docs/staff-login-session.md): 30 days from logging in, then the
 * login page once. It was 24 h, which signed every PC out once a day. Changing the password / PIN / role or
 * deactivating the user still ends old logins at once (tokenVersion, jwt.strategy.ts). JWT_EXPIRES_IN overrides it.
 */
export const STAFF_LOGIN_TTL = '30d';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        secret: getJwtSecret(),
        signOptions: { expiresIn: (configService.get<string>('JWT_EXPIRES_IN') || STAFF_LOGIN_TTL) as any },
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [AuthService, JwtStrategy],
  controllers: [AuthController],
  exports: [AuthService],
})
export class AuthModule {}
