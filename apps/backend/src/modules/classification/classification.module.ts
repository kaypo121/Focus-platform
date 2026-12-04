import { Module } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../../config/env';
import { FlagsModule } from '../flags/flags.module';
import { SessionsModule } from '../sessions/sessions.module';
import { ClassificationController } from './classification.controller';
import { ClassificationRepository } from './classification.repository';
import { ClassifierService } from './classifier.service';
import { FeedbackService } from './feedback.service';
import { CLASSIFIER_PROVIDER, type ClassifierProvider } from './providers/classifier-provider.interface';
import { HeuristicClassifierProvider } from './providers/heuristic.provider';
import { MockClassifierProvider } from './providers/mock.provider';
import { OllamaClassifierProvider } from './providers/ollama.provider';
import { OpenAiClassifierProvider } from './providers/openai.provider';

@Module({
  imports: [SessionsModule, FlagsModule],
  controllers: [ClassificationController],
  providers: [
    ClassificationRepository,
    ClassifierService,
    FeedbackService,
    {
      provide: CLASSIFIER_PROVIDER,
      inject: [CONFIG],
      useFactory: (config: AppConfig): ClassifierProvider => {
        switch (config.CLASSIFIER_PROVIDER) {
          case 'openai':
            return new OpenAiClassifierProvider(config);
          case 'ollama':
            return new OllamaClassifierProvider(config);
          case 'mock':
            return new MockClassifierProvider();
          case 'heuristic':
          default:
            return new HeuristicClassifierProvider(config);
        }
      },
    },
  ],
  exports: [ClassifierService, ClassificationRepository],
})
export class ClassificationModule {}
