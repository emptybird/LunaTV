/**
 * @jest-environment node
 */

import { buildTitleKeys, TITLE_KEY_KIND } from '@/lib/title-index/keys';
import {
  runTitleIndexMaintenance,
  seedToSignals,
  TitleSeed,
} from '@/lib/title-index/maintenance';
import {
  normalizePinyinQuery,
  normalizeTitle,
  parseResultLimit,
} from '@/lib/title-index/normalize';
import bundledSeed from '@/lib/title-index/seed-titles.json';
import {
  createSearchTitleCollector,
  mergeTitleSignals,
  TITLE_HEAT,
} from '@/lib/title-index/signals';
import {
  searchTitlesByPinyin,
  TitleIndexDb,
  TitleIndexStatement,
  upsertTitleSignals,
} from '@/lib/title-index/store';

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
}

// jest 27 不认识 node: 前缀的内置模块，改用 getBuiltinModule 取 Node 自带的 SQLite
const { DatabaseSync } = (
  process as unknown as {
    getBuiltinModule: (id: string) => {
      DatabaseSync: new (path: string) => SqliteDatabase;
    };
  }
).getBuiltinModule('node:sqlite');

/** 用 Node 自带的 SQLite 模拟 D1 的 prepare/bind/all/run/batch */
function createSqliteDb(): TitleIndexDb {
  const sqlite = new DatabaseSync(':memory:');

  const makeStatement = (
    sql: string,
    params: unknown[] = []
  ): TitleIndexStatement => ({
    bind: (...values: unknown[]) => makeStatement(sql, values),
    all: async <T>() => ({
      results: sqlite.prepare(sql).all(...params) as T[],
    }),
    run: async () => sqlite.prepare(sql).run(...params),
  });

  return {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (statements: TitleIndexStatement[]) => {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          results.push(await statement.run());
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

describe('normalizeTitle', () => {
  it('strips bracket notes and trailing version tags', () => {
    expect(normalizeTitle('西游记(1986)')).toBe('西游记');
    expect(normalizeTitle('长津湖 [国语] HD')).toBe('长津湖');
    expect(normalizeTitle('长津湖HD')).toBe('长津湖');
    expect(normalizeTitle('鱿鱼游戏  第二季【完结】')).toBe('鱿鱼游戏');
    expect(normalizeTitle('流浪地球2 国语')).toBe('流浪地球2');
  });

  it('strips season and part suffixes so one entry covers every season', () => {
    expect(normalizeTitle('庆余年 第一季')).toBe('庆余年');
    expect(normalizeTitle('还珠格格第二部')).toBe('还珠格格');
    expect(normalizeTitle('神探狄仁杰第3部')).toBe('神探狄仁杰');
    expect(normalizeTitle('明星大侦探 第五季 国语')).toBe('明星大侦探');
    expect(normalizeTitle('凡人修仙传 年番4')).toBe('凡人修仙传 年番4');
    expect(normalizeTitle('第一季')).toBe('第一季');
  });

  it('keeps latin titles that only look like tags', () => {
    expect(normalizeTitle('BTS')).toBe('BTS');
    expect(normalizeTitle('The Last of Us')).toBe('The Last of Us');
  });

  it('rejects empty, non-string and overlong titles', () => {
    expect(normalizeTitle('【独播】')).toBeNull();
    expect(normalizeTitle('   ')).toBeNull();
    expect(normalizeTitle(undefined)).toBeNull();
    expect(normalizeTitle('长'.repeat(41))).toBeNull();
  });
});

describe('normalizePinyinQuery / parseResultLimit', () => {
  it('keeps only lowercase letters and digits', () => {
    expect(normalizePinyinQuery(' X Y-J ')).toBe('xyj');
    expect(normalizePinyinQuery('ＱＹＮ２')).toBe('qyn2');
  });

  it('rejects empty and overlong queries', () => {
    expect(normalizePinyinQuery('')).toBeNull();
    expect(normalizePinyinQuery('--')).toBeNull();
    expect(normalizePinyinQuery(null)).toBeNull();
    expect(normalizePinyinQuery('a'.repeat(33))).toBeNull();
  });

  it('clamps limit', () => {
    expect(parseResultLimit(null)).toBe(20);
    expect(parseResultLimit('abc')).toBe(20);
    expect(parseResultLimit('0')).toBe(20);
    expect(parseResultLimit('5')).toBe(5);
    expect(parseResultLimit('500')).toBe(50);
  });
});

describe('buildTitleKeys', () => {
  const initialsOf = (title: string) =>
    buildTitleKeys(title)
      ?.keys.filter((k) => k.kind === TITLE_KEY_KIND.INITIALS)
      .map((k) => k.key);

  it('builds initials and full pinyin, keeping digits and latin letters', () => {
    expect(buildTitleKeys('西游记')).toMatchObject({
      initials: 'xyj',
      fullPinyin: 'xiyouji',
    });
    expect(buildTitleKeys('庆余年2')?.initials).toBe('qyn2');
    expect(buildTitleKeys('X战警')?.initials).toBe('xzj');
    expect(buildTitleKeys('007：无暇赴死')?.initials).toBe('007wxfs');
    expect(buildTitleKeys('绿皮书')?.fullPinyin).toBe('lvpishu');
  });

  it('puts the context reading first and adds polyphone alternatives', () => {
    const chongsheng = initialsOf('重生之门');
    expect(chongsheng?.[0]).toBe('cszm');
    expect(chongsheng).toContain('zszm');

    const zanghai = initialsOf('藏海传');
    expect(zanghai?.[0]).toBe('chc');
    expect(zanghai).toEqual(expect.arrayContaining(['zhc', 'chz']));
  });

  it('uses the custom reading for words pinyin-pro gets wrong', () => {
    expect(buildTitleKeys('甄嬛传')).toMatchObject({
      initials: 'zhc',
      fullPinyin: 'zhenhuanchuan',
    });
  });

  it('caps the number of initial variants', () => {
    expect(initialsOf('长行重传朝乐')?.length).toBeLessThanOrEqual(4);
  });

  it('returns null when nothing is searchable', () => {
    expect(buildTitleKeys('！？')).toBeNull();
  });
});

describe('search title collector', () => {
  it('ranks exact matches first, then titles seen in more sources', () => {
    const collector = createSearchTitleCollector('西游记');
    collector.add([
      { title: '西游记后传' },
      { title: '西游记 (1986)' },
      { title: '西游记后传' },
    ]);
    collector.add([{ title: '西游记后传' }, { title: '大话西游' }]);
    collector.add([{ title: '色情片名', type_name: '伦理片' }]);

    expect(collector.signals()).toEqual([
      { title: '西游记', heat: TITLE_HEAT.SEARCH_EXACT },
      { title: '西游记后传', heat: TITLE_HEAT.SEARCH_HIT },
      { title: '大话西游', heat: TITLE_HEAT.SEARCH_HIT },
    ]);
    expect(collector.signals(1)).toHaveLength(1);
  });

  it('merges duplicate signals keeping the highest heat', () => {
    expect(
      mergeTitleSignals([
        { title: '三体', heat: 1 },
        { title: '三体 HD', heat: 5 },
        { title: '', heat: 3 },
        { title: '繁花', heat: 0 },
      ])
    ).toEqual([{ title: '三体', heat: 5 }]);
  });
});

describe('title index store (SQLite)', () => {
  it('matches exact, prefix and contains in that order, by heat within a tier', async () => {
    const db = createSqliteDb();
    await upsertTitleSignals(db, [
      { title: '西游记', heat: 1 },
      { title: '西游记之大圣归来', heat: 30 },
      { title: '新西游记', heat: 50 },
      { title: '庆余年', heat: 3 },
    ]);

    const results = await searchTitlesByPinyin(db, 'xyj', 10);
    expect(results.map((r) => [r.title, r.match])).toEqual([
      ['西游记', 'exact'],
      ['西游记之大圣归来', 'prefix'],
      ['新西游记', 'contains'],
    ]);
  });

  it('matches full pinyin prefixes and alternative initials', async () => {
    const db = createSqliteDb();
    await upsertTitleSignals(db, [
      { title: '三体', heat: 1 },
      { title: '藏海传', heat: 1 },
    ]);

    expect((await searchTitlesByPinyin(db, 'sant', 10))[0]?.title).toBe('三体');
    expect((await searchTitlesByPinyin(db, 'chz', 10))[0]?.title).toBe(
      '藏海传'
    );
    expect((await searchTitlesByPinyin(db, 'zhc', 10))[0]?.title).toBe(
      '藏海传'
    );
  });

  it('uses only the primary initials for contains matching', async () => {
    const db = createSqliteDb();
    // 洛奇的备选首字母 lj 只参与前缀匹配
    await upsertTitleSignals(db, [{ title: '我演洛奇', heat: 1 }]);
    expect(await searchTitlesByPinyin(db, 'lj', 10)).toEqual([]);
    expect((await searchTitlesByPinyin(db, 'lq', 10))[0]).toMatchObject({
      title: '我演洛奇',
      match: 'contains',
    });
  });

  it('skips contains matching for single-letter queries', async () => {
    const db = createSqliteDb();
    await upsertTitleSignals(db, [{ title: '新西游记', heat: 1 }]);
    expect(await searchTitlesByPinyin(db, 'y', 10)).toEqual([]);
    expect(await searchTitlesByPinyin(db, 'x', 10)).toHaveLength(1);
  });

  it('adds heat in add mode and only raises it in floor mode', async () => {
    const db = createSqliteDb();
    const heatOf = async (q: string) =>
      (await searchTitlesByPinyin(db, q, 1))[0]?.heat;

    await upsertTitleSignals(db, [{ title: '繁花', heat: 5 }]);
    await upsertTitleSignals(db, [{ title: '繁花', heat: 1 }], { mode: 'add' });
    expect(await heatOf('fh')).toBe(6);

    await upsertTitleSignals(db, [{ title: '繁花', heat: 3 }], {
      mode: 'floor',
    });
    expect(await heatOf('fh')).toBe(6);

    await upsertTitleSignals(db, [{ title: '繁花', heat: 20 }], {
      mode: 'floor',
    });
    expect(await heatOf('fh')).toBe(20);
  });

  it('respects the limit and writes large batches in chunks', async () => {
    const db = createSqliteDb();
    const signals = Array.from({ length: 250 }, (_, i) => ({
      title: `西游${i}`,
      heat: i + 1,
    }));
    expect(await upsertTitleSignals(db, signals)).toBe(250);

    const results = await searchTitlesByPinyin(db, 'xy', 5);
    expect(results).toHaveLength(5);
    expect(results[0]).toMatchObject({ title: '西游249', heat: 250 });
  });
});

describe('runTitleIndexMaintenance', () => {
  const seed: TitleSeed = {
    version: 'test-1',
    titles: [
      ['西游记', 9],
      ['红楼梦', 8],
      ['还珠格格 第二部', 7],
    ],
  };
  const titlesOf = async (db: TitleIndexDb, q: string) =>
    (await searchTitlesByPinyin(db, q, 10)).map((m) => m.title);

  it('imports the seed once per version, only raising heat', async () => {
    const db = createSqliteDb();
    await upsertTitleSignals(db, [
      { title: '西游记之大圣归来', heat: 20 },
      { title: '红楼梦', heat: 15 },
    ]);

    const first = await runTitleIndexMaintenance(db, { seed });
    expect(first).toMatchObject({ ran: true, seeded: 3 });
    expect(await searchTitlesByPinyin(db, 'xyj', 10)).toEqual([
      expect.objectContaining({ title: '西游记', heat: 9, match: 'exact' }),
      expect.objectContaining({ title: '西游记之大圣归来', match: 'prefix' }),
    ]);
    // 种子不会压低已有的热度
    expect((await searchTitlesByPinyin(db, 'hlm', 1))[0].heat).toBe(15);
    expect(await titlesOf(db, 'hzgg')).toEqual(['还珠格格']);

    const second = await runTitleIndexMaintenance(db, { seed });
    expect(second).toMatchObject({ ran: false, seeded: 0 });

    const next = await runTitleIndexMaintenance(db, {
      seed: { version: 'test-2', titles: [['三国演义', 8]] },
    });
    expect(next).toMatchObject({ ran: true, seeded: 1 });
    expect(await titlesOf(db, 'sgyy')).toEqual(['三国演义']);
  });

  it('merges titles stored under old rules into their cleaned names', async () => {
    const db = createSqliteDb();
    const insertRaw = (title: string, initials: string, heat: number) =>
      db
        .prepare(
          `INSERT INTO title_index (title, initials, full_pinyin, heat, updated_at)
           VALUES (?1, ?2, '', ?3, 0)`
        )
        .bind(title, initials, heat)
        .run();
    await upsertTitleSignals(db, [{ title: '庆余年', heat: 3 }]);
    await insertRaw('庆余年 第一季', 'qyndyj', 10);
    await insertRaw('庆余年 第二季', 'qyndej', 12);
    await db
      .prepare(
        `INSERT INTO title_keys (key, title_id, kind)
         SELECT 'qyndyj', id, 0 FROM title_index WHERE title = '庆余年 第一季'`
      )
      .run();

    const result = await runTitleIndexMaintenance(db, {
      seed: { version: 'test-1', titles: [] },
    });
    expect(result).toMatchObject({ ran: true, renamed: 2 });
    expect(await searchTitlesByPinyin(db, 'qyn', 10)).toEqual([
      expect.objectContaining({ title: '庆余年', heat: 12, match: 'exact' }),
    ]);
    expect(await searchTitlesByPinyin(db, 'qyndyj', 10)).toEqual([]);
  });
});

describe('bundled title seed', () => {
  const signals = seedToSignals(bundledSeed as unknown as TitleSeed);

  it('stores cleaned, unique titles with heat below the hot lists', () => {
    expect(signals.length).toBe(bundledSeed.titles.length);
    expect(new Set(signals.map((s) => s.title)).size).toBe(signals.length);
    signals.forEach(({ title, heat }) => {
      expect(normalizeTitle(title)).toBe(title);
      expect(heat).toBeGreaterThan(0);
      expect(heat).toBeLessThan(TITLE_HEAT.DOUBAN_HOT);
    });
  });

  it('covers classic titles that never show up on hot lists', () => {
    const titles = new Set(signals.map((s) => s.title));
    ['西游记', '红楼梦', '还珠格格', '武林外传', '名侦探柯南'].forEach((t) =>
      expect(titles).toContain(t)
    );
  });
});
