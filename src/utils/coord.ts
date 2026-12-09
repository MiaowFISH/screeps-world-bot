export interface Coord {
  x: number;
  y: number;
}

export function coordKey(point: Coord): string {
  return `${point.x},${point.y}`;
}

export function typedCoordKey(type: string, point: Coord): string {
  return `${type}:${point.x},${point.y}`;
}

export function sameCoord(a: Coord, b: Coord): boolean {
  return a.x === b.x && a.y === b.y;
}

export function chebyshev(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function tileIndex(x: number, y: number): number {
  return y * 50 + x;
}
