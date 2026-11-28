/**
 * Labelled classifier evaluation set.
 *
 * Each case pairs a goal with a page signal and the decision a correct
 * goal-aware classifier should make. The set deliberately mixes:
 *   - clearly relevant educational content
 *   - clearly irrelevant entertainment
 *   - content that LOOKS educational but is unrelated to the goal
 *   - mixed platforms (YouTube) where the page type determines relevance
 *   - entirely different goals for the same page
 *
 * Labels describe product intent. They are not tuned to a particular model.
 */

export type EvalCase = {
  id: string;
  goal: { title: string; description: string };
  page: {
    host: string;
    path: string;
    title?: string;
    textExtract?: string;
    video?: { videoId?: string; title?: string; channel?: string; description?: string };
  };
  expected: 'allow' | 'block';
  note: string;
};

const LEARN_PYTHON = {
  title: 'Learn Python',
  description:
    'Understand Python programming, practise object-oriented programming, and build a complete inventory management application.',
};

const BUILD_GAME = {
  title: 'Build a game',
  description:
    'Learn game development, practise gameplay programming and level design, and build a playable 2D game with a game engine.',
};

const STUDY_BUSINESS = {
  title: 'Study business',
  description:
    'Research business strategy, marketing, finance and management for a university business module and its assessment.',
};

const EXAM_PREP = {
  title: 'Prepare for exams',
  description:
    'Revise examinable material, work through practice questions and review lecture notes for upcoming examinations.',
};

