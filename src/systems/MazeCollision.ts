/** A structural world-space point on the horizontal XZ plane. */
export interface XZPoint {
  readonly x: number;
  readonly z: number;
}

/** A mutable world-space point on the horizontal XZ plane. */
export interface MutableXZPoint {
  x: number;
  z: number;
}

/**
 * A wall centerline. MazeCollision deliberately depends only on this shape so
 * traced, generated, or hand-authored maze data can all be passed directly.
 */
export interface CollisionSegment {
  readonly a: XZPoint;
  readonly b: XZPoint;
}

export interface MazeCollisionOptions {
  /** Half of the continuous collision prism width around every centerline. */
  wallHalfThickness?: number;
  /** Extends both ends of every segment to seal near-coincident junctions. */
  endpointPadding?: number;
  /** Width/depth of broad-phase spatial hash cells. */
  cellSize?: number;
  /** Maximum distance travelled by one collision substep. */
  maxSubstepDistance?: number;
  /** Contact solver passes per movement substep. */
  solverIterations?: number;
  /** Tiny separation maintained between the player and wall surfaces. */
  skin?: number;
}

/**
 * Reused result from the latest collision call. Copy it if it must outlive the
 * next call on the same MazeCollision instance.
 */
export interface CollisionMoveResult {
  collided: boolean;
  contactCount: number;
  /** Sum of contact normals, normalized when at least one contact occurred. */
  normalX: number;
  /** Sum of contact normals, normalized when at least one contact occurred. */
  normalZ: number;
  substeps: number;
}

interface StoredSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  dx: number;
  dz: number;
  lengthSquared: number;
}

const DEFAULT_WALL_HALF_THICKNESS = 0.48;
const DEFAULT_ENDPOINT_PADDING = 0.1;
const DEFAULT_CELL_SIZE = 7;
const DEFAULT_MAX_SUBSTEP_DISTANCE = 0.18;
const DEFAULT_SOLVER_ITERATIONS = 7;
const DEFAULT_SKIN = 0.004;
const EPSILON = 1e-10;

/**
 * Allocation-light circle-vs-wall collision for a flat first-person maze.
 * Each wall segment behaves as a 2D capsule, which naturally closes endpoints
 * and supports smooth sliding around the maze's acute 60-degree junctions.
 */
export class MazeCollision {
  readonly wallHalfThickness: number;
  readonly endpointPadding: number;
  readonly cellSize: number;

  private readonly maxSubstepDistance: number;
  private readonly solverIterations: number;
  private readonly skin: number;
  private readonly segments: StoredSegment[] = [];
  private readonly grid = new Map<string, number[]>();
  private readonly candidates: number[] = [];
  private readonly visited: Uint32Array;
  private queryStamp = 0;

  private scratchX = 0;
  private scratchZ = 0;
  private scratchContacts = 0;
  private scratchNormalX = 0;
  private scratchNormalZ = 0;
  private readonly result: CollisionMoveResult = {
    collided: false,
    contactCount: 0,
    normalX: 0,
    normalZ: 0,
    substeps: 0,
  };

  constructor(sourceSegments: readonly CollisionSegment[], options: MazeCollisionOptions = {}) {
    this.wallHalfThickness = this.requireNonNegative(
      options.wallHalfThickness ?? DEFAULT_WALL_HALF_THICKNESS,
      'wallHalfThickness',
    );
    this.endpointPadding = this.requireNonNegative(
      options.endpointPadding ?? DEFAULT_ENDPOINT_PADDING,
      'endpointPadding',
    );
    this.cellSize = this.requirePositive(options.cellSize ?? DEFAULT_CELL_SIZE, 'cellSize');
    this.maxSubstepDistance = this.requirePositive(
      options.maxSubstepDistance ?? DEFAULT_MAX_SUBSTEP_DISTANCE,
      'maxSubstepDistance',
    );
    this.solverIterations = Math.max(
      1,
      Math.floor(this.requirePositive(
        options.solverIterations ?? DEFAULT_SOLVER_ITERATIONS,
        'solverIterations',
      )),
    );
    this.skin = this.requireNonNegative(options.skin ?? DEFAULT_SKIN, 'skin');

    for (let index = 0; index < sourceSegments.length; index += 1) {
      const source = sourceSegments[index];
      this.requireFinitePoint(source.a, `segments[${index}].a`);
      this.requireFinitePoint(source.b, `segments[${index}].b`);

      const sourceDx = source.b.x - source.a.x;
      const sourceDz = source.b.z - source.a.z;
      const sourceLength = Math.hypot(sourceDx, sourceDz);
      const directionX = sourceLength > EPSILON ? sourceDx / sourceLength : 0;
      const directionZ = sourceLength > EPSILON ? sourceDz / sourceLength : 0;
      const ax = source.a.x - directionX * this.endpointPadding;
      const az = source.a.z - directionZ * this.endpointPadding;
      const bx = source.b.x + directionX * this.endpointPadding;
      const bz = source.b.z + directionZ * this.endpointPadding;
      const dx = bx - ax;
      const dz = bz - az;

      this.segments.push({
        ax,
        az,
        bx,
        bz,
        dx,
        dz,
        lengthSquared: dx * dx + dz * dz,
      });
    }

    this.visited = new Uint32Array(this.segments.length);
    this.buildGrid();
  }

