import type { Profile, ProfileModel, Provider, ProviderType } from '../config/schema.js';
import type { LaunchScope } from '../config/schema.js';
import type { BackupManifestFile, WriteBackupFile } from '../config/store.js';

/** Режим области действия конфига агента */
export type { LaunchScope };

/** Базовый тип конфига агента (произвольный JSON-объект) */
export type AgentConfig = Record<string, unknown>;

/** Пути к конфигам агента для разных scope */
export interface AgentConfigPaths {
  global: string;
  project: string;
}

/** Интерфейс адаптера агента */
export interface AgentAdapter<TConfig extends AgentConfig = AgentConfig> {
  /** Уникальный идентификатор агента (например 'claude-code') */
  readonly id: string;

  /** Отображаемое имя агента */
  readonly displayName: string;

  /** Флаг разработки: скрыт из UI/CLI по умолчанию */
  readonly dev?: boolean;

  /**
   * Конфиг передаётся только через env-переменные: `writeConfig` — no-op,
   * файлы агента не создаются и не бэкапятся.
   */
  readonly envOnly?: boolean;

  /**
   * Native CLI authenticated outside AgentO (for example Google Antigravity).
   * AgentO never reads or writes its settings/auth files, and API profiles
   * cannot run it; it is launched only through its dedicated native route.
   */
  readonly nativeOnly?: boolean;

  /** Поддерживаемые типы провайдеров */
  readonly supportedProviderTypes: readonly ProviderType[];

  /** Возвращает пути к конфигам агента (global и project) */
  configPaths(cwd?: string): AgentConfigPaths;

  /** Читает текущий конфиг агента для указанного scope */
  readConfig(scope: LaunchScope, cwd?: string): Promise<TConfig | null>;

  /**
   * Опционально: возвращает все физические файлы, которые будут изменены launch transaction.
   * Если hook отсутствует, transaction использует readConfig/configPaths для single-file backup.
   */
  snapshotConfigFiles?(scope: LaunchScope, cwd?: string): Promise<WriteBackupFile[]>;

  /** Генерирует конфиг агента из профиля AgentO и списка провайдеров.
   * Использует первую пару (провайдер, модель) из профиля.
   */
  buildConfig(profile: Profile, providers: Provider[]): TConfig;

  /**
   * Optional adapter-specific effective model resolution (for example Codex's
   * own starting-model override). Defaults to the profile default model.
   */
  resolveModel?(
    profile: Profile,
    providers: Provider[],
  ): { model: ProfileModel; provider: Provider };

  /** Записывает конфиг агента для указанного scope */
  writeConfig(
    config: TConfig,
    scope: LaunchScope,
    cwd?: string,
    mergeEnabled?: boolean,
  ): Promise<void>;

  /**
   * Опционально: восстанавливает конкретный файл из backup manifest.
   * Нужен адаптерам, у которых один logical scope затрагивает несколько физических файлов.
   */
  restoreConfigFile?(file: BackupManifestFile, scope: LaunchScope, cwd?: string): Promise<void>;

  /** Additional flags containing non-secret, per-session adapter settings. */
  buildArgs?(profile: Profile): string[];

  /**
   * Опционально: возвращает env-переменные, которые нужно инжектировать при запуске агента.
   * Используется адаптерами (например Codex), которые хранят ключ API как ссылку на env-переменную.
   */
  buildEnv?(profile: Profile, providers: Provider[]): Record<string, string>;
}

/** Карта зарегистрированных адаптеров */
export type AdapterRegistry = Map<string, AgentAdapter>;
