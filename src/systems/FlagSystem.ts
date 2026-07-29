import * as THREE from 'three';
import {
  type MapFlagMarker,
  type MapRenderer,
  type MazeBounds,
  type MazeMapPoint,
  type MazeWallSegment,
} from './MapRenderer';

export const FLAG_CAPACITY = 10;

export type FlagPlacementFailure =
  | 'no-flags-remaining'
  | 'invalid-direction'
  | 'no-ground'
  | 'ground-too-steep'
  | 'too-close-to-player'
  | 'outside-bounds'
  | 'inside-wall'
  | 'across-wall'
  | 'too-close-to-flag'
  | 'not-walkable'
  | 'custom-validation';

export interface FlagSnapshot {
  readonly number: number;
  readonly position: THREE.Vector3;
}

export interface FlagGroundHit {
  readonly point: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly object?: THREE.Object3D;
}

export interface FlagPlacementContext {
  readonly playerPosition: THREE.Vector3;
  readonly position: THREE.Vector3;
  readonly groundNormal: THREE.Vector3;
  readonly proposedNumber: number;
}

export interface FlagValidationDecision {
  readonly valid: boolean;
  readonly detail?: string;
}

export interface FlagSystemOptions {
  readonly groundObjects?: GroundObjectSource;
  readonly groundSampler?: (x: number, z: number, rayOriginY: number) => FlagGroundHit | null;
  readonly bounds?: MazeBounds;
  readonly walls?: readonly MazeWallSegment[];
  readonly placementDistance?: number;
  readonly minimumPlayerDistance?: number;
  readonly minimumFlagSpacing?: number;
  readonly wallClearance?: number;
  readonly maximumGroundSlopeDegrees?: number;
  readonly groundRayLength?: number;
  readonly retrievalDistance?: number;
  readonly retrievalHoldSeconds?: number;
  readonly isWalkable?: (position: THREE.Vector3) => boolean;
  readonly hasClearPlacementPath?: (from: THREE.Vector3, to: THREE.Vector3) => boolean;
  readonly validatePlacement?: (
    context: FlagPlacementContext,
  ) => boolean | string | FlagValidationDecision;
  readonly onChange?: (flags: readonly FlagSnapshot[], remaining: number) => void;
}

export interface FlagPlacementResult {
  readonly placed: boolean;
  readonly flag?: FlagSnapshot;
  readonly failure?: FlagPlacementFailure;
  readonly detail?: string;
}

export interface FlagInteractionInput {
  readonly playerPosition: THREE.Vector3;
  readonly cameraPosition: THREE.Vector3;
  readonly viewDirection: THREE.Vector3;
  readonly pressed: boolean;
  readonly held: boolean;
}

export type FlagInteractionPrompt = 'plant' | 'retrieve' | 'retrieving' | 'none';

export interface FlagInteractionState {
  readonly prompt: FlagInteractionPrompt;
  readonly targetNumber?: number;
  readonly retrievalProgress: number;
  readonly placement?: FlagPlacementResult;
  readonly retrievedNumber?: number;
}

export type GroundObjectSource =
  | readonly THREE.Object3D[]
  | (() => readonly THREE.Object3D[]);

interface InternalFlag {
  readonly number: number;
  readonly group: THREE.Group;
  readonly clothGeometry: THREE.PlaneGeometry;
  readonly clothBasePositions: Float32Array;
}

const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
const CLOTH_WIDTH = 0.48;
const CLOTH_HEIGHT = 0.29;

/** Ten reusable, numbered physical flags synchronized to the paper map. */
export class FlagSystem {
  readonly group = new THREE.Group();