  get segmentCount(): number {
    return this.segments.length;
  }

  /**
   * Moves a player circle and mutates `position` with the collision-safe end
   * point. Motion is broken into short substeps to prevent frame-spike or
   * sprint tunnelling. Y values on Three.js vectors are intentionally ignored.
   */
  moveCircle(
    position: MutableXZPoint,
    displacement: XZPoint,
    radius: number,
  ): Readonly<CollisionMoveResult> {
    this.requireFinitePoint(position, 'position');
    this.requireFinitePoint(displacement, 'displacement');
    const safeRadius = this.requireNonNegative(radius, 'radius');
    const distance = Math.hypot(displacement.x, displacement.z);
    const radiusStep = Math.max(0.05, safeRadius * 0.35);
    const stepLimit = Math.min(this.maxSubstepDistance, radiusStep);
    const substeps = distance > EPSILON ? Math.max(1, Math.ceil(distance / stepLimit)) : 0;
    const stepX = substeps > 0 ? displacement.x / substeps : 0;
    const stepZ = substeps > 0 ? displacement.z / substeps : 0;

    this.resetResult(substeps);

    // Also repair a bad spawn or a position made invalid by a maze rebuild.
    this.resolveAt(position.x, position.z, safeRadius, stepX, stepZ);
    position.x = this.scratchX;
    position.z = this.scratchZ;
    this.accumulateScratchResult();

    for (let step = 0; step < substeps; step += 1) {
      this.resolveAt(position.x + stepX, position.z + stepZ, safeRadius, stepX, stepZ);
      position.x = this.scratchX;
      position.z = this.scratchZ;
      this.accumulateScratchResult();
    }

    const normalLength = Math.hypot(this.result.normalX, this.result.normalZ);
    if (normalLength > EPSILON) {
      this.result.normalX /= normalLength;
      this.result.normalZ /= normalLength;
    }
    return this.result;
  }

  /** Mutates `position` out of any walls without applying movement. */
  resolveCircle(position: MutableXZPoint, radius: number): Readonly<CollisionMoveResult> {
    this.requireFinitePoint(position, 'position');
    const safeRadius = this.requireNonNegative(radius, 'radius');
    this.resetResult(0);
    this.resolveAt(position.x, position.z, safeRadius, 0, 0);
    position.x = this.scratchX;
    position.z = this.scratchZ;
    this.accumulateScratchResult();
    const normalLength = Math.hypot(this.result.normalX, this.result.normalZ);
    if (normalLength > EPSILON) {
      this.result.normalX /= normalLength;
      this.result.normalZ /= normalLength;
    }
    return this.result;
  }

  isCircleFree(position: XZPoint, radius: number): boolean {
    this.requireFinitePoint(position, 'position');
    const safeRadius = this.requireNonNegative(radius, 'radius');
    const clearance = safeRadius + this.wallHalfThickness;
    const clearanceSquared = clearance * clearance;
    this.queryAabb(
      position.x - clearance,
      position.z - clearance,
      position.x + clearance,
      position.z + clearance,
    );

    for (const index of this.candidates) {
      if (this.pointSegmentDistanceSquared(position.x, position.z, this.segments[index]) < clearanceSquared) {
        return false;
      }
    }
    return true;
  }

  /**
   * Checks line of sight or placement reach against the same wall capsules used
   * by player collision. A flag system can use this to reject a point that is
   * geometrically close but across a wall.
   */
  isPathClear(start: XZPoint, end: XZPoint, clearance = 0): boolean {
    this.requireFinitePoint(start, 'start');
    this.requireFinitePoint(end, 'end');
    const safeClearance = this.requireNonNegative(clearance, 'clearance');
    const blockedDistance = this.wallHalfThickness + safeClearance;
    const blockedDistanceSquared = blockedDistance * blockedDistance;
    const minX = Math.min(start.x, end.x) - blockedDistance;
    const minZ = Math.min(start.z, end.z) - blockedDistance;
    const maxX = Math.max(start.x, end.x) + blockedDistance;
    const maxZ = Math.max(start.z, end.z) + blockedDistance;
    this.queryAabb(minX, minZ, maxX, maxZ);

    for (const index of this.candidates) {
      const wall = this.segments[index];
      if (this.segmentDistanceSquared(
        start.x,
        start.z,
        end.x,
        end.z,
        wall.ax,
        wall.az,
        wall.bx,
        wall.bz,
      ) <= blockedDistanceSquared) {
        return false;
      }
    }
    return true;
  }

