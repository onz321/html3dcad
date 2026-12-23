export type RoutePointTuple = [number, number, number];

export interface ParsedRoute {
  points: RoutePointTuple[];
  error: string | null;
}

/**
 * ルート座標テキストを解析する。
 * 1行に "X, Y, Z"（カンマ・空白・タブ区切り、前後の () / [] は無視）を指定。
 * 空行と # / // で始まるコメント行は無視。セミコロン区切りで1行に複数点も可。
 */
export function parseRouteText(text: string): ParsedRoute {
  const points: RoutePointTuple[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const chunks = line.includes(';') ? line.split(';') : [line];
    for (const rawChunk of chunks) {
      let chunk = rawChunk.trim();
      if (!chunk) continue;
      chunk = chunk.replace(/^\s*[\[(]\s*/, '').replace(/\s*[\])]\s*$/, '');
      const parts = chunk.split(/[\s,]+/).filter(Boolean);
      if (parts.length !== 3) {
        return { points: [], error: `${i + 1}行目: X, Y, Z の3つの数値を指定してください` };
      }
      const nums = parts.map(Number);
      if (nums.some((n) => !Number.isFinite(n))) {
        return { points: [], error: `${i + 1}行目: 数値として解釈できない値があります` };
      }
      points.push([nums[0], nums[1], nums[2]]);
    }
  }
  if (points.length === 0) {
    return { points: [], error: '座標が入力されていません（1行に X, Y, Z）' };
  }
  return { points, error: null };
}

function fmt(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/** 制御点列をルート座標テキスト（1行に X, Y, Z）へ整形する。 */
export function formatRouteText(points: { x: number; y: number; z: number }[]): string {
  return points.map((p) => `${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)}`).join('\n');
}
