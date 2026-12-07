/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

import { AdminConfig } from './admin.types';
import { D1Storage } from './d1.db';
import { KvrocksStorage } from './kvrocks.db';
import { RedisStorage } from './redis.db';
import { Favorite, IStorage, PlayRecord, SkipConfig } from './types';
import { UpstashRedisStorage } from './upstash.db';

export type StorageType =
  | 'localstorage'
  | 'redis'
  | 'upstash'
  | 'kvrocks'
  | 'd1';

// 动态读取当前存储类型，避免在 Cloudflare Workers 模块初始化阶段过早固化环境变量
export function getStorageType(): StorageType {
  return (
    (process.env.NEXT_PUBLIC_STORAGE_TYPE as StorageType | undefined) ||
    'localstorage'
  );
}

// 创建存储实例（按需延迟创建，不在模块顶层触发任何网络/IO）
function createStorage(storageType: StorageType): IStorage {
  switch (storageType) {
    case 'd1':
      return new D1Storage();
    case 'redis':
      return new RedisStorage();
    case 'upstash':
      return new UpstashRedisStorage();
    case 'kvrocks':
      return new KvrocksStorage();
    case 'localstorage':
    default:
      return null as unknown as IStorage;
  }
}

// 单例存储实例
let storageInstance: IStorage | null = null;
let storageInstanceType: StorageType | null = null;

function getStorage(): IStorage {
  const currentType = getStorageType();
  if (!storageInstance || storageInstanceType !== currentType) {
    storageInstance = createStorage(currentType);
    storageInstanceType = currentType;
  }
  return storageInstance;
}

// 工具函数：生成存储key
export function generateStorageKey(source: string, id: string): string {
  return `${source}+${id}`;
}

// 导出便捷方法
export class DbManager {
  private migrated = false;
  private migrationPromise: Promise<void> | null = null;

  /**
   * 惰性获取当前存储后端（禁止在模块全局作用域发起 I/O，兼容 Cloudflare Workers）
   */
  public get storage(): IStorage {
    return getStorage();
  }

  /** 在首次请求内惰性执行必要的数据迁移（仅针对实现迁移钩子的存储后端） */
  private async ensureMigrated(): Promise<void> {
    if (this.migrated) return;

    const currentStorage = this.storage;
    if (!currentStorage) {
      this.migrated = true;
      return;
    }

    if (
      typeof currentStorage.migrateData !== 'function' &&
      typeof currentStorage.migratePasswords !== 'function'
    ) {
      this.migrated = true;
      return;
    }

    if (!this.migrationPromise) {
      this.migrationPromise = (async () => {
        try {
          if (typeof currentStorage.migrateData === 'function') {
            await currentStorage.migrateData();
          }
          if (typeof currentStorage.migratePasswords === 'function') {
            await currentStorage.migratePasswords();
          }
          this.migrated = true;
        } catch (err) {
          console.error('数据迁移异常:', err);
          this.migrationPromise = null;
        }
      })();
    }

    await this.migrationPromise;
  }

  // 播放记录相关方法
  async getPlayRecord(
    userName: string,
    source: string,
    id: string
  ): Promise<PlayRecord | null> {
    const key = generateStorageKey(source, id);
    return this.storage.getPlayRecord(userName, key);
  }

  async savePlayRecord(
    userName: string,
    source: string,
    id: string,
    record: PlayRecord
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.setPlayRecord(userName, key, record);
  }

  async savePlayRecordByKey(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    await this.storage.setPlayRecord(userName, key, record);
  }

  async getAllPlayRecords(userName: string): Promise<{
    [key: string]: PlayRecord;
  }> {
    await this.ensureMigrated();
    return this.storage.getAllPlayRecords(userName);
  }

  async deletePlayRecord(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.deletePlayRecord(userName, key);
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    await this.storage.deleteAllPlayRecords(userName);
  }

  // 收藏相关方法
  async getFavorite(
    userName: string,
    source: string,
    id: string
  ): Promise<Favorite | null> {
    const key = generateStorageKey(source, id);
    return this.storage.getFavorite(userName, key);
  }

  async saveFavorite(
    userName: string,
    source: string,
    id: string,
    favorite: Favorite
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.setFavorite(userName, key, favorite);
  }

  async saveFavoriteByKey(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    await this.storage.setFavorite(userName, key, favorite);
  }

  async getAllFavorites(
    userName: string
  ): Promise<{ [key: string]: Favorite }> {
    await this.ensureMigrated();
    return this.storage.getAllFavorites(userName);
  }