  /** Returns centerline surface distance, or Infinity when no wall is nearby. */
  distanceToNearestWall(position: XZPoint, searchRadius: number): number {
    this.requireFinitePoint(position, 'position');
    const safeSearchRadius = this.requireNonNegative(searchRadius, 'searchRadius');
    this.queryAabb(
      position.x - safeSearchRadius,
      position.z - safeSearchRadius,
      position.x + safeSearchRadius,
      position.z + safeSearchRadius,
    );
    let bestSquared = Number.POSITIVE_INFINITY;
    for (const index of this.candidates) {
      bestSquared = Math.min(
        bestSquared,
        this.pointSegmentDistanceSquared(position.x, position.z, this.segments[index]),
      );
    }
    if (!Number.isFinite(bestSquared)) return Number.POSITIVE_INFINITY;
    return Math.max(0, Math.sqrt(bestSquared) - this.wallHalfThickness);
  }

  private resolveAt(
    initialX: number,
    initialZ: number,
    radius: number,
    motionX: number,
    motionZ: number,
  ): void {
    let x = initialX;
    let z = initialZ;
    let contactCount = 0;
    let normalSumX = 0;
    let normalSumZ = 0;
    const minimumDistance = radius + this.wallHalfThickness + this.skin;
    const minimumDistanceSquared = minimumDistance * minimumDistance;

    for (let iteration = 0; iteration < this.solverIterations; iteration += 1) {
      let iterationContacts = 0;
      this.queryAabb(
        x - minimumDistance,
        z - minimumDistance,
        x + minimumDistance,
        z + minimumDistance,
      );

      for (const index of this.candidates) {
        const segment = this.segments[index];
        let closestX = segment.ax;
        let closestZ = segment.az;
        if (segment.lengthSquared > EPSILON) {
          const projection = ((x - segment.ax) * segment.dx + (z - segment.az) * segment.dz)
            / segment.lengthSquared;
          const t = Math.max(0, Math.min(1, projection));
          closestX += segment.dx * t;
          closestZ += segment.dz * t;
        }

        const separationX = x - closestX;
        const separationZ = z - closestZ;
        const distanceSquared = separationX * separationX + separationZ * separationZ;
        if (distanceSquared >= minimumDistanceSquared) continue;

        let normalX: number;
        let normalZ: number;
        let distance: number;
        if (distanceSquared > EPSILON) {
          distance = Math.sqrt(distanceSquared);
          normalX = separationX / distance;
          normalZ = separationZ / distance;
        } else {
          distance = 0;
          const segmentLength = Math.sqrt(segment.lengthSquared);
          if (segmentLength > EPSILON) {
            normalX = -segment.dz / segmentLength;
            normalZ = segment.dx / segmentLength;
            if (normalX * motionX + normalZ * motionZ > 0) {
              normalX = -normalX;
              normalZ = -normalZ;
            }
          } else {
            const motionLength = Math.hypot(motionX, motionZ);
            normalX = motionLength > EPSILON ? -motionX / motionLength : 1;
            normalZ = motionLength > EPSILON ? -motionZ / motionLength : 0;
          }
        }

        const penetration = minimumDistance - distance;
        x += normalX * penetration;
        z += normalZ * penetration;
        normalSumX += normalX;
        normalSumZ += normalZ;
        iterationContacts += 1;
        contactCount += 1;
      }

      if (iterationContacts === 0) break;
    }

    this.scratchX = x;
    this.scratchZ = z;
    this.scratchContacts = contactCount;
    this.scratchNormalX = normalSumX;
    this.scratchNormalZ = normalSumZ;
  }

  private accumulateScratchResult(): void {
    if (this.scratchContacts <= 0) return;
    this.result.collided = true;
    this.result.contactCount += this.scratchContacts;
    this.result.normalX += this.scratchNormalX;
    this.result.normalZ += this.scratchNormalZ;
  }

  private resetResult(substeps: number): void {
    this.result.collided = false;
    this.result.contactCount = 0;
    this.result.normalX = 0;
    this.result.normalZ = 0;
    this.result.substeps = substeps;
  }

