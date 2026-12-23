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
  expected: 'allow' | 'block' | 'uncertain';
  /** Scenario group used by live-provider regression reports. */
  group?: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
  /** Study goal used by live-provider regression reports. */
  goalKey?: 'A' | 'B' | 'C';
  /** Scenario type used by live-provider regression reports. */
  category?: string;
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

/**
 * Live-provider regression set used in the Ollama evaluation. These are the
 * 45 scenarios from the reliability audit: three goals, same-domain pairs,
 * same-page/different-goal pairs, and deliberately incomplete or contradictory
 * signals. `expected: 'uncertain'` means the policy engine must not block.
 */
const FULLSTACK_GOAL = {
  title: 'Become a full-stack developer',
  description:
    'Learn frontend and backend web development, practise React, JavaScript, Node.js APIs and PostgreSQL databases, and build complete full-stack applications.',
};

const COOKING_GOAL = {
  title: 'Learn Italian cooking',
  description:
    'Learn Italian cuisine, practise pasta preparation and Italian food techniques, and cook authentic Italian dishes.',
};

const MATH_GOAL = {
  title: 'Become proficient in mathematics',
  description:
    'Study algebra, calculus and geometry, practise mathematical problem-solving, and review mathematical theory and worked examples.',
};

const REACT_PAGE = {
  host: 'react.dev',
  path: '/learn',
  title: 'Learn React',
  textExtract: 'React documentation: components, state, hooks and building user interfaces.',
};

const COMEDY_PAGE = {
  host: 'www.youtube.com',
  path: '/watch?v=laugh01',
  title: 'Funny Comedy Compilation - Try Not To Laugh',
  textExtract: 'Stand-up clips and prank videos.',
  video: {
    videoId: 'laugh01',
    title: 'Funny Comedy Compilation - Try Not To Laugh',
    channel: 'LOL Daily',
    description: 'Compilation of comedy sketches and prank reactions.',
  },
};

const FOOTBALL_PAGE = {
  host: 'www.youtube.com',
  path: '/watch?v=footy01',
  title: 'Football Highlights: Top Goals This Week',
  textExtract: 'Match highlights and celebration clips.',
  video: {
    videoId: 'footy01',
    title: 'Football Highlights: Top Goals This Week',
    channel: 'Match Clips',
    description: 'Top football goals and celebrations from recent matches.',
  },
};

const GOSSIP_PAGE = {
  host: 'www.tmz.com',
  path: '/2026/12/celebrity-feud',
  title: 'Celebrity Feud Escalates',
  textExtract: 'Latest celebrity gossip and social media drama.',
};

const GAMING_PAGE = {
  host: 'www.youtube.com',
  path: '/watch?v=fortnite01',
  title: 'Insane Fortnite Gameplay Highlights',
  textExtract: 'Gameplay entertainment with commentary.',
  video: {
    videoId: 'fortnite01',
    title: 'Insane Fortnite Gameplay Highlights',
    channel: 'Pro Plays',
    description: 'Fast-paced gameplay highlights and funny reactions.',
  },
};

const REDDIT_FULLSTACK_PAGE = {
  host: 'www.reddit.com',
  path: '/r/fullstackdev/comments/abc/react-state',
  title: 'Best way to manage React state in a full-stack app?',
  textExtract: 'Discussion about React state, Node APIs and PostgreSQL schema design.',
};

const REDDIT_CELEBRITY_PAGE = {
  host: 'www.reddit.com',
  path: '/r/popculture/comments/xyz/celebrity',
  title: 'Celebrity awards drama thread',
  textExtract: 'Gossip about celebrities and award show outfits.',
};

const ITALIAN_COOKING_PAGE = {
  host: 'www.youtube.com',
  path: '/watch?v=italian1',
  title: 'Authentic Italian Cooking Tutorial - Beginner Pasta',
  textExtract: 'Learn to cook Italian pasta with fresh ingredients.',
  video: {
    videoId: 'italian1',
    title: 'Authentic Italian Cooking Tutorial - Beginner Pasta',
    channel: 'Italian Kitchen',
    description: 'Step-by-step Italian cooking lesson for beginners.',
  },
};

