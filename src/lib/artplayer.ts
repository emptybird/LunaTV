import ArtplayerImport from 'artplayer';

export function resolveArtplayerCtor(
  mod: unknown
): typeof ArtplayerImport | undefined {
  let candidate: unknown = mod;

  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof candidate === 'function') {
      return candidate as typeof ArtplayerImport;
    }
    if (candidate && typeof candidate === 'object' && 'default' in candidate) {
      candidate = (candidate as { default?: unknown }).default;
      continue;
    }
    break;
  }

  return typeof candidate === 'function'
    ? (candidate as typeof ArtplayerImport)
    : undefined;
}

const Artplayer = resolveArtplayerCtor(
  ArtplayerImport
) as typeof ArtplayerImport;

export default Artplayer;
