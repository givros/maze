export type NavigationWall = {
  id?: string;
  a: { x: number; z: number };
  b: { x: number; z: number };
};

export type NavigationBounds = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

export type MazeExitPlan = {
  position: { x: number; z: number };
  outside: { x: number; z: number };
  direction: { x: number; z: number };
  routeLengthMeters: number;
  reachableCells: number;
  openingCountBeforeNormalization: number;
  removedWallIds: string[];
  closureWalls: NavigationWall[];
  mapConcealmentWalls: NavigationWall[];
  route: Array<{ x: number; z: number }>;
};

type SpatialEntry = {
  wall: NavigationWall;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

type OpeningSample = {
  angleIndex: number;
  x: number;
  z: number;
  distance: number;
};

const CARDINAL_NEIGHBORS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

function squaredDistanceToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  if (lengthSq <= 1e-8) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lengthSq));
  const closestX = ax + dx * t;
  const closestZ = az + dz * t;
  return (px - closestX) ** 2 + (pz - closestZ) ** 2;
}

function squaredDistanceToPaddedSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  endpointPadding: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const length = Math.hypot(dx, dz);
  if (length <= 1e-8 || endpointPadding <= 0) {
    return squaredDistanceToSegment(px, pz, ax, az, bx, bz);
  }
  const ux = dx / length;
  const uz = dz / length;
  return squaredDistanceToSegment(
    px,
    pz,
    ax - ux * endpointPadding,
    az - uz * endpointPadding,
    bx + ux * endpointPadding,
    bz + uz * endpointPadding,
  );
}

function segmentSegmentDistanceSq(
  a0x: number,
  a0z: number,
  a1x: number,
  a1z: number,
  b0x: number,
  b0z: number,
  b1x: number,
  b1z: number,
): number {
  const cross = (ux: number, uz: number, vx: number, vz: number) => ux * vz - uz * vx;
  const orientation = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    cross(qx - px, qz - pz, rx - px, rz - pz);
  const onSegment = (
    px: number,
    pz: number,
    qx: number,
    qz: number,
    rx: number,
    rz: number,
  ) =>
    qx >= Math.min(px, rx) - 1e-8 &&
    qx <= Math.max(px, rx) + 1e-8 &&
    qz >= Math.min(pz, rz) - 1e-8 &&
    qz <= Math.max(pz, rz) + 1e-8;

  const o1 = orientation(a0x, a0z, a1x, a1z, b0x, b0z);
  const o2 = orientation(a0x, a0z, a1x, a1z, b1x, b1z);
  const o3 = orientation(b0x, b0z, b1x, b1z, a0x, a0z);
  const o4 = orientation(b0x, b0z, b1x, b1z, a1x, a1z);
  const intersects =
    (o1 * o2 < 0 && o3 * o4 < 0) ||
    (Math.abs(o1) <= 1e-8 && onSegment(a0x, a0z, b0x, b0z, a1x, a1z)) ||
    (Math.abs(o2) <= 1e-8 && onSegment(a0x, a0z, b1x, b1z, a1x, a1z)) ||
    (Math.abs(o3) <= 1e-8 && onSegment(b0x, b0z, a0x, a0z, b1x, b1z)) ||
    (Math.abs(o4) <= 1e-8 && onSegment(b0x, b0z, a1x, a1z, b1x, b1z));
  if (intersects) return 0;

  return Math.min(
    squaredDistanceToSegment(a0x, a0z, b0x, b0z, b1x, b1z),
    squaredDistanceToSegment(a1x, a1z, b0x, b0z, b1x, b1z),
    squaredDistanceToSegment(b0x, b0z, a0x, a0z, a1x, a1z),
    squaredDistanceToSegment(b1x, b1z, a0x, a0z, a1x, a1z),
  );
}

export class MazeNavigation {
  readonly resolution: number;
  readonly width: number;
  readonly height: number;

  private readonly gridMinX: number;
  private readonly gridMinZ: number;
  private readonly radiusX: number;
  private readonly radiusZ: number;
  private readonly blocked: Uint8Array;
  private readonly distance: Int32Array;
  private readonly previous: Int32Array;
  private readonly spatial = new Map<string, SpatialEntry[]>();
  private readonly spatialSize = 5;
  private readonly navigationClearance: number;
  private readonly endpointPadding: number;

