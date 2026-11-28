import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module';
import { GoalsModule } from '../goals/goals.module';
import { RestrictionsModule } from '../restrictions/restrictions.module';
import { SummariesModule } from '../summaries/summaries.module';
import { PolicyBuilderService } from './policy-builder.service';
import { PolicySignerService } from './policy-signer.service';
import { SessionsController } from './sessions.controller';
import { SessionsRepository } from './sessions.repository';
import { SessionsService } from './sessions.service';

@Module({
  imports: [DevicesModule, GoalsModule, RestrictionsModule, SummariesModule],
  controllers: [SessionsController],
  providers: [SessionsService, SessionsRepository, PolicyBuilderService, PolicySignerService],
  exports: [SessionsService, SessionsRepository, PolicySignerService],
})
export class SessionsModule {}