  private readonly flags = new Map<number, InternalFlag>();
  private readonly mapRenderer: MapRenderer;
  private readonly options: FlagSystemOptions;
  private readonly raycaster = new THREE.Raycaster();
  private readonly poleGeometry = new THREE.CylinderGeometry(0.018, 0.025, 1.22, 7);
  private readonly poleMaterial = new THREE.MeshStandardMaterial({
    color: '#594130',
    roughness: 0.94,
    metalness: 0.02,
  });
  private readonly clothMaterials = new Map<number, THREE.MeshStandardMaterial>();
  private readonly clothTextures = new Map<number, THREE.CanvasTexture>();
  private readonly horizontalDirection = new THREE.Vector3();
  private readonly proposedPosition = new THREE.Vector3();
  private readonly rayOrigin = new THREE.Vector3();
  private readonly normalMatrix = new THREE.Matrix3();
  private groundObjects: GroundObjectSource | undefined;
  private retrievalTargetNumber: number | null = null;
  private retrievalElapsed = 0;
  private waitForReleaseAfterPlacement = false;

  constructor(parent: THREE.Object3D, mapRenderer: MapRenderer, options: FlagSystemOptions = {}) {
    this.mapRenderer = mapRenderer;
    this.options = options;
    this.groundObjects = options.groundObjects;
    this.group.name = 'player-flags';
    parent.add(this.group);
    this.syncMapAndNotify();
  }

  get remaining(): number {
    return FLAG_CAPACITY - this.flags.size;
  }

  get placedCount(): number {
    return this.flags.size;
  }

  getFlags(): readonly FlagSnapshot[] {
    return [...this.flags.values()]
      .sort((left, right) => left.number - right.number)
      .map((flag) => ({ number: flag.number, position: flag.group.position.clone() }));
  }

  setGroundObjects(source: GroundObjectSource): void {
    this.groundObjects = source;
  }

  /** Places the lowest available numbered flag 1.2-1.5 m ahead of the player. */
  tryPlace(playerPosition: THREE.Vector3, viewDirection: THREE.Vector3): FlagPlacementResult {
    const number = this.getLowestAvailableNumber();
    if (number === null) return { placed: false, failure: 'no-flags-remaining' };

    this.horizontalDirection.set(viewDirection.x, 0, viewDirection.z);
    if (this.horizontalDirection.lengthSq() < 1e-5) {
      return { placed: false, failure: 'invalid-direction' };
    }
    this.horizontalDirection.normalize();

    const placementDistance = this.options.placementDistance ?? 1.35;
    this.proposedPosition
      .copy(playerPosition)
      .addScaledVector(this.horizontalDirection, placementDistance);

    const groundHit = this.findGround(this.proposedPosition, playerPosition.y);
    if (!groundHit) return { placed: false, failure: 'no-ground' };
    this.proposedPosition.copy(groundHit.point);

    const maximumSlope = THREE.MathUtils.degToRad(
      this.options.maximumGroundSlopeDegrees ?? 32,
    );
    if (groundHit.normal.dot(UP) < Math.cos(maximumSlope)) {
      return { placed: false, failure: 'ground-too-steep' };
    }

    const minimumPlayerDistance = this.options.minimumPlayerDistance ?? 1;
    if (horizontalDistanceSquared(this.proposedPosition, playerPosition) < minimumPlayerDistance ** 2) {
      return { placed: false, failure: 'too-close-to-player' };
    }

    if (this.options.bounds && !isInsideBounds(this.proposedPosition, this.options.bounds)) {
      return { placed: false, failure: 'outside-bounds' };
    }

    if (this.options.isWalkable && !this.options.isWalkable(this.proposedPosition)) {
      return { placed: false, failure: 'not-walkable' };
    }

    const wallClearance = this.options.wallClearance ?? 0.48;
    if (this.options.walls) {
      for (const wall of this.options.walls) {
        if (pointSegmentDistanceSquared(this.proposedPosition, wall.a, wall.b) < wallClearance ** 2) {
          return { placed: false, failure: 'inside-wall' };
        }
      }

      if (!isPathClearOfWalls(playerPosition, this.proposedPosition, this.options.walls, wallClearance)) {
        return { placed: false, failure: 'across-wall' };
      }
    }

    if (
      this.options.hasClearPlacementPath &&
      !this.options.hasClearPlacementPath(playerPosition, this.proposedPosition)
    ) {
      return { placed: false, failure: 'across-wall' };
    }

    const minimumFlagSpacing = this.options.minimumFlagSpacing ?? 0.72;
    for (const flag of this.flags.values()) {
      if (
        horizontalDistanceSquared(this.proposedPosition, flag.group.position) <
        minimumFlagSpacing ** 2
      ) {
        return { placed: false, failure: 'too-close-to-flag' };
      }
    }

    const validation = this.options.validatePlacement?.({
      playerPosition,
      position: this.proposedPosition,
      groundNormal: groundHit.normal,
      proposedNumber: number,
    });
    const rejected = normalizeValidationRejection(validation);
    if (rejected !== null) {
      return { placed: false, failure: 'custom-validation', detail: rejected };
    }

    const flag = this.createFlag(number, this.proposedPosition);
    this.flags.set(number, flag);
    this.syncMapAndNotify();
    return {
      placed: true,
      flag: { number, position: flag.group.position.clone() },
    };
  }

