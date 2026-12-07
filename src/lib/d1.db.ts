/* eslint-disable no-console, @typescript-eslint/no-explicit-any */

import { env } from 'cloudflare:workers';

import { AdminConfig } from './admin.types';
import { hashPassword, isHashed, verifyPassword } from './password';
import { Favorite, IStorage, PlayRecord, SkipConfig } from './types';

const SEARCH_HISTORY_LIMIT = 20;
const ADMIN_CONFIG_ROW_ID = 'default';

interface D1Env {
  DB?: D1Database;
}

function getD1Database(): D1Database {
  const db = (env as unknown as D1Env)?.DB;
  if (!db) {
    throw new Error(
      'Cloudflare D1 binding "DB" 未配置，请检查 cloudflare.config.ts 中的 env.DB 配置'
    );
  }
  return db;
}

/**
 * 基于 Cloudflare D1 (SQLite) 的存储实现
 */
export class D1Storage implements IStorage {
  private schemaReady = false;
  private schemaPromise: Promise<void> | null = null;

  private get db(): D1Database {
    return getD1Database();
  }

  /**
   * 兜底建表：标准部署应先执行 migrations/0001_init.sql；
   * 若首次运行尚未执行迁移，则在首次请求时自动确保基础表存在。
   */
  private async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    if (this.schemaPromise) {
      await this.schemaPromise;
      return;
    }

