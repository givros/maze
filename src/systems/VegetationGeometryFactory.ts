import * as THREE from 'three';

export interface VegetationFactoryPoint {
  readonly x: number;
  readonly z: number;
}

/** Structurally compatible with VegetationSystem's current wall-segment type. */
export interface VegetationFactoryWallSegment {
  readonly a: VegetationFactoryPoint;
  readonly b: VegetationFactoryPoint;
}

export type VegetationMaterialRole =
  | 'coreClump'
  | 'outerClump'
  | 'stem'
  | 'leaf'
  | 'dryLeaf'
  | 'tassel';

export type VegetationGeometryRole = 'coreClump' | 'foliageClump' | 'stem' | 'leaf' | 'tassel';

export interface VegetationGeometryFactoryOptions {
  readonly seed?: number;
  readonly wallHeight?: number;
  readonly wallThickness?: number;
  readonly collisionHalfThickness?: number;
  readonly collisionHeight?: number;
  readonly chunkSize?: number;
  readonly clumpSpacing?: number;
  readonly stalkSpacing?: number;
  readonly castClumpShadows?: boolean;
  readonly palette?: Partial<Record<VegetationMaterialRole, THREE.ColorRepresentation>>;
}

export interface VegetationCollisionProfile {
  /** Kept structural and non-rendered so the gameplay collision system stays authoritative. */
  readonly segments: readonly VegetationFactoryWallSegment[];
  readonly halfThickness: number;
  readonly height: number;
}

export interface VegetationGeometryDiagnostics {
  readonly chunks: number;
  readonly drawCalls: number;
  readonly geometries: number;
  readonly materials: number;
  readonly textures: 0;
  readonly collisionMeshes: 0;
  readonly approximateTriangles: number;
  readonly instances: Readonly<Record<VegetationMaterialRole, number>>;
}

export interface VegetationWallVisualBuild {
  readonly root: THREE.Group;
  readonly chunks: readonly THREE.Group[];
  readonly collision: VegetationCollisionProfile;
  readonly diagnostics: VegetationGeometryDiagnostics;
  /** Removes only this build's batches. Shared factory resources remain valid. */
  readonly disposeVisual: () => void;
}

export type VegetationGeometryKit = Readonly<{
  coreClump: THREE.BufferGeometry;
  foliageClump: THREE.BufferGeometry;
  stem: THREE.BufferGeometry;
  leaf: THREE.BufferGeometry;
  tassel: THREE.BufferGeometry;
}>;

export type VegetationMaterialKit = Readonly<
  Record<VegetationMaterialRole, THREE.MeshStandardMaterial>
>;

type WindMask = 'height' | 'leafLength' | 'clumpTop';

type AnimatedVegetationMaterial = THREE.MeshStandardMaterial & {
  userData: {
    windShader?: THREE.WebGLProgramParametersWithUniforms;
    windTime: number;
    windStrength: number;
  };
};

interface NormalizedFactoryOptions {
  readonly seed: number;
  readonly wallHeight: number;
  readonly wallThickness: number;
  readonly collisionHalfThickness: number;
  readonly collisionHeight: number;
  readonly chunkSize: number;
  readonly clumpSpacing: number;
  readonly stalkSpacing: number;
  readonly castClumpShadows: boolean;
}

interface InstanceDescriptor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly pitch: number;
  readonly yaw: number;
  readonly roll: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly color: number;
}

type RoleBuckets = Record<VegetationMaterialRole, InstanceDescriptor[]>;

interface ChunkBucket {
  readonly gridX: number;
  readonly gridZ: number;
  readonly roles: RoleBuckets;
}

interface HslColor {
  h: number;
  s: number;
  l: number;
}

const MATERIAL_ROLES: readonly VegetationMaterialRole[] = [
  'coreClump',
  'outerClump',
  'stem',
  'leaf',
  'dryLeaf',
  'tassel',
];

const DEFAULT_PALETTE: Readonly<Record<VegetationMaterialRole, THREE.ColorRepresentation>> = {
  coreClump: '#172015',
  outerClump: '#4d6634',
  stem: '#8b8640',
  leaf: '#5f7736',
  dryLeaf: '#84633b',
  tassel: '#a58a58',
};