  /**
   * Animates flags and optionally resolves tap-to-plant / hold-to-retrieve input.
   * `pressed` must be a one-frame edge; `held` remains true while F is down.
   */
  update(
    deltaSeconds: number,
    elapsedSeconds: number,
    input?: FlagInteractionInput,
  ): FlagInteractionState {
    const safeDelta = THREE.MathUtils.clamp(deltaSeconds, 0, 0.1);
    for (const flag of this.flags.values()) this.animateFlag(flag, elapsedSeconds);

    if (!input) {
      this.clearRetrievalProgress();
      return {
        prompt: this.remaining > 0 ? 'plant' : 'none',
        retrievalProgress: 0,
      };
    }

    if (!input.held) this.waitForReleaseAfterPlacement = false;
    const target = this.findRetrievalTarget(input.cameraPosition, input.viewDirection);
    if (target !== null) {
      if (this.waitForReleaseAfterPlacement) {
        if (input.held) {
          this.clearRetrievalProgress();
          return { prompt: 'retrieve', targetNumber: target, retrievalProgress: 0 };
        }
      }
      if (this.retrievalTargetNumber !== target) {
        this.retrievalTargetNumber = target;
        this.retrievalElapsed = 0;
      }

      if (input.held) {
        this.retrievalElapsed += safeDelta;
        const holdSeconds = Math.max(0.1, this.options.retrievalHoldSeconds ?? 0.72);
        const progress = THREE.MathUtils.clamp(this.retrievalElapsed / holdSeconds, 0, 1);
        if (progress >= 1) {
          this.retrieve(target);
          this.clearRetrievalProgress();
          return {
            prompt: this.remaining > 0 ? 'plant' : 'none',
            retrievalProgress: 0,
            retrievedNumber: target,
          };
        }
        return {
          prompt: 'retrieving',
          targetNumber: target,
          retrievalProgress: progress,
        };
      }

      this.retrievalElapsed = 0;
      return { prompt: 'retrieve', targetNumber: target, retrievalProgress: 0 };
    }

    this.clearRetrievalProgress();
    if (input.pressed) {
      const placement = this.tryPlace(input.playerPosition, input.viewDirection);
      this.waitForReleaseAfterPlacement = placement.placed;
      return {
        prompt: this.remaining > 0 ? 'plant' : 'none',
        retrievalProgress: 0,
        placement,
      };
    }

    return {
      prompt: this.remaining > 0 ? 'plant' : 'none',
      retrievalProgress: 0,
    };
  }

