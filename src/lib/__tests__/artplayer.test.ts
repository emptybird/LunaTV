import Artplayer, { resolveArtplayerCtor } from '@/lib/artplayer';

describe('resolveArtplayerCtor', () => {
  it('returns constructor directly when already a function', () => {
    class MockArtplayer {}
    expect(resolveArtplayerCtor(MockArtplayer)).toBe(MockArtplayer);
  });

  it('unwraps CJS __esModule default object produced under Node ESM interop', () => {
    class MockArtplayer {}
    const cjsNamespace = { __esModule: true, default: MockArtplayer };
    expect(resolveArtplayerCtor(cjsNamespace)).toBe(MockArtplayer);
  });

  it('unwraps nested default wrappers', () => {
    class MockArtplayer {}
    const nested = { default: { __esModule: true, default: MockArtplayer } };
    expect(resolveArtplayerCtor(nested)).toBe(MockArtplayer);
  });

  it('returns undefined for invalid module shapes', () => {
    expect(resolveArtplayerCtor(null)).toBeUndefined();
    expect(resolveArtplayerCtor(undefined)).toBeUndefined();
    expect(resolveArtplayerCtor({})).toBeUndefined();
  });

  it('exports a callable constructor for the installed artplayer package', () => {
    expect(typeof Artplayer).toBe('function');
  });
});
