import * as THREE from 'three';

/** Structural maze types. MazeData can satisfy these without an adapter. */
export interface MazeMapPoint {
  readonly x: number;
  readonly z: number;
}

export interface MazeWallSegment {
  readonly a: MazeMapPoint;
  readonly b: MazeMapPoint;
}

export interface MazeBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface MapFlagMarker {
  readonly number: number;
  readonly position: MazeMapPoint;
}

export interface MapRendererOptions {
  readonly textureWidth?: number;
  readonly textureHeight?: number;
  readonly paddingPixels?: number;
  readonly paperColor?: string;
  readonly inkColor?: string;
  readonly flagColor?: string;
}

export interface WorldToMapTransform {
  readonly pixelsPerWorldUnit: number;
  readonly centerWorldX: number;
  readonly centerWorldZ: number;
  readonly centerPixelX: number;
  readonly centerPixelY: number;
}

const DEFAULT_TEXTURE_SIZE = 1024;
const DEFAULT_PADDING = 70;

/**
 * Owns the single canonical world-to-paper transform for the maze and flags.
 * World -Z is always paper-up; the texture never follows player orientation.
 */
export class MapRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;

  private readonly context: CanvasRenderingContext2D;
  private readonly walls: readonly MazeWallSegment[];
  private readonly bounds: MazeBounds;
  private readonly paddingPixels: number;
  private readonly paperColor: string;
  private readonly inkColor: string;
  private readonly flagColor: string;
  private readonly transform: WorldToMapTransform;
  private flags: readonly MapFlagMarker[] = [];

  constructor(
    walls: readonly MazeWallSegment[],
    bounds: MazeBounds,
    options: MapRendererOptions = {},
  ) {
    validateBounds(bounds);
    this.walls = walls;
    this.bounds = { ...bounds };
    this.paddingPixels = options.paddingPixels ?? DEFAULT_PADDING;
    this.paperColor = options.paperColor ?? '#d7c39a';
    this.inkColor = options.inkColor ?? '#241d16';
    this.flagColor = options.flagColor ?? '#a73424';

    this.canvas = document.createElement('canvas');
    this.canvas.width = options.textureWidth ?? DEFAULT_TEXTURE_SIZE;
    this.canvas.height = options.textureHeight ?? DEFAULT_TEXTURE_SIZE;
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('Unable to create the physical map canvas.');
    this.context = context;

    this.transform = createWorldToMapTransform(
      this.bounds,
      this.canvas.width,
      this.canvas.height,
      this.paddingPixels,
    );

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.name = 'physical-maze-map';
    this.redraw();
  }

  /** Returns a stable copy suitable for alignment tests and UI diagnostics. */
  getWorldToMapTransform(): WorldToMapTransform {
    return { ...this.transform };
  }

  /** Converts a world X/Z coordinate to the exact pixel used by wall and flag drawing. */
  worldToMap(point: MazeMapPoint, target = new THREE.Vector2()): THREE.Vector2 {
    target.set(
      this.transform.centerPixelX +
        (point.x - this.transform.centerWorldX) * this.transform.pixelsPerWorldUnit,
      this.transform.centerPixelY +
        (point.z - this.transform.centerWorldZ) * this.transform.pixelsPerWorldUnit,
    );
    return target;
  }

  setFlags(flags: readonly MapFlagMarker[]): void {
    this.flags = flags
      .map((flag) => ({
        number: flag.number,
        position: { x: flag.position.x, z: flag.position.z },
      }))
      .sort((left, right) => left.number - right.number);
    this.redraw();
  }

  redraw(): void {
    this.drawPaper();
    this.drawMazeWalls();
    this.drawFlags();
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }

  private drawPaper(): void {
    const { context, canvas } = this;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = this.paperColor;
    context.fillRect(0, 0, canvas.width, canvas.height);

    const vignette = context.createRadialGradient(
      canvas.width * 0.5,
      canvas.height * 0.45,
      canvas.width * 0.08,
      canvas.width * 0.5,
      canvas.height * 0.5,
      Math.max(canvas.width, canvas.height) * 0.72,
    );
    vignette.addColorStop(0, 'rgba(255, 249, 222, 0.14)');
    vignette.addColorStop(0.7, 'rgba(88, 57, 28, 0.03)');
    vignette.addColorStop(1, 'rgba(52, 31, 15, 0.27)');
    context.fillStyle = vignette;
    context.fillRect(0, 0, canvas.width, canvas.height);

    // Deterministic fibers and stains: redraws never visually shift the maze.
    let seed = 0x51f15e;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };

    context.save();
    for (let index = 0; index < 180; index += 1) {
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      const radius = 0.4 + random() * 2.1;
      context.fillStyle = `rgba(65, 43, 24, ${0.015 + random() * 0.025})`;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    }

    context.strokeStyle = 'rgba(91, 62, 35, 0.055)';
    context.lineWidth = Math.max(1, canvas.width / 1024);
    for (let index = 0; index < 34; index += 1) {
      const y = random() * canvas.height;
      context.beginPath();
      context.moveTo(0, y);
      context.bezierCurveTo(
        canvas.width * 0.28,
        y + (random() - 0.5) * 15,
        canvas.width * 0.72,
        y + (random() - 0.5) * 15,
        canvas.width,
        y + (random() - 0.5) * 8,
      );
      context.stroke();
    }
    context.restore();
  }

  private drawMazeWalls(): void {
    const { context } = this;
    context.save();
    context.strokeStyle = this.inkColor;
    context.lineWidth = Math.max(2.2, Math.min(this.canvas.width, this.canvas.height) / 280);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalAlpha = 0.96;
    context.beginPath();
    for (const wall of this.walls) {
      const a = this.worldToMap(wall.a);
      const b = this.worldToMap(wall.b);
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
    }
    context.stroke();
    context.restore();
  }

  private drawFlags(): void {
    const { context } = this;
    const radius = Math.max(10, Math.min(this.canvas.width, this.canvas.height) / 72);
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `700 ${Math.round(radius * 1.16)}px Georgia, serif`;
    context.lineJoin = 'round';

    for (const flag of this.flags) {
      const pixel = this.worldToMap(flag.position);
      context.fillStyle = this.flagColor;
      context.strokeStyle = '#592019';
      context.lineWidth = Math.max(2, radius * 0.17);
      context.beginPath();
      context.arc(pixel.x, pixel.y, radius, 0, Math.PI * 2);
      context.fill();
      context.stroke();

      context.fillStyle = '#f0dfb7';
      context.strokeStyle = 'rgba(48, 22, 16, 0.72)';
      context.lineWidth = Math.max(1.5, radius * 0.13);
      const label = String(flag.number);
      context.strokeText(label, pixel.x, pixel.y + radius * 0.04);
      context.fillText(label, pixel.x, pixel.y + radius * 0.04);
    }
    context.restore();
  }
}