    this.schemaPromise = (async () => {
      const statements = [
        `CREATE TABLE IF NOT EXISTS users (
          username TEXT PRIMARY KEY,
          password_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS play_records (
          username TEXT NOT NULL,
          storage_key TEXT NOT NULL,
          data TEXT NOT NULL,
          save_time INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (username, storage_key)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_play_records_user_time ON play_records (username, save_time DESC)`,
        `CREATE TABLE IF NOT EXISTS favorites (
          username TEXT NOT NULL,
          storage_key TEXT NOT NULL,
          data TEXT NOT NULL,
          save_time INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (username, storage_key)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_favorites_user_time ON favorites (username, save_time DESC)`,
        `CREATE TABLE IF NOT EXISTS search_history (
          username TEXT NOT NULL,
          keyword TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (username, keyword)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_search_history_user_time ON search_history (username, updated_at DESC)`,
        `CREATE TABLE IF NOT EXISTS skip_configs (
          username TEXT NOT NULL,
          storage_key TEXT NOT NULL,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (username, storage_key)
        )`,
        `CREATE TABLE IF NOT EXISTS admin_config (
          id TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS live_cache (
          source_key TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      ];

      await this.db.batch(statements.map((sql) => this.db.prepare(sql)));
      this.schemaReady = true;
    })().catch((err) => {
      this.schemaPromise = null;
      throw err;
    });

    await this.schemaPromise;
  }

  // ---------- 播放记录 ----------
  async getPlayRecord(
    userName: string,
    key: string
  ): Promise<PlayRecord | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare(
        'SELECT data FROM play_records WHERE username = ?1 AND storage_key = ?2'
      )
      .bind(userName, key)
      .first<{ data: string }>();

    if (!row?.data) return null;
    try {
      return JSON.parse(row.data) as PlayRecord;
    } catch {
      return null;
    }
  }

  async setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    await this.ensureSchema();
    const saveTime = Number(record.save_time) || Date.now();
    await this.db
      .prepare(
        `INSERT INTO play_records (username, storage_key, data, save_time)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(username, storage_key) DO UPDATE SET
           data = excluded.data,
           save_time = excluded.save_time`
      )
      .bind(userName, key, JSON.stringify(record), saveTime)
      .run();
  }

  async getAllPlayRecords(
    userName: string
  ): Promise<{ [key: string]: PlayRecord }> {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        'SELECT storage_key, data FROM play_records WHERE username = ?1 ORDER BY save_time DESC'
      )
      .bind(userName)
      .all<{ storage_key: string; data: string }>();

    const map: Record<string, PlayRecord> = {};
    for (const row of results || []) {
      try {
        map[row.storage_key] = JSON.parse(row.data) as PlayRecord;
      } catch {
        // 忽略损坏单条记录
      }
    }
    return map;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare(
        'DELETE FROM play_records WHERE username = ?1 AND storage_key = ?2'
      )
      .bind(userName, key)
      .run();
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare('DELETE FROM play_records WHERE username = ?1')
      .bind(userName)
      .run();
  }

  // ---------- 收藏 ----------
  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare(
        'SELECT data FROM favorites WHERE username = ?1 AND storage_key = ?2'
      )
      .bind(userName, key)
      .first<{ data: string }>();

    if (!row?.data) return null;
    try {
      return JSON.parse(row.data) as Favorite;
    } catch {
      return null;
    }
  }

  async setFavorite(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    await this.ensureSchema();
    const saveTime = Number(favorite.save_time) || Date.now();
    await this.db
      .prepare(
        `INSERT INTO favorites (username, storage_key, data, save_time)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(username, storage_key) DO UPDATE SET
           data = excluded.data,
           save_time = excluded.save_time`
      )
      .bind(userName, key, JSON.stringify(favorite), saveTime)
      .run();
  }

  async getAllFavorites(
    userName: string
  ): Promise<{ [key: string]: Favorite }> {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        'SELECT storage_key, data FROM favorites WHERE username = ?1 ORDER BY save_time DESC'
      )
      .bind(userName)
      .all<{ storage_key: string; data: string }>();

    const map: Record<string, Favorite> = {};
    for (const row of results || []) {
      try {
        map[row.storage_key] = JSON.parse(row.data) as Favorite;
      } catch {
        // 忽略损坏单条记录
      }
    }
    return map;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare('DELETE FROM favorites WHERE username = ?1 AND storage_key = ?2')
      .bind(userName, key)
      .run();
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare('DELETE FROM favorites WHERE username = ?1')
      .bind(userName)
      .run();
  }

  // ---------- 用户注册 / 登录 ----------
  async registerUser(userName: string, password: string): Promise<void> {
    await this.ensureSchema();
    const hashed = hashPassword(password);
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO users (username, password_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(username) DO UPDATE SET
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at`
      )
      .bind(userName, hashed, now)
      .run();
  }

  async importUser(userName: string, passwordOrHash: string): Promise<void> {
    await this.ensureSchema();
    const stored = isHashed(passwordOrHash)
      ? passwordOrHash
      : hashPassword(passwordOrHash);
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO users (username, password_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(username) DO UPDATE SET
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at`
      )
      .bind(userName, stored, now)
      .run();
  }

  async getUserPasswordHash(userName: string): Promise<string | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare('SELECT password_hash FROM users WHERE username = ?1')
      .bind(userName)
      .first<{ password_hash: string }>();
    return row?.password_hash ?? null;
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    await this.ensureSchema();
    const row = await this.db
      .prepare('SELECT password_hash FROM users WHERE username = ?1')
      .bind(userName)
      .first<{ password_hash: string }>();

    if (!row?.password_hash) return false;

    const ok = verifyPassword(password, row.password_hash);
    if (ok && !isHashed(row.password_hash)) {
      const hashed = hashPassword(password);
      await this.db
        .prepare(
          'UPDATE users SET password_hash = ?2, updated_at = ?3 WHERE username = ?1'
        )
        .bind(userName, hashed, Date.now())
        .run();
    }
    return ok;
  }

  async checkUserExist(userName: string): Promise<boolean> {
    await this.ensureSchema();
    const row = await this.db
      .prepare('SELECT 1 AS ok FROM users WHERE username = ?1 LIMIT 1')
      .bind(userName)
      .first<{ ok: number }>();
    return Boolean(row);
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    await this.ensureSchema();
    const hashed = hashPassword(newPassword);
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO users (username, password_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(username) DO UPDATE SET
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at`
      )
      .bind(userName, hashed, now)
      .run();
  }

  async deleteUser(userName: string): Promise<void> {
    await this.ensureSchema();
    await this.db.batch([
      this.db.prepare('DELETE FROM users WHERE username = ?1').bind(userName),
      this.db
        .prepare('DELETE FROM play_records WHERE username = ?1')
        .bind(userName),
      this.db
        .prepare('DELETE FROM favorites WHERE username = ?1')
        .bind(userName),
      this.db
        .prepare('DELETE FROM search_history WHERE username = ?1')
        .bind(userName),
      this.db
        .prepare('DELETE FROM skip_configs WHERE username = ?1')
        .bind(userName),
    ]);
  }

  // ---------- 搜索历史 ----------
  async getSearchHistory(userName: string): Promise<string[]> {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        'SELECT keyword FROM search_history WHERE username = ?1 ORDER BY updated_at DESC LIMIT ?2'
      )
      .bind(userName, SEARCH_HISTORY_LIMIT)
      .all<{ keyword: string }>();

    return (results || []).map((row) => String(row.keyword));
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    await this.ensureSchema();
    const now = Date.now();
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO search_history (username, keyword, updated_at)
           VALUES (?1, ?2, ?3)
           ON CONFLICT(username, keyword) DO UPDATE SET
             updated_at = excluded.updated_at`
        )
        .bind(userName, String(keyword), now),
      this.db
        .prepare(
          `DELETE FROM search_history
           WHERE username = ?1
             AND keyword NOT IN (
               SELECT keyword FROM search_history
               WHERE username = ?1
               ORDER BY updated_at DESC
               LIMIT ?2
             )`
        )
        .bind(userName, SEARCH_HISTORY_LIMIT),
    ]);
  }

  async deleteSearchHistory(
    userName: string,
    keyword?: string
  ): Promise<void> {
    await this.ensureSchema();
    if (keyword) {
      await this.db
        .prepare(
          'DELETE FROM search_history WHERE username = ?1 AND keyword = ?2'
        )
        .bind(userName, String(keyword))
        .run();
    } else {
      await this.db
        .prepare('DELETE FROM search_history WHERE username = ?1')
        .bind(userName)
        .run();
    }
  }

  // ---------- 用户列表 ----------
  async getAllUsers(): Promise<string[]> {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare('SELECT username FROM users ORDER BY created_at ASC')
      .all<{ username: string }>();
    return (results || []).map((row) => String(row.username));
  }

  // ---------- 管理员配置 ----------
  async getAdminConfig(): Promise<AdminConfig | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare('SELECT data FROM admin_config WHERE id = ?1')
      .bind(ADMIN_CONFIG_ROW_ID)
      .first<{ data: string }>();

    if (!row?.data) return null;
    try {
      return JSON.parse(row.data) as AdminConfig;
    } catch {
      return null;
    }
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    await this.ensureSchema();
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO admin_config (id, data, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
      .bind(ADMIN_CONFIG_ROW_ID, JSON.stringify(config), now)
      .run();
  }

  // ---------- 跳过片头片尾配置 ----------
  private skipKey(source: string, id: string): string {
    return `${source}+${id}`;
  }

  async getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare(
        'SELECT data FROM skip_configs WHERE username = ?1 AND storage_key = ?2'
      )
      .bind(userName, this.skipKey(source, id))
      .first<{ data: string }>();

    if (!row?.data) return null;
    try {
      return JSON.parse(row.data) as SkipConfig;
    } catch {
      return null;
    }
  }

  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare(
        `INSERT INTO skip_configs (username, storage_key, data, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(username, storage_key) DO UPDATE SET
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
      .bind(
        userName,
        this.skipKey(source, id),
        JSON.stringify(config),
        Date.now()
      )
      .run();
  }

  async deleteSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare(
        'DELETE FROM skip_configs WHERE username = ?1 AND storage_key = ?2'
      )
      .bind(userName, this.skipKey(source, id))
      .run();
  }

