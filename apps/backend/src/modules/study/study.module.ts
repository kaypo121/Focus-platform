import { Module } from '@nestjs/common';
import { ClassificationModule } from '../classification/classification.module';
import { FlagsModule } from '../flags/flags.module';
import { GoalsModule } from '../goals/goals.module';
import { SessionsModule } from '../sessions/sessions.module';
import { SummariesModule } from '../summaries/summaries.module';
import { StudyAiService } from './study-ai.service';
import { StudyController } from './study.controller';
import { StudyService } from './study.service';

@Module({
  imports: [GoalsModule, SessionsModule, SummariesModule, ClassificationModule, FlagsModule],
  controllers: [StudyController],
  providers: [StudyAiService, StudyService],
  exports: [StudyService],
})
export class StudyModule {}
