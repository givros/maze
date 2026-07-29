import * as THREE from 'three';

type AudioGroup = 'ambience' | 'movement' | 'interaction' | 'ui' | 'voice';

type LoopHandle = {
  source: AudioBufferSourceNode;
  gain: GainNode;
  filter?: BiquadFilterNode;
};

/**
 * A procedural Web Audio soundscape. It deliberately owns no network assets:
 * every sound is synthesized after the player's first gesture, so the maze is
 * playable offline and never stalls on an audio download.
 */
export class AudioManager {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly groups = new Map<AudioGroup, GainNode>();
  private wind: LoopHandle | null = null;
  private breath: LoopHandle | null = null;
  private nextStepAt = 0;
  private nextEventAt = 7;
  private muted = false;

  async unlock(): Promise<void> {
    if (!this.context) this.createGraph();
    if (this.context?.state === 'suspended') await this.context.resume();
  }

  update(
    position: THREE.Vector3,
    yaw: number,
    speed: number,
    sprinting: boolean,
    delta: number,
    elapsed: number,
  ): void {
    const context = this.context;
    if (!context) return;

    const listener = context.listener;
    const forwardX = -Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);
    if ('positionX' in listener) {
      listener.positionX.setTargetAtTime(position.x, context.currentTime, 0.03);
      listener.positionY.setTargetAtTime(position.y, context.currentTime, 0.03);
      listener.positionZ.setTargetAtTime(position.z, context.currentTime, 0.03);
      listener.forwardX.setTargetAtTime(forwardX, context.currentTime, 0.03);
      listener.forwardY.setTargetAtTime(0, context.currentTime, 0.03);
      listener.forwardZ.setTargetAtTime(forwardZ, context.currentTime, 0.03);
      listener.upX.setValueAtTime(0, context.currentTime);
      listener.upY.setValueAtTime(1, context.currentTime);
      listener.upZ.setValueAtTime(0, context.currentTime);
    }

    const moving = speed > 0.55;
    if (moving && elapsed >= this.nextStepAt) {
      const cadence = sprinting ? 0.34 : 0.48;
      this.footstep(sprinting ? 0.82 : 0.55);
      this.nextStepAt = elapsed + cadence - Math.min(speed, 8) * 0.008;
    }

    if (this.breath) {
      const target = sprinting ? 0.105 : moving ? 0.025 : 0.012;
      const pulse = 0.72 + Math.sin(elapsed * (sprinting ? 5.1 : 3.2)) * 0.28;
      this.breath.gain.gain.setTargetAtTime(target * pulse, context.currentTime, 0.14);
    }

    if (elapsed >= this.nextEventAt) {
      if (moving) this.playDistantEvent(position, yaw);
      this.nextEventAt = elapsed + 8 + Math.random() * 13;
    }