  async getAllSkipConfigs(
    userName: string
  ): Promise<{ [key: string]: SkipConfig }> {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        'SELECT storage_key, data FROM skip_configs WHERE username = ?1'
      )
      .bind(userName)
      .all<{ storage_key: string; data: string }>();

    const map: Record<string, SkipConfig> = {};
    for (const row of results || []) {
      try {
        map[row.storage_key] = JSON.parse(row.data) as SkipConfig;
      } catch {
        // 忽略损坏记录
      }
    }
    return map;
  }

  // ---------- 直播源 / EPG 持久化缓存（无状态 Workers 跨请求共享） ----------
  async getLiveCache<T>(sourceKey: string): Promise<{ data: T; updatedAt: number } | null> {
    await this.ensureSchema();
    const row = await this.db
      .prepare('SELECT data, updated_at FROM live_cache WHERE source_key = ?1')
      .bind(sourceKey)
      .first<{ data: string; updated_at: number }>();

    if (!row?.data) return null;
    try {
      return {
        data: JSON.parse(row.data) as T,
        updatedAt: Number(row.updated_at) || 0,
      };
    } catch {
      return null;
    }
  }

  async setLiveCache<T>(sourceKey: string, data: T): Promise<void> {
    await this.ensureSchema();
    const serialized = JSON.stringify(data);
    // D1 单行上限 2MB，留出余量，超大 EPG 跳过 D1 缓存避免报错
    if (serialized.length > 1_500_000) {
      console.warn(
        `[D1] live_cache [${sourceKey}] 体积过大 (${serialized.length} bytes)，跳过 D1 落库`
      );
      return;
    }
    await this.db
      .prepare(
        `INSERT INTO live_cache (source_key, data, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(source_key) DO UPDATE SET
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
      .bind(sourceKey, serialized, Date.now())
      .run();
  }

  async deleteLiveCache(sourceKey: string): Promise<void> {
    await this.ensureSchema();
    await this.db
      .prepare('DELETE FROM live_cache WHERE source_key = ?1')
      .bind(sourceKey)
      .run();
  }

  // ---------- 数据清理 ----------
  async clearAllData(): Promise<void> {
    await this.ensureSchema();
    await this.db.batch([
      this.db.prepare('DELETE FROM users'),
      this.db.prepare('DELETE FROM play_records'),
      this.db.prepare('DELETE FROM favorites'),
      this.db.prepare('DELETE FROM search_history'),
      this.db.prepare('DELETE FROM skip_configs'),
      this.db.prepare('DELETE FROM admin_config'),
    ]);
    console.log('D1 所有数据已清空');
  }
}