/**
 * Builds authored, texture-free hedge/corn walls as spatially chunked instanced
 * batches. A factory owns five geometries and six material roles, allowing
 * multiple builds to share GPU resources without merging visuals and collision.
 */
export class VegetationGeometryFactory {
  readonly geometries: VegetationGeometryKit;
  readonly materials: VegetationMaterialKit;

  private readonly options: NormalizedFactoryOptions;
  private readonly paletteHsl: Readonly<Record<VegetationMaterialRole, HslColor>>;
  private readonly animatedMaterials: readonly AnimatedVegetationMaterial[];
  private readonly activeRoots = new Set<THREE.Group>();
  private readonly colorScratch = new THREE.Color();
  private disposed = false;

  constructor(options: VegetationGeometryFactoryOptions = {}) {
    const wallHeight = requirePositive(options.wallHeight ?? 5.15, 'wallHeight');
    const wallThickness = requirePositive(options.wallThickness ?? 1.8, 'wallThickness');
    this.options = {
      seed: options.seed ?? 0x6e6f6374,
      wallHeight,
      wallThickness,
      collisionHalfThickness: requirePositive(
        options.collisionHalfThickness ?? wallThickness * 0.585,
        'collisionHalfThickness',
      ),
      collisionHeight: requirePositive(
        options.collisionHeight ?? wallHeight + 0.2,
        'collisionHeight',
      ),
      chunkSize: requirePositive(options.chunkSize ?? 28, 'chunkSize'),
      clumpSpacing: requirePositive(options.clumpSpacing ?? 1.28, 'clumpSpacing'),
      stalkSpacing: requirePositive(options.stalkSpacing ?? 0.92, 'stalkSpacing'),
      castClumpShadows: options.castClumpShadows ?? true,
    };

    this.paletteHsl = createPalette(options.palette);
    this.geometries = Object.freeze({
      coreClump: createCoreClumpGeometry(),
      foliageClump: createFoliageClumpGeometry(),
      stem: createStemGeometry(),
      leaf: createLeafGeometry(),
      tassel: createTasselGeometry(),
    });

    const coreClump = this.createWindMaterial('core-clump', 0.018, 0.58, 'clumpTop', false);
    coreClump.emissive.set('#060906');
    coreClump.emissiveIntensity = 0.18;
    const outerClump = this.createWindMaterial('outer-clump', 0.052, 0.78, 'clumpTop', true);
    outerClump.emissive.set('#0b1409');
    outerClump.emissiveIntensity = 0.18;
    const stem = this.createWindMaterial('stem', 0.042, 1.08, 'height', false);
    const leaf = this.createWindMaterial('leaf', 0.105, 1.43, 'leafLength', true);
    leaf.emissive.set('#091107');
    leaf.emissiveIntensity = 0.13;
    const dryLeaf = this.createWindMaterial('dry-leaf', 0.13, 1.62, 'leafLength', true);
    const tassel = this.createWindMaterial('tassel', 0.075, 1.78, 'height', false);

    this.materials = Object.freeze({
      coreClump,
      outerClump,
      stem,
      leaf,
      dryLeaf,
      tassel,
    });
    this.animatedMaterials = [coreClump, outerClump, stem, leaf, dryLeaf, tassel];
  }

