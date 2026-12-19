export * from './domain';
export * from './categories';
export * from './errors';
export * from './auth';
export * from './devices';
export * from './goals';
export * from './restrictions';
export * from './sessions';
export * from './classification';
export * from './events';
export * from './analytics';
export * from './account';
export * from './task-plans';
export * from './study';
export * from './breaks';

/** API version prefix. Kept in one place so clients and servers cannot drift. */
export const API_PREFIX = '/api/v1';

export const API_ROUTES = {
  register: `${API_PREFIX}/auth/register`,
  login: `${API_PREFIX}/auth/login`,
  refresh: `${API_PREFIX}/auth/refresh`,
  logout: `${API_PREFIX}/auth/logout`,
  me: `${API_PREFIX}/auth/me`,
  deviceRegister: `${API_PREFIX}/devices/register`,
  deviceHeartbeat: `${API_PREFIX}/devices/heartbeat`,
  devices: `${API_PREFIX}/devices`,
  goals: `${API_PREFIX}/goals`,
  restrictions: `${API_PREFIX}/restrictions`,
  sessionsPrepare: `${API_PREFIX}/sessions/prepare`,
  sessionsActive: `${API_PREFIX}/sessions/active`,
  sessionsHistory: `${API_PREFIX}/sessions/history`,
  classify: `${API_PREFIX}/classify`,
  feedback: `${API_PREFIX}/feedback`,
  activityBatch: `${API_PREFIX}/activity/batch`,
  analyticsSummary: `${API_PREFIX}/analytics/summary`,
  analyticsHistory: `${API_PREFIX}/analytics/history`,
  accountExport: `${API_PREFIX}/account/export`,
  account: `${API_PREFIX}/account`,
  flags: `${API_PREFIX}/flags`,
  health: `${API_PREFIX}/health`,
  studyUnderstanding: `${API_PREFIX}/study/understanding`,
  studyStrategy: `${API_PREFIX}/study/strategy`,
  studyObjectives: `${API_PREFIX}/study/objectives`,
  studySessionsPrepare: `${API_PREFIX}/study/sessions/prepare`,
  studySessionsReport: `${API_PREFIX}/study/sessions`, // + `/:id/report`
  studyHistory: `${API_PREFIX}/study/history`,
} as const;