  constructor(
    private readonly walls: readonly NavigationWall[],
    private readonly bounds: NavigationBounds,
    options: {
      resolution?: number;
      wallHalfThickness?: number;
      playerRadius?: number;
      endpointPadding?: number;
    } = {},
  ) {
    this.resolution = options.resolution ?? 0.72;
    this.gridMinX = bounds.minX - this.resolution;
    this.gridMinZ = bounds.minZ - this.resolution;
    this.width = Math.ceil((bounds.maxX - bounds.minX + this.resolution * 2) / this.resolution) + 1;
    this.height = Math.ceil((bounds.maxZ - bounds.minZ + this.resolution * 2) / this.resolution) + 1;
    this.radiusX = (bounds.maxX - bounds.minX) * 0.5;
    this.radiusZ = (bounds.maxZ - bounds.minZ) * 0.5;
    this.blocked = new Uint8Array(this.width * this.height);
    this.distance = new Int32Array(this.width * this.height);
    this.previous = new Int32Array(this.width * this.height);
    this.distance.fill(-1);
    this.previous.fill(-1);
    this.navigationClearance =
      (options.wallHalfThickness ?? 0.85) + (options.playerRadius ?? 0.34);
    this.endpointPadding = options.endpointPadding ?? 0.22;
    this.buildSpatialIndex();
    this.rasterize(this.navigationClearance);
  }