  build(segments: readonly VegetationFactoryWallSegment[]): VegetationWallVisualBuild {
    if (this.disposed) throw new Error('VegetationGeometryFactory has been disposed.');

    const buckets = new Map<string, ChunkBucket>();
    const instanceCounts = createInstanceCounts();
    segments.forEach((segment, index) => this.populateSegment(segment, index, buckets, instanceCounts));

    const root = new THREE.Group();
    root.name = 'procedural-volumetric-vegetation';
    const chunks: THREE.Group[] = [];
    let drawCalls = 0;
    let approximateTriangles = 0;

    const sortedBuckets = [...buckets.values()].sort(
      (left, right) => left.gridZ - right.gridZ || left.gridX - right.gridX,
    );
    for (const bucket of sortedBuckets) {
      const chunk = new THREE.Group();
      chunk.name = `vegetation-chunk-${bucket.gridX}-${bucket.gridZ}`;
      const chunkBounds = new THREE.Box3();
      for (const role of MATERIAL_ROLES) {
        const descriptors = bucket.roles[role];
        if (descriptors.length === 0) continue;
        const geometry = this.geometryForRole(role);
        const mesh = this.createBatch(role, geometry, descriptors);
        chunk.add(mesh);
        if (mesh.boundingBox) chunkBounds.union(mesh.boundingBox);
        drawCalls += 1;
        approximateTriangles += triangleCount(geometry) * descriptors.length;
      }
      chunk.userData.worldBounds = chunkBounds;
      chunks.push(chunk);
      root.add(chunk);
    }

    const diagnostics: VegetationGeometryDiagnostics = Object.freeze({
      chunks: chunks.length,
      drawCalls,
      geometries: 5,
      materials: 6,
      textures: 0,
      collisionMeshes: 0,
      approximateTriangles,
      instances: Object.freeze({ ...instanceCounts }),
    });
    root.userData.vegetationDiagnostics = diagnostics;
    this.activeRoots.add(root);

    let visualDisposed = false;
    const disposeVisual = (): void => {
      if (visualDisposed) return;
      visualDisposed = true;
      this.activeRoots.delete(root);
      root.removeFromParent();
      root.clear();
    };

    return {
      root,
      chunks,
      collision: Object.freeze({
        segments,
        halfThickness: this.options.collisionHalfThickness,
        height: this.options.collisionHeight,
      }),
      diagnostics,
      disposeVisual,
    };
  }

  /** Updates all compiled wind materials without touching instance matrices. */
  setWind(elapsedSeconds: number, strength = 1): void {
    const safeTime = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const safeStrength = THREE.MathUtils.clamp(Number.isFinite(strength) ? strength : 1, 0, 2);
    for (const material of this.animatedMaterials) {
      material.userData.windTime = safeTime;
      material.userData.windStrength = safeStrength;
      const shader = material.userData.windShader;
      if (!shader) continue;
      shader.uniforms.uVegetationWindTime.value = safeTime;
      shader.uniforms.uVegetationWindStrength.value = safeStrength;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const root of this.activeRoots) {
      root.removeFromParent();
      root.clear();
    }
    this.activeRoots.clear();
    for (const geometry of Object.values(this.geometries)) geometry.dispose();
    for (const material of Object.values(this.materials)) material.dispose();
  }

