import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { InfraController } from './infra.controller';
import { InfraService } from './infra.service';

@Module({ imports: [MailModule], controllers: [InfraController], providers: [InfraService] })
export class InfraModule {}