export function createWorldToMapTransform(
  bounds: MazeBounds,
  pixelWidth: number,
  pixelHeight: number,
  paddingPixels = DEFAULT_PADDING,
): WorldToMapTransform {
  validateBounds(bounds);
  if (pixelWidth <= paddingPixels * 2 || pixelHeight <= paddingPixels * 2) {
    throw new Error('Map canvas is too small for the requested padding.');
  }

  const spanX = bounds.maxX - bounds.minX;
  const spanZ = bounds.maxZ - bounds.minZ;
  return {
    pixelsPerWorldUnit: Math.min(
      (pixelWidth - paddingPixels * 2) / spanX,
      (pixelHeight - paddingPixels * 2) / spanZ,
    ),
    centerWorldX: (bounds.minX + bounds.maxX) * 0.5,
    centerWorldZ: (bounds.minZ + bounds.maxZ) * 0.5,
    centerPixelX: pixelWidth * 0.5,
    centerPixelY: pixelHeight * 0.5,
  };
}

function validateBounds(bounds: MazeBounds): void {
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.minZ) ||
    !Number.isFinite(bounds.maxZ) ||
    bounds.maxX <= bounds.minX ||
    bounds.maxZ <= bounds.minZ
  ) {
    throw new Error('Maze map bounds must be finite and have positive area.');
  }
}
