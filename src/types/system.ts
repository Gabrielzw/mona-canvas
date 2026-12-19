export type ThemeMode = "dark" | "light" | "system";

export type ResolvedTheme = "dark" | "light";

export type AppView = "projects" | "canvas" | "assets" | "settings";

export interface AppSettings {
  theme: ThemeMode;
  autoUpdateCheck: boolean;
}

export interface DataPaths {
  dataRoot: string;
  migrationError: string | null;
  preferredRoot: string;
  isFallback: boolean;
  fallbackReason: string | null;
  dbPath: string;
  logsDir: string;
  projectsDir: string;
  globalAssetsDir: string;
  cacheDir: string;
  templatesDir: string;
}

export interface DbStatus {
  schemaVersion: number;
  sqliteVersion: string;
  tables: string[];
  projectCount: number;
}

export interface SystemInfo {
  appName: string;
  appVersion: string;
  os: string;
  arch: string;
  dataPaths: DataPaths;
  logFile: string;
  assetProbePath: string;
  db: DbStatus;
  pendingWorkspace: string | null;
}