  async deleteFavorite(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.deleteFavorite(userName, key);
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    await this.storage.deleteAllFavorites(userName);
  }

  async isFavorited(
    userName: string,
    source: string,
    id: string
  ): Promise<boolean> {
    const favorite = await this.getFavorite(userName, source, id);
    return favorite !== null;
  }

  // ---------- 用户相关 ----------
  async registerUser(userName: string, password: string): Promise<void> {
    await this.storage.registerUser(userName, password);
  }

  async importUser(userName: string, passwordOrHash: string): Promise<void> {
    if (typeof this.storage.importUser === 'function') {
      await this.storage.importUser(userName, passwordOrHash);
    } else {
      await this.storage.registerUser(userName, passwordOrHash);
    }
  }

  async getUserPasswordHash(userName: string): Promise<string | null> {
    const currentStorage = this.storage as any;
    if (typeof currentStorage?.getUserPasswordHash === 'function') {
      return currentStorage.getUserPasswordHash(userName);
    }
    if (currentStorage && typeof currentStorage.client?.get === 'function') {
      return currentStorage.client.get(`u:${userName}:pwd`);
    }
    return null;
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    return this.storage.verifyUser(userName, password);
  }

  // 检查用户是否已存在
  async checkUserExist(userName: string): Promise<boolean> {
    return this.storage.checkUserExist(userName);
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    await this.storage.changePassword(userName, newPassword);
  }

  async deleteUser(userName: string): Promise<void> {
    await this.storage.deleteUser(userName);
  }

  // ---------- 搜索历史 ----------
  async getSearchHistory(userName: string): Promise<string[]> {
    return this.storage.getSearchHistory(userName);
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    await this.storage.addSearchHistory(userName, keyword);
  }

  async deleteSearchHistory(
    userName: string,
    keyword?: string
  ): Promise<void> {
    await this.storage.deleteSearchHistory(userName, keyword);
  }

  // 获取全部用户名
  async getAllUsers(): Promise<string[]> {
    if (typeof (this.storage as any)?.getAllUsers === 'function') {
      return (this.storage as any).getAllUsers();
    }
    return [];
  }

  // ---------- 管理员配置 ----------
  async getAdminConfig(): Promise<AdminConfig | null> {
    if (typeof (this.storage as any)?.getAdminConfig === 'function') {
      return (this.storage as any).getAdminConfig();
    }
    return null;
  }

  async saveAdminConfig(config: AdminConfig): Promise<void> {
    if (typeof (this.storage as any)?.setAdminConfig === 'function') {
      await (this.storage as any).setAdminConfig(config);
    }
  }

  // ---------- 跳过片头片尾配置 ----------
  async getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null> {
    if (typeof (this.storage as any)?.getSkipConfig === 'function') {
      return (this.storage as any).getSkipConfig(userName, source, id);
    }
    return null;
  }

  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    if (typeof (this.storage as any)?.setSkipConfig === 'function') {
      await (this.storage as any).setSkipConfig(userName, source, id, config);
    }
  }

  async deleteSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    if (typeof (this.storage as any)?.deleteSkipConfig === 'function') {
      await (this.storage as any).deleteSkipConfig(userName, source, id);
    }
  }

  async getAllSkipConfigs(
    userName: string
  ): Promise<{ [key: string]: SkipConfig }> {
    if (typeof (this.storage as any)?.getAllSkipConfigs === 'function') {
      return (this.storage as any).getAllSkipConfigs(userName);
    }
    return {};
  }

  // ---------- 直播源持久化缓存 ----------
  async getLiveCache<T>(
    sourceKey: string
  ): Promise<{ data: T; updatedAt: number } | null> {
    if (typeof this.storage?.getLiveCache === 'function') {
      return this.storage.getLiveCache<T>(sourceKey);
    }
    return null;
  }

  async setLiveCache<T>(sourceKey: string, data: T): Promise<void> {
    if (typeof this.storage?.setLiveCache === 'function') {
      await this.storage.setLiveCache<T>(sourceKey, data);
    }
  }

  async deleteLiveCache(sourceKey: string): Promise<void> {
    if (typeof this.storage?.deleteLiveCache === 'function') {
      await this.storage.deleteLiveCache(sourceKey);
    }
  }

  // ---------- 数据清理 ----------
  async clearAllData(): Promise<void> {
    if (typeof (this.storage as any)?.clearAllData === 'function') {
      await (this.storage as any).clearAllData();
    } else {
      throw new Error('存储类型不支持清空数据操作');
    }
  }
}

// 导出默认实例（构造函数零 I/O）
export const db = new DbManager();
