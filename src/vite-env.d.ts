/// <reference types="vite/client" />

interface ThreeGameDiagnostics {
  frame: number;
  elapsed: number;
  mode: 'menu' | 'playing' | 'paused' | 'escaping' | 'won';
  complete: boolean;
  player: {
    position: { x: number; y: number; z: number };
    speed: number;
    yaw: number;
    collisionContacts: number;
  };
  controls: {
    pointerLocked: boolean;
    mouseLookActive: boolean;
  };
  maze: {
    sourceSegments: number;
    runtimeSegments: number;
    traceCoverage: number;
    traceRmsePixels: number;
    routeLengthMeters: number;
    originalPerimeterOpenings: number;
    runtimePerimeterOpenings: number;
    exitReachable: boolean;
  };
  flags: { remaining: number; placed: number };
  map: { open: boolean; amount: number; showsPlayer: false; showsExit: false };
  renderer: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
  };
  vegetation: {
    chunks: number;
    activeChunks: number;
    textureLayers: 0;
    modeledTriangles: number;
    instances: {
      coreClump: number;
      outerClump: number;
      stem: number;
      leaf: number;
      dryLeaf: number;
      tassel: number;
    };
  };
  canvas: {
    clientWidth: number;
    clientHeight: number;
    width: number;
    height: number;
    dpr: number;
  };
}

interface MazeTestApi {
  start: () => void;
  restart: () => void;
  toggleMap: () => void;
  teleportNearExit: () => void;
  crossExit: () => void;
}

interface Window {
  __THREE_GAME_DIAGNOSTICS__?: ThreeGameDiagnostics;
  __MAZE_TEST_API__?: MazeTestApi;
}
