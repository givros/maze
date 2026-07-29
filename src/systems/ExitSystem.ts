import * as THREE from 'three';

export type ExitUpdate = {
  beganEscape: boolean;
  completed: boolean;
  distanceBeyondExit: number;
};

export class ExitSystem {
  readonly root = new THREE.Group();
  readonly position: THREE.Vector3;
  readonly outsidePosition: THREE.Vector3;
  readonly direction: THREE.Vector3;

  private escaping = false;
  private completed = false;
  private escapeStartedAt = 0;

  constructor(
    exitPosition: { x: number; z: number },
    outsidePosition: { x: number; z: number },
    direction: { x: number; z: number },
  ) {
    this.root.name = 'maze-exit';
    this.position = new THREE.Vector3(exitPosition.x, 0, exitPosition.z);
    this.outsidePosition = new THREE.Vector3(outsidePosition.x, 0, outsidePosition.z);
    this.direction = new THREE.Vector3(direction.x, 0, direction.z).normalize();
    this.createRoad();
    this.createGateDetail();
  }

  update(playerPosition: THREE.Vector3, elapsed: number): ExitUpdate {
    const relative = playerPosition.clone().sub(this.position);
    const distanceBeyondExit = relative.dot(this.direction);
    const lateral = relative.clone().addScaledVector(this.direction, -distanceBeyondExit).length();
    let beganEscape = false;

    if (!this.escaping && distanceBeyondExit > 0.15 && lateral < 3.1) {
      this.escaping = true;
      this.escapeStartedAt = elapsed;
      beganEscape = true;
    }
    if (this.escaping && !this.completed && (distanceBeyondExit > 5.2 || elapsed - this.escapeStartedAt > 4.2)) {
      this.completed = true;
    }
    return { beganEscape, completed: this.completed, distanceBeyondExit };
  }

  reset(): void {
    this.escaping = false;
    this.completed = false;
    this.escapeStartedAt = 0;
  }

  dispose(): void {
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Sprite)) return;
      if ('geometry' in object && object.geometry) object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
        material.dispose();
      });
    });
  }

  private createRoad(): void {
    const length = this.position.distanceTo(this.outsidePosition) + 16;
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(5.2, length, 1, 12),
      new THREE.MeshStandardMaterial({
        map: this.createRoadTexture(),
        color: '#696052',
        roughness: 0.98,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    road.rotation.x = -Math.PI / 2;
    road.rotation.z = Math.atan2(this.direction.x, this.direction.z);
    road.position.copy(this.position).addScaledVector(this.direction, length * 0.5 - 1.2);
    road.position.y = 0.004;
    road.receiveShadow = true;
    this.root.add(road);

    const fieldMaterial = new THREE.MeshStandardMaterial({ color: '#5d593d', roughness: 1 });
    const fieldGeometry = new THREE.PlaneGeometry(28, 34);
    for (const side of [-1, 1]) {
      const field = new THREE.Mesh(fieldGeometry, fieldMaterial);
      field.rotation.x = -Math.PI / 2;
      field.rotation.z = Math.atan2(this.direction.x, this.direction.z);
      const tangent = new THREE.Vector3(-this.direction.z, 0, this.direction.x);
      field.position
        .copy(this.position)
        .addScaledVector(this.direction, 15)
        .addScaledVector(tangent, side * 16);
      field.position.y = -0.012;
      field.receiveShadow = true;
      this.root.add(field);
    }
  }

  private createGateDetail(): void {
    const tangent = new THREE.Vector3(-this.direction.z, 0, this.direction.x);
    const wood = new THREE.MeshStandardMaterial({ color: '#34271c', roughness: 0.96 });
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 1.5, 6), wood);
      post.position.copy(this.position).addScaledVector(tangent, side * 2.25);
      post.position.y = 0.7;
      post.rotation.z = side * 0.08;
      post.castShadow = true;
      this.root.add(post);
    }

    const lightTexture = this.createGlowTexture();
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: lightTexture,
        color: '#d99b57',
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
        fog: true,
      }),
    );
    glow.position.copy(this.outsidePosition).addScaledVector(this.direction, 12);
    glow.position.y = 1.7;
    glow.scale.set(4, 4, 1);
    this.root.add(glow);
  }

  private createRoadTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 512;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create exit road texture');
    const gradient = context.createLinearGradient(0, 0, 256, 0);
    gradient.addColorStop(0, '#403b31');
    gradient.addColorStop(0.16, '#665e4e');
    gradient.addColorStop(0.5, '#756d5d');
    gradient.addColorStop(0.84, '#625a4c');
    gradient.addColorStop(1, '#3e392f');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 512);
    context.strokeStyle = 'rgba(39, 32, 25, 0.34)';
    context.lineWidth = 5;
    for (const x of [72, 184]) {
      context.beginPath();
      context.moveTo(x, 0);
      for (let y = 0; y <= 512; y += 32) context.lineTo(x + Math.sin(y * 0.08) * 7, y);
      context.stroke();
    }
    for (let i = 0; i < 170; i += 1) {
      context.fillStyle = `rgba(25, 22, 18, ${0.08 + Math.random() * 0.12})`;
      context.fillRect(Math.random() * 256, Math.random() * 512, 1 + Math.random() * 5, 1 + Math.random() * 3);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1, 3);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  private createGlowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create exit glow texture');
    const gradient = context.createRadialGradient(64, 64, 1, 64, 64, 64);
    gradient.addColorStop(0, '#fff2cb');
    gradient.addColorStop(0.17, '#e8b16eaa');
    gradient.addColorStop(1, '#d68c4300');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }
}
