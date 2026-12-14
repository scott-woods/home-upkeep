export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  RP_ID: string;
  ORIGIN: string;
  HOUSEHOLD_TZ: string;
}

export interface SessionUser {
  id: number;
  name: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: SessionUser };
};
