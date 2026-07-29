import * as THREE from 'three';
import type { InputController, InputSnapshot } from '../core/InputController';
import type { CollisionMoveResult, MazeCollision, XZPoint } from '../systems/MazeCollision';

export interface PlayerControllerOptions {
  /** Standing eye/camera height above the ground in metres. */
  eyeHeight?: number;
  crouchEyeHeight?: number;
  /** Horizontal radius; also keeps the first-person camera clear of walls. */
  collisionRadius?: number;
  walkSpeed?: number;
  sprintSpeed?: number;
  crouchSpeed?: number;
  acceleration?: number;
  deceleration?: number;
  mouseSensitivity?: number;
  maxPitchRadians?: number;
  eyeHeightResponse?: number;
  headBobAmplitude?: number;
  headBobRoll?: number;
  headBobRadiansPerMetre?: number;
  groundY?: number;
}

export interface PlayerUpdateOptions {
  /** Set false while the paper map or a modal UI is raised. */
  movementEnabled?: boolean;
  /** Set false while paused, or reduce lookScale while reading the map. */
  lookEnabled?: boolean;
  lookScale?: number;
  /** Optional sampled terrain height at the player's current XZ position. */
  groundY?: number;
}

export interface PlayerSpawn extends XZPoint {
  y?: number;
}

/**
 * Reused frame state returned from {@link PlayerController.update}. The input
 * member contains the action edges for the same frame, allowing Game to react
 * to E/F/Escape without sampling InputController a second time.
 */
export interface PlayerFrameState {
  input: Readonly<InputSnapshot>;
  speed: number;
  moving: boolean;
  sprinting: boolean;
  crouching: boolean;
  collided: boolean;
  collisionContacts: number;
}

const DEFAULTS = {
  eyeHeight: 1.7,
  crouchEyeHeight: 1.18,
  collisionRadius: 0.44,
  walkSpeed: 3.25,
  sprintSpeed: 5.65,
  crouchSpeed: 1.65,
  acceleration: 13,
  deceleration: 17,
  mouseSensitivity: 0.00175,
  maxPitchRadians: Math.PI * 0.47,
  eyeHeightResponse: 13,
  headBobAmplitude: 0.018,
  headBobRoll: 0.003,
  headBobRadiansPerMetre: 4.15,
  groundY: 0,
} as const;

const EPSILON = 1e-7;

/** Polished, no-jump first-person controller for a flat maze floor. */
export class PlayerController {
  /** Logical feet position. Y remains the current ground height. */
  readonly position = new THREE.Vector3();
  /** Horizontal velocity in metres per second; Y is always zero. */
  readonly velocity = new THREE.Vector3();

  readonly eyeHeight: number;
  readonly crouchEyeHeight: number;
  readonly collisionRadius: number;
  readonly walkSpeed: number;
  readonly sprintSpeed: number;
  readonly crouchSpeed: number;

  private readonly acceleration: number;
  private readonly deceleration: number;
  private readonly mouseSensitivity: number;
  private readonly maxPitchRadians: number;
  private readonly eyeHeightResponse: number;
  private readonly headBobAmplitude: number;
  private readonly headBobRoll: number;
  private readonly headBobRadiansPerMetre: number;
  private readonly displacement = new THREE.Vector3();
  private readonly frameState: PlayerFrameState;

