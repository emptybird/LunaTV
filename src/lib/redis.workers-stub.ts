/* eslint-disable @typescript-eslint/no-explicit-any */

import { IStorage } from './types';

function throwUnsupported(name: string): never {
  throw new Error(
    `Cloudflare Workers 环境不支持原生 ${name} TCP 连接，请将 NEXT_PUBLIC_STORAGE_TYPE 设置为 "d1" 或 "upstash"`
  );
}

export class RedisStorage implements IStorage {
  constructor() {
    throwUnsupported('Redis');
  }
  getPlayRecord(): any { throwUnsupported('Redis'); }
  setPlayRecord(): any { throwUnsupported('Redis'); }
  getAllPlayRecords(): any { throwUnsupported('Redis'); }
  deletePlayRecord(): any { throwUnsupported('Redis'); }
  deleteAllPlayRecords(): any { throwUnsupported('Redis'); }
  getFavorite(): any { throwUnsupported('Redis'); }
  setFavorite(): any { throwUnsupported('Redis'); }
  getAllFavorites(): any { throwUnsupported('Redis'); }
  deleteFavorite(): any { throwUnsupported('Redis'); }
  deleteAllFavorites(): any { throwUnsupported('Redis'); }
  registerUser(): any { throwUnsupported('Redis'); }
  verifyUser(): any { throwUnsupported('Redis'); }
  checkUserExist(): any { throwUnsupported('Redis'); }
  changePassword(): any { throwUnsupported('Redis'); }
  deleteUser(): any { throwUnsupported('Redis'); }
  getSearchHistory(): any { throwUnsupported('Redis'); }
  addSearchHistory(): any { throwUnsupported('Redis'); }
  deleteSearchHistory(): any { throwUnsupported('Redis'); }
  getAllUsers(): any { throwUnsupported('Redis'); }
  getAdminConfig(): any { throwUnsupported('Redis'); }
  setAdminConfig(): any { throwUnsupported('Redis'); }
  getSkipConfig(): any { throwUnsupported('Redis'); }
  setSkipConfig(): any { throwUnsupported('Redis'); }
  deleteSkipConfig(): any { throwUnsupported('Redis'); }
  getAllSkipConfigs(): any { throwUnsupported('Redis'); }
  clearAllData(): any { throwUnsupported('Redis'); }
}

export class KvrocksStorage implements IStorage {
  constructor() {
    throwUnsupported('Kvrocks');
  }
  getPlayRecord(): any { throwUnsupported('Kvrocks'); }
  setPlayRecord(): any { throwUnsupported('Kvrocks'); }
  getAllPlayRecords(): any { throwUnsupported('Kvrocks'); }
  deletePlayRecord(): any { throwUnsupported('Kvrocks'); }
  deleteAllPlayRecords(): any { throwUnsupported('Kvrocks'); }
  getFavorite(): any { throwUnsupported('Kvrocks'); }
  setFavorite(): any { throwUnsupported('Kvrocks'); }
  getAllFavorites(): any { throwUnsupported('Kvrocks'); }
  deleteFavorite(): any { throwUnsupported('Kvrocks'); }
  deleteAllFavorites(): any { throwUnsupported('Kvrocks'); }
  registerUser(): any { throwUnsupported('Kvrocks'); }
  verifyUser(): any { throwUnsupported('Kvrocks'); }
  checkUserExist(): any { throwUnsupported('Kvrocks'); }
  changePassword(): any { throwUnsupported('Kvrocks'); }
  deleteUser(): any { throwUnsupported('Kvrocks'); }
  getSearchHistory(): any { throwUnsupported('Kvrocks'); }
  addSearchHistory(): any { throwUnsupported('Kvrocks'); }
  deleteSearchHistory(): any { throwUnsupported('Kvrocks'); }
  getAllUsers(): any { throwUnsupported('Kvrocks'); }
  getAdminConfig(): any { throwUnsupported('Kvrocks'); }
  setAdminConfig(): any { throwUnsupported('Kvrocks'); }
  getSkipConfig(): any { throwUnsupported('Kvrocks'); }
  setSkipConfig(): any { throwUnsupported('Kvrocks'); }
  deleteSkipConfig(): any { throwUnsupported('Kvrocks'); }
  getAllSkipConfigs(): any { throwUnsupported('Kvrocks'); }
  clearAllData(): any { throwUnsupported('Kvrocks'); }
}
