import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { SessionsModule } from '../sessions/sessions.module';
import { SummariesModule } from '../summaries/summaries.module';
import { EventsController } from './events.controller';
import { EventsRepository } from './events.repository';
import { EventsService } from './events.service';
import { RetentionService } from './retention.service';

@Module({
  imports: [SessionsModule, SummariesModule],
  controllers: [EventsController],
  providers: [EventsService, EventsRepository, RetentionService],
  exports: [EventsService, RetentionService],
})
export class EventsModule implements OnModuleInit {
  // Explicit @Inject: tsx/esbuild does not emit decorator metadata, so implicit
  // constructor type injection would be undefined at runtime.
  constructor(@Inject(RetentionService) private readonly retention: RetentionService) {}

  onModuleInit(): void {
    // Prune raw events on a schedule; safe to run on every instance because the
    // delete is idempotent and only removes rows past the retention window.
    if (process.env.NODE_ENV !== 'test') this.retention.start();
  }
}
