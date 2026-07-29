import * as THREE from 'three';
import type { MapRenderer } from './MapRenderer';

export interface PhysicalMapOptions {
  readonly width?: number;
  readonly height?: number;
  readonly openDurationSeconds?: number;
  readonly openPosition?: THREE.Vector3;
  readonly closedPosition?: THREE.Vector3;
}

const EPSILON = 1e-4;

/**
 * Camera-relative diegetic map. Add `group` to the world scene and call update
 * after the camera has moved. The paper follows the camera while its printed
 * maze keeps the fixed orientation supplied by MapRenderer.
 */
export class PhysicalMap {
  readonly group = new THREE.Group();

  private readonly paperGeometry: THREE.PlaneGeometry;
  private readonly paperMaterial: THREE.MeshBasicMaterial;
  private readonly handMaterial: THREE.MeshBasicMaterial;
  private readonly handGeometries: THREE.BufferGeometry[] = [];
  private readonly paperBasePositions: Float32Array;
  private readonly leftHand = new THREE.Group();
  private readonly rightHand = new THREE.Group();
  private readonly width: number;
  private readonly height: number;
  private readonly openDurationSeconds: number;
  private readonly openPosition: THREE.Vector3;
  private readonly closedPosition: THREE.Vector3;
  private readonly cameraPosition = new THREE.Vector3();
  private readonly cameraQuaternion = new THREE.Quaternion();
  private readonly localPosition = new THREE.Vector3();
  private readonly localQuaternion = new THREE.Quaternion();
  private readonly localEuler = new THREE.Euler();

  private requestedOpen = false;
  private openness = 0;

  constructor(mapRenderer: MapRenderer, options: PhysicalMapOptions = {}) {
    this.width = options.width ?? 1.12;
    this.height = options.height ?? 0.7;
    this.openDurationSeconds = Math.max(0.05, options.openDurationSeconds ?? 0.44);
    this.openPosition = options.openPosition?.clone() ?? new THREE.Vector3(0, -0.22, -0.78);
    this.closedPosition =
      options.closedPosition?.clone() ?? new THREE.Vector3(0, -0.82, -0.42);

    this.group.name = 'physical-map';
    this.group.visible = false;
    this.group.renderOrder = 900;

    this.paperGeometry = new THREE.PlaneGeometry(this.width, this.height, 16, 8);
    this.paperBasePositions = new Float32Array(
      (this.paperGeometry.getAttribute('position') as THREE.BufferAttribute).array,
    );
    this.paperMaterial = new THREE.MeshBasicMaterial({
      map: mapRenderer.texture,
      color: '#d8c69d',
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
      toneMapped: false,
    });
    this.paperMaterial.polygonOffset = true;
    this.paperMaterial.polygonOffsetFactor = -2;

    const paper = new THREE.Mesh(this.paperGeometry, this.paperMaterial);
    paper.name = 'worn-paper-map';
    paper.renderOrder = 902;
    this.group.add(paper);

    this.handMaterial = new THREE.MeshBasicMaterial({
      color: '#705746',
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
      toneMapped: false,
    });
    this.createHand(this.leftHand, -1);
    this.createHand(this.rightHand, 1);
    this.group.add(this.leftHand, this.rightHand);
    this.applyPose(0, 0);
  }

  get isOpen(): boolean {
    return this.requestedOpen;
  }

  get openAmount(): number {
    return this.openness;
  }

  /** Use to scale player translation while the map is raised. */
  get movementMultiplier(): number {
    return 1 - smoothstep(0.08, 0.88, this.openness);
  }

  /** Use to retain a small, tense amount of mouse look while reading. */
  get lookMultiplier(): number {
    return THREE.MathUtils.lerp(1, 0.16, smoothstep(0.12, 0.82, this.openness));
  }

  setOpen(open: boolean): void {
    this.requestedOpen = open;
    if (open) this.group.visible = true;
  }

  open(): void {
    this.setOpen(true);
  }

  close(): void {
    this.setOpen(false);
  }

  toggle(): boolean {
    this.setOpen(!this.requestedOpen);
    return this.requestedOpen;
  }