    // Keep scheduling stable if a tab was inactive for a long time.
    if (delta > 0.2) this.nextStepAt = elapsed;
  }

  setPaused(paused: boolean): void {
    if (!this.master || !this.context) return;
    const target = this.muted ? 0 : paused ? 0.18 : 0.78;
    this.master.gain.setTargetAtTime(target, this.context.currentTime, 0.08);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.setPaused(false);
  }

  map(open: boolean): void {
    this.paper(open ? 0.55 : 0.38);
  }

  plantFlag(): void {
    this.woodClick(0.8, 132);
    this.noiseBurst('interaction', 0.16, 0.18, 1250);
  }

  retrieveFlag(): void {
    this.woodClick(0.52, 184);
    this.noiseBurst('interaction', 0.12, 0.11, 1800);
  }

  invalid(): void {
    this.tone('ui', 92, 0.09, 0.045, 'sine');
  }

  hover(): void {
    this.tone('ui', 620, 0.035, 0.012, 'sine');
  }

  confirm(): void {
    this.tone('ui', 236, 0.08, 0.03, 'triangle');
    this.tone('ui', 354, 0.12, 0.022, 'sine', 0.045);
  }

  victory(): void {
    const context = this.context;
    if (!context) return;
    [98, 146.8, 196, 293.7].forEach((frequency, index) => {
      this.tone('ui', frequency, 2.8, 0.025, 'sine', index * 0.22);
    });
  }

  beginEscape(): void {
    const context = this.context;
    const ambience = this.groups.get('ambience');
    if (context && ambience) ambience.gain.setTargetAtTime(0.045, context.currentTime, 1.8);
  }

  restart(): void {
    this.nextStepAt = 0;
    this.nextEventAt = 7;
    if (this.context) {
      const ambience = this.groups.get('ambience');
      if (ambience) ambience.gain.setTargetAtTime(0.34, this.context.currentTime, 0.8);
    }
  }

  dispose(): void {
    this.wind?.source.stop();
    this.breath?.source.stop();
    this.wind = null;
    this.breath = null;
    void this.context?.close();
    this.context = null;
    this.groups.clear();
  }

  private createGraph(): void {
    const AudioContextCtor = window.AudioContext;
    const context = new AudioContextCtor();
    const master = context.createGain();
    master.gain.value = 0.78;
    master.connect(context.destination);

    const volumes: Record<AudioGroup, number> = {
      ambience: 0.34,
      movement: 0.42,
      interaction: 0.58,
      ui: 0.38,
      voice: 0.22,
    };
    (Object.keys(volumes) as AudioGroup[]).forEach((name) => {
      const gain = context.createGain();
      gain.gain.value = volumes[name];
      gain.connect(master);
      this.groups.set(name, gain);
    });

    this.context = context;
    this.master = master;
    this.wind = this.createNoiseLoop('ambience', 5, 720, 0.46);
    this.breath = this.createNoiseLoop('movement', 2.7, 980, 0.012);
    const breathFilter = this.breath?.filter;
    if (breathFilter) {
      breathFilter.type = 'bandpass';
      breathFilter.Q.value = 2.4;
    }
  }

  private createNoiseBuffer(seconds: number): AudioBuffer | null {
    const context = this.context;
    if (!context) return null;
    const length = Math.floor(context.sampleRate * seconds);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.018 * white) / 1.018;
      data[i] = brown * 2.8 + white * 0.08;
    }
    return buffer;
  }

  private createNoiseLoop(group: AudioGroup, seconds: number, cutoff: number, volume: number): LoopHandle | null {
    const context = this.context;
    const destination = this.groups.get(group);
    const buffer = this.createNoiseBuffer(seconds);
    if (!context || !destination || !buffer) return null;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = buffer;
    source.loop = true;
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    filter.Q.value = 0.7;
    gain.gain.value = volume;
    source.connect(filter).connect(gain).connect(destination);
    source.start();
    return { source, gain, filter };
  }

  private footstep(intensity: number): void {
    const context = this.context;
    const destination = this.groups.get('movement');
    if (!context || !destination) return;
    const buffer = this.createNoiseBuffer(0.09);
    if (!buffer) return;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = 0.78 + Math.random() * 0.18;
    filter.type = 'lowpass';
    filter.frequency.value = 280 + Math.random() * 90;
    gain.gain.setValueAtTime(intensity, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.105);
    source.connect(filter).connect(gain).connect(destination);
    source.start();
    source.stop(context.currentTime + 0.12);
  }

  private playDistantEvent(position: THREE.Vector3, yaw: number): void {
    const choice = Math.random();
    const angle = yaw + (Math.random() * 1.8 - 0.9) * Math.PI;
    const distance = 8 + Math.random() * 17;
    const world = new THREE.Vector3(
      position.x + Math.sin(angle) * distance,
      1.2,
      position.z + Math.cos(angle) * distance,
    );
    if (choice < 0.34) {
      this.spatialNoise(world, 0.35, 0.16, 1650 + Math.random() * 900, 'bandpass');
    } else if (choice < 0.58) {
      this.spatialMetal(world);
    } else if (choice < 0.78) {
      this.spatialCrow(world);
    } else {
      this.spatialWhisper(world);
    }
  }

  private spatialNoise(
    position: THREE.Vector3,
    seconds: number,
    volume: number,
    frequency: number,
    filterType: BiquadFilterType,
  ): void {
    const context = this.context;
    const destination = this.groups.get('ambience');
    const buffer = this.createNoiseBuffer(seconds);
    if (!context || !destination || !buffer) return;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    const panner = context.createPanner();
    source.buffer = buffer;
    filter.type = filterType;
    filter.frequency.value = frequency;
    filter.Q.value = 1.5;
    gain.gain.setValueAtTime(0.001, context.currentTime);
    gain.gain.linearRampToValueAtTime(volume, context.currentTime + seconds * 0.24);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + seconds);
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 2;
    panner.maxDistance = 38;
    panner.rolloffFactor = 1.1;
    panner.positionX.value = position.x;
    panner.positionY.value = position.y;
    panner.positionZ.value = position.z;
    source.connect(filter).connect(gain).connect(panner).connect(destination);
    source.start();
    source.stop(context.currentTime + seconds + 0.02);
  }

  private spatialMetal(position: THREE.Vector3): void {
    const context = this.context;
    const destination = this.groups.get('ambience');
    if (!context || !destination) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const panner = context.createPanner();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(420 + Math.random() * 80, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(118, context.currentTime + 1.3);
    gain.gain.setValueAtTime(0.13, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 1.45);
    panner.positionX.value = position.x;
    panner.positionY.value = 0.5;
    panner.positionZ.value = position.z;
    panner.refDistance = 2;
    panner.maxDistance = 50;
    oscillator.connect(gain).connect(panner).connect(destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 1.5);
  }

  private spatialCrow(position: THREE.Vector3): void {
    const context = this.context;
    const destination = this.groups.get('ambience');
    if (!context || !destination) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const panner = context.createPanner();
    oscillator.type = 'sawtooth';
    oscillator.frequency.setValueAtTime(760, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(260, context.currentTime + 0.19);
    oscillator.frequency.exponentialRampToValueAtTime(580, context.currentTime + 0.33);
    gain.gain.setValueAtTime(0.001, context.currentTime);
    gain.gain.linearRampToValueAtTime(0.045, context.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.42);
    panner.positionX.value = position.x;
    panner.positionY.value = 6;
    panner.positionZ.value = position.z;
    panner.refDistance = 1;
    panner.maxDistance = 65;
    oscillator.connect(gain).connect(panner).connect(destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.45);
  }

  private spatialWhisper(position: THREE.Vector3): void {
    this.spatialNoise(position, 1.8, 0.055, 2550, 'bandpass');
  }

  private paper(volume: number): void {
    this.noiseBurst('interaction', 0.34, volume, 2400, 'bandpass');
  }

  private woodClick(volume: number, frequency: number): void {
    this.tone('interaction', frequency, 0.12, volume * 0.09, 'triangle');
  }

  private noiseBurst(
    group: AudioGroup,
    seconds: number,
    volume: number,
    frequency: number,
    filterType: BiquadFilterType = 'lowpass',
  ): void {
    const context = this.context;
    const destination = this.groups.get(group);
    const buffer = this.createNoiseBuffer(seconds);
    if (!context || !destination || !buffer) return;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = buffer;
    filter.type = filterType;
    filter.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + seconds);
    source.connect(filter).connect(gain).connect(destination);
    source.start();
    source.stop(context.currentTime + seconds + 0.02);
  }

  private tone(
    group: AudioGroup,
    frequency: number,
    seconds: number,
    volume: number,
    type: OscillatorType,
    delay = 0,
  ): void {
    const context = this.context;
    const destination = this.groups.get(group);
    if (!context || !destination) return;
    const start = context.currentTime + delay;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(volume, start + Math.min(0.02, seconds * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, start + seconds);
    oscillator.connect(gain).connect(destination);
    oscillator.start(start);
    oscillator.stop(start + seconds + 0.02);
  }
}