  private yawRadians = 0;
  private pitchRadians = 0;
  private groundY: number;
  private currentEyeHeight: number;
  private bobPhase = 0;
  private bobOffset = 0;
  private bobRoll = 0;
  private paused = false;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly input: InputController,
    private readonly collision: MazeCollision,
    options: PlayerControllerOptions = {},
  ) {
    this.eyeHeight = this.positive(options.eyeHeight ?? DEFAULTS.eyeHeight, 'eyeHeight');
    this.crouchEyeHeight = this.positive(
      options.crouchEyeHeight ?? DEFAULTS.crouchEyeHeight,
      'crouchEyeHeight',
    );
    if (this.crouchEyeHeight >= this.eyeHeight) {
      throw new RangeError('crouchEyeHeight must be lower than eyeHeight.');
    }
    this.collisionRadius = this.positive(
      options.collisionRadius ?? DEFAULTS.collisionRadius,
      'collisionRadius',
    );
    this.walkSpeed = this.nonNegative(options.walkSpeed ?? DEFAULTS.walkSpeed, 'walkSpeed');
    this.sprintSpeed = this.nonNegative(
      options.sprintSpeed ?? DEFAULTS.sprintSpeed,
      'sprintSpeed',
    );
    this.crouchSpeed = this.nonNegative(
      options.crouchSpeed ?? DEFAULTS.crouchSpeed,
      'crouchSpeed',
    );
    this.acceleration = this.positive(
      options.acceleration ?? DEFAULTS.acceleration,
      'acceleration',
    );
    this.deceleration = this.positive(
      options.deceleration ?? DEFAULTS.deceleration,
      'deceleration',
    );
    this.mouseSensitivity = this.nonNegative(
      options.mouseSensitivity ?? DEFAULTS.mouseSensitivity,
      'mouseSensitivity',
    );
    this.maxPitchRadians = this.positive(
      options.maxPitchRadians ?? DEFAULTS.maxPitchRadians,
      'maxPitchRadians',
    );
    if (this.maxPitchRadians >= Math.PI / 2) {
      throw new RangeError('maxPitchRadians must be less than PI / 2.');
    }
    this.eyeHeightResponse = this.positive(
      options.eyeHeightResponse ?? DEFAULTS.eyeHeightResponse,
      'eyeHeightResponse',
    );
    this.headBobAmplitude = this.nonNegative(
      options.headBobAmplitude ?? DEFAULTS.headBobAmplitude,
      'headBobAmplitude',
    );
    this.headBobRoll = this.nonNegative(
      options.headBobRoll ?? DEFAULTS.headBobRoll,
      'headBobRoll',
    );
    this.headBobRadiansPerMetre = this.nonNegative(
      options.headBobRadiansPerMetre ?? DEFAULTS.headBobRadiansPerMetre,
      'headBobRadiansPerMetre',
    );
    this.groundY = this.finite(options.groundY ?? DEFAULTS.groundY, 'groundY');
    this.currentEyeHeight = this.eyeHeight;
    this.camera.rotation.order = 'YXZ';

    const initialInput = this.input.snapshot(0);
    this.frameState = {
      input: initialInput,
      speed: 0,
      moving: false,
      sprinting: false,
      crouching: false,
      collided: false,
      collisionContacts: 0,
    };
    this.reset({ x: 0, y: this.groundY, z: 0 });
  }

  get yaw(): number {
    return this.yawRadians;
  }

  get pitch(): number {
    return this.pitchRadians;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /**
   * Samples input, updates look/movement, resolves walls, then updates camera.
   * The delta is clamped so returning to a background tab cannot launch the
   * controller through the maze.
   */
  update(
    deltaSeconds: number,
    options: PlayerUpdateOptions = {},
  ): Readonly<PlayerFrameState> {
    const delta = Number.isFinite(deltaSeconds)
      ? THREE.MathUtils.clamp(deltaSeconds, 0, 0.05)
      : 0;
    const frame = this.input.snapshot(delta);
    this.frameState.input = frame;

    const movementEnabled = !this.paused && (options.movementEnabled ?? true);
    const lookEnabled = !this.paused && (options.lookEnabled ?? true);
    const lookScale = THREE.MathUtils.clamp(options.lookScale ?? 1, 0, 1);
    if (options.groundY !== undefined) {
      this.groundY = this.finite(options.groundY, 'groundY');
    }

    if (lookEnabled) {
      this.yawRadians = this.wrapAngle(
        this.yawRadians - frame.lookDeltaX * this.mouseSensitivity * lookScale,
      );
      this.pitchRadians = THREE.MathUtils.clamp(
        this.pitchRadians - frame.lookDeltaY * this.mouseSensitivity * lookScale,
        -this.maxPitchRadians,
        this.maxPitchRadians,
      );
    }

    const crouching = !this.paused && frame.crouch;
    const targetEyeHeight = crouching ? this.crouchEyeHeight : this.eyeHeight;
    const eyeBlend = 1 - Math.exp(-this.eyeHeightResponse * delta);
    this.currentEyeHeight += (targetEyeHeight - this.currentEyeHeight) * eyeBlend;

    let intentX = movementEnabled ? frame.moveX : 0;
    let intentForward = movementEnabled ? frame.moveForward : 0;
    const intentLength = Math.hypot(intentX, intentForward);
    if (intentLength > 1) {
      intentX /= intentLength;
      intentForward /= intentLength;
    }

    const sprinting = movementEnabled && !crouching && frame.sprint && intentLength > EPSILON;
    const targetSpeed = crouching
      ? this.crouchSpeed
      : sprinting
        ? this.sprintSpeed
        : this.walkSpeed;
    const sinYaw = Math.sin(this.yawRadians);
    const cosYaw = Math.cos(this.yawRadians);
    const targetVelocityX = (cosYaw * intentX - sinYaw * intentForward) * targetSpeed;
    const targetVelocityZ = (-sinYaw * intentX - cosYaw * intentForward) * targetSpeed;
    const response = intentLength > EPSILON && movementEnabled
      ? this.acceleration
      : this.deceleration;
    const velocityBlend = 1 - Math.exp(-response * delta);
    this.velocity.x += (targetVelocityX - this.velocity.x) * velocityBlend;
    this.velocity.z += (targetVelocityZ - this.velocity.z) * velocityBlend;
    this.velocity.y = 0;

    const startX = this.position.x;
    const startZ = this.position.z;
    this.displacement.set(this.velocity.x * delta, 0, this.velocity.z * delta);
    const collisionResult = this.collision.moveCircle(
      this.position,
      this.displacement,
      this.collisionRadius,
    );
    this.position.y = this.groundY;
    this.removeVelocityIntoWall(collisionResult);

    const movedDistance = Math.hypot(this.position.x - startX, this.position.z - startZ);
    const actualSpeed = delta > EPSILON
      ? Math.min(movedDistance / delta, this.sprintSpeed)
      : 0;
    this.updateHeadBob(delta, actualSpeed, sprinting, crouching);
    this.syncCamera();

    this.frameState.speed = Math.hypot(this.velocity.x, this.velocity.z);
    this.frameState.moving = actualSpeed > 0.08;
    this.frameState.sprinting = sprinting && this.frameState.moving;
    this.frameState.crouching = crouching;
    this.frameState.collided = collisionResult.collided;
    this.frameState.collisionContacts = collisionResult.contactCount;
    return this.frameState;
  }

  /** Resets movement, bob, crouch, position, and look. Y is ground height. */
  reset(spawn: PlayerSpawn, yawRadians = Math.random() * Math.PI * 2): void {
    this.requireSpawn(spawn);
    if (spawn.y !== undefined) this.groundY = spawn.y;
    this.position.set(spawn.x, this.groundY, spawn.z);
    this.velocity.set(0, 0, 0);
    this.yawRadians = this.wrapAngle(this.finite(yawRadians, 'yawRadians'));
    this.pitchRadians = 0;
    this.currentEyeHeight = this.eyeHeight;
    this.bobPhase = 0;
    this.bobOffset = 0;
    this.bobRoll = 0;
    this.collision.resolveCircle(this.position, this.collisionRadius);
    this.position.y = this.groundY;
    this.syncCamera();
  }

  setOrientation(yawRadians: number, pitchRadians = 0): void {
    this.yawRadians = this.wrapAngle(this.finite(yawRadians, 'yawRadians'));
    this.pitchRadians = THREE.MathUtils.clamp(
      this.finite(pitchRadians, 'pitchRadians'),
      -this.maxPitchRadians,
      this.maxPitchRadians,
    );
    this.syncCamera();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) this.velocity.set(0, 0, 0);
  }

  /** Horizontal view direction, suitable for flag placement and interaction. */
  getForward(target: THREE.Vector3): THREE.Vector3 {
    return target.set(-Math.sin(this.yawRadians), 0, -Math.cos(this.yawRadians));
  }

  /** Full pitched camera direction, suitable for raycasts from the player's eye. */
  getViewDirection(target: THREE.Vector3): THREE.Vector3 {
    return this.camera.getWorldDirection(target);
  }

  getEyePosition(target: THREE.Vector3): THREE.Vector3 {
    return target.copy(this.camera.position);
  }

  private removeVelocityIntoWall(result: Readonly<CollisionMoveResult>): void {
    if (!result.collided) return;
    const intoWall = this.velocity.x * result.normalX + this.velocity.z * result.normalZ;
    if (intoWall >= 0) return;
    this.velocity.x -= result.normalX * intoWall;
    this.velocity.z -= result.normalZ * intoWall;
  }

  private updateHeadBob(
    delta: number,
    actualSpeed: number,
    sprinting: boolean,
    crouching: boolean,
  ): void {
    const moving = actualSpeed > 0.08;
    if (moving) {
      this.bobPhase += actualSpeed * this.headBobRadiansPerMetre * delta;
      const speedScale = sprinting ? 1.35 : crouching ? 0.48 : 1;
      const targetOffset = Math.sin(this.bobPhase * 2) * this.headBobAmplitude * speedScale;
      const targetRoll = Math.sin(this.bobPhase) * this.headBobRoll * speedScale;
      const blend = 1 - Math.exp(-18 * delta);
      this.bobOffset += (targetOffset - this.bobOffset) * blend;
      this.bobRoll += (targetRoll - this.bobRoll) * blend;
      return;
    }

    const settle = Math.exp(-12 * delta);
    this.bobOffset *= settle;
    this.bobRoll *= settle;
  }

  private syncCamera(): void {
    this.camera.position.set(
      this.position.x,
      this.groundY + this.currentEyeHeight + this.bobOffset,
      this.position.z,
    );
    this.camera.rotation.set(this.pitchRadians, this.yawRadians, this.bobRoll, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  private wrapAngle(angle: number): number {
    return THREE.MathUtils.euclideanModulo(angle + Math.PI, Math.PI * 2) - Math.PI;
  }

  private requireSpawn(spawn: PlayerSpawn): void {
    this.finite(spawn.x, 'spawn.x');
    this.finite(spawn.z, 'spawn.z');
    if (spawn.y !== undefined) this.finite(spawn.y, 'spawn.y');
  }

  private finite(value: number, label: string): number {
    if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite.`);
    return value;
  }

  private positive(value: number, label: string): number {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label} must be a finite number greater than zero.`);
    }
    return value;
  }

  private nonNegative(value: number, label: string): number {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${label} must be a finite non-negative number.`);
    }
    return value;
  }
}
