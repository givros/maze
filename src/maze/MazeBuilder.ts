import * as THREE from 'three';
import type { MazeWallSegment } from './MazeData';
import type { MazeExitPlan, NavigationWall } from './MazeNavigation';
import { VegetationSystem } from '../systems/VegetationSystem';

export type BuiltMaze = {
  root: THREE.Group;
  walls: readonly MazeWallSegment[];
  vegetation: VegetationSystem;
};

export class MazeBuilder {
  readonly root = new THREE.Group();
  readonly walls: readonly MazeWallSegment[];
  readonly vegetation: VegetationSystem;

  constructor(sourceWalls: readonly MazeWallSegment[], exitPlan: MazeExitPlan) {
    this.root.name = 'authoritative-maze';
    const removed = new Set(exitPlan.removedWallIds);
    const retained = sourceWalls.filter((wall) => !removed.has(wall.id));
    const closures = exitPlan.closureWalls.map((wall, index) => this.asMazeWall(wall, index));
    this.walls = Object.freeze([...retained, ...closures]);
    this.vegetation = new VegetationSystem(this.walls);
    this.root.add(this.vegetation.root);
    this.root.add(this.createExitBreak(exitPlan));
  }

  update(elapsed: number, viewerPosition?: Readonly<THREE.Vector3>): void {
    this.vegetation.update(elapsed, viewerPosition);
  }

  dispose(): void {
    this.vegetation.dispose();
    const exitBreak = this.root.getObjectByName('natural-exit-break');
    exitBreak?.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => material.dispose());
    });
  }

  private asMazeWall(wall: NavigationWall, index: number): MazeWallSegment {
    return {
      id: wall.id ?? `perimeter-closure-${index}`,
      a: { x: wall.a.x, z: wall.a.z },
      b: { x: wall.b.x, z: wall.b.z },
    };
  }

  private createExitBreak(exitPlan: MazeExitPlan): THREE.Group {
    const group = new THREE.Group();
    group.name = 'natural-exit-break';
    const direction = new THREE.Vector3(exitPlan.direction.x, 0, exitPlan.direction.z).normalize();
    const tangent = new THREE.Vector3(-direction.z, 0, direction.x);
    const dryMaterial = new THREE.MeshStandardMaterial({ color: '#645632', roughness: 1 });
    const geometry = new THREE.ConeGeometry(0.11, 0.95, 5, 1, true);
    geometry.translate(0, 0.475, 0);
    const clumps = new THREE.InstancedMesh(geometry, dryMaterial, 24);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < 24; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const row = Math.floor(i / 2);
      const position = new THREE.Vector3(exitPlan.position.x, 0, exitPlan.position.z)
        .addScaledVector(tangent, side * (1.65 + (row % 3) * 0.16))
        .addScaledVector(direction, -1.5 + row * 0.28);
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), row * 1.73);
      scale.set(0.8 + (row % 4) * 0.08, 0.7 + (row % 5) * 0.09, 0.8);
      matrix.compose(position, quaternion, scale);
      clumps.setMatrixAt(i, matrix);
    }
    clumps.instanceMatrix.needsUpdate = true;
    group.add(clumps);
    return group;
  }
}