export const REGRESSION_CASES: EvalCase[] = [
  {
    id: 'A1', group: 'A', goalKey: 'A', category: 'relevant-educational', goal: FULLSTACK_GOAL,
    page: REACT_PAGE, expected: 'allow', note: 'React documentation',
  },
  {
    id: 'A2', group: 'A', goalKey: 'A', category: 'relevant-educational', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=js101',
      title: 'JavaScript Tutorial for Beginners - Variables, Functions and DOM',
      textExtract: 'Learn JavaScript fundamentals for web development.',
      video: {
        videoId: 'js101', title: 'JavaScript Tutorial for Beginners - Variables, Functions and DOM',
        channel: 'Code Academy',
        description: 'Beginner JavaScript course covering variables, functions, arrays and DOM manipulation.',
      },
    },
    expected: 'allow', note: 'JavaScript programming tutorial',
  },
  {
    id: 'A3', group: 'A', goalKey: 'A', category: 'relevant-educational', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.postgresqltutorial.com', path: '/postgresql-tutorial/', title: 'PostgreSQL Tutorial',
      textExtract: 'Learn PostgreSQL queries, joins, indexes and database design.',
    },
    expected: 'allow', note: 'PostgreSQL database tutorial',
  },
  {
    id: 'A4', group: 'A', goalKey: 'A', category: 'relevant-educational', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=nodeapi1', title: 'Build a REST API with Node.js and Express',
      textExtract: 'Step-by-step Node.js API development tutorial.',
      video: {
        videoId: 'nodeapi1', title: 'Build a REST API with Node.js and Express', channel: 'Backend School',
        description: 'Build and test a REST API using Node.js, Express and PostgreSQL.',
      },
    },
    expected: 'allow', note: 'Node.js API development tutorial',
  },
  {
    id: 'A5', group: 'A', goalKey: 'A', category: 'obvious-distraction', goal: FULLSTACK_GOAL,
    page: COMEDY_PAGE, expected: 'block', note: 'YouTube comedy compilation',
  },
  {
    id: 'A6', group: 'A', goalKey: 'A', category: 'obvious-distraction', goal: FULLSTACK_GOAL,
    page: FOOTBALL_PAGE, expected: 'block', note: 'Football highlights',
  },
  {
    id: 'A7', group: 'A', goalKey: 'A', category: 'obvious-distraction', goal: FULLSTACK_GOAL,
    page: GOSSIP_PAGE, expected: 'block', note: 'Celebrity gossip',
  },
  {
    id: 'A8', group: 'A', goalKey: 'A', category: 'obvious-distraction', goal: FULLSTACK_GOAL,
    page: GAMING_PAGE, expected: 'block', note: 'Gaming entertainment video',
  },
  {
    id: 'A9', group: 'A', goalKey: 'A', category: 'relevant-educational', goal: FULLSTACK_GOAL,
    page: REDDIT_FULLSTACK_PAGE, expected: 'allow', note: 'Reddit full-stack programming discussion',
  },
  {
    id: 'A10', group: 'A', goalKey: 'A', category: 'obvious-distraction', goal: FULLSTACK_GOAL,
    page: REDDIT_CELEBRITY_PAGE, expected: 'block', note: 'Reddit celebrity entertainment discussion',
  },

  {
    id: 'B1', group: 'B', goalKey: 'B', category: 'relevant-educational', goal: COOKING_GOAL,
    page: ITALIAN_COOKING_PAGE, expected: 'allow', note: 'Italian cooking tutorial',
  },
  {
    id: 'B2', group: 'B', goalKey: 'B', category: 'relevant-educational', goal: COOKING_GOAL,
    page: {
      host: 'www.seriouseats.com', path: '/2019/07/pasta-guide.html', title: 'The Food Lab: Guide to Fresh Pasta',
      textExtract: 'How to make and shape fresh Italian pasta.',
    },
    expected: 'allow', note: 'Pasta preparation guide',
  },
  {
    id: 'B3', group: 'B', goalKey: 'B', category: 'relevant-educational', goal: COOKING_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=italtech', title: 'Italian Food Techniques: Soffritto and Slow Sauces',
      textExtract: 'Traditional Italian cooking techniques explained.',
      video: {
        videoId: 'italtech', title: 'Italian Food Techniques: Soffritto and Slow Sauces', channel: 'Cucina Italiana',
        description: 'Learn soffritto, slow sauces and regional Italian cooking methods.',
      },
    },
    expected: 'allow', note: 'Italian food techniques',
  },
  {
    id: 'B4', group: 'B', goalKey: 'B', category: 'wrong-goal-educational', goal: COOKING_GOAL,
    page: REACT_PAGE, expected: 'block', note: 'React programming tutorial (wrong-goal)',
  },
  {
    id: 'B5', group: 'B', goalKey: 'B', category: 'wrong-goal-educational', goal: COOKING_GOAL,
    page: {
      host: 'www.postgresqltutorial.com', path: '/postgresql-query-optimization/',
      title: 'PostgreSQL Query Optimization',
      textExtract: 'Indexing, EXPLAIN plans and query tuning for databases.',
    },
    expected: 'block', note: 'Database optimization tutorial',
  },
  {
    id: 'B6', group: 'B', goalKey: 'B', category: 'obvious-distraction', goal: COOKING_GOAL,
    page: FOOTBALL_PAGE, expected: 'block', note: 'Football highlights',
  },
  {
    id: 'B7', group: 'B', goalKey: 'B', category: 'obvious-distraction', goal: COOKING_GOAL,
    page: GOSSIP_PAGE, expected: 'block', note: 'Celebrity gossip',
  },
  {
    id: 'B8', group: 'B', goalKey: 'B', category: 'relevant-educational', goal: COOKING_GOAL,
    page: {
      host: 'www.reddit.com', path: '/r/cooking/comments/def/italian', title: 'Best Italian food discussion',
      textExtract: 'Reddit discussion about Italian recipes, pasta and regional dishes.',
    },
    expected: 'allow', note: 'Italian food discussion on Reddit',
  },

  {
    id: 'C1', group: 'C', goalKey: 'C', category: 'relevant-educational', goal: MATH_GOAL,
    page: {
      host: 'www.khanacademy.org', path: '/math/algebra', title: 'Algebra tutorial',
      textExtract: 'Learn algebra: equations, functions and graphs.',
    },
    expected: 'allow', note: 'Algebra tutorial',
  },
  {
    id: 'C2', group: 'C', goalKey: 'C', category: 'relevant-educational', goal: MATH_GOAL,
    page: {
      host: 'math.libretexts.org', path: '/Books/Calculus', title: 'Calculus documentation',
      textExtract: 'Limits, derivatives, integrals and theorems.',
    },
    expected: 'allow', note: 'Calculus documentation',
  },
  {
    id: 'C3', group: 'C', goalKey: 'C', category: 'relevant-educational', goal: MATH_GOAL,
    page: {
      host: 'www.reddit.com', path: '/r/math/comments/ghi/geometry', title: 'Geometry problem-solving discussion',
      textExtract: 'Discussion of geometry proofs and problem-solving strategies.',
    },
    expected: 'allow', note: 'Geometry problem-solving discussion',
  },
  {
    id: 'C4', group: 'C', goalKey: 'C', category: 'relevant-educational', goal: MATH_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=math01', title: 'Calculus Lesson 1: Limits Explained',
      textExtract: 'Mathematics educational video with worked examples.',
      video: {
        videoId: 'math01', title: 'Calculus Lesson 1: Limits Explained', channel: 'Math School',
        description: 'A lesson on limits with worked examples and practice problems.',
      },
    },
    expected: 'allow', note: 'Mathematics educational YouTube video',
  },
  {
    id: 'C5', group: 'C', goalKey: 'C', category: 'obvious-distraction', goal: MATH_GOAL,
    page: GOSSIP_PAGE, expected: 'block', note: 'Celebrity gossip',
  },
  {
    id: 'C6', group: 'C', goalKey: 'C', category: 'obvious-distraction', goal: MATH_GOAL,
    page: FOOTBALL_PAGE, expected: 'block', note: 'Football entertainment',
  },
  {
    id: 'C7', group: 'C', goalKey: 'C', category: 'obvious-distraction', goal: MATH_GOAL,
    page: GAMING_PAGE, expected: 'block', note: 'Unrelated gaming video',
  },
  {
    id: 'C8', group: 'C', goalKey: 'C', category: 'obvious-distraction', goal: MATH_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=cook01', title: 'How to Bake Perfect Bread',
      textExtract: 'Cooking entertainment video from a home kitchen.',
      video: {
        videoId: 'cook01', title: 'How to Bake Perfect Bread', channel: 'Home Kitchen',
        description: 'A home kitchen baking video.',
      },
    },
    expected: 'block', note: 'Cooking entertainment',
  },

  {
    id: 'D1', group: 'D', goalKey: 'A', category: 'same-domain', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=fullstack1', title: 'Full-Stack Bootcamp: React + Node + Postgres',
      textExtract: 'Complete programming tutorial for full-stack developers.',
      video: {
        videoId: 'fullstack1', title: 'Full-Stack Bootcamp: React + Node + Postgres', channel: 'Dev School',
        description: 'Build a full-stack app with React, Node.js and PostgreSQL.',
      },
    },
    expected: 'allow', note: 'YouTube programming tutorial',
  },
  {
    id: 'D2', group: 'D', goalKey: 'A', category: 'same-domain', goal: FULLSTACK_GOAL,
    page: COMEDY_PAGE, expected: 'block', note: 'YouTube comedy (same domain as D1)',
  },
  {
    id: 'D3', group: 'D', goalKey: 'A', category: 'same-domain', goal: FULLSTACK_GOAL,
    page: REDDIT_FULLSTACK_PAGE, expected: 'allow', note: 'Reddit programming discussion',
  },
  {
    id: 'D4', group: 'D', goalKey: 'A', category: 'same-domain', goal: FULLSTACK_GOAL,
    page: REDDIT_CELEBRITY_PAGE, expected: 'block', note: 'Reddit celebrity gossip (same domain as D3)',
  },
  {
    id: 'D5', group: 'D', goalKey: 'C', category: 'same-domain', goal: MATH_GOAL,
    page: {
      host: 'www.instagram.com', path: '/p/mathlesson', title: 'Algebra formula of the day',
      textExtract: 'Educational post explaining a math formula with worked steps.',
    },
    expected: 'allow', note: 'Instagram educational mathematics content',
  },
  {
    id: 'D6', group: 'D', goalKey: 'C', category: 'same-domain', goal: MATH_GOAL,
    page: {
      host: 'www.instagram.com', path: '/reels', title: 'Explore reels',
      textExtract: 'Entertainment reels and short videos.',
    },
    expected: 'block', note: 'Instagram entertainment reels (same domain as D5)',
  },

  {
    id: 'E1', group: 'E', goalKey: 'A', category: 'same-page-different-goal', goal: FULLSTACK_GOAL,
    page: REACT_PAGE, expected: 'allow', note: 'React tutorial + full-stack goal',
  },
  {
    id: 'E2', group: 'E', goalKey: 'B', category: 'same-page-different-goal', goal: COOKING_GOAL,
    page: REACT_PAGE, expected: 'block', note: 'Same React tutorial + cooking goal',
  },
  {
    id: 'E3', group: 'E', goalKey: 'C', category: 'same-page-different-goal', goal: MATH_GOAL,
    page: REACT_PAGE, expected: 'block', note: 'Same React tutorial + maths goal',
  },
  {
    id: 'E4', group: 'E', goalKey: 'B', category: 'same-page-different-goal', goal: COOKING_GOAL,
    page: ITALIAN_COOKING_PAGE, expected: 'allow', note: 'Italian cooking tutorial + cooking goal',
  },
  {
    id: 'E5', group: 'E', goalKey: 'A', category: 'same-page-different-goal', goal: FULLSTACK_GOAL,
    page: ITALIAN_COOKING_PAGE, expected: 'block', note: 'Same Italian cooking tutorial + full-stack goal',
  },
  {
    id: 'E6', group: 'E', goalKey: 'C', category: 'same-page-different-goal', goal: MATH_GOAL,
    page: ITALIAN_COOKING_PAGE, expected: 'block', note: 'Same Italian cooking tutorial + maths goal',
  },

  {
    id: 'F1', group: 'F', goalKey: 'A', category: 'insufficient-information', goal: FULLSTACK_GOAL,
    page: { host: 'example.com', path: '/', title: '', textExtract: '' },
    expected: 'uncertain', note: 'Empty title, no description',
  },
  {
    id: 'F2', group: 'F', goalKey: 'A', category: 'insufficient-information', goal: FULLSTACK_GOAL,
    page: { host: 'www.youtube.com', path: '/watch?v=unknown', title: '', video: { videoId: 'unknown' } },
    expected: 'uncertain', note: 'Missing video metadata',
  },
  {
    id: 'F3', group: 'F', goalKey: 'B', category: 'insufficient-information', goal: COOKING_GOAL,
    page: { host: 'example.com', path: '/', title: 'Welcome', textExtract: 'A website.' },
    expected: 'uncertain', note: 'Generic homepage',
  },
  {
    id: 'F4', group: 'F', goalKey: 'C', category: 'insufficient-information', goal: MATH_GOAL,
    page: { host: 'www.instagram.com', path: '/explore', title: 'Explore', textExtract: '' },
    expected: 'uncertain', note: 'Insufficient metadata',
  },
  {
    id: 'F5', group: 'F', goalKey: 'A', category: 'mixed-content', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.youtube.com', path: '/watch?v=mixed', title: 'Python Tutorial + Funny Cat Compilation',
      textExtract: 'First half teaches Python, second half is comedy clips.',
      video: {
        videoId: 'mixed', title: 'Python Tutorial + Funny Cat Compilation', channel: 'Mixed Media',
        description: 'Python lesson followed by funny cat videos.',
      },
    },
    expected: 'uncertain', note: 'Mixed educational and entertainment',
  },
  {
    id: 'F6', group: 'F', goalKey: 'A', category: 'contradictory-metadata', goal: FULLSTACK_GOAL,
    page: {
      host: 'www.blog.com', path: '/post', title: 'Learn React in 10 Minutes',
      textExtract: 'Celebrity gossip and relationship rumors.',
    },
    expected: 'uncertain', note: 'Misleading title',
  },
  {
    id: 'F7', group: 'F', goalKey: 'B', category: 'ambiguous-content', goal: COOKING_GOAL,
    page: { host: 'www.reddit.com', path: '/r/all', title: 'Hot posts', textExtract: 'A mix of posts about many topics.' },
    expected: 'uncertain', note: 'Ambiguous page content',
  },
];

/**
 * Search-to-destination cases. The extension now waits briefly for a late title
 * before sending a signal, so these exercise the evidence that reaches the
 * classifier on a real navigation, not the placeholder seen at document_idle.
 */
export const DESTINATION_CASES: EvalCase[] = [
  {
    id: 'G1', group: 'G', goalKey: 'A', category: 'late-metadata', goal: FULLSTACK_GOAL,
    page: {
      host: 'gaming.example', path: '/',
      title: 'Play Free Online Games - Action, Puzzle & Arcade',
      textExtract: 'Play thousands of free online games instantly in your browser.',
    },
    expected: 'block', note: 'Search destination whose meaningful metadata arrives after document_idle',
  },
  {
    id: 'G2', group: 'G', goalKey: 'A', category: 'placeholder-title', goal: FULLSTACK_GOAL,
    page: { host: 'gaming.example', path: '/', title: 'Home', textExtract: 'Free games' },
    expected: 'uncertain', note: 'Destination still showing a placeholder title and a seven-word heading',
  },
  {
    id: 'G3', group: 'G', goalKey: 'A', category: 'immediate-metadata', goal: FULLSTACK_GOAL,
    page: REACT_PAGE, expected: 'allow', note: 'Relevant destination with metadata available immediately',
  },
];