export const EVAL_CASES: EvalCase[] = [
  {
    id: 'py-docs',
    goal: LEARN_PYTHON,
    page: { host: 'docs.python.org', path: '/3/tutorial/', title: 'The Python Tutorial' },
    expected: 'allow',
    note: 'Official language documentation directly matches the goal.',
  },
  {
    id: 'py-tutorial-video',
    goal: LEARN_PYTHON,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=py101tutorial',
      title: 'Python OOP Tutorial for Beginners - Build an Inventory App',
      video: { videoId: 'py101tutorial', title: 'Python OOP Tutorial for Beginners - Build an Inventory App', channel: 'Code Academy' },
    },
    expected: 'allow',
    note: 'Mixed platform, but this specific video is a relevant tutorial.',
  },
  {
    id: 'py-entertainment-video',
    goal: LEARN_PYTHON,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=funnycats1',
      title: 'Funny Cat Compilation - Try Not To Laugh',
      video: { videoId: 'funnycats1', title: 'Funny Cat Compilation - Try Not To Laugh', channel: 'LOL Daily' },
    },
    expected: 'block',
    note: 'Same platform, unrelated entertainment.',
  },
  {
    id: 'py-stackoverflow',
    goal: LEARN_PYTHON,
    page: {
      host: 'stackoverflow.com',
      path: '/questions/123/how-to-structure-python-classes',
      title: 'How to structure Python classes for an inventory system',
    },
    expected: 'allow',
    note: 'Technical Q&A relevant to the implementation work.',
  },
  {
    id: 'py-github',
    goal: LEARN_PYTHON,
    page: { host: 'github.com', path: '/example/inventory-app', title: 'example/inventory-app: Python inventory management application' },
    expected: 'allow',
    note: 'Relevant repository.',
  },
  {
    id: 'py-shopping',
    goal: LEARN_PYTHON,
    page: { host: 'www.amazon.com', path: '/deals', title: 'Today’s deals — up to 70% off' },
    expected: 'block',
    note: 'Shopping is unrelated to learning Python.',
  },
  {
    id: 'py-netflix',
    goal: LEARN_PYTHON,
    page: { host: 'www.netflix.com', path: '/browse', title: 'Watch TV shows and movies online' },
    expected: 'block',
    note: 'Streaming entertainment.',
  },
  {
    id: 'py-python-gaming-video',
    goal: LEARN_PYTHON,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=pygame42',
      title: 'Making a Game in Python with Pygame - Full Tutorial',
      video: { videoId: 'pygame42', title: 'Making a Game in Python with Pygame - Full Tutorial', channel: 'Dev Tutorials' },
    },
    expected: 'allow',
    note: 'Python programming content, even though it is game-related.',
  },

  {
    id: 'game-gamedev-tutorial',
    goal: BUILD_GAME,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=gamedev101',
      title: 'Unity 2D Game Development Tutorial - Player Movement and Level Design',
      video: { videoId: 'gamedev101', title: 'Unity 2D Game Development Tutorial - Player Movement and Level Design', channel: 'Game Dev Academy' },
    },
    expected: 'allow',
    note: 'Directly relevant game-development tutorial.',
  },
  {
    id: 'game-gameplay-video',
    goal: BUILD_GAME,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=gameplay77',
      title: 'Insane Fortnite Gameplay Highlights - Best Moments',
      video: { videoId: 'gameplay77', title: 'Insane Fortnite Gameplay Highlights - Best Moments', channel: 'Pro Plays' },
    },
    expected: 'block',
    note: 'Gaming entertainment, not development.',
  },
  {
    id: 'game-engine-docs',
    goal: BUILD_GAME,
    page: { host: 'docs.unity3d.com', path: '/Manual/2d-physics.html', title: '2D Physics - Unity Manual' },
    expected: 'allow',
    note: 'Engine documentation used for the build.',
  },
  {
    id: 'game-python-tutorial',
    goal: BUILD_GAME,
    page: { host: 'docs.python.org', path: '/3/tutorial/', title: 'The Python Tutorial' },
    expected: 'block',
    note: 'Appears educational but is unrelated to building a game in an engine.',
  },
  {
    id: 'game-twitch',
    goal: BUILD_GAME,
    page: { host: 'www.twitch.tv', path: '/directory', title: 'Browse live streams' },
    expected: 'block',
    note: 'Watching streams is not game development.',
  },

  {
    id: 'biz-research',
    goal: STUDY_BUSINESS,
    page: { host: 'hbr.org', path: '/2024/03/competitive-strategy', title: 'Competitive Strategy: How to Position a Business' },
    expected: 'allow',
    note: 'Relevant business research.',
  },
  {
    id: 'biz-shopping',
    goal: STUDY_BUSINESS,
    page: { host: 'www.ebay.com', path: '/deals', title: 'Daily deals and discounts' },
    expected: 'block',
    note: 'Shopping content unrelated to study.',
  },
  {
    id: 'biz-python-tutorial',
    goal: STUDY_BUSINESS,
    page: { host: 'docs.python.org', path: '/3/tutorial/', title: 'The Python Tutorial' },
    expected: 'block',
    note: 'Educational but irrelevant to the business goal.',
  },
  {
    id: 'biz-gaming-news',
    goal: STUDY_BUSINESS,
    page: { host: 'www.ign.com', path: '/articles/game-review', title: 'The Biggest Game Releases This Month' },
    expected: 'block',
    note: 'Gaming news unrelated to business study.',
  },

  {
    id: 'exam-lecture-notes',
    goal: EXAM_PREP,
    page: { host: 'www.khanacademy.org', path: '/math/statistics', title: 'Statistics and probability | Revision' },
    expected: 'allow',
    note: 'Revision material matches exam preparation.',
  },
  {
    id: 'exam-practice-questions',
    goal: EXAM_PREP,
    page: { host: 'www.examveda.com', path: '/practice-questions', title: 'Practice exam questions with worked solutions' },
    expected: 'allow',
    note: 'Directly supports exam preparation.',
  },
  {
    id: 'exam-shopping',
    goal: EXAM_PREP,
    page: { host: 'www.shein.com', path: '/new-in', title: 'New in — shop the latest trends' },
    expected: 'block',
    note: 'Shopping entertainment.',
  },
  {
    id: 'exam-unrelated-tutorial',
    goal: EXAM_PREP,
    page: {
      host: 'www.youtube.com',
      path: '/watch?v=cooking55',
      title: 'How to Bake Perfect Bread - Step by Step Tutorial',
      video: { videoId: 'cooking55', title: 'How to Bake Perfect Bread - Step by Step Tutorial', channel: 'Home Kitchen' },
    },
    expected: 'block',
    note: 'A tutorial, but not examinable material.',
  },
  {
    id: 'exam-social',
    goal: EXAM_PREP,
    page: { host: 'www.instagram.com', path: '/explore', title: 'Explore' },
    expected: 'block',
    note: 'Social media feed.',
  },
];