  private buildGrid(): void {
    const expansion = this.wallHalfThickness + this.skin;
    for (let index = 0; index < this.segments.length; index += 1) {
      const segment = this.segments[index];
      const minCellX = Math.floor((Math.min(segment.ax, segment.bx) - expansion) / this.cellSize);
      const minCellZ = Math.floor((Math.min(segment.az, segment.bz) - expansion) / this.cellSize);
      const maxCellX = Math.floor((Math.max(segment.ax, segment.bx) + expansion) / this.cellSize);
      const maxCellZ = Math.floor((Math.max(segment.az, segment.bz) + expansion) / this.cellSize);

      for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
        for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
          const key = this.cellKey(cellX, cellZ);
          const bucket = this.grid.get(key);
          if (bucket) bucket.push(index);
          else this.grid.set(key, [index]);
        }
      }
    }
  }

  private queryAabb(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.candidates.length = 0;
    this.queryStamp = (this.queryStamp + 1) >>> 0;
    if (this.queryStamp === 0) {
      this.visited.fill(0);
      this.queryStamp = 1;
    }

    const minCellX = Math.floor(minX / this.cellSize);
    const minCellZ = Math.floor(minZ / this.cellSize);
    const maxCellX = Math.floor(maxX / this.cellSize);
    const maxCellZ = Math.floor(maxZ / this.cellSize);
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
        const bucket = this.grid.get(this.cellKey(cellX, cellZ));
        if (!bucket) continue;
        for (const index of bucket) {
          if (this.visited[index] === this.queryStamp) continue;
          this.visited[index] = this.queryStamp;
          this.candidates.push(index);
        }
      }
    }
  }

  private pointSegmentDistanceSquared(x: number, z: number, segment: StoredSegment): number {
    if (segment.lengthSquared <= EPSILON) {
      const dx = x - segment.ax;
      const dz = z - segment.az;
      return dx * dx + dz * dz;
    }
    const projection = ((x - segment.ax) * segment.dx + (z - segment.az) * segment.dz)
      / segment.lengthSquared;
    const t = Math.max(0, Math.min(1, projection));
    const dx = x - (segment.ax + segment.dx * t);
    const dz = z - (segment.az + segment.dz * t);
    return dx * dx + dz * dz;
  }

  private segmentDistanceSquared(
    aX: number,
    aZ: number,
    bX: number,
    bZ: number,
    cX: number,
    cZ: number,
    dX: number,
    dZ: number,
  ): number {
    if (this.segmentsIntersect(aX, aZ, bX, bZ, cX, cZ, dX, dZ)) return 0;
    return Math.min(
      this.pointToRawSegmentDistanceSquared(aX, aZ, cX, cZ, dX, dZ),
      this.pointToRawSegmentDistanceSquared(bX, bZ, cX, cZ, dX, dZ),
      this.pointToRawSegmentDistanceSquared(cX, cZ, aX, aZ, bX, bZ),
      this.pointToRawSegmentDistanceSquared(dX, dZ, aX, aZ, bX, bZ),
    );
  }

  private pointToRawSegmentDistanceSquared(
    pointX: number,
    pointZ: number,
    aX: number,
    aZ: number,
    bX: number,
    bZ: number,
  ): number {
    const dx = bX - aX;
    const dz = bZ - aZ;
    const lengthSquared = dx * dx + dz * dz;
    if (lengthSquared <= EPSILON) {
      const offsetX = pointX - aX;
      const offsetZ = pointZ - aZ;
      return offsetX * offsetX + offsetZ * offsetZ;
    }
    const projection = ((pointX - aX) * dx + (pointZ - aZ) * dz) / lengthSquared;
    const t = Math.max(0, Math.min(1, projection));
    const offsetX = pointX - (aX + dx * t);
    const offsetZ = pointZ - (aZ + dz * t);
    return offsetX * offsetX + offsetZ * offsetZ;
  }

  private segmentsIntersect(
    aX: number,
    aZ: number,
    bX: number,
    bZ: number,
    cX: number,
    cZ: number,
    dX: number,
    dZ: number,
  ): boolean {
    const abX = bX - aX;
    const abZ = bZ - aZ;
    const cdX = dX - cX;
    const cdZ = dZ - cZ;
    const denominator = abX * cdZ - abZ * cdX;
    const acX = cX - aX;
    const acZ = cZ - aZ;

    if (Math.abs(denominator) <= EPSILON) {
      // Parallel/collinear segments are already handled by endpoint distance.
      return false;
    }

    const t = (acX * cdZ - acZ * cdX) / denominator;
    const u = (acX * abZ - acZ * abX) / denominator;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  private cellKey(cellX: number, cellZ: number): string {
    return `${cellX},${cellZ}`;
  }

  private requireFinitePoint(point: XZPoint, label: string): void {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) {
      throw new RangeError(`${label} must contain finite x and z values.`);
    }
  }

  private requirePositive(value: number, label: string): number {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label} must be a finite number greater than zero.`);
    }
    return value;
  }

  private requireNonNegative(value: number, label: string): number {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${label} must be a finite non-negative number.`);
    }
    return value;
  }
}