  /**
   * Call after updating the first-person camera. `elapsedSeconds` should be the
   * game clock and is used only for subtle hand and paper motion.
   */
  update(deltaSeconds: number, camera: THREE.Camera, elapsedSeconds: number): void {
    const safeDelta = THREE.MathUtils.clamp(deltaSeconds, 0, 0.1);
    const target = this.requestedOpen ? 1 : 0;
    const step = safeDelta / this.openDurationSeconds;
    this.openness = THREE.MathUtils.clamp(
      this.openness + Math.sign(target - this.openness) * Math.min(step, Math.abs(target - this.openness)),
      0,
      1,
    );

    const eased = easeInOutCubic(this.openness);
    this.applyPose(eased, elapsedSeconds);
    this.followCamera(camera, eased);

    if (!this.requestedOpen && this.openness <= EPSILON) {
      this.openness = 0;
      this.group.visible = false;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.paperGeometry.dispose();
    this.paperMaterial.dispose();
    for (const geometry of this.handGeometries) geometry.dispose();
    this.handMaterial.dispose();
  }

  private createHand(hand: THREE.Group, side: -1 | 1): void {
    hand.name = side < 0 ? 'map-left-hand' : 'map-right-hand';
    hand.renderOrder = 903;

    const palmGeometry = new THREE.BoxGeometry(0.115, 0.18, 0.065, 1, 2, 1);
    this.handGeometries.push(palmGeometry);
    const palm = new THREE.Mesh(palmGeometry, this.handMaterial);
    palm.position.y = -0.055;
    palm.rotation.z = side * -0.16;
    palm.renderOrder = 903;
    hand.add(palm);

    const fingerGeometry = new THREE.CapsuleGeometry(0.018, 0.1, 3, 6);
    this.handGeometries.push(fingerGeometry);
    for (let index = 0; index < 3; index += 1) {
      const finger = new THREE.Mesh(fingerGeometry, this.handMaterial);
      finger.position.set(side * (0.035 - index * 0.035), 0.065 + index * 0.004, -0.004);
      finger.rotation.z = side * (0.05 + index * 0.025);
      finger.renderOrder = 903;
      hand.add(finger);
    }

    const thumbGeometry = new THREE.CapsuleGeometry(0.021, 0.07, 3, 6);
    this.handGeometries.push(thumbGeometry);
    const thumb = new THREE.Mesh(thumbGeometry, this.handMaterial);
    thumb.position.set(side * -0.064, 0.02, 0.01);
    thumb.rotation.z = side * -0.82;
    thumb.renderOrder = 904;
    hand.add(thumb);
  }

  private applyPose(eased: number, elapsedSeconds: number): void {
    const position = this.paperGeometry.getAttribute('position') as THREE.BufferAttribute;
    const foldAmount = 1 - eased;
    const openWidth = 0.16 + eased * 0.84;

    for (let index = 0; index < position.count; index += 1) {
      const offset = index * 3;
      const sourceX = this.paperBasePositions[offset];
      const sourceY = this.paperBasePositions[offset + 1];
      const normalizedX = sourceX / (this.width * 0.5);
      const normalizedY = sourceY / (this.height * 0.5);
      const crease = Math.sin((normalizedX + 1) * Math.PI * 3);
      const edgeCurl = normalizedX * normalizedX * 0.012 + normalizedY * normalizedY * 0.004;
      const windRipple =
        eased *
        0.0045 *
        Math.sin(elapsedSeconds * 1.35 + normalizedX * 3.2 + normalizedY * 1.7);

      position.setXYZ(
        index,
        sourceX * openWidth,
        sourceY + foldAmount * crease * 0.01,
        foldAmount * crease * 0.095 + edgeCurl + windRipple,
      );
    }
    position.needsUpdate = true;
    this.paperGeometry.computeVertexNormals();

    const tremor = eased * Math.sin(elapsedSeconds * 1.8) * 0.0035;
    const handX = 0.085 + (this.width * 0.5 - 0.035) * eased;
    const handY = -this.height * 0.38 + tremor;
    this.leftHand.position.set(-handX, handY, 0.018);
    this.rightHand.position.set(handX, handY, 0.018);
    this.leftHand.rotation.z = THREE.MathUtils.lerp(-0.45, -0.08, eased);
    this.rightHand.rotation.z = THREE.MathUtils.lerp(0.45, 0.08, eased);
  }

  private followCamera(camera: THREE.Camera, eased: number): void {
    camera.updateWorldMatrix(true, false);
    camera.getWorldPosition(this.cameraPosition);
    camera.getWorldQuaternion(this.cameraQuaternion);

    this.localPosition.lerpVectors(this.closedPosition, this.openPosition, eased);
    this.localPosition.x += Math.sin(eased * Math.PI) * 0.012;
    this.localPosition.applyQuaternion(this.cameraQuaternion).add(this.cameraPosition);
    this.group.position.copy(this.localPosition);

    this.localEuler.set(THREE.MathUtils.lerp(-1.22, -0.07, eased), 0, 0);
    this.localQuaternion.setFromEuler(this.localEuler);
    this.group.quaternion.copy(this.cameraQuaternion).multiply(this.localQuaternion);
  }
}

function easeInOutCubic(value: number): number {
  return value < 0.5 ? 4 * value * value * value : 1 - Math.pow(-2 * value + 2, 3) * 0.5;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const normalized = THREE.MathUtils.clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}
