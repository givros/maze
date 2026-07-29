import * as THREE from 'three';

type DressingPoint = {
  position: THREE.Vector3;
  yaw: number;
  kind: 'sign' | 'scarecrow' | 'tool';
};

export class AtmosphereManager {
  readonly root = new THREE.Group();
  readonly ground: THREE.Mesh;

  private readonly fogMaterial: THREE.PointsMaterial;
  private readonly fogPoints: THREE.Points;
  private readonly puddleMaterial: THREE.MeshPhysicalMaterial;
  private readonly moonLight: THREE.DirectionalLight;
  private readonly exitLight: THREE.PointLight;
  private readonly exitGlow: THREE.Sprite;
  private readonly silhouette = new THREE.Group();
  private readonly silhouetteMaterial = new THREE.MeshBasicMaterial({
    color: '#050607',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: true,
  });
  private silhouetteOrigin = new THREE.Vector3();
  private silhouetteDirection = new THREE.Vector3(1, 0, 0);
  private silhouetteStart = Number.POSITIVE_INFINITY;
  private nextSilhouette = 35 + Math.random() * 35;
  private readonly silhouetteSpawns: THREE.Vector3[] = [];

  constructor(private readonly scene: THREE.Scene, mazeRadius: number) {
    this.root.name = 'atmosphere';
    scene.background = new THREE.Color('#06090d');
    scene.fog = new THREE.FogExp2('#11191a', 0.019);

    this.root.add(this.createSky(mazeRadius * 2.4));
    this.ground = this.createGround(mazeRadius * 1.42);
    this.root.add(this.ground);
    this.root.add(this.createDistantTreeLine(mazeRadius * 1.08));

    const fog = this.createGroundFog(mazeRadius);
    this.fogMaterial = fog.material as THREE.PointsMaterial;
    this.fogPoints = fog;
    this.root.add(fog);

    const puddles = this.createPuddles(mazeRadius);
    this.puddleMaterial = puddles.material as THREE.MeshPhysicalMaterial;
    this.root.add(puddles);

    const hemisphere = new THREE.HemisphereLight('#8294a8', '#211b12', 0.95);
    this.root.add(hemisphere);

    this.moonLight = new THREE.DirectionalLight('#a9c5df', 2.25);
    this.moonLight.position.set(-44, 78, 28);
    this.moonLight.castShadow = true;
    this.moonLight.shadow.mapSize.set(1536, 1536);
    this.moonLight.shadow.camera.near = 5;
    this.moonLight.shadow.camera.far = 145;
    this.moonLight.shadow.camera.left = -42;
    this.moonLight.shadow.camera.right = 42;
    this.moonLight.shadow.camera.top = 42;
    this.moonLight.shadow.camera.bottom = -42;
    this.moonLight.shadow.bias = -0.0006;
    this.root.add(this.moonLight);

    this.exitLight = new THREE.PointLight('#f1b96b', 0, 34, 1.5);
    this.exitLight.position.y = 2.2;
    this.root.add(this.exitLight);
    this.exitGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.createSoftDiscTexture('#f3b765'),
        color: '#f4bd73',
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        fog: true,
      }),
    );
    this.exitGlow.scale.set(2.5, 2.5, 1);
    this.exitGlow.position.y = 2;
    this.root.add(this.exitGlow);

    this.createSilhouette();
    this.root.add(this.silhouette);
    scene.add(this.root);
  }

  setExit(position: THREE.Vector3): void {
    this.exitLight.position.copy(position).add(new THREE.Vector3(0, 2.1, 0));
    this.exitLight.intensity = 2.4;
    this.exitGlow.position.copy(position).add(new THREE.Vector3(0, 2, 0));
  }

  addSetDressing(points: DressingPoint[]): void {
    for (const point of points) {
      let prop: THREE.Group;
      if (point.kind === 'scarecrow') prop = this.createScarecrow();
      else if (point.kind === 'tool') prop = this.createFarmTool();
      else prop = this.createBrokenSign();
      prop.position.copy(point.position);
      prop.rotation.y = point.yaw;
      this.root.add(prop);
      this.silhouetteSpawns.push(point.position.clone().add(new THREE.Vector3(0, 0.02, 0)));
    }
  }

  update(delta: number, elapsed: number, playerPosition: THREE.Vector3): void {
    this.fogPoints.rotation.y += delta * 0.006;
    this.fogMaterial.opacity = 0.2 + Math.sin(elapsed * 0.19) * 0.025;
    this.puddleMaterial.clearcoatRoughness = 0.3 + Math.sin(elapsed * 0.22) * 0.05;

    const exitDistance = playerPosition.distanceTo(this.exitLight.position);
    this.exitLight.intensity = THREE.MathUtils.lerp(0.4, 2.8, THREE.MathUtils.clamp(1 - exitDistance / 48, 0, 1));

    if (elapsed >= this.nextSilhouette && this.silhouetteSpawns.length > 0) {
      const spawn = this.silhouetteSpawns[Math.floor(Math.random() * this.silhouetteSpawns.length)];
      if (spawn.distanceTo(playerPosition) > 12) {
        this.silhouetteOrigin.copy(spawn);
        this.silhouetteDirection.set(Math.random() > 0.5 ? 1 : -1, 0, Math.random() * 0.5 - 0.25).normalize();
        this.silhouetteStart = elapsed;
        this.silhouette.visible = true;
      }
      this.nextSilhouette = elapsed + 45 + Math.random() * 70;
    }

    const phase = elapsed - this.silhouetteStart;
    if (phase >= 0 && phase < 1.15) {
      const t = phase / 1.15;
      this.silhouette.position.copy(this.silhouetteOrigin).addScaledVector(this.silhouetteDirection, (t - 0.5) * 5.5);
      this.silhouetteMaterial.opacity = Math.sin(t * Math.PI) * 0.62;
    } else if (this.silhouette.visible) {
      this.silhouette.visible = false;
      this.silhouetteMaterial.opacity = 0;
    }
  }

  dispose(): void {
    this.scene.remove(this.root);
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Sprite)) return;
      if ('geometry' in object && object.geometry) object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) value.dispose();
        }
        material.dispose();
      });
    });
  }

  private createSky(radius: number): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(radius, 40, 18);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color('#07101a') },
        horizonColor: { value: new THREE.Color('#273033') },
        lowColor: { value: new THREE.Color('#0d1213') },
      },
      vertexShader: `
        varying vec3 vDirection;
        void main() {
          vDirection = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDirection;
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 lowColor;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          float h = clamp(vDirection.y * 0.5 + 0.5, 0.0, 1.0);
          vec3 color = mix(lowColor, horizonColor, smoothstep(0.28, 0.53, h));
          color = mix(color, topColor, smoothstep(0.52, 0.93, h));
          float cloud = smoothstep(0.48, 0.84, hash(floor(vDirection.xz * 38.0 + vDirection.y * 7.0)));
          color += cloud * vec3(0.018, 0.022, 0.025);
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    const sky = new THREE.Mesh(geometry, material);
    sky.position.y = -8;
    sky.renderOrder = -10;
    return sky;
  }

  private createGround(radius: number): THREE.Mesh {
    const texture = this.createMudTexture();
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(42, 42);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 128),
      new THREE.MeshStandardMaterial({
        map: texture,
        color: '#675b49',
        roughness: 0.95,
        metalness: 0,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.position.y = -0.035;
    return ground;
  }

  private createMudTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create mud texture');
    context.fillStyle = '#40392f';
    context.fillRect(0, 0, size, size);
    const image = context.getImageData(0, 0, size, size);
    for (let i = 0; i < image.data.length; i += 4) {
      const grain = Math.floor((Math.random() - 0.5) * 30);
      image.data[i] = Math.max(0, image.data[i] + grain);
      image.data[i + 1] = Math.max(0, image.data[i + 1] + grain);
      image.data[i + 2] = Math.max(0, image.data[i + 2] + grain * 0.7);
    }
    context.putImageData(image, 0, 0);
    context.strokeStyle = 'rgba(16, 13, 10, 0.34)';
    context.lineWidth = 5;
    for (let i = 0; i < 34; i += 1) {
      context.beginPath();
      const x = Math.random() * size;
      const y = Math.random() * size;
      context.moveTo(x, y);
      context.bezierCurveTo(x + 22, y - 8, x + 42, y + 12, x + 68, y + 5);
      context.stroke();
    }
    return new THREE.CanvasTexture(canvas);
  }

  private createDistantTreeLine(radius: number): THREE.Group {
    const group = new THREE.Group();
    const count = 110;
    const trunkGeometry = new THREE.CylinderGeometry(0.16, 0.28, 4.8, 5);
    const crownGeometry = new THREE.ConeGeometry(2.1, 7.5, 7);
    const trunkMaterial = new THREE.MeshStandardMaterial({ color: '#141513', roughness: 1 });
    const crownMaterial = new THREE.MeshStandardMaterial({ color: '#0b1110', roughness: 1 });
    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, count);
    const crowns = new THREE.InstancedMesh(crownGeometry, crownMaterial, count);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + Math.sin(i * 8.17) * 0.026;
      const localRadius = radius + Math.sin(i * 2.91) * 7;
      const height = 0.8 + ((i * 37) % 31) / 60;
      position.set(Math.cos(angle) * localRadius, 2.4 * height, Math.sin(angle) * localRadius);
      scale.set(0.7 + (i % 5) * 0.08, height, 0.7 + (i % 7) * 0.06);
      matrix.compose(position, quaternion, scale);
      trunks.setMatrixAt(i, matrix);
      position.y = 6.6 * height;
      matrix.compose(position, quaternion, scale);
      crowns.setMatrixAt(i, matrix);
    }
    trunks.receiveShadow = true;
    crowns.receiveShadow = true;
    group.add(trunks, crowns);
    return group;
  }

  private createGroundFog(radius: number): THREE.Points {
    const count = 240;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      positions[i * 3] = Math.cos(angle) * r;
      positions[i * 3 + 1] = 0.12 + Math.random() * 1.25;
      positions[i * 3 + 2] = Math.sin(angle) * r;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      map: this.createSoftDiscTexture('#bec9c3'),
      color: '#a8b5af',
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      size: 7,
      sizeAttenuation: true,
      blending: THREE.NormalBlending,
      fog: true,
    });
    return new THREE.Points(geometry, material);
  }

  private createPuddles(radius: number): THREE.InstancedMesh {
    const count = 90;
    const geometry = new THREE.CircleGeometry(1, 24);
    const material = new THREE.MeshPhysicalMaterial({
      color: '#27343a',
      roughness: 0.28,
      metalness: 0.04,
      clearcoat: 0.8,
      clearcoatRoughness: 0.3,
      transparent: true,
      opacity: 0.56,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      const scale = new THREE.Vector3(0.35 + Math.random() * 1.1, 0.35 + Math.random() * 0.7, 1);
      matrix.compose(new THREE.Vector3(Math.cos(angle) * r, 0.008, Math.sin(angle) * r), quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }
    return mesh;
  }

  private createSoftDiscTexture(color: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create soft texture');
    const gradient = context.createRadialGradient(64, 64, 2, 64, 64, 64);
    gradient.addColorStop(0, color);
    gradient.addColorStop(0.32, `${color}9c`);
    gradient.addColorStop(1, `${color}00`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  private createBrokenSign(): THREE.Group {
    const group = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: '#4b3624', roughness: 0.98 });
    const faded = new THREE.MeshStandardMaterial({ color: '#75654e', roughness: 0.9 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 2.25, 6), wood);
    post.position.y = 1.02;
    post.rotation.z = 0.06;
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.38, 0.09), faded);
    board.position.set(0.18, 1.68, 0);
    board.rotation.z = -0.13;
    board.castShadow = true;
    post.castShadow = true;
    group.add(post, board);
    return group;
  }

  private createScarecrow(): THREE.Group {
    const group = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: '#382b20', roughness: 1 });
    const cloth = new THREE.MeshStandardMaterial({ color: '#383b36', roughness: 1, side: THREE.DoubleSide });
    const straw = new THREE.MeshStandardMaterial({ color: '#6f5d36', roughness: 1 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.08, 3.1, 6), wood);
    pole.position.y = 1.45;
    const arms = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 2.4, 6), wood);
    arms.position.y = 2.1;
    arms.rotation.z = Math.PI / 2;
    const coat = new THREE.Mesh(new THREE.ConeGeometry(0.58, 1.45, 5, 1, true), cloth);
    coat.position.y = 1.48;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 6), straw);
    head.position.y = 2.55;
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.5, 8), cloth);
    hat.position.y = 2.91;
    group.add(pole, arms, coat, head, hat);
    group.traverse((object) => {
      if (object instanceof THREE.Mesh) object.castShadow = true;
    });
    return group;
  }

  private createFarmTool(): THREE.Group {
    const group = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: '#553923', roughness: 1 });
    const rust = new THREE.MeshStandardMaterial({ color: '#4f3026', roughness: 0.76, metalness: 0.55 });
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 1.65, 6), wood);
    handle.position.y = 0.74;
    handle.rotation.z = -0.28;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.12), rust);
    blade.position.set(0.22, 1.51, 0);
    blade.rotation.z = -0.28;
    group.add(handle, blade);
    return group;
  }

  private createSilhouette(): void {
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 1.05, 4, 7), this.silhouetteMaterial);
    torso.position.y = 1.05;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 8, 6), this.silhouetteMaterial);
    head.position.y = 1.87;
    this.silhouette.add(torso, head);
    this.silhouette.visible = false;
  }
}
