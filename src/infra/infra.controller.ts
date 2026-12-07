import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { InfraLoginDto, InfraRecoveryDto, InfraRegisterDto, InfraResetDto } from './infra.dto';
import { InfraService } from './infra.service';

@Controller('infra/auth')
export class InfraController {
  constructor(private readonly infra: InfraService) {}

  @Post('register')
  @Throttle({ default: { limit: 4, ttl: 60000 } })
  register(@Body() dto: InfraRegisterDto) {
    return this.infra.register(dto);
  }

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  login(@Body() dto: InfraLoginDto) {
    return this.infra.login(dto.email, dto.password);
  }

  @Get('me')
  async me(@Headers('authorization') authorization?: string) {
    const session = await this.infra.authenticate(authorization);
    return { user: session.user, workspace: session.workspace };
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Headers('authorization') authorization?: string) {
    return this.infra.logout(authorization);
  }

  @Post('forgot')
  @HttpCode(200)
  @Throttle({ default: { limit: 4, ttl: 60000 } })
  forgot(@Body() dto: InfraRecoveryDto) {
    return this.infra.forgot(dto.email);
  }

  @Post('reset')
  @HttpCode(204)
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  reset(@Body() dto: InfraResetDto) {
    return this.infra.reset(dto);
  }
}