  solveFrom(start = { x: 0, z: 0 }): MazeExitPlan {
    this.distance.fill(-1);
    this.previous.fill(-1);
    const startCell = this.worldToCell(start.x, start.z);
    const startIndex = this.findNearestWalkable(startCell.x, startCell.z);
    if (startIndex < 0) throw new Error('Maze center is not connected to a walkable grid cell');

    const queue = new Int32Array(this.width * this.height);
    let head = 0;
    let tail = 0;
    queue[tail++] = startIndex;
    this.distance[startIndex] = 0;
    while (head < tail) {
      const index = queue[head++];
      const x = index % this.width;
      const z = Math.floor(index / this.width);
      for (const [dx, dz] of CARDINAL_NEIGHBORS) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= this.width || nz >= this.height) continue;
        const neighbor = nz * this.width + nx;
        if (this.blocked[neighbor] || this.distance[neighbor] >= 0) continue;
        this.distance[neighbor] = this.distance[index] + 1;
        this.previous[neighbor] = index;
        queue[tail++] = neighbor;
      }
    }

    const openingSamples = this.findOpenings();
    const openingGroups = this.groupOpenings(openingSamples);
    // Prefer the farthest reachable authored perimeter break. It is already a
    // genuine corridor-to-outside connection, so keeping that one break and
    // closing the other outline gaps preserves more of the source topology
    // than carving through several walls. A fully sealed source falls back to
    // carving one outer edge at the farthest reachable perimeter cell.
    const authoredExit = openingSamples.reduce<OpeningSample | undefined>(
      (best, sample) => (!best || sample.distance > best.distance ? sample : best),
      undefined,
    );
    const selected = authoredExit ?? this.findFarthestPerimeterCell();
    if (!selected) throw new Error('No reachable perimeter corridor was found');

    const centerX = (this.bounds.minX + this.bounds.maxX) * 0.5;
    const centerZ = (this.bounds.minZ + this.bounds.maxZ) * 0.5;
    const offsetX = selected.x - centerX;
    const offsetZ = selected.z - centerZ;
    const nx = offsetX / this.radiusX;
    const nz = offsetZ / this.radiusZ;
    const outwardLength = Math.hypot(offsetX, offsetZ) || 1;
    const direction = { x: offsetX / outwardLength, z: offsetZ / outwardLength };
    const selectedRadius = Math.hypot(nx, nz) || 1;
    // Never pull a proven reachable perimeter cell back through an interior
    // wall. Cells already farther out than the nominal trigger radius remain
    // the trigger anchor; inner candidates are extended outward and cleared.
    const boundaryScale = Math.max(1, 0.965 / selectedRadius);
    const position = {
      x: centerX + (selected.x - centerX) * boundaryScale,
      z: centerZ + (selected.z - centerZ) * boundaryScale,
    };
    const outside = {
      x: selected.x + direction.x * 18,
      z: selected.z + direction.z * 18,
    };
    const removedWalls = authoredExit ? [] : this.findWallsAcrossExit(selected, outside);
    const removedWallIds = removedWalls.flatMap((wall) => (wall.id ? [wall.id] : []));
    const closureWalls = this.createOpeningClosures(openingGroups, selected);
    const tangent = { x: -direction.z, z: direction.x };
    const concealmentHalfWidth = 2.65;
    const selectedGroup = openingGroups.find((group) => group.includes(selected));
    const offsets = (selectedGroup ?? []).map(
      (sample) =>
        (sample.x - position.x) * tangent.x + (sample.z - position.z) * tangent.z,
    );
    const leftExtent = Math.min(-5.4, ...(offsets.map((offset) => offset - 2.8)));
    const rightExtent = Math.max(5.4, ...(offsets.map((offset) => offset + 2.8)));
    closureWalls.push(
      {
        id: 'official-exit-gate-left',
        a: {
          x: position.x + tangent.x * leftExtent,
          z: position.z + tangent.z * leftExtent,
        },
        b: {
          x: position.x - tangent.x * concealmentHalfWidth,
          z: position.z - tangent.z * concealmentHalfWidth,
        },
      },
      {
        id: 'official-exit-gate-right',
        a: {
          x: position.x + tangent.x * concealmentHalfWidth,
          z: position.z + tangent.z * concealmentHalfWidth,
        },
        b: {
          x: position.x + tangent.x * rightExtent,
          z: position.z + tangent.z * rightExtent,
        },
      },
    );
    const mapConcealmentWalls: NavigationWall[] =
      removedWalls.length > 0
        ? removedWalls
        : [
            {
              id: 'map-only-exit-concealment',
              a: {
                x: position.x - tangent.x * concealmentHalfWidth,
                z: position.z - tangent.z * concealmentHalfWidth,
              },
              b: {
                x: position.x + tangent.x * concealmentHalfWidth,
                z: position.z + tangent.z * concealmentHalfWidth,
              },
            },
          ];
    const exitCell = this.worldToCell(position.x, position.z);
    const exitIndex = this.findNearestReachable(exitCell.x, exitCell.z);
    const route = this.reconstructRoute(exitIndex);

    return {
      position,
      outside,
      direction,
      routeLengthMeters: Math.max(0, selected.distance) * this.resolution,
      reachableCells: tail,
      openingCountBeforeNormalization: openingGroups.length,
      removedWallIds,
      closureWalls,
      mapConcealmentWalls,
      route,
    };
  }

  isWalkable(x: number, z: number, extraClearance = 0): boolean {
    const cell = this.worldToCell(x, z);
    if (cell.x < 0 || cell.z < 0 || cell.x >= this.width || cell.z >= this.height) return false;
    if (this.blocked[cell.z * this.width + cell.x]) return false;
    return extraClearance <= 0 || !this.pointNearWall(x, z, extraClearance);
  }

  findSafePoints(count: number, seed = 0x51a6e): Array<{ x: number; z: number }> {
    let state = seed >>> 0;
    const random = () => {
      state = Math.imul(state ^ (state >>> 15), state | 1) >>> 0;
      state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
      return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
    };
    const result: Array<{ x: number; z: number }> = [];
    for (let attempt = 0; attempt < count * 500 && result.length < count; attempt += 1) {
      const x = this.bounds.minX + random() * (this.bounds.maxX - this.bounds.minX);
      const z = this.bounds.minZ + random() * (this.bounds.maxZ - this.bounds.minZ);
      const radial = Math.hypot(x / this.radiusX, z / this.radiusZ);
      if (radial < 0.16 || radial > 0.88 || !this.isWalkable(x, z, 1.35)) continue;
      if (result.some((point) => Math.hypot(point.x - x, point.z - z) < 11)) continue;
      result.push({ x, z });
    }
    return result;
  }

  private rasterize(clearance: number): void {
    const clearanceSq = clearance * clearance;
    for (let z = 0; z < this.height; z += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const world = this.cellToWorld(x, z);
        const normalizedRadius = Math.hypot(
          (world.x - (this.bounds.minX + this.bounds.maxX) * 0.5) / this.radiusX,
          (world.z - (this.bounds.minZ + this.bounds.maxZ) * 0.5) / this.radiusZ,
        );
        const index = z * this.width + x;
        if (normalizedRadius > 0.992) {
          this.blocked[index] = 1;
          continue;
        }
        const entries = this.querySpatial(world.x, world.z, clearance + this.endpointPadding);
        if (
          entries.some(
            (entry) =>
              squaredDistanceToPaddedSegment(
                world.x,
                world.z,
                entry.wall.a.x,
                entry.wall.a.z,
                entry.wall.b.x,
                entry.wall.b.z,
                this.endpointPadding,
              ) <= clearanceSq,
          )
        ) {
          this.blocked[index] = 1;
        }
      }
    }
  }

  private buildSpatialIndex(): void {
    for (const wall of this.walls) {
      const entry: SpatialEntry = {
        wall,
        minX: Math.min(wall.a.x, wall.b.x),
        maxX: Math.max(wall.a.x, wall.b.x),
        minZ: Math.min(wall.a.z, wall.b.z),
        maxZ: Math.max(wall.a.z, wall.b.z),
      };
      const minCellX = Math.floor(entry.minX / this.spatialSize);
      const maxCellX = Math.floor(entry.maxX / this.spatialSize);
      const minCellZ = Math.floor(entry.minZ / this.spatialSize);
      const maxCellZ = Math.floor(entry.maxZ / this.spatialSize);
      for (let z = minCellZ; z <= maxCellZ; z += 1) {
        for (let x = minCellX; x <= maxCellX; x += 1) {
          const key = `${x}:${z}`;
          const bucket = this.spatial.get(key) ?? [];
          bucket.push(entry);
          this.spatial.set(key, bucket);
        }
      }
    }
  }

  private querySpatial(x: number, z: number, radius: number): SpatialEntry[] {
    const minX = Math.floor((x - radius) / this.spatialSize);
    const maxX = Math.floor((x + radius) / this.spatialSize);
    const minZ = Math.floor((z - radius) / this.spatialSize);
    const maxZ = Math.floor((z + radius) / this.spatialSize);
    const found = new Set<SpatialEntry>();
    for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
      for (let cellX = minX; cellX <= maxX; cellX += 1) {
        for (const entry of this.spatial.get(`${cellX}:${cellZ}`) ?? []) found.add(entry);
      }
    }
    return [...found];
  }

  private pointNearWall(x: number, z: number, clearance: number): boolean {
    const clearanceSq = clearance * clearance;
    return this.querySpatial(x, z, clearance).some(
      (entry) =>
        squaredDistanceToSegment(x, z, entry.wall.a.x, entry.wall.a.z, entry.wall.b.x, entry.wall.b.z) <= clearanceSq,
    );
  }

  private findOpenings(): OpeningSample[] {
    const samples: OpeningSample[] = [];
    const sampleCount = 720;
    const centerX = (this.bounds.minX + this.bounds.maxX) * 0.5;
    const centerZ = (this.bounds.minZ + this.bounds.maxZ) * 0.5;
    for (let index = 0; index < sampleCount; index += 1) {
      const angle = (index / sampleCount) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const innerX = centerX + cos * this.radiusX * 0.975;
      const innerZ = centerZ + sin * this.radiusZ * 0.975;
      const outerX = centerX + cos * this.radiusX * 1.035;
      const outerZ = centerZ + sin * this.radiusZ * 1.035;
      const cell = this.worldToCell(innerX, innerZ);
      if (cell.x < 0 || cell.z < 0 || cell.x >= this.width || cell.z >= this.height) continue;
      const reachable = cell.z * this.width + cell.x;
      if (this.distance[reachable] < 0) continue;
      const physicalClearance = this.navigationClearance + this.endpointPadding;
      const wallBlocked = this.walls.some(
        (wall) =>
          segmentSegmentDistanceSq(
            innerX,
            innerZ,
            outerX,
            outerZ,
            wall.a.x,
            wall.a.z,
            wall.b.x,
            wall.b.z,
          ) < physicalClearance ** 2,
      );
      if (wallBlocked) continue;
      samples.push({ angleIndex: index, x: innerX, z: innerZ, distance: this.distance[reachable] });
    }
    return samples;
  }

  private groupOpenings(samples: OpeningSample[]): OpeningSample[][] {
    if (samples.length === 0) return [];
    const groups: OpeningSample[][] = [];
    let group: OpeningSample[] = [];
    for (const sample of samples) {
      const previous = group[group.length - 1];
      if (previous && sample.angleIndex - previous.angleIndex > 2) {
        if (group.length >= 2) groups.push(group);
        group = [];
      }
      group.push(sample);
    }
    if (group.length >= 2) groups.push(group);
    if (groups.length > 1) {
      const first = groups[0];
      const last = groups[groups.length - 1];
      if (first[0].angleIndex <= 1 && last[last.length - 1].angleIndex >= 718) {
        groups[0] = [...last, ...first];
        groups.pop();
      }
    }
    return groups;
  }

  private findFarthestPerimeterCell(): OpeningSample | undefined {
    let best: OpeningSample | undefined;
    const centerX = (this.bounds.minX + this.bounds.maxX) * 0.5;
    const centerZ = (this.bounds.minZ + this.bounds.maxZ) * 0.5;
    for (let index = 0; index < this.distance.length; index += 1) {
      if (this.distance[index] < 0) continue;
      const x = index % this.width;
      const z = Math.floor(index / this.width);
      const world = this.cellToWorld(x, z);
      const radial = Math.hypot((world.x - centerX) / this.radiusX, (world.z - centerZ) / this.radiusZ);
      if (radial < 0.93) continue;
      if (!best || this.distance[index] > best.distance) {
        best = { angleIndex: -1, x: world.x, z: world.z, distance: this.distance[index] };
      }
    }
    return best;
  }

  private createOpeningClosures(groups: OpeningSample[][], selected: OpeningSample): NavigationWall[] {
    const closures: NavigationWall[] = [];
    let index = 0;
    for (const group of groups) {
      if (group.some((sample) => sample === selected)) continue;
      const center = group[Math.floor(group.length / 2)];
      const centerX = (this.bounds.minX + this.bounds.maxX) * 0.5;
      const centerZ = (this.bounds.minZ + this.bounds.maxZ) * 0.5;
      const dx = center.x - centerX;
      const dz = center.z - centerZ;
      const length = Math.hypot(dx, dz) || 1;
      const tx = -dz / length;
      const tz = dx / length;
      const half = 2.35;
      closures.push({
        id: `perimeter-closure-${index++}`,
        a: { x: center.x - tx * half, z: center.z - tz * half },
        b: { x: center.x + tx * half, z: center.z + tz * half },
      });
    }
    return closures;
  }

  private findWallsAcrossExit(
    start: { x: number; z: number },
    end: { x: number; z: number },
  ): NavigationWall[] {
    const rayX = end.x - start.x;
    const rayZ = end.z - start.z;
    const rayLength = Math.hypot(rayX, rayZ) || 1;
    const directionX = rayX / rayLength;
    const directionZ = rayZ / rayLength;
    const blockedDistance = this.navigationClearance + this.endpointPadding;
    const candidates = this.walls
      .map((wall) => {
        const distanceSquared = segmentSegmentDistanceSq(
          start.x,
          start.z,
          end.x,
          end.z,
          wall.a.x,
          wall.a.z,
          wall.b.x,
          wall.b.z,
        );
        const midpointX = (wall.a.x + wall.b.x) * 0.5;
        const midpointZ = (wall.a.z + wall.b.z) * 0.5;
        const outwardProjection =
          (midpointX - start.x) * directionX + (midpointZ - start.z) * directionZ;
        return { wall, distanceSquared, outwardProjection };
      })
      .filter((candidate) => candidate.distanceSquared < blockedDistance ** 2)
      .sort((left, right) => right.outwardProjection - left.outwardProjection);

    // The fallback starts at a proven reachable cell in only the outermost
    // seven percent of the maze. Every segment touching the player-sized
    // outward corridor must be removed; the paired gate walls then narrow the
    // resulting break to one controlled passage.
    return candidates.map((candidate) => candidate.wall);
  }

  private reconstructRoute(index: number): Array<{ x: number; z: number }> {
    const route: Array<{ x: number; z: number }> = [];
    let cursor = index;
    while (cursor >= 0) {
      route.push(this.cellToWorld(cursor % this.width, Math.floor(cursor / this.width)));
      cursor = this.previous[cursor];
    }
    route.reverse();
    return route;
  }

  private findNearestWalkable(cellX: number, cellZ: number): number {
    for (let radius = 0; radius <= 10; radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const x = cellX + dx;
          const z = cellZ + dz;
          if (x < 0 || z < 0 || x >= this.width || z >= this.height) continue;
          const index = z * this.width + x;
          if (!this.blocked[index]) return index;
        }
      }
    }
    return -1;
  }

  private findNearestReachable(cellX: number, cellZ: number, maxRadius = 8): number {
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let radius = 0; radius <= maxRadius; radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const x = cellX + dx;
          const z = cellZ + dz;
          if (x < 0 || z < 0 || x >= this.width || z >= this.height) continue;
          const index = z * this.width + x;
          if (this.distance[index] < 0) continue;
          const distance = dx * dx + dz * dz;
          if (distance < bestDistance) {
            best = index;
            bestDistance = distance;
          }
        }
      }
      if (best >= 0) return best;
    }
    return best;
  }

  private worldToCell(x: number, z: number): { x: number; z: number } {
    return {
      x: Math.round((x - this.gridMinX) / this.resolution),
      z: Math.round((z - this.gridMinZ) / this.resolution),
    };
  }

  private cellToWorld(x: number, z: number): { x: number; z: number } {
    return {
      x: this.gridMinX + x * this.resolution,
      z: this.gridMinZ + z * this.resolution,
    };
  }
}
