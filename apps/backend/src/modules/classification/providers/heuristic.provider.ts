import { Inject, Injectable } from '@nestjs/common';
import type { ClassifierCategory, ClassifierOutput } from '@focusguard/contracts';
import { CONFIG, type AppConfig } from '../../../config/env';
import type {
  ClassifierInput,
  ClassifierProvider,
  ClassifierResult,
} from './classifier-provider.interface';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'want', 'will', 'would', 'should',
  'need', 'needs', 'using', 'use', 'build', 'building', 'complete', 'complete', 'learn', 'learning',
  'understand', 'understanding', 'practise', 'practical', 'study', 'studying', 'prepare', 'preparing',
  'their', 'there', 'these', 'those', 'then', 'than', 'have', 'has', 'been', 'being', 'your', 'you',
  'they', 'them', 'more', 'most', 'some', 'such', 'also', 'when', 'what', 'which', 'while', 'does',
]);

const EDUCATION_SIGNALS = [
  'tutorial', 'documentation', 'docs', 'guide', 'course', 'lecture', 'lesson', 'chapter', 'reference',
  'api', 'example', 'explained', 'introduction', 'how to', 'walkthrough', 'curriculum', 'syllabus',
  'exam', 'revision', 'assignment', 'thesis', 'paper', 'research', 'textbook', 'practice', 'exercise',
  'programming', 'coding', 'developer', 'engineering', 'mathematics', 'physics', 'chemistry', 'biology',
  'business', 'marketing', 'finance', 'accounting', 'economics', 'management', 'statistics', 'sql',
];

const DISTRACTION_SIGNALS = [
  'funny', 'prank', 'meme', 'memes', 'compilation', 'reaction', 'gossip', 'celebrity', 'drama',
  'vlog', 'unboxing', 'haul', 'shopping', 'sale', 'discount', 'coupon', 'gameplay', "let's play",
  'playthrough', 'speedrun', 'fortnite', 'minecraft', 'roblox', 'highlights', 'trailer', 'music video',
  'lyrics', 'tiktok', 'reels', 'shorts', 'stream highlights', 'best moments', 'try not to laugh',
];

const TRUSTED_EDUCATIONAL_DOMAINS = [
  'docs.python.org', 'developer.mozilla.org', 'stackoverflow.com', 'github.com', 'arxiv.org',
  'wikipedia.org', 'freecodecamp.org', 'khanacademy.org', 'coursera.org', 'edx.org', 'mit.edu',
  'ocw.mit.edu', 'geeksforgeeks.org', 'w3schools.com', 'npmjs.com', 'pypi.org', 'readthedocs.io',
];

const DISTRACTION_DOMAINS = [
  'instagram.com', 'tiktok.com', 'facebook.com', 'x.com', 'twitter.com', 'reddit.com', 'netflix.com',
  'hulu.com', 'disneyplus.com', 'twitch.tv', 'spotify.com', '9gag.com', 'buzzfeed.com', 'tmz.com',
  'shein.com', 'temu.com', 'aliexpress.com',
];

/**
 * Deterministic, non-LLM fallback classifier.
 *
 * This exists so the product still degrades gracefully when no LLM key is
 * configured or the provider is down: it is keyword/domain scoring, NOT an AI
 * model, and every decision it produces is labelled source="heuristic" with
 * modelVersion "heuristic-v1". Confidence is capped so ambiguous pages fall
 * through to the engine's uncertainty path instead of being blocked.
 */
@Injectable()
export class HeuristicClassifierProvider implements ClassifierProvider {
  readonly name = 'heuristic' as const;
  readonly usesLlm = false;
  readonly modelVersion = 'heuristic-v1';

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async classify(input: ClassifierInput): Promise<ClassifierResult> {
    const goalTokens = tokenize(`${input.goal.title} ${input.goal.description}`);
    const pageText = [
      input.page.host,
      input.page.path,
      input.page.title ?? '',
      input.page.textExtract ?? '',
      input.page.video?.title ?? '',
      input.page.video?.channel ?? '',
      input.page.video?.description ?? '',
    ]
      .join(' ')
      .toLowerCase();

    const overlap = goalTokens.filter((token) => pageText.includes(token));
    const educationHits = EDUCATION_SIGNALS.filter((signal) => pageText.includes(signal));
    const distractionHits = DISTRACTION_SIGNALS.filter((signal) => pageText.includes(signal));
    const trustedDomain = TRUSTED_EDUCATIONAL_DOMAINS.some(
      (domain) => input.page.host === domain || input.page.host.endsWith(`.${domain}`),
    );
    const distractionDomain = DISTRACTION_DOMAINS.some(
      (domain) => input.page.host === domain || input.page.host.endsWith(`.${domain}`),
    );

    let score = 0;
    score += Math.min(overlap.length, 6) * 0.35;
    score += Math.min(educationHits.length, 4) * 0.3;
    score -= Math.min(distractionHits.length, 4) * 0.45;
    if (trustedDomain) score += 0.9;
    if (distractionDomain) score -= 0.8;
    if (input.page.video && /tutorial|course|lecture|explained|lesson/i.test(input.page.video.title ?? '')) {
      score += 0.6;
    }

    const allow = score >= 0.5;
    const margin = Math.abs(score - 0.5);
    const confidence = clamp(0.55 + Math.min(margin, 0.5) * 0.4, 0.55, 0.75);

    const category = categorize(pageText, distractionDomain);
    const reason = allow
      ? `Keyword overlap with the goal and educational signals (${educationHits.slice(0, 3).join(', ') || 'goal terms'}).`
      : `Low relevance to the goal${distractionHits.length ? `; distraction signals: ${distractionHits.slice(0, 3).join(', ')}` : ''}.`;

    const output: ClassifierOutput = {
      decision: allow ? 'allow' : 'block',
      category,
      confidence: Number(confidence.toFixed(3)),
      reason: reason.slice(0, 240),
      modelVersion: this.modelVersion,
    };
    return { output, usage: { promptTokens: 0, completionTokens: 0, costUsd: 0 } };
  }
}

function tokenize(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s+#.-]/g, ' ')
        .split(/\s+/)
        .filter((token) => token.length > 3 && !STOPWORDS.has(token)),
    ),
  ];
}

function categorize(text: string, distractionDomain: boolean): ClassifierCategory {
  if (/gameplay|gaming|speedrun|fortnite|minecraft|roblox/.test(text)) return 'gaming';
  if (/shop|sale|discount|cart|price|buy/.test(text)) return 'shopping';
  if (/tutorial|documentation|course|lecture|lesson|exam|textbook/.test(text)) return 'educational';
  if (/research|paper|thesis|study|journal/.test(text)) return 'research';
  if (/news|breaking|report/.test(text)) return 'news';
  if (distractionDomain) return 'social';
  if (/netflix|movie|episode|trailer|music|song/.test(text)) return 'entertainment';
  return 'other';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
