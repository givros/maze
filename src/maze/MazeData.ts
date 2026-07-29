/** A point on the maze ground plane, in metres from the maze centre. */
export interface MazePoint {
  readonly x: number;
  readonly z: number;
}

/** A point in the authoritative source image, in source-image pixels. */
export interface MazeImagePoint {
  readonly x: number;
  readonly y: number;
}

/** The centreline of one physical maze wall. */
export interface MazeWallSegment {
  readonly id: string;
  readonly a: MazePoint;
  readonly b: MazePoint;
}

/** The source-image counterpart of a wall segment. */
export interface MazeImageWallSegment {
  readonly id: string;
  readonly a: MazeImagePoint;
  readonly b: MazeImagePoint;
}

export interface MazeBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly width: number;
  readonly depth: number;
}

export type MazeLatticeDirection = 'h' | 'downRight' | 'downLeft';

/**
 * A compact edge address on the fitted triangular/hexagonal lattice.
 * `row` and `column` identify endpoint A; `direction` identifies endpoint B.
 */
export interface MazeLatticeEdge {
  readonly row: number;
  readonly column: number;
  readonly direction: MazeLatticeDirection;
}

export interface MazeSourceMetadata {
  readonly fileName: string;
  readonly sha256: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly blackThreshold: number;
  readonly lattice: {
    readonly originX: number;
    readonly originY: number;
    readonly horizontalPitch: number;
    readonly rowPitch: number;
    readonly sourceCenterX: number;
    readonly sourceCenterY: number;
    readonly snappedWorldAnglesDegrees: readonly [0, 60, 120];
  };
  readonly trace: {
    readonly segmentCount: number;
    readonly perpendicularRmsePixels: number;
    readonly perpendicularP95Pixels: number;
    readonly darkPixelCoverage: number;
    readonly rasterIntersectionOverUnion: number;
    readonly centralClearanceMeters: number;
  };
}

export interface MazeMapPoint {
  /** Left-to-right map coordinate. Values on the traced bounds are in [0, 1]. */
  readonly u: number;
  /** Top-to-bottom map coordinate. Values on the traced bounds are in [0, 1]. */
  readonly v: number;
}

export {
  MAZE_BOUNDS,
  MAZE_DIAMETER_METERS,
  MAZE_IMAGE_WALLS,
  MAZE_LATTICE_EDGES,
  MAZE_SOURCE,
  MAZE_WALLS,
  imageToWorld,
  mapNormalizedToWorld,
  worldToImage,
  worldToMapNormalized,
} from './generatedMaze';
