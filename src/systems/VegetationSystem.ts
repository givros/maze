import * as THREE from 'three';
import {
  VegetationGeometryFactory,
  type VegetationGeometryDiagnostics,
  type VegetationWallVisualBuild,
} from './VegetationGeometryFactory';

export type VegetationWallSegment = {
  a: { x: number; z: number };
  b: { x: number; z: number };
};

type ClothMaterial = THREE.MeshStandardMaterial & {
  userData: {
    windShader?: THREE.WebGLProgramParametersWithUniforms;
  };
};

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

/**
 * Texture-free maze vegetation. The authoritative wall segments feed a dense,
 * chunked visual hedge while gameplay collision remains owned by MazeCollision.
 */
export class VegetationSystem {
  readonly root = new THREE.Group();
  readonly wallThickness = 1.8;
  readonly wallHeight = 5.15;
  readonly diagnostics: VegetationGeometryDiagnostics;

  private readonly factory: VegetationGeometryFactory;
  private readonly visualBuild: VegetationWallVisualBuild;
  private readonly cullPoint = new THREE.Vector3();
  private readonly coreDistance = 52;
  private readonly foliageDistance = 38;
  private readonly detailDistance = 26;
  private clothMaterial?: ClothMaterial;

  get activeChunkCount(): number {
    return this.visualBuild.chunks.reduce((count, chunk) => count + Number(chunk.visible), 0);
  }

  constructor(segments: readonly VegetationWallSegment[]) {
    this.root.name = 'vegetation-maze';
    this.factory = new VegetationGeometryFactory({
      seed: 0xc0ffee,
      wallHeight: this.wallHeight,
      wallThickness: this.wallThickness,
      collisionHalfThickness: 1.05,
      collisionHeight: 5.5,
      chunkSize: 36,
      clumpSpacing: 1.32,
      stalkSpacing: 0.98,
      // The flashlight already reveals the modeled silhouette. Shadowing every
      // foliage chunk would redraw the whole center region several times.
      castClumpShadows: false,
    });
    this.visualBuild = this.factory.build(segments);
    this.diagnostics = this.visualBuild.diagnostics;
    this.root.add(this.visualBuild.root);
    this.buildClothSnags(segments);
  }

  update(elapsed: number, viewerPosition?: Readonly<THREE.Vector3>): void {
    this.factory.setWind(elapsed, 0.9 + Math.sin(elapsed * 0.17) * 0.12);
    if (viewerPosition) {
      this.cullPoint.set(viewerPosition.x, viewerPosition.y, viewerPosition.z);
      for (const chunk of this.visualBuild.chunks) {
        const bounds = chunk.userData.worldBounds as THREE.Box3 | undefined;
        const distance = bounds?.distanceToPoint(this.cullPoint) ?? 0;
        chunk.visible = distance <= this.coreDistance;
        if (!chunk.visible) continue;
        for (const batch of chunk.children) {
          if (batch.name === 'vegetation-coreClump') batch.visible = true;
          else if (batch.name === 'vegetation-outerClump') batch.visible = distance <= this.foliageDistance;
          else batch.visible = distance <= this.detailDistance;
        }
      }
    }
    const shader = this.clothMaterial?.userData.windShader;
    if (shader) shader.uniforms.uWindTime.value = elapsed;
  }

  dispose(): void {
    this.visualBuild.disposeVisual();
    this.factory.dispose();
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => material.dispose());
    });
    this.root.clear();
  }

  private buildClothSnags(segments: readonly VegetationWallSegment[]): void {
    const random = mulberry32(0x1ba5e);
    const count = Math.min(36, Math.max(12, Math.floor(segments.length / 12)));
    const geometry = new THREE.PlaneGeometry(0.42, 0.28, 3, 2);
    const material = new THREE.MeshStandardMaterial({
      color: '#784532',
      roughness: 0.94,
      metalness: 0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.78,
    }) as ClothMaterial;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = { value: 0 };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uWindTime;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float clothPhase = uWindTime * 2.7;
           #ifdef USE_INSTANCING
             clothPhase += instanceMatrix[3].x * 0.19 + instanceMatrix[3].z * 0.23;
           #endif
           float clothMask = smoothstep(-0.22, 0.22, position.x);
           transformed.z += sin(clothPhase + position.y * 2.4) * 0.12 * clothMask;`,
        );
      material.userData.windShader = shader;
    };
    material.customProgramCacheKey = () => 'maze-cloth-wind-v2';
    this.clothMaterial = material;

    const cloth = new THREE.InstancedMesh(geometry, material, count);
    cloth.name = 'cloth-snags';
    cloth.receiveShadow = true;
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let index = 0; index < count; index += 1) {
      const segment = segments[Math.floor(random() * segments.length)];
      const t = 0.15 + random() * 0.7;
      const x = THREE.MathUtils.lerp(segment.a.x, segment.b.x, t);
      const z = THREE.MathUtils.lerp(segment.a.z, segment.b.z, t);
      const yaw = Math.atan2(segment.b.x - segment.a.x, segment.b.z - segment.a.z);
      quaternion.setFromEuler(new THREE.Euler(0, yaw, (random() - 0.5) * 0.45));
      scale.set(0.7 + random() * 0.8, 0.7 + random() * 0.7, 1);
      matrix.compose(new THREE.Vector3(x, 1.55 + random() * 2.35, z), quaternion, scale);
      cloth.setMatrixAt(index, matrix);
    }
    cloth.instanceMatrix.needsUpdate = true;
    cloth.computeBoundingBox();
    cloth.computeBoundingSphere();
    this.root.add(cloth);
  }
}