  private populateSegment(
    segment: VegetationFactoryWallSegment,
    segmentIndex: number,
    buckets: Map<string, ChunkBucket>,
    counts: Record<VegetationMaterialRole, number>,
  ): void {
    const dx = segment.b.x - segment.a.x;
    const dz = segment.b.z - segment.a.z;
    const length = Math.hypot(dx, dz);
    if (length <= 0.05) return;

    const ux = dx / length;
    const uz = dz / length;
    const nx = -uz;
    const nz = ux;
    const segmentYaw = Math.atan2(-dz, dx);
    const random = mulberry32(hashSegment(this.options.seed, segment, segmentIndex));

    const coreSamples = Math.max(2, Math.ceil(length / this.options.clumpSpacing));
    for (let sample = 0; sample <= coreSamples; sample += 1) {
      const t = jitteredFraction(sample, coreSamples, random, 0.24);
      const alongJitter = (random() - 0.5) * this.options.clumpSpacing * 0.42;
      const baseX = THREE.MathUtils.lerp(segment.a.x, segment.b.x, t) + ux * alongJitter;
      const baseZ = THREE.MathUtils.lerp(segment.a.z, segment.b.z, t) + uz * alongJitter;
      for (let layer = 0; layer < 4; layer += 1) {
        const layerHeight = this.options.wallHeight / 4;
        this.addInstance(
          buckets,
          counts,
          'coreClump',
          {
            x: baseX + nx * (random() - 0.5) * this.options.wallThickness * 0.27,
            y: (layer + 0.48) * layerHeight + (random() - 0.5) * 0.22,
            z: baseZ + nz * (random() - 0.5) * this.options.wallThickness * 0.27,
            pitch: (random() - 0.5) * 0.13,
            yaw: segmentYaw + (random() - 0.5) * 0.72,
            roll: (random() - 0.5) * 0.12,
            scaleX: this.options.clumpSpacing * (1.02 + random() * 0.38),
            scaleY: layerHeight * (1.16 + random() * 0.32),
            scaleZ: this.options.wallThickness * (0.68 + random() * 0.2),
            color: this.randomizedColor('coreClump', random),
          },
        );
      }
    }

    const outerSpacing = this.options.clumpSpacing * 1.32;
    const outerSamples = Math.max(2, Math.ceil(length / outerSpacing));
    for (const side of [-1, 1] as const) {
      for (let sample = 0; sample <= outerSamples; sample += 1) {
        const t = jitteredFraction(sample, outerSamples, random, 0.3);
        const baseX = THREE.MathUtils.lerp(segment.a.x, segment.b.x, t);
        const baseZ = THREE.MathUtils.lerp(segment.a.z, segment.b.z, t);
        for (let layer = 0; layer < 3; layer += 1) {
          const layerHeight = this.options.wallHeight / 3;
          const normalOffset =
            side * this.options.wallThickness * (0.45 + random() * 0.12) +
            (random() - 0.5) * 0.16;
          this.addInstance(
            buckets,
            counts,
            'outerClump',
            {
              x: baseX + nx * normalOffset + ux * (random() - 0.5) * outerSpacing * 0.35,
              y: (layer + 0.5) * layerHeight + (random() - 0.5) * 0.28,
              z: baseZ + nz * normalOffset + uz * (random() - 0.5) * outerSpacing * 0.35,
              pitch: (random() - 0.5) * 0.18,
              yaw: segmentYaw + (random() - 0.5) * 0.95,
              roll: (random() - 0.5) * 0.16,
              scaleX: outerSpacing * (0.92 + random() * 0.34),
              scaleY: layerHeight * (1.08 + random() * 0.34),
              scaleZ: this.options.wallThickness * (0.5 + random() * 0.18),
              color: this.randomizedColor('outerClump', random),
            },
          );
        }
      }
    }

    const stalkSamples = Math.max(2, Math.ceil(length / this.options.stalkSpacing));
    for (const side of [-1, 1] as const) {
      const outwardYaw = Math.atan2(-nz * side, nx * side);
      for (let sample = 0; sample <= stalkSamples; sample += 1) {
        const t = jitteredFraction(sample, stalkSamples, random, 0.34);
        const normalOffset =
          side * this.options.wallThickness * (0.53 + random() * 0.09);
        const alongOffset = (random() - 0.5) * this.options.stalkSpacing * 0.46;
        const x =
          THREE.MathUtils.lerp(segment.a.x, segment.b.x, t) +
          nx * normalOffset +
          ux * alongOffset;
        const z =
          THREE.MathUtils.lerp(segment.a.z, segment.b.z, t) +
          nz * normalOffset +
          uz * alongOffset;
        const height = this.options.wallHeight * (0.86 + random() * 0.19);
        const stalkYaw = random() * Math.PI * 2;

        this.addInstance(buckets, counts, 'stem', {
          x,
          y: 0,
          z,
          pitch: (random() - 0.5) * 0.025,
          yaw: stalkYaw,
          roll: (random() - 0.5) * 0.025,
          scaleX: 0.78 + random() * 0.4,
          scaleY: height,
          scaleZ: 0.78 + random() * 0.4,
          color: this.randomizedColor('stem', random),
        });

        for (let leafIndex = 0; leafIndex < 2; leafIndex += 1) {
          const leafHeight = height * (leafIndex === 0 ? 0.34 : 0.57) + (random() - 0.5) * 0.18;
          const leafScale = 0.78 + random() * 0.42;
          this.addInstance(buckets, counts, 'leaf', {
            x,
            y: leafHeight,
            z,
            pitch: (random() - 0.5) * 0.3,
            yaw: outwardYaw + (leafIndex === 0 ? -0.42 : 0.48) + (random() - 0.5) * 0.72,
            roll: (random() - 0.5) * 0.28,
            scaleX: leafScale * (0.92 + random() * 0.22),
            scaleY: leafScale,
            scaleZ: leafScale * (0.88 + random() * 0.2),
            color: this.randomizedColor('leaf', random),
          });
        }

        if ((sample + (side > 0 ? 1 : 0)) % 3 === 0) {
          const dryScale = 0.72 + random() * 0.34;
          this.addInstance(buckets, counts, 'dryLeaf', {
            x,
            y: height * (0.2 + random() * 0.11),
            z,
            pitch: (random() - 0.5) * 0.34,
            yaw: outwardYaw + (random() - 0.5) * 0.9,
            roll: -0.28 - random() * 0.42,
            scaleX: dryScale,
            scaleY: dryScale * (0.86 + random() * 0.2),
            scaleZ: dryScale,
            color: this.randomizedColor('dryLeaf', random),
          });
        }

        this.addInstance(buckets, counts, 'tassel', {
          x,
          y: height,
          z,
          pitch: (random() - 0.5) * 0.16,
          yaw: stalkYaw,
          roll: (random() - 0.5) * 0.16,
          scaleX: 0.78 + random() * 0.38,
          scaleY: 0.82 + random() * 0.46,
          scaleZ: 0.78 + random() * 0.38,
          color: this.randomizedColor('tassel', random),
        });
      }
    }
  }

