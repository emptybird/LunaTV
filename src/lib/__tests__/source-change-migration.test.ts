process.env.STORAGE_TYPE = 'localstorage';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const db = require('@/lib/db.client');

const fav = {
  title: '第二个信号',
  source_name: 'iKun资源',
  year: '2026',
  cover: 'a.jpg',
  total_episodes: 2,
  save_time: 100,
};
const rec = { ...fav, index: 2, play_time: 600, total_time: 3600 };

beforeEach(() => localStorage.clear());

describe('moveFavorite', () => {
  test('旧源已收藏：挪到新源，保留收藏时间，更新集数和源名', async () => {
    await db.saveFavorite('ikun', '1', fav);
    const moved = await db.moveFavorite('ikun', '1', 'dytt', '9', {
      source_name: '电影天堂',
      total_episodes: 3,
      year: '',
    });
    const all = await db.getAllFavorites();
    expect(moved).toBe(true);
    expect(Object.keys(all)).toEqual(['dytt+9']);
    expect(all['dytt+9']).toMatchObject({
      source_name: '电影天堂',
      total_episodes: 3,
      year: '2026',
      save_time: 100,
    });
  });

  test('两边都已收藏：合并成一条，收藏时间取较早的', async () => {
    await db.saveFavorite('ikun', '1', { ...fav, save_time: 200 });
    await db.saveFavorite('dytt', '9', { ...fav, save_time: 50 });
    await db.moveFavorite('ikun', '1', 'dytt', '9', {});
    const all = await db.getAllFavorites();
    expect(Object.keys(all)).toEqual(['dytt+9']);
    expect(all['dytt+9'].save_time).toBe(50);
  });

  test('旧源没收藏：什么也不做', async () => {
    expect(await db.moveFavorite('ikun', '1', 'dytt', '9', {})).toBe(false);
    expect(await db.getAllFavorites()).toEqual({});
  });
});

describe('movePlayRecord', () => {
  test('同一集：挪到新源，保留进度和保存时间', async () => {
    await db.savePlayRecord('ikun', '1', rec);
    const moved = await db.movePlayRecord('ikun', '1', 'dytt', '9', {
      source_name: '电影天堂',
      total_episodes: 3,
      index: 2,
    });
    const all = await db.getAllPlayRecords();
    expect(moved).toBe(true);
    expect(Object.keys(all)).toEqual(['dytt+9']);
    expect(all['dytt+9']).toMatchObject({
      source_name: '电影天堂',
      total_episodes: 3,
      index: 2,
      play_time: 600,
      save_time: 100,
    });
  });

  test('新源集数不够、换到第 1 集：进度归零', async () => {
    await db.savePlayRecord('ikun', '1', rec);
    await db.movePlayRecord('ikun', '1', 'dytt', '9', { index: 1 });
    const all = await db.getAllPlayRecords();
    expect(all['dytt+9']).toMatchObject({ index: 1, play_time: 0 });
  });

  test('新源已有更新的记录：不覆盖，只删旧记录', async () => {
    await db.savePlayRecord('ikun', '1', rec);
    await db.savePlayRecord('dytt', '9', {
      ...rec,
      play_time: 900,
      save_time: 300,
    });
    await db.movePlayRecord('ikun', '1', 'dytt', '9', { index: 2 });
    const all = await db.getAllPlayRecords();
    expect(Object.keys(all)).toEqual(['dytt+9']);
    expect(all['dytt+9']).toMatchObject({ play_time: 900, save_time: 300 });
  });

  test('旧源没记录：什么也不做', async () => {
    expect(await db.movePlayRecord('ikun', '1', 'dytt', '9', {})).toBe(false);
    expect(await db.getAllPlayRecords()).toEqual({});
  });
});