  findRetrievalTarget(cameraPosition: THREE.Vector3, viewDirection: THREE.Vector3): number | null {
    const maximumDistance = this.options.retrievalDistance ?? 2.5;
    const direction = viewDirection.clone();
    if (direction.lengthSq() < 1e-5) return null;
    direction.normalize();

    let bestNumber: number | null = null;
    let bestAlongRay = Number.POSITIVE_INFINITY;
    const targetPoint = new THREE.Vector3();
    const toTarget = new THREE.Vector3();

    for (const flag of this.flags.values()) {
      targetPoint.copy(flag.group.position).addScaledVector(UP, 1.18);
      toTarget.subVectors(targetPoint, cameraPosition);
      const alongRay = toTarget.dot(direction);
      if (alongRay <= 0 || alongRay > maximumDistance || alongRay >= bestAlongRay) continue;

      const perpendicularSquared = toTarget.lengthSq() - alongRay * alongRay;
      const aimRadius = 0.66;
      if (perpendicularSquared > aimRadius * aimRadius) continue;

      if (
        this.options.walls &&
        !isPathClearOfWalls(cameraPosition, flag.group.position, this.options.walls, 0.08)
      ) {
        continue;
      }
      if (
        this.options.hasClearPlacementPath &&
        !this.options.hasClearPlacementPath(cameraPosition, flag.group.position)
      ) {
        continue;
      }

      bestNumber = flag.number;
      bestAlongRay = alongRay;
    }

    return bestNumber;
  }

  retrieve(number: number): boolean {
    const flag = this.flags.get(number);
    if (!flag) return false;
    flag.group.removeFromParent();
    flag.clothGeometry.dispose();
    this.flags.delete(number);
    this.syncMapAndNotify();
    return true;
  }

  reset(): void {
    for (const flag of this.flags.values()) {
      flag.group.removeFromParent();
      flag.clothGeometry.dispose();
    }
    this.flags.clear();
    this.waitForReleaseAfterPlacement = false;
    this.clearRetrievalProgress();
    this.syncMapAndNotify();
  }

  dispose(): void {
    this.reset();
    this.group.removeFromParent();
    this.poleGeometry.dispose();
    this.poleMaterial.dispose();
    for (const material of this.clothMaterials.values()) material.dispose();
    for (const texture of this.clothTextures.values()) texture.dispose();
    this.clothMaterials.clear();
    this.clothTextures.clear();
  }

  private findGround(planarTarget: THREE.Vector3, playerY: number): FlagGroundHit | null {
    this.rayOrigin.set(planarTarget.x, Math.max(playerY + 2.5, planarTarget.y + 4), planarTarget.z);

    if (this.options.groundSampler) {
      const sampled = this.options.groundSampler(planarTarget.x, planarTarget.z, this.rayOrigin.y);
      if (sampled) {
        return {
          point: sampled.point.clone(),
          normal: sampled.normal.clone().normalize(),
          object: sampled.object,
        };
      }
    }

    const objects =
      typeof this.groundObjects === 'function' ? this.groundObjects() : this.groundObjects;
    if (!objects || objects.length === 0) return null;

    this.raycaster.set(this.rayOrigin, DOWN);
    this.raycaster.near = 0;
    this.raycaster.far = this.options.groundRayLength ?? 12;
    const intersections = this.raycaster.intersectObjects([...objects], true);
    const hit = intersections[0];
    if (!hit) return null;

    const normal = hit.face?.normal.clone() ?? UP.clone();
    if (hit.face) {
      this.normalMatrix.getNormalMatrix(hit.object.matrixWorld);
      normal.applyNormalMatrix(this.normalMatrix).normalize();
    }
    return { point: hit.point.clone(), normal, object: hit.object };
  }

  private createFlag(number: number, position: THREE.Vector3): InternalFlag {
    const group = new THREE.Group();
    group.name = `flag-${number}`;
    group.position.copy(position);
    group.rotation.y = stableFlagRotation(number, position.x, position.z);

    const pole = new THREE.Mesh(this.poleGeometry, this.poleMaterial);
    pole.name = `flag-${number}-pole`;
    pole.position.y = 0.61;
    pole.castShadow = true;
    group.add(pole);

    const clothGeometry = new THREE.PlaneGeometry(CLOTH_WIDTH, CLOTH_HEIGHT, 7, 3);
    const clothBasePositions = new Float32Array(
      (clothGeometry.getAttribute('position') as THREE.BufferAttribute).array,
    );
    const cloth = new THREE.Mesh(clothGeometry, this.getClothMaterial(number));
    cloth.name = `flag-${number}-cloth`;
    cloth.position.set(CLOTH_WIDTH * 0.5 + 0.014, 1.04, 0);
    cloth.castShadow = true;
    cloth.renderOrder = 2;
    group.add(cloth);

    this.group.add(group);
    return { number, group, clothGeometry, clothBasePositions };
  }

