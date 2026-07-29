import type { MazeBounds, MazeWallSegment } from './MazeData';

export type MazeTraceValidation = {
  valid: boolean;
  segmentCount: number;
  degenerateSegments: number;
  duplicateSegments: number;
  unsupportedAngles: number;
  measuredAnglesDegrees: number[];
  bounds: MazeBounds;
};

/**
 * Runtime validation companion to the reproducible OpenCV extractor in
 * scripts/extract-maze.py. It checks that generated data remains a clean
 * 0/60/120-degree centerline trace before any game system consumes it.
 */
export function validateMazeTrace(walls: readonly MazeWallSegment[]): MazeTraceValidation {
  let degenerateSegments = 0;
  let duplicateSegments = 0;
  let unsupportedAngles = 0;
  const keys = new Set<string>();
  const angles = new Set<number>();
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const wall of walls) {
    const dx = wall.b.x - wall.a.x;
    const dz = wall.b.z - wall.a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) degenerateSegments += 1;
    let angle = ((Math.atan2(dz, dx) * 180) / Math.PI + 180) % 180;
    angle = Math.round(angle * 1000) / 1000;
    const snapped = [0, 60, 120].reduce((best, candidate) =>
      Math.abs(candidate - angle) < Math.abs(best - angle) ? candidate : best,
    );
    if (Math.abs(snapped - angle) > 0.02) unsupportedAngles += 1;
    angles.add(snapped);

    const a = `${wall.a.x.toFixed(4)},${wall.a.z.toFixed(4)}`;
    const b = `${wall.b.x.toFixed(4)},${wall.b.z.toFixed(4)}`;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (keys.has(key)) duplicateSegments += 1;
    keys.add(key);
    minX = Math.min(minX, wall.a.x, wall.b.x);
    maxX = Math.max(maxX, wall.a.x, wall.b.x);
    minZ = Math.min(minZ, wall.a.z, wall.b.z);
    maxZ = Math.max(maxZ, wall.a.z, wall.b.z);
  }

  const bounds: MazeBounds = {
    minX,
    maxX,
    minZ,
    maxZ,
    width: maxX - minX,
    depth: maxZ - minZ,
  };
  return {
    valid:
      walls.length > 0 &&
      degenerateSegments === 0 &&
      duplicateSegments === 0 &&
      unsupportedAngles === 0,
    segmentCount: walls.length,
    degenerateSegments,
    duplicateSegments,
    unsupportedAngles,
    measuredAnglesDegrees: [...angles].sort((a, b) => a - b),
    bounds,
  };
}
