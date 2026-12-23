import DxfParser from 'dxf-parser';
import type { IDxf, IEntity } from 'dxf-parser';
import type { Vec2 } from './extrude';

export function parseDxf(text: string): IDxf | null {
  const parser = new DxfParser();
  return parser.parseSync(text);
}

/**
 * DXF から「押し出し可能な閉じた2D輪郭」を抽出する。
 * 対応: CIRCLE / LWPOLYLINE(閉) / POLYLINE(閉)。バルジ（円弧セグメント）もサンプリングする。
 * LINE / ARC / SPLINE / ELLIPSE 等は対象外。
 */
export function extractContours(dxf: IDxf): Vec2[][] {
  const contours: Vec2[][] = [];
  for (const e of dxf.entities) {
    try {
      const c = contourFromEntity(e);
      if (c && c.length >= 3) contours.push(c);
    } catch {
      /* skip invalid entity */
    }
  }
  return contours;
}

interface VertexLike {
  x: number;
  y: number;
  bulge?: number;
}

function contourFromEntity(e: IEntity): Vec2[] | null {
  switch (e.type) {
    case 'CIRCLE': {
      const c = e as unknown as { center: { x: number; y: number }; radius: number };
      return circlePoints(c.center.x, c.center.y, c.radius, 64);
    }
    case 'LWPOLYLINE': {
      const p = e as unknown as { vertices: VertexLike[]; shape: boolean };
      if (!p.shape) return null;
      return polylinePoints(p.vertices, true);
    }
    case 'POLYLINE': {
      const p = e as unknown as { vertices: VertexLike[]; shape: boolean };
      if (!p.shape) return null;
      return polylinePoints(p.vertices, true);
    }
    default:
      return null;
  }
}

function circlePoints(cx: number, cy: number, radius: number, segments: number): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  return pts;
}

function polylinePoints(vertices: VertexLike[], closed: boolean): Vec2[] {
  if (!vertices || vertices.length < 2) return [];
  const segments: { a: VertexLike; b: VertexLike; bulge: number }[] = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    segments.push({ a: vertices[i], b: vertices[i + 1], bulge: vertices[i].bulge ?? 0 });
  }
  if (closed) {
    const first = vertices[0];
    const last = vertices[vertices.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-6) {
      segments.push({ a: last, b: first, bulge: last.bulge ?? 0 });
    }
  }

  const pts: Vec2[] = [];
  for (const s of segments) {
    if (pts.length === 0) pts.push({ x: s.a.x, y: s.a.y });
    for (const p of bulgeSegment(s.a, s.b, s.bulge)) pts.push(p);
  }
  return pts;
}

/** セグメント a→b を bulge に従い円弧としてサンプリング（始点を除き終点を含む）。 */
function bulgeSegment(a: VertexLike, b: VertexLike, bulge: number): Vec2[] {
  if (Math.abs(bulge) < 1e-6) return [{ x: b.x, y: b.y }];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 1e-9) return [{ x: b.x, y: b.y }];

  const theta = 4 * Math.atan(bulge);
  const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const ux = (b.x - a.x) / chord;
  const uy = (b.y - a.y) / chord;
  const nx = -uy;
  const ny = ux;
  const distToCenter = radius * Math.cos(Math.abs(theta) / 2);
  const cx = mx + nx * Math.sign(bulge) * distToCenter;
  const cy = my + ny * Math.sign(bulge) * distToCenter;
  const startAngle = Math.atan2(a.y - cy, a.x - cx);

  const n = Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 16)));
  const pts: Vec2[] = [];
  for (let i = 1; i <= n; i++) {
    const ang = startAngle + theta * (i / n);
    pts.push({ x: cx + radius * Math.cos(ang), y: cy + radius * Math.sin(ang) });
  }
  return pts;
}