  private getClothMaterial(number: number): THREE.MeshStandardMaterial {
    const existing = this.clothMaterials.get(number);
    if (existing) return existing;

    const texture = createNumberedFlagTexture(number);
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      color: '#c95832',
      roughness: 0.96,
      metalness: 0,
      side: THREE.DoubleSide,
      transparent: true,
      alphaTest: 0.18,
    });
    this.clothTextures.set(number, texture);
    this.clothMaterials.set(number, material);
    return material;
  }

  private animateFlag(flag: InternalFlag, elapsedSeconds: number): void {
    const positions = flag.clothGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let index = 0; index < positions.count; index += 1) {
      const offset = index * 3;
      const baseX = flag.clothBasePositions[offset];
      const baseY = flag.clothBasePositions[offset + 1];
      const distanceFromPole = THREE.MathUtils.clamp(baseX / CLOTH_WIDTH + 0.5, 0, 1);
      const phase = elapsedSeconds * 2.15 + baseX * 11 + baseY * 5 + flag.number * 0.63;
      const flutter = Math.sin(phase) * 0.022 + Math.sin(phase * 1.91) * 0.007;
      positions.setXYZ(
        index,
        baseX,
        baseY + Math.sin(phase * 0.57) * 0.004 * distanceFromPole,
        flutter * distanceFromPole,
      );
    }
    positions.needsUpdate = true;
    flag.clothGeometry.computeVertexNormals();
  }

  private getLowestAvailableNumber(): number | null {
    for (let number = 1; number <= FLAG_CAPACITY; number += 1) {
      if (!this.flags.has(number)) return number;
    }
    return null;
  }

  private clearRetrievalProgress(): void {
    this.retrievalTargetNumber = null;
    this.retrievalElapsed = 0;
  }

  private syncMapAndNotify(): void {
    const snapshots = this.getFlags();
    const markers: MapFlagMarker[] = snapshots.map((flag) => ({
      number: flag.number,
      position: flag.position,
    }));
    this.mapRenderer.setFlags(markers);
    this.options.onChange?.(snapshots, this.remaining);
  }
}

function createNumberedFlagTexture(number: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 144;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to create a numbered flag texture.');

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#b8492d';
  context.beginPath();
  context.moveTo(0, 8);
  context.lineTo(247, 2);
  context.lineTo(256, 26);
  context.lineTo(246, 51);
  context.lineTo(254, 77);
  context.lineTo(243, 104);
  context.lineTo(249, 135);
  context.lineTo(0, 140);
  context.closePath();
  context.fill();

  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, 'rgba(255, 190, 109, 0.2)');
  gradient.addColorStop(0.55, 'rgba(54, 13, 8, 0.03)');
  gradient.addColorStop(1, 'rgba(41, 12, 8, 0.32)');
  context.globalCompositeOperation = 'source-atop';
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = 'source-over';

  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  context.font = 'bold 86px Georgia, serif';
  context.lineWidth = 11;
  context.strokeStyle = 'rgba(48, 19, 13, 0.8)';
  context.fillStyle = '#f4dfad';
  context.strokeText(String(number), canvas.width * 0.54, canvas.height * 0.53);
  context.fillText(String(number), canvas.width * 0.54, canvas.height * 0.53);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.name = `flag-${number}-fabric`;
  return texture;
}

function normalizeValidationRejection(
  decision: boolean | string | FlagValidationDecision | undefined,
): string | null {
  if (decision === undefined || decision === true) return null;
  if (decision === false) return 'Placement rejected by the maze validation hook.';
  if (typeof decision === 'string') return decision;
  return decision.valid ? null : (decision.detail ?? 'Placement rejected by the maze validation hook.');
}

