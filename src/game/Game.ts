import * as THREE from 'three';
import { InputController } from '../core/InputController';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { PlayerController } from '../entities/PlayerController';
import { MazeBuilder } from '../maze/MazeBuilder';
import { MAZE_BOUNDS, MAZE_SOURCE, MAZE_WALLS } from '../maze/MazeData';
import { validateMazeTrace } from '../maze/MazeImageParser';
import { MazeNavigation } from '../maze/MazeNavigation';
import { AtmosphereManager } from '../systems/AtmosphereManager';
import { AudioManager } from '../systems/AudioManager';
import { ExitSystem } from '../systems/ExitSystem';
import { FlagSystem, type FlagPlacementFailure } from '../systems/FlagSystem';
import { MapRenderer } from '../systems/MapRenderer';
import { MazeCollision } from '../systems/MazeCollision';
import { PhysicalMap } from '../systems/PhysicalMap';
import { UIManager } from '../systems/UIManager';

type GameMode = 'menu' | 'playing' | 'paused' | 'escaping' | 'won';

const CAMERA_FOV = 67;
const WALL_HALF_THICKNESS = 1.05;

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.06, 175);
  private readonly input: InputController;
  private readonly collision: MazeCollision;
  private readonly player: PlayerController;
  private readonly mazeBuilder: MazeBuilder;
  private readonly navigation: MazeNavigation;
  private readonly exit: ExitSystem;
  private readonly atmosphere: AtmosphereManager;
  private readonly audio = new AudioManager();
  private readonly mapRenderer: MapRenderer;
  private readonly physicalMap: PhysicalMap;
  private readonly flags: FlagSystem;
  private readonly ui: UIManager;
  private readonly flashlight: THREE.SpotLight;
  private readonly exitRouteLength: number;
  private readonly sourceOpeningCount: number;
  private readonly runtimeOpeningCount: number;
  private readonly viewDirection = new THREE.Vector3();
  private readonly eyePosition = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly loop = new Loop(
    (delta) => this.update(delta),
    () => this.render(),
  );

  private mode: GameMode = 'menu';
  private resumeMode: 'playing' | 'escaping' = 'playing';
  private elapsed = 0;
  private ambienceElapsed = 0;
  private frame = 0;
  private promptOverride = '';
  private promptUntil = 0;
  private lastCollisionContacts = 0;
  private readonly uiHoverListener = () => this.audio.hover();

  constructor(private readonly canvas: HTMLCanvasElement) {
    const traceValidation = validateMazeTrace(MAZE_WALLS);
    if (!traceValidation.valid) throw new Error('Authoritative maze trace validation failed');

    this.renderer = createRenderer(canvas);
    this.renderer.toneMappingExposure = 1.03;
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    const sourceNavigation = new MazeNavigation(MAZE_WALLS, MAZE_BOUNDS, {
      resolution: 0.36,
      wallHalfThickness: WALL_HALF_THICKNESS,
      playerRadius: 0.4,
      endpointPadding: 0.22,
    });
    const exitPlan = sourceNavigation.solveFrom({ x: 0, z: 0 });
    if (exitPlan.route.length < 2 || exitPlan.routeLengthMeters < 80) {
      throw new Error(`Maze exit route is unexpectedly short (${exitPlan.routeLengthMeters.toFixed(1)} m)`);
    }

    this.mazeBuilder = new MazeBuilder(MAZE_WALLS, exitPlan);
    this.scene.add(this.mazeBuilder.root);
    this.collision = new MazeCollision(this.mazeBuilder.walls, {
      wallHalfThickness: WALL_HALF_THICKNESS,
      endpointPadding: 0.22,
      cellSize: 6,
      maxSubstepDistance: 0.14,
    });
    this.navigation = new MazeNavigation(this.mazeBuilder.walls, MAZE_BOUNDS, {
      resolution: 0.36,
      wallHalfThickness: WALL_HALF_THICKNESS,
      playerRadius: 0.4,
      endpointPadding: 0.22,
    });
    const runtimeValidation = this.navigation.solveFrom({ x: 0, z: 0 });
    if (runtimeValidation.openingCountBeforeNormalization !== 1) {
      throw new Error(
        `Runtime maze has ${runtimeValidation.openingCountBeforeNormalization} reachable perimeter openings instead of one`,
      );
    }
    const routeEnd = runtimeValidation.route.at(-1);
    const routeEndDistance = routeEnd
      ? Math.hypot(routeEnd.x - exitPlan.position.x, routeEnd.z - exitPlan.position.z)
      : Number.POSITIVE_INFINITY;
    const beyondExit = {
      x: exitPlan.position.x + exitPlan.direction.x * 6.2,
      z: exitPlan.position.z + exitPlan.direction.z * 6.2,
    };
    if (
      !routeEnd ||
      routeEndDistance > 1.25 ||
      !this.collision.isPathClear(routeEnd, exitPlan.position, 0.4) ||
      !this.collision.isPathClear(exitPlan.position, beyondExit, 0.4)
    ) {
      throw new Error(
        `Runtime exit failed player-sized reachability validation (route gap ${routeEndDistance.toFixed(2)} m)`,
      );
    }
    this.exitRouteLength = exitPlan.routeLengthMeters;
    this.sourceOpeningCount = exitPlan.openingCountBeforeNormalization;
    this.runtimeOpeningCount = runtimeValidation.openingCountBeforeNormalization;
    this.input = new InputController(canvas);
    this.player = new PlayerController(this.camera, this.input, this.collision, {
      eyeHeight: 1.7,
      crouchEyeHeight: 1.2,
      collisionRadius: 0.4,
      walkSpeed: 3.05,
      sprintSpeed: 5.25,
      crouchSpeed: 1.55,
      acceleration: 12.5,
      deceleration: 16,
      headBobAmplitude: 0.014,
      headBobRoll: 0.0022,
    });
    this.player.reset({ x: 0, y: 0, z: 0 });
    this.player.setPaused(true);

    this.atmosphere = new AtmosphereManager(this.scene, Math.max(MAZE_BOUNDS.width, MAZE_BOUNDS.depth) * 0.5);
    this.exit = new ExitSystem(exitPlan.position, exitPlan.outside, exitPlan.direction);
    this.scene.add(this.exit.root);
    this.atmosphere.setExit(this.exit.outsidePosition.clone().addScaledVector(this.exit.direction, 7));
    this.addSetDressing();
    this.createCenterClearing();

    // The paper uses the normalized runtime boundary, plus one deliberate ink
    // stroke over the true break so the physical map cannot reveal the exit.
    const paperWalls = [...this.mazeBuilder.walls, ...exitPlan.mapConcealmentWalls];
    this.mapRenderer = new MapRenderer(paperWalls, MAZE_BOUNDS, {
      textureWidth: 1024,
      textureHeight: 1120,
      paddingPixels: 58,
    });
    this.physicalMap = new PhysicalMap(this.mapRenderer, {
      width: 0.68,
      height: 0.744,
      openDurationSeconds: 0.48,
      openPosition: new THREE.Vector3(0, 0, -0.82),
    });
    this.scene.add(this.physicalMap.group);

    this.ui = new UIManager({
      onStart: () => void this.beginGame(),
      onResume: () => void this.resumeGame(),
      onRestart: () => void this.restartGame(),
      onMenu: () => this.returnToMenu(),
      onMute: (muted) => this.audio.setMuted(muted),
    });

    this.flags = new FlagSystem(this.scene, this.mapRenderer, {
      groundObjects: () => [this.atmosphere.ground],
      bounds: MAZE_BOUNDS,
      walls: this.mazeBuilder.walls,
      placementDistance: 1.45,
      minimumPlayerDistance: 1.05,
      minimumFlagSpacing: 0.78,
      wallClearance: 1.34,
      retrievalDistance: 2.35,
      retrievalHoldSeconds: 0.78,
      isWalkable: (position) => this.navigation.isWalkable(position.x, position.z, 0.75),
      hasClearPlacementPath: (from, to) => this.collision.isPathClear(from, to, 0.08),
      onChange: (_placed, remaining) => this.ui.updateFlagCount(remaining),
    });

    this.flashlight = this.createFlashlight();
    this.camera.add(this.flashlight, this.flashlight.target);
    const lanternFill = new THREE.PointLight('#91a7b7', 14, 4.2, 1.8);
    lanternFill.position.set(0, -0.15, -0.35);
    this.camera.add(lanternFill);
    window.addEventListener('maze-ui-hover', this.uiHoverListener);
    resizeRenderer(this.renderer, this.camera, 1.55);
    this.installDevHooks();
    this.publishDiagnostics();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.input.dispose();
    this.flags.dispose();
    this.physicalMap.dispose();
    this.mapRenderer.dispose();
    this.exit.dispose();
    this.atmosphere.dispose();
    this.mazeBuilder.dispose();
    this.audio.dispose();
    this.ui.dispose();
    this.renderer.dispose();
    window.removeEventListener('maze-ui-hover', this.uiHoverListener);
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__MAZE_TEST_API__ = undefined;
  }

  private update(delta: number): void {
    this.frame += 1;
    this.ambienceElapsed += delta;
    if (this.mode === 'playing' || this.mode === 'escaping') this.elapsed += delta;
    resizeRenderer(this.renderer, this.camera, 1.55);

    const active = this.mode === 'playing' || this.mode === 'escaping';
    const mapRestrictsMovement = this.physicalMap.openAmount > 0.08;
    const playerFrame = this.player.update(delta, {
      movementEnabled: active && !mapRestrictsMovement,
      lookEnabled: active,
      lookScale: this.physicalMap.lookMultiplier,
      groundY: 0,
    });
    this.lastCollisionContacts = playerFrame.collisionContacts;

    let escapeDismissedMap = false;
    if (playerFrame.input.pausePressed) {
      const mapVisible = this.physicalMap.isOpen || this.physicalMap.openAmount > 0.08;
      if (active && mapVisible) {
        this.physicalMap.close();
        this.ui.setMapOpen(false);
        this.audio.map(false);
        this.input.clearTransient();
        escapeDismissedMap = true;
        // Native Escape also releases Pointer Lock. Restore mouse-look through
        // the normal lock request or its embedded-browser fallback.
        void this.input.requestPointerLock();
      } else if (this.mode === 'paused') void this.resumeGame();
      else if (active) this.pauseGame();
    }

    if (active && !escapeDismissedMap && playerFrame.input.mapPressed) {
      const open = this.physicalMap.toggle();
      this.ui.setMapOpen(open);
      this.audio.map(open);
      this.input.clearTransient();
    }

    this.player.getViewDirection(this.viewDirection);
    this.player.getEyePosition(this.eyePosition);
    this.player.getForward(this.forward);
    this.updateFlags(delta, playerFrame.input.flagPressed, playerFrame.input.flagHeld, active);
    this.physicalMap.update(delta, this.camera, this.ambienceElapsed);
    this.mazeBuilder.update(this.ambienceElapsed, this.player.position);
    this.atmosphere.update(delta, this.ambienceElapsed, this.player.position);
    this.audio.update(
      this.eyePosition,
      this.player.yaw,
      playerFrame.speed,
      playerFrame.sprinting,
      delta,
      this.elapsed,
    );
    this.ui.setSprinting(playerFrame.sprinting);

    const targetFov = playerFrame.sprinting ? CAMERA_FOV + 3.4 : CAMERA_FOV;
    this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 6.5, delta);
    this.camera.updateProjectionMatrix();
    this.flashlight.intensity = THREE.MathUtils.damp(
      this.flashlight.intensity,
      active ? 190 : 70,
      4,
      delta,
    );

    if (active) {
      const exitState = this.exit.update(this.player.position, this.elapsed);
      if (exitState.beganEscape) this.beginEscape();
      if (exitState.completed && this.mode !== 'won') this.completeGame();
    }

    this.updatePrompt(active);
    this.publishDiagnostics();
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private async beginGame(): Promise<void> {
    const lockRequest = this.input.requestPointerLock();
    await this.audio.unlock();
    this.audio.confirm();
    this.mode = 'playing';
    this.resumeMode = 'playing';
    this.elapsed = 0;
    this.player.reset({ x: 0, y: 0, z: 0 });
    this.player.setPaused(false);
    this.input.setEnabled(true);
    this.input.clearTransient();
    this.ui.beginPlaying();
    await lockRequest;
  }

  private pauseGame(): void {
    if (this.mode !== 'playing' && this.mode !== 'escaping') return;
    this.resumeMode = this.mode;
    this.mode = 'paused';
    this.player.setPaused(true);
    this.physicalMap.close();
    this.ui.setMapOpen(false);
    this.ui.showPause();
    this.audio.setPaused(true);
    this.input.exitPointerLock();
  }

  private async resumeGame(): Promise<void> {
    if (this.mode !== 'paused') return;
    this.mode = this.resumeMode;
    this.player.setPaused(false);
    this.input.setEnabled(true);
    this.input.clearTransient();
    this.ui.hidePause();
    this.audio.setPaused(false);
    this.audio.confirm();
    await this.input.requestPointerLock();
  }

  private async restartGame(): Promise<void> {
    const lockRequest = this.input.requestPointerLock();
    await this.audio.unlock();
    this.flags.reset();
    this.exit.reset();
    this.physicalMap.close();
    this.ui.setMapOpen(false);
    this.ui.setEscaping(false);
    this.elapsed = 0;
    this.promptOverride = '';
    this.player.reset({ x: 0, y: 0, z: 0 });
    this.player.setPaused(false);
    this.input.setEnabled(true);
    this.input.clearTransient();
    this.mode = 'playing';
    this.resumeMode = 'playing';
    this.audio.restart();
    this.audio.confirm();
    this.ui.beginPlaying();
    await lockRequest;
  }

  private returnToMenu(): void {
    this.flags.reset();
    this.exit.reset();
    this.physicalMap.close();
    this.ui.setMapOpen(false);
    this.ui.setEscaping(false);
    this.elapsed = 0;
    this.player.reset({ x: 0, y: 0, z: 0 });
    this.player.setPaused(true);
    this.input.exitPointerLock();
    this.mode = 'menu';
    this.resumeMode = 'playing';
    this.audio.restart();
    this.ui.showStart();
  }

  private beginEscape(): void {
    this.mode = 'escaping';
    this.physicalMap.close();
    this.ui.setMapOpen(false);
    this.ui.setEscaping(true);
    this.audio.beginEscape();
    this.setPromptOverride('THE WIND IS DIFFERENT HERE', 3.2);
  }

  private completeGame(): void {
    this.mode = 'won';
    this.player.setPaused(true);
    this.input.exitPointerLock();
    this.audio.victory();
    this.ui.showVictory(this.elapsed, this.flags.placedCount);
  }

  private updateFlags(delta: number, pressed: boolean, held: boolean, active: boolean): void {
    const mapOpen = this.physicalMap.openAmount > 0.08 || this.physicalMap.isOpen;
    const interaction = this.flags.update(
      delta,
      this.ambienceElapsed,
      active && !mapOpen
        ? {
            playerPosition: this.player.position,
            cameraPosition: this.eyePosition,
            viewDirection: this.viewDirection,
            pressed,
            held,
          }
        : undefined,
    );

    if (interaction.placement?.placed) {
      this.audio.plantFlag();
      this.setPromptOverride(`FLAG ${interaction.placement.flag?.number ?? ''} PLANTED`, 1.25);
    } else if (interaction.placement?.failure) {
      this.audio.invalid();
      this.setPromptOverride(this.describeFlagFailure(interaction.placement.failure), 1.2);
    }
    if (interaction.retrievedNumber !== undefined) {
      this.audio.retrieveFlag();
      this.setPromptOverride(`FLAG ${interaction.retrievedNumber} RETRIEVED`, 1.25);
    }

    if (mapOpen) this.ui.clearPrompt();
    else if (interaction.prompt === 'retrieving') {
      this.ui.setPrompt(`HOLD F — RETRIEVE FLAG ${interaction.targetNumber ?? ''}`, interaction.retrievalProgress);
    } else if (this.promptOverride && this.ambienceElapsed < this.promptUntil) {
      this.ui.setPrompt(this.promptOverride);
    } else if (interaction.prompt === 'retrieve') {
      this.ui.setPrompt(`HOLD F — RETRIEVE FLAG ${interaction.targetNumber ?? ''}`);
    } else if (interaction.prompt === 'plant' && this.flags.remaining > 0) {
      this.ui.setPrompt('F — PLANT FLAG');
    } else {
      this.ui.clearPrompt();
    }
  }

  private updatePrompt(active: boolean): void {
    if (!active || this.mode === 'won') return;
    if (this.promptOverride && this.ambienceElapsed < this.promptUntil) {
      this.ui.setPrompt(this.promptOverride);
    } else if (this.promptOverride) {
      this.promptOverride = '';
    }
    if (!this.input.isMouseLookActive() && this.mode !== 'escaping' && !this.physicalMap.isOpen) {
      this.ui.setPrompt('CLICK — RETURN TO THE MAZE');
    }
  }

  private setPromptOverride(text: string, duration: number): void {
    this.promptOverride = text;
    this.promptUntil = this.ambienceElapsed + duration;
    this.ui.setPrompt(text);
  }

  private describeFlagFailure(failure: FlagPlacementFailure): string {
    if (failure === 'no-flags-remaining') return 'NO FLAGS REMAIN';
    if (failure === 'across-wall' || failure === 'inside-wall') return 'THE CORN IS TOO DENSE';
    if (failure === 'too-close-to-flag') return 'TOO CLOSE TO ANOTHER FLAG';
    if (failure === 'too-close-to-player') return 'A LITTLE FARTHER AHEAD';
    return 'YOU CANNOT PLANT A FLAG HERE';
  }

  private createFlashlight(): THREE.SpotLight {
    const light = new THREE.SpotLight('#e6e3d4', 90, 27, 0.39, 0.68, 1.15);
    light.name = 'flashlight';
    light.position.set(0.08, -0.08, -0.02);
    light.target.position.set(0, -0.08, -5);
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    light.shadow.camera.near = 0.18;
    light.shadow.camera.far = 23;
    light.shadow.bias = -0.00035;
    return light;
  }

  private createCenterClearing(): void {
    const material = new THREE.MeshStandardMaterial({
      color: '#342f28',
      roughness: 1,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const patch = new THREE.Mesh(new THREE.CircleGeometry(5.4, 48), material);
    patch.rotation.x = -Math.PI / 2;
    patch.position.y = 0.006;
    patch.receiveShadow = true;
    this.scene.add(patch);

    const bladeGeometry = new THREE.ConeGeometry(0.035, 0.42, 4, 1, true);
    bladeGeometry.translate(0, 0.21, 0);
    const bladeMaterial = new THREE.MeshStandardMaterial({ color: '#615334', roughness: 1 });
    const blades = new THREE.InstancedMesh(bladeGeometry, bladeMaterial, 84);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < 84; i += 1) {
      const angle = (i * 2.399963) % (Math.PI * 2);
      const radius = 4.25 + (i % 11) * 0.12;
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle * 2.7);
      scale.set(0.8, 0.75 + (i % 6) * 0.08, 0.8);
      matrix.compose(
        new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius),
        quaternion,
        scale,
      );
      blades.setMatrixAt(i, matrix);
    }
    blades.instanceMatrix.needsUpdate = true;
    this.scene.add(blades);
  }

  private addSetDressing(): void {
    const points = this.mazeBuilder.walls
      .filter((_wall, index) => index % 97 === 31)
      .filter((wall) => {
        const x = (wall.a.x + wall.b.x) * 0.5;
        const z = (wall.a.z + wall.b.z) * 0.5;
        return Math.hypot(x, z) > 18 && Math.hypot(x - this.exit.position.x, z - this.exit.position.z) > 12;
      })
      .slice(0, 9)
      .map((wall, index) => {
        const dx = wall.b.x - wall.a.x;
        const dz = wall.b.z - wall.a.z;
        return {
          position: new THREE.Vector3((wall.a.x + wall.b.x) * 0.5, 0, (wall.a.z + wall.b.z) * 0.5),
          yaw: Math.atan2(dx, dz),
          kind: (index % 4 === 1 ? 'scarecrow' : index % 3 === 2 ? 'tool' : 'sign') as
            | 'sign'
            | 'scarecrow'
            | 'tool',
        };
      });
    this.atmosphere.addSetDressing(points);
  }

  private publishDiagnostics(): void {
    const rendererInfo = this.renderer.info;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.elapsed,
      mode: this.mode,
      complete: this.mode === 'won',
      player: {
        position: {
          x: this.player.position.x,
          y: this.player.position.y,
          z: this.player.position.z,
        },
        speed: this.player.velocity.length(),
        yaw: this.player.yaw,
        collisionContacts: this.lastCollisionContacts,
      },
      controls: {
        pointerLocked: this.input.isPointerLocked(),
        mouseLookActive: this.input.isMouseLookActive(),
      },
      maze: {
        sourceSegments: MAZE_WALLS.length,
        runtimeSegments: this.mazeBuilder.walls.length,
        traceCoverage: MAZE_SOURCE.trace.darkPixelCoverage,
        traceRmsePixels: MAZE_SOURCE.trace.perpendicularRmsePixels,
        routeLengthMeters: this.exitRouteLength,
        originalPerimeterOpenings: this.sourceOpeningCount,
        runtimePerimeterOpenings: this.runtimeOpeningCount,
        exitReachable: true,
      },
      flags: {
        remaining: this.flags?.remaining ?? 10,
        placed: this.flags?.placedCount ?? 0,
      },
      map: {
        open: this.physicalMap.isOpen,
        amount: this.physicalMap.openAmount,
        showsPlayer: false,
        showsExit: false,
      },
      renderer: {
        calls: rendererInfo.render.calls,
        triangles: rendererInfo.render.triangles,
        geometries: rendererInfo.memory.geometries,
        textures: rendererInfo.memory.textures,
      },
      vegetation: {
        chunks: this.mazeBuilder.vegetation.diagnostics.chunks,
        activeChunks: this.mazeBuilder.vegetation.activeChunkCount,
        textureLayers: this.mazeBuilder.vegetation.diagnostics.textures,
        modeledTriangles: this.mazeBuilder.vegetation.diagnostics.approximateTriangles,
        instances: this.mazeBuilder.vegetation.diagnostics.instances,
      },
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, 1.55),
      },
    };
  }

  private installDevHooks(): void {
    if (!import.meta.env.DEV) return;
    window.__MAZE_TEST_API__ = {
      start: () => void this.beginGame(),
      restart: () => void this.restartGame(),
      toggleMap: () => {
        const open = this.physicalMap.toggle();
        this.ui.setMapOpen(open);
      },
      teleportNearExit: () => {
        const spawn = this.exit.position.clone().addScaledVector(this.exit.direction, -2.4);
        this.player.reset(spawn, Math.atan2(-this.exit.direction.x, -this.exit.direction.z));
      },
      crossExit: () => {
        const spawn = this.exit.position.clone().addScaledVector(this.exit.direction, 6.2);
        this.player.reset(spawn, Math.atan2(-this.exit.direction.x, -this.exit.direction.z));
      },
    };
  }
}