  private addInstance(
    buckets: Map<string, ChunkBucket>,
    counts: Record<VegetationMaterialRole, number>,
    role: VegetationMaterialRole,
    descriptor: InstanceDescriptor,
  ): void {
    const gridX = Math.floor(descriptor.x / this.options.chunkSize);
    const gridZ = Math.floor(descriptor.z / this.options.chunkSize);
    const key = `${gridX}:${gridZ}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { gridX, gridZ, roles: createRoleBuckets() };
      buckets.set(key, bucket);
    }
    bucket.roles[role].push(descriptor);
    counts[role] += 1;
  }

  private createBatch(
    role: VegetationMaterialRole,
    geometry: THREE.BufferGeometry,
    descriptors: readonly InstanceDescriptor[],
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, this.materials[role], descriptors.length);
    mesh.name = `vegetation-${role}`;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    mesh.castShadow =
      this.options.castClumpShadows && (role === 'coreClump' || role === 'outerClump');
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const rotation = new THREE.Euler();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    descriptors.forEach((descriptor, index) => {
      position.set(descriptor.x, descriptor.y, descriptor.z);
      rotation.set(descriptor.pitch, descriptor.yaw, descriptor.roll);
      quaternion.setFromEuler(rotation);
      scale.set(descriptor.scaleX, descriptor.scaleY, descriptor.scaleZ);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, color.setHex(descriptor.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    return mesh;
  }

  private geometryForRole(role: VegetationMaterialRole): THREE.BufferGeometry {
    if (role === 'coreClump') return this.geometries.coreClump;
    if (role === 'outerClump') return this.geometries.foliageClump;
    if (role === 'stem') return this.geometries.stem;
    if (role === 'tassel') return this.geometries.tassel;
    return this.geometries.leaf;
  }

  private randomizedColor(role: VegetationMaterialRole, random: () => number): number {
    const base = this.paletteHsl[role];
    const hueVariance = role === 'tassel' || role === 'dryLeaf' ? 0.025 : 0.018;
    const saturationVariance = role === 'coreClump' ? 0.07 : 0.11;
    const lightnessVariance = role === 'coreClump' ? 0.035 : 0.055;
    this.colorScratch.setHSL(
      wrapHue(base.h + (random() - 0.5) * hueVariance * 2),
      THREE.MathUtils.clamp(base.s + (random() - 0.5) * saturationVariance * 2, 0, 1),
      THREE.MathUtils.clamp(base.l + (random() - 0.5) * lightnessVariance * 2, 0.015, 0.92),
      THREE.SRGBColorSpace,
    );
    return this.colorScratch.getHex(THREE.SRGBColorSpace);
  }

  private createWindMaterial(
    cacheKey: string,
    amplitude: number,
    speed: number,
    mask: WindMask,
    doubleSided: boolean,
  ): AnimatedVegetationMaterial {
    const material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.96,
      metalness: 0,
      vertexColors: true,
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    }) as AnimatedVegetationMaterial;
    material.userData.windTime = 0;
    material.userData.windStrength = 1;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uVegetationWindTime = { value: material.userData.windTime };
      shader.uniforms.uVegetationWindStrength = { value: material.userData.windStrength };
      shader.uniforms.uVegetationWindAmplitude = { value: amplitude };
      shader.uniforms.uVegetationWindSpeed = { value: speed };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uVegetationWindTime;
           uniform float uVegetationWindStrength;
           uniform float uVegetationWindAmplitude;
           uniform float uVegetationWindSpeed;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float vegetationSeed = 0.0;
           #ifdef USE_INSTANCING
             vegetationSeed = instanceMatrix[3].x * 0.173 + instanceMatrix[3].z * 0.227;
           #endif
           float vegetationMask = ${windMaskExpression(mask)};
           float vegetationPhase = uVegetationWindTime * uVegetationWindSpeed + vegetationSeed;
           transformed.x += sin(vegetationPhase + position.y * 0.71) * uVegetationWindAmplitude * uVegetationWindStrength * vegetationMask;
           transformed.z += cos(vegetationPhase * 0.77 + position.x * 0.53) * uVegetationWindAmplitude * 0.52 * uVegetationWindStrength * vegetationMask;`,
        );
      material.userData.windShader = shader;
    };
    material.customProgramCacheKey = () =>
      `vegetation-factory-${cacheKey}-${amplitude}-${speed}-${mask}-${doubleSided}`;
    return material;
  }
}

function createCoreClumpGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(0.5, 0);
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  for (let index = 0; index < position.count; index += 1) {
    const x = position.getX(index);
    const y = position.getY(index);
    const z = position.getZ(index);
    const lobe = 1 + Math.sin(x * 9.1 + y * 5.7 - z * 7.3) * 0.09;
    position.setXYZ(index, x * lobe, y * (0.94 + (y + 0.5) * 0.12), z * lobe);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'vegetation-lowpoly-clump';
  return geometry;
}

/** A texture-free bundle of bent leaf blades used on both corridor faces. */
function createFoliageClumpGeometry(): THREE.BufferGeometry {
  const vertices: number[] = [];
  const indices: number[] = [];
  const bladeCount = 7;
  for (let blade = 0; blade < bladeCount; blade += 1) {
    const fraction = blade / (bladeCount - 1);
    const baseX = THREE.MathUtils.lerp(-0.46, 0.46, fraction) + Math.sin(blade * 4.13) * 0.035;
    const baseZ = Math.sin(blade * 2.47) * 0.24;
    const direction = blade * 2.399963 + 0.37;
    const lean = 0.11 + (blade % 3) * 0.055;
    const leanX = Math.cos(direction) * lean;
    const leanZ = Math.sin(direction) * lean;
    const width = 0.062 + (blade % 4) * 0.012;
    const rightX = Math.cos(direction + Math.PI * 0.5) * width;
    const rightZ = Math.sin(direction + Math.PI * 0.5) * width;
    const midWidth = width * 0.82;
    const midRightX = Math.cos(direction + Math.PI * 0.5) * midWidth;
    const midRightZ = Math.sin(direction + Math.PI * 0.5) * midWidth;
    const start = vertices.length / 3;

    vertices.push(baseX - rightX, -0.52, baseZ - rightZ);
    vertices.push(baseX + rightX, -0.52, baseZ + rightZ);
    vertices.push(baseX + leanX * 0.42 - midRightX, -0.03, baseZ + leanZ * 0.42 - midRightZ);
    vertices.push(baseX + leanX * 0.42 + midRightX, -0.03, baseZ + leanZ * 0.42 + midRightZ);
    vertices.push(baseX + leanX, 0.55 + (blade % 2) * 0.035, baseZ + leanZ);
    indices.push(
      start,
      start + 2,
      start + 1,
      start + 1,
      start + 2,
      start + 3,
      start + 2,
      start + 4,
      start + 3,
    );
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'vegetation-volumetric-leaf-clump';
  return geometry;
}

function createStemGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.026, 0.052, 1, 5, 1, true);
  geometry.translate(0, 0.5, 0);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'vegetation-tapered-stem';
  return geometry;
}