function isInsideBounds(point: MazeMapPoint, bounds: MazeBounds): boolean {
  return (
    point.x >= bounds.minX &&
    point.x <= bounds.maxX &&
    point.z >= bounds.minZ &&
    point.z <= bounds.maxZ
  );
}

function horizontalDistanceSquared(left: MazeMapPoint, right: MazeMapPoint): number {
  const dx = left.x - right.x;
  const dz = left.z - right.z;
  return dx * dx + dz * dz;
}

function pointSegmentDistanceSquared(
  point: MazeMapPoint,
  segmentStart: MazeMapPoint,
  segmentEnd: MazeMapPoint,
): number {
  const dx = segmentEnd.x - segmentStart.x;
  const dz = segmentEnd.z - segmentStart.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= 1e-10) return horizontalDistanceSquared(point, segmentStart);
  const projection = THREE.MathUtils.clamp(
    ((point.x - segmentStart.x) * dx + (point.z - segmentStart.z) * dz) / lengthSquared,
    0,
    1,
  );
  const closestX = segmentStart.x + dx * projection;
  const closestZ = segmentStart.z + dz * projection;
  return (point.x - closestX) ** 2 + (point.z - closestZ) ** 2;
}

function isPathClearOfWalls(
  start: MazeMapPoint,
  end: MazeMapPoint,
  walls: readonly MazeWallSegment[],
  clearance: number,
): boolean {
  const clearanceSquared = clearance * clearance;
  for (const wall of walls) {
    if (segmentDistanceSquared(start, end, wall.a, wall.b) < clearanceSquared) return false;
  }
  return true;
}

function segmentDistanceSquared(
  a0: MazeMapPoint,
  a1: MazeMapPoint,
  b0: MazeMapPoint,
  b1: MazeMapPoint,
): number {
  if (segmentsIntersect(a0, a1, b0, b1)) return 0;
  return Math.min(
    pointSegmentDistanceSquared(a0, b0, b1),
    pointSegmentDistanceSquared(a1, b0, b1),
    pointSegmentDistanceSquared(b0, a0, a1),
    pointSegmentDistanceSquared(b1, a0, a1),
  );
}

function segmentsIntersect(
  a0: MazeMapPoint,
  a1: MazeMapPoint,
  b0: MazeMapPoint,
  b1: MazeMapPoint,
): boolean {
  const o1 = orientation(a0, a1, b0);
  const o2 = orientation(a0, a1, b1);
  const o3 = orientation(b0, b1, a0);
  const o4 = orientation(b0, b1, a1);
  const epsilon = 1e-8;

  if (o1 * o2 < -epsilon && o3 * o4 < -epsilon) return true;
  if (Math.abs(o1) <= epsilon && isOnSegment(a0, a1, b0)) return true;
  if (Math.abs(o2) <= epsilon && isOnSegment(a0, a1, b1)) return true;
  if (Math.abs(o3) <= epsilon && isOnSegment(b0, b1, a0)) return true;
  if (Math.abs(o4) <= epsilon && isOnSegment(b0, b1, a1)) return true;
  return false;
}

function orientation(a: MazeMapPoint, b: MazeMapPoint, c: MazeMapPoint): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function isOnSegment(a: MazeMapPoint, b: MazeMapPoint, point: MazeMapPoint): boolean {
  return (
    point.x >= Math.min(a.x, b.x) - 1e-8 &&
    point.x <= Math.max(a.x, b.x) + 1e-8 &&
    point.z >= Math.min(a.z, b.z) - 1e-8 &&
    point.z <= Math.max(a.z, b.z) + 1e-8
  );
}

function stableFlagRotation(number: number, x: number, z: number): number {
  const hash = Math.sin(number * 91.13 + x * 12.9898 + z * 78.233) * 43758.5453;
  return (hash - Math.floor(hash)) * Math.PI * 2;
}