function createLeafGeometry(): THREE.BufferGeometry {
  const stations = 4;
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let station = 0; station < stations; station += 1) {
    const t = station / (stations - 1);
    const centerX = t * 0.88;
    const centerY = Math.sin(t * Math.PI) * 0.12 - t * t * 0.14;
    const centerZ = Math.sin(t * Math.PI) * 0.035;
    const width = Math.sin(Math.pow(t, 0.72) * Math.PI) * 0.145 + (1 - t) * 0.012;
    vertices.push(centerX, centerY - width * 0.12, centerZ - width);
    vertices.push(centerX, centerY, centerZ + width);
    if (station >= stations - 1) continue;
    const row = station * 2;
    indices.push(row, row + 2, row + 1, row + 1, row + 2, row + 3);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'vegetation-curved-leaf';
  return geometry;
}

function createTasselGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.ConeGeometry(0.105, 0.38, 5, 1, true);
  geometry.translate(0, 0.19, 0);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'vegetation-corn-tassel';
  return geometry;
}

function createPalette(
  overrides: Partial<Record<VegetationMaterialRole, THREE.ColorRepresentation>> | undefined,
): Readonly<Record<VegetationMaterialRole, HslColor>> {
  const read = (role: VegetationMaterialRole): HslColor => {
    const hsl: HslColor = { h: 0, s: 0, l: 0 };
    new THREE.Color(overrides?.[role] ?? DEFAULT_PALETTE[role]).getHSL(hsl, THREE.SRGBColorSpace);
    return Object.freeze(hsl);
  };
  return Object.freeze({
    coreClump: read('coreClump'),
    outerClump: read('outerClump'),
    stem: read('stem'),
    leaf: read('leaf'),
    dryLeaf: read('dryLeaf'),
    tassel: read('tassel'),
  });
}

function createRoleBuckets(): RoleBuckets {
  return {
    coreClump: [],
    outerClump: [],
    stem: [],
    leaf: [],
    dryLeaf: [],
    tassel: [],
  };
}

function createInstanceCounts(): Record<VegetationMaterialRole, number> {
  return {
    coreClump: 0,
    outerClump: 0,
    stem: 0,
    leaf: 0,
    dryLeaf: 0,
    tassel: 0,
  };
}

function windMaskExpression(mask: WindMask): string {
  if (mask === 'leafLength') return 'smoothstep(0.02, 0.84, max(position.x, 0.0))';
  if (mask === 'clumpTop') return 'smoothstep(-0.42, 0.5, position.y)';
  return 'smoothstep(0.0, 0.92, max(position.y, 0.0))';
}

function triangleCount(geometry: THREE.BufferGeometry): number {
  if (geometry.index) return geometry.index.count / 3;
  const position = geometry.getAttribute('position');
  return position ? position.count / 3 : 0;
}

function jitteredFraction(
  index: number,
  maximum: number,
  random: () => number,
  jitter: number,
): number {
  if (maximum <= 0) return 0;
  return THREE.MathUtils.clamp((index + (random() - 0.5) * jitter) / maximum, 0, 1);
}

function hashSegment(
  seed: number,
  segment: VegetationFactoryWallSegment,
  index: number,
): number {
  let hash = seed ^ Math.imul(index + 1, 0x9e3779b1);
  const values = [segment.a.x, segment.a.z, segment.b.x, segment.b.z];
  for (const value of values) {
    hash ^= Math.imul(Math.round(value * 1000), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 16), 0xc2b2ae35);
  }
  return (hash ^ (hash >>> 16)) >>> 0;
}

function mulberry32(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapHue(value: number): number {
  return ((value % 1) + 1) % 1;
}

function requirePositive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a finite positive number.`);
  }
  return value;
}
