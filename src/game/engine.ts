import * as THREE from 'three';
import {
  CABIN_DIM,
  CABIN_SPECS,
  CROUCH_EYE_HEIGHT,
  LANDMARK_POSITIONS,
  PLAYER_RADIUS,
  SPAWN_POINT,
  STAND_EYE_HEIGHT,
  TOTAL_FUSES,
  WORLD_RADIUS,
  buildCompassTargets,
  buildLandmarkColliders,
  cabinLocalToWorld,
  computeDetectionRange,
  createInitialInteractables,
  generateWorldProps,
  getZoneName,
  groundHeightAt,
  hasLineOfSight,
  pathMaskAt,
  puddleMaskAt,
  resolveCameraSpringArm,
  resolveCollisions,
  surfaceTypeAt,
  walkHeightAt,
} from './physics';
import { createTextureLibrary, type TextureLibrary } from './textures';
import {
  buildCemeteryLandmark,
  buildChapelLandmark,
  buildCreatureModel,
  buildGateLandmark,
  buildInteractableMesh,
  buildOilLantern,
  buildRadioTowerLandmark,
  buildWellLandmark,
  createMaterialBank,
  type ArticulatedCreature,
  type MaterialBank,
} from './models';
import { buildAllCabins, type CabinsBundle } from './cabins';
import {
  buildProtagonistModel,
  updateProtagonistAnimation,
  type ProtagonistRig,
} from './player';
import { HorrorAudio } from './audio';
import type {
  CircleCollider,
  EnemyArchetype,
  GamePhase,
  GameSettings,
  HudSnapshot,
  InteractableDef,
  InteractionPrompt,
  ObbCollider,
  TouchInputState,
} from './types';

interface ActiveEnemy {
  id: string;
  archetype: EnemyArchetype;
  model: ArticulatedCreature;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  state: 'patrol' | 'stalk' | 'windup' | 'chase' | 'stagger' | 'cooldown';
  stateTimer: number;
  gaitPhase: number;
  waypoints: Array<{ x: number; z: number }>;
  wpIdx: number;
  blindExposure: number;
  homeX: number;
  homeZ: number;
}

interface ThrownFlare {
  mesh: THREE.Group;
  light: THREE.PointLight;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  active: boolean;
}

interface LanternRef {
  pivot: THREE.Group;
  light?: THREE.PointLight;
  baseIntensity: number;
  phase: number;
}

interface InteractableRef {
  def: InteractableDef;
  group: THREE.Group;
  core: THREE.Mesh;
  baseY: number;
  halo?: THREE.PointLight;
}

// Reusable scratch math objects (Zero GC inside render loop)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _color = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class UmbraEngine {
  private container: HTMLElement;
  private onHudUpdate: (snapshot: HudSnapshot) => void;
  private onSettingsSync?: (s: GameSettings) => void;

  private isSoftwareGl: boolean;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textures: TextureLibrary;
  private materials: MaterialBank;
  private audio: HorrorAudio;

  // Lights & animated environment refs
  private moonLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private flashlight: THREE.SpotLight;
  private flashlightTarget: THREE.Object3D;
  private playerRig: ProtagonistRig;
  private volumetricCone: THREE.Mesh;
  private volumetricMat: THREE.ShaderMaterial;
  private skyMat: THREE.ShaderMaterial;
  private rainLines: THREE.Mesh;
  private rainMat!: THREE.ShaderMaterial;
  private splashMesh!: THREE.InstancedMesh;
  private splashes: Array<{ x: number; z: number; t: number; speed: number; scale: number; yaw: number }> = [];
  private fogSheets: Array<{ mesh: THREE.Mesh; baseX: number; baseZ: number; speed: number; phase: number }> = [];
  private gateLeft!: THREE.Group;
  private gateRight!: THREE.Group;
  private towerBeacon!: THREE.Mesh;
  private towerLamp!: THREE.Mesh;
  private genFlywheel!: THREE.Mesh;
  private lanterns: LanternRef[] = [];
  private cabinsBundle: CabinsBundle | null = null;
  private interactableRefs: InteractableRef[] = [];
  private enemies: ActiveEnemy[] = [];
  private flarePool: ThrownFlare[] = [];
  private dustPoints: THREE.Points;

  // Collision geometry
  private circles: CircleCollider[] = [];
  private obbs: ObbCollider[] = [];

  // Simulation state
  private phase: GamePhase = 'title';
  private settings: GameSettings = { sensitivity: 1.0, muted: false, quality: 'high' };
  private touch: TouchInputState = {
    moveX: 0,
    moveY: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
    sprintHeld: false,
    crouchHeld: false,
    interactHeld: false,
  };
  private keysHeld = new Set<string>();

  // Player physics state
  private px = SPAWN_POINT.x;
  private pz = SPAWN_POINT.z;
  private py = 0;
  private yaw = SPAWN_POINT.yaw;
  private pitch = 0;
  private targetYaw = SPAWN_POINT.yaw;
  private targetPitch = 0;
  private vx = 0;
  private vz = 0;
  private eyeHeight = STAND_EYE_HEIGHT;
  private camCurDist = 3.1;
  private flareThrowTimer = 0;
  private flashlightFlickTimer = 0;
  private bobDist = 0;
  private lastStepDist = 0;

  private health = 100;
  private readonly maxHealth = 100;
  private damageTaken = 0;
  private stamina = 100;
  private battery = 100;
  private flashlightOn = true;
  private crouching = false;
  private sprinting = false;
  private flaresLeft = 2;
  private fusesCollected = 0;
  private generatorActive = false;
  private generatorProgress = 0;
  private elapsedSec = 0;
  private invulnTimer = 0;
  private hurtFlash = 0;
  private hitstopTimer = 0;
  private trauma = 0;
  private threatLevel = 0;
  private heartbeatTimer = 0.8;
  private hintMessage: string | null = null;
  private hintTimer = 0;

  // Storm & atmosphere timers
  private clockTime = 0;
  private lightningTimer = 11;
  private lightningFlash = 0;
  private thunderDelay = -1;
  private titleTourTime = 0;
  private hudThrottleTimer = 0;

  // Loop management
  private frameId = 0;
  private lastFrameMs = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private dustPositions!: Float32Array;
  private lightningSeed = 1.7;

  constructor(
    container: HTMLElement,
    onHudUpdate: (snapshot: HudSnapshot) => void,
    initialSettings: GameSettings,
    onSettingsSync?: (s: GameSettings) => void
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.onSettingsSync = onSettingsSync;
    this.settings = { ...initialSettings };

    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.28;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, this.settings.quality === 'high' ? 1.8 : 1.2)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'game-canvas');
    container.appendChild(this.renderer.domElement);

    // Handle context loss gracefully
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
    });

    this.scene = new THREE.Scene();
    const fogColor = new THREE.Color(0x0a111c);
    this.scene.background = fogColor;
    this.scene.fog = new THREE.FogExp2(0x0a111c, 0.0175);

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.1, 260);
    this.scene.add(this.camera);

    // Custom nocturnal HDR PMREM light-bounce probe (moonlit clouds + dark damp earth + warm amber horizon bounce!)
    this.scene.environment = this.buildNocturnalEnvironment();
    this.scene.environmentIntensity = 0.62;

    this.audio = new HorrorAudio();
    this.audio.setMuted(this.settings.muted);
    this.textures = createTextureLibrary(this.renderer, this.isSoftwareGl);
    this.materials = createMaterialBank(this.textures);

    // Sky Dome with volumetric parallax clouds, lunar silver-lining, mountains & lightning
    const { skyMat } = this.buildSkyDome();
    this.skyMat = skyMat;

    // 3-Point Warm/Cool Cinematic Moonlight Rig with realistic shadow bounce
    this.hemiLight = new THREE.HemisphereLight(0x55739d, 0x161410, 0.62);
    this.scene.add(this.hemiLight);

    this.moonLight = new THREE.DirectionalLight(0x94b8e6, 1.38);
    this.moonLight.position.set(-28, 44, -36);
    this.moonLight.castShadow = !this.isSoftwareGl;
    this.moonLight.shadow.mapSize.set(1024, 1024);
    const d = 34;
    this.moonLight.shadow.camera.left = -d;
    this.moonLight.shadow.camera.right = d;
    this.moonLight.shadow.camera.top = d;
    this.moonLight.shadow.camera.bottom = -d;
    this.moonLight.shadow.camera.near = 6;
    this.moonLight.shadow.camera.far = 120;
    this.moonLight.shadow.bias = -0.0005;
    this.moonLight.shadow.normalBias = 0.025;
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    // Cool moonlit rim fill sculpting wet tree trunks AND the 3rd-person protagonist's silhouette
    const rimFill = new THREE.DirectionalLight(0x5a7fa8, 0.88);
    rimFill.position.set(18, 16, 36);
    this.scene.add(rimFill);

    // Player tactical flashlight (warm high-contrast tungsten beam!)
    this.flashlight = new THREE.SpotLight(0xffe7bf, 36, 50, Math.PI / 5.2, 0.64, 1.25);
    this.flashlight.castShadow = false;
    this.flashlightTarget = new THREE.Object3D();
    this.scene.add(this.flashlight);
    this.scene.add(this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;

    // Hyperrealistic articulated 3rd-person protagonist ("El Guardabosques")
    this.playerRig = buildProtagonistModel(this.textures, this.materials);
    this.scene.add(this.playerRig.root);

    // Volumetric scrolling-mist cone mounted directly onto the protagonist's real right-hand flashlight bezel
    const { mesh: coneMesh, mat: coneMat } = this.buildVolumetricCone();
    this.volumetricCone = coneMesh;
    this.volumetricMat = coneMat;
    this.playerRig.flashlightAnchor.add(coneMesh);

    // Build terrain, landmarks, forest, interactables, enemies, atmospheric pools
    this.buildTerrain();
    this.buildWorld();
    this.rainLines = this.buildRainSystem();
    this.buildSplashSystem();
    this.dustPoints = this.buildDustMotes();
    this.buildFogSheets();
    this.buildFlarePool();
    this.spawnEnemies();

    // Set initial player ground/porch/cabin floor height
    this.py = walkHeightAt(this.px, this.pz);

    // Pre-compile shaders once on GPU
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Bind window keyboard fallback & blur hygiene
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleBlur);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    // Check URL autostart parameter (optional ?cabin=0..3 spawns inside that cabin doorway for quick inspection)
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      this.startGame();
      const cabinParam = params.get('cabin');
      if (cabinParam !== null) {
        const idx = Number.parseInt(cabinParam, 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < CABIN_SPECS.length) {
          const spec = CABIN_SPECS[idx];
          const wp = cabinLocalToWorld(spec, CABIN_DIM.centerX - CABIN_DIM.halfW + 1.05, 0.0);
          this.px = wp.x;
          this.pz = wp.z;
          this.py = walkHeightAt(this.px, this.pz);
          // Look straight inward toward +localX (hearth, rug, workbench & back shelves)
          this.yaw = spec.rotY - Math.PI * 0.5;
          this.targetYaw = this.yaw;
          this.pitch = -0.1;
          this.targetPitch = -0.1;
          this.camCurDist = 2.1;
          this.emitHud();
        }
      }
    } else {
      document.body.dataset.state = 'title';
      this.emitHud();
    }

    this.lastFrameMs = performance.now();
    this.tick(this.lastFrameMs);
  }

  /** Custom nocturnal HDR PMREM reflection probe so puddles, stone, iron & brass reflect real moonlight + warm amber bounce */
  private buildNocturnalEnvironment(): THREE.Texture {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x09111d);

    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uMoonDir: { value: new THREE.Vector3(-0.45, 0.56, -0.69).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uMoonDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 col = mix(vec3(0.05, 0.08, 0.14), vec3(0.015, 0.025, 0.048), smoothstep(0.0, 0.85, max(d.y, 0.0)));
          if (d.y < 0.0) {
            col = mix(vec3(0.04, 0.05, 0.06), vec3(0.018, 0.016, 0.012), clamp(-d.y * 2.5, 0.0, 1.0));
          }
          float m = max(dot(d, uMoonDir), 0.0);
          col += vec3(0.95, 1.05, 1.28) * (pow(m, 36.0) * 1.9 + pow(m, 6.0) * 0.28);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(20, 16, 12), skyMat));

    // Subtle warm amber horizon bounce cards matching oil lanterns so wet surfaces catch dual warm/cool reflections
    const warmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.72, 0.26) });
    const cardGeo = new THREE.PlaneGeometry(5, 2.5);
    const placements: Array<[number, number, number, number]> = [
      [-6, 1.2, -9, 0.4],
      [6, 1.2, -9, -0.4],
      [0, 0.6, 10, Math.PI],
    ];
    for (const [x, y, z, ry] of placements) {
      const m = new THREE.Mesh(cardGeo, warmMat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      envScene.add(m);
    }

    const envTex = pmrem.fromScene(envScene, 0.03).texture;
    skyMat.dispose();
    warmMat.dispose();
    cardGeo.dispose();
    pmrem.dispose();
    return envTex;
  }

  private buildSkyDome(): { skyMat: THREE.ShaderMaterial } {
    const skyGeo = new THREE.SphereGeometry(156, 36, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uFlash: { value: 0 },
        uBoltSeed: { value: 1.7 },
        uMoonDir: { value: new THREE.Vector3(-0.45, 0.56, -0.69).normalize() },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldDir;
        uniform float uTime;
        uniform float uFlash;
        uniform float uBoltSeed;
        uniform vec3 uMoonDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p = rot * p * 2.04 + vec2(1.7, -0.9);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);

          // Deep moody nocturnal Rayleigh + storm-haze gradient
          vec3 horizon = vec3(0.055, 0.082, 0.128);
          vec3 midSky = vec3(0.022, 0.036, 0.068);
          vec3 zenith = vec3(0.009, 0.015, 0.03);
          vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.28, h));
          col = mix(col, zenith, smoothstep(0.24, 0.85, h));

          // Tiny crisp pinpoint stars peeking through cloud breaks (never blocky cells!)
          if (h > 0.22) {
            vec2 starUv = d.xz / (h + 0.35) * 38.0;
            vec2 sCell = floor(starUv);
            vec2 sF = fract(starUv) - 0.5;
            float sRnd = hash(sCell);
            vec2 jitter = (vec2(hash(sCell + 3.1), hash(sCell + 7.7)) - 0.5) * 0.62;
            float dotStar = smoothstep(0.11, 0.01, length(sF - jitter)) * step(0.965, sRnd);
            col += vec3(0.75, 0.85, 1.0) * dotStar * smoothstep(0.22, 0.62, h) * 0.65;
          }

          float moonDot = max(dot(d, uMoonDir), 0.0);
          float cloudOcc = 0.0;

          // Multi-layer parallax storm clouds with directional silver-lining scattering!
          if (d.y > 0.01) {
            // High slow cirrus veil
            vec2 uvHigh = d.xz / (d.y + 0.26) * 0.95 + vec2(uTime * 0.007, uTime * 0.004);
            float cirrus = smoothstep(0.42, 0.82, fbm(uvHigh * 1.4));
            col += vec3(0.065, 0.095, 0.145) * cirrus * smoothstep(0.02, 0.3, d.y) * (0.45 + moonDot * 0.55);

            // Low dense billowing storm deck with domain warp
            vec2 uvLow = d.xz / (d.y + 0.15) * 1.35 + vec2(uTime * 0.021, uTime * 0.011);
            vec2 warp = vec2(fbm(uvLow * 0.9 + 1.2), fbm(uvLow * 0.9 - 2.3)) * 0.45;
            float nMain = fbm(uvLow + warp);
            float nDetail = fbm(uvLow * 2.2 - vec2(uTime * 0.014, -uTime * 0.008));
            float density = smoothstep(0.34, 0.76, nMain * 0.68 + nDetail * 0.32);

            // Directional shadow sample toward moon for dramatic cloud thickness + silver lining
            vec2 toMoon = normalize(uMoonDir.xz + vec2(0.0001)) * 0.16;
            float nSunward = fbm(uvLow + warp + toMoon);
            float rimScatter = clamp((nMain - nSunward) * 3.8 + 0.18, 0.0, 1.0);
            float moonGlow = pow(moonDot, 8.0) * 0.9 + pow(moonDot, 2.5) * 0.25;

            // Storm lightning internal cloud glow localized around bolt azimuth
            float boltAz = sin(uBoltSeed * 6.2831);
            float boltAzZ = cos(uBoltSeed * 6.2831);
            float boltProx = pow(max(dot(normalize(vec2(d.x, d.z)), normalize(vec2(boltAz, boltAzZ))), 0.0), 4.0);
            vec3 lightningCloud = vec3(0.55, 0.70, 0.98) * uFlash * (0.35 + boltProx * 1.85) * (1.0 - density * 0.35);

            vec3 cloudDark = vec3(0.022, 0.032, 0.052);
            vec3 cloudSilver = vec3(0.24, 0.32, 0.44);
            vec3 cloudCol = mix(cloudDark, cloudSilver, rimScatter * (0.28 + moonGlow * 0.85)) + lightningCloud;

            float horFade = smoothstep(0.01, 0.22, d.y);
            cloudOcc = density * horFade;
            col = mix(col, cloudCol, cloudOcc * 0.88);
          }

          // Realistic lunar disc with faint maria mottling peeking through clouds
          float disc = smoothstep(0.9964, 0.9980, moonDot);
          float maria = 0.78 + 0.22 * noise(d.xy * 120.0 + d.z * 85.0);
          float moonVis = 1.0 - cloudOcc * 0.62;
          float halo = pow(moonDot, 26.0) * 0.34 + pow(moonDot, 6.0) * 0.11;
          col += vec3(0.76, 0.86, 1.0) * (disc * 1.15 * maria * moonVis + halo * (1.0 - cloudOcc * 0.35));

          // Procedural jagged lightning bolt ribbon during storm flash
          if (uFlash > 0.08 && d.y > 0.04 && d.y < 0.72) {
            float boltAngle = uBoltSeed * 6.2831;
            float az = atan(d.x, d.z);
            float dAz = abs(sin((az - boltAngle) * 0.5));
            float jag = (noise(vec2(d.y * 16.0, uBoltSeed * 19.0)) - 0.5) * 0.055
                      + (noise(vec2(d.y * 42.0, uBoltSeed * 7.0)) - 0.5) * 0.02;
            float bolt = smoothstep(0.0045, 0.0004, abs(dAz - 0.02 - jag)) * smoothstep(0.04, 0.18, d.y) * smoothstep(0.72, 0.55, d.y);
            col += vec3(0.85, 0.92, 1.0) * bolt * uFlash * 2.8;
          }

          // Distant jagged layered mountain ridge silhouette along the horizon
          float azM = atan(d.x, d.z);
          float ridge1 = 0.065 + 0.052 * noise(vec2(azM * 3.8 + 1.4, 0.5)) + 0.022 * noise(vec2(azM * 9.5, 2.1));
          float ridge2 = 0.038 + 0.034 * noise(vec2(azM * 5.2 - 3.1, 4.7)) + 0.015 * noise(vec2(azM * 14.0, 1.2));
          if (d.y < ridge1) {
            vec3 mCol = vec3(0.022, 0.034, 0.054) + vec3(0.08, 0.11, 0.16) * uFlash * 0.45;
            col = mix(col, mCol, 0.85);
          }
          if (d.y < ridge2) {
            vec3 mCol2 = vec3(0.014, 0.022, 0.036) + vec3(0.04, 0.06, 0.09) * uFlash * 0.25;
            col = mix(col, mCol2, 0.94);
          }

          // Blend horizon fog seamlessly into scene FogExp2 color
          col = mix(horizon * (1.0 + uFlash * 0.9), col, smoothstep(0.0, 0.14, h));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(dome);
    return { skyMat };
  }

  private buildVolumetricCone(): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
    const geo = new THREE.ConeGeometry(2.5, 16.0, 26, 1, true);
    geo.translate(0, -8.0, 0);
    geo.rotateX(Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0.18 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          vNormalV = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        uniform float uTime;
        uniform float uIntensity;

        float vHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p), u = f*f*(3.0-2.0*f);
          return mix(mix(vHash(i), vHash(i+vec2(1.,0.)), u.x), mix(vHash(i+vec2(0.,1.)), vHash(i+vec2(1.,1.)), u.x), u.y);
        }

        void main() {
          float axial = smoothstep(0.0, 0.92, vUv.y);
          float startFade = smoothstep(0.99, 0.88, vUv.y);
          float fresnel = pow(abs(dot(normalize(vNormalV), normalize(vViewPos))), 1.45);
          // Swirling rain mist turbulence moving through the flashlight beam
          float mist1 = vNoise(vec2(vUv.x * 8.0 + uTime * 0.22, vUv.y * 5.0 - uTime * 0.48));
          float mist2 = vNoise(vec2(vUv.x * 16.0 - uTime * 0.35, vUv.y * 12.0 - uTime * 1.15));
          float mist = 0.62 + 0.58 * (mist1 * 0.65 + mist2 * 0.35);
          float alpha = axial * startFade * fresnel * mist * uIntensity;
          // Slight warm core to cooler atmospheric scatter toward outer edges
          vec3 col = mix(vec3(0.84, 0.88, 0.98), vec3(1.0, 0.90, 0.72), fresnel);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, 0, -0.18);
    return { mesh, mat };
  }

  private buildTerrain(): void {
    const segs = this.isSoftwareGl ? 96 : 156;
    const size = 268;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const masks = new Float32Array(pos.count * 3); // x: path, y: puddle, z: cliff
    const uv = geo.attributes.uv as THREE.BufferAttribute;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = groundHeightAt(x, z);
      pos.setY(i, h);
      // High-density UV tiling so ground right beneath feet stays razor sharp on phones
      uv.setXY(i, x * 0.62, z * 0.62);

      const path = pathMaskAt(x, z);
      const puddle = puddleMaskAt(x, z);
      const dist = Math.hypot(x, z);
      const cliff = Math.max(0, Math.min(1, (dist - (WORLD_RADIUS - 12)) / 20));

      masks[i * 3] = path;
      masks[i * 3 + 1] = puddle;
      masks[i * 3 + 2] = cliff;

      // Subtle broad biome AO tinting (actual high-res multi-scale blending runs in GLSL)
      let r = 0.88 * (1 - path) + 1.05 * path;
      let g = 0.92 * (1 - path) + 1.02 * path;
      let b = 0.82 * (1 - path) + 0.96 * path;

      // Rocky cliff rim tint
      r = r * (1 - cliff) + 0.54 * cliff;
      g = g * (1 - cliff) + 0.58 * cliff;
      b = b * (1 - cliff) + 0.64 * cliff;

      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aTerrainMask', new THREE.BufferAttribute(masks, 3));
    geo.computeVertexNormals();

    // Physically based forest floor with height-blended biomes, porosity darkening & analytic capillary wave puddles
    const terrainMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: this.textures.soil.map,
      normalMap: this.textures.soil.normalMap,
      normalScale: new THREE.Vector2(0.76, 0.76),
      roughnessMap: this.textures.soil.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.0,
    });

    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = { value: 0 };
      shader.uniforms.uGravelMap = { value: this.textures.gravel.map };
      shader.uniforms.uGravelRough = { value: this.textures.gravel.roughnessMap };
      shader.uniforms.uSoilMap = { value: this.textures.soil.map };
      terrainMat.userData.uTime = shader.uniforms.uTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute vec3 aTerrainMask;
           varying vec3 vTerrainWorldPos;
           varying vec3 vTerrainMask;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vTerrainMask = aTerrainMask;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;
           uniform sampler2D uGravelMap;
           uniform sampler2D uGravelRough;
           uniform sampler2D uSoilMap;
           varying vec3 vTerrainWorldPos;
           varying vec3 vTerrainMask;

           // High-precision hash & value noise helpers
           float tHash12(vec2 p) {
             vec3 p3 = fract(vec3(p.xyx) * 0.1031);
             p3 += dot(p3, p3.yzx + 33.33);
             return fract((p3.x + p3.y) * p3.z);
           }
           vec2 tHash22(vec2 p) {
             vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
             p3 += dot(p3, p3.yzx + 33.33);
             return fract((p3.xx + p3.yz) * p3.zy);
           }
           float tNoise(vec2 p) {
             vec2 i = floor(p), f = fract(p);
             vec2 u = f * f * (3.0 - 2.0 * f);
             return mix(
               mix(tHash12(i), tHash12(i + vec2(1.0, 0.0)), u.x),
               mix(tHash12(i + vec2(0.0, 1.0)), tHash12(i + vec2(1.0, 1.0)), u.x),
               u.y
             );
           }
           float tFbm(vec2 p) {
             float s = 0.0;
             float a = 0.52;
             mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
             for (int i = 0; i < 3; i++) {
               s += a * tNoise(p);
               p = rot * p * 2.09 + vec2(3.1, -1.7);
               a *= 0.48;
             }
             return s;
           }

           // Analytic Lagarde/Frostbite damped capillary wave packet returning exact spatial height gradient (dH/dx, dH/dz)
           // Zero painted white chalk rings — ripples bend REAL moonlight, lantern glow & flashlight reflections!
           vec2 tComputeRipple(vec2 uv, float tVal, float freq, float decay) {
             vec2 cell = floor(uv);
             vec2 fuv = fract(uv);
             vec2 grad = vec2(0.0);
             // Check 2x2 neighborhood so expanding wave fronts cross cell borders seamlessly
             for (int j = -1; j <= 1; j++) {
               for (int i = -1; i <= 1; i++) {
                 vec2 off = vec2(float(i), float(j));
                 vec2 cid = cell + off;
                 vec2 rnd = tHash22(cid);
                 float life = fract(tVal + rnd.x);
                 vec2 center = off + 0.16 + rnd * 0.68;
                 vec2 delta = fuv - center;
                 float dist = length(delta);
                 float waveFront = life * 0.82;
                 float diff = dist - waveFront;
                 // Damped harmonic Bessel-like wave packet envelope
                 float env = exp(-diff * diff * decay)
                           * smoothstep(0.0, 0.05, dist)
                           * (1.0 - life) * (1.0 - life);
                 float phase = diff * freq;
                 vec2 dir = delta / max(dist, 0.002);
                 // Analytic wave slope dH/d(xz)
                 grad += dir * (cos(phase) * env);
               }
             }
             return grad;
           }

           // Shared terrain basin height/water calculation
           float tWaterLevel(vec2 xz, vec3 mask) {
             vec2 warp = vec2(tNoise(xz * 0.14 + vec2(2.1, -4.3)), tNoise(xz * 0.14 + vec2(-5.7, 1.9))) * 0.6;
             float basin = tFbm(xz * 0.17 + warp + vec2(3.1, -7.4));
             return basin + mask.x * 0.10 + mask.y * 0.24;
           }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           vec2 wpXZ = vTerrainWorldPos.xz;
           mat2 antiRot = mat2(0.80, -0.60, 0.60, 0.80);

           // Dual-scale rotated anti-tiling samples (crisp close grit + varied macro patches)
           vec3 soilClose = texture2D(uSoilMap, wpXZ * 0.66).rgb;
           vec3 soilMacro = texture2D(uSoilMap, antiRot * wpXZ * 0.19 + vec2(0.37, -0.61)).rgb;
           vec3 soilMix = mix(soilClose, soilClose * soilMacro * 2.15, 0.45);

           vec3 gravClose = texture2D(uGravelMap, wpXZ * 0.72).rgb;
           vec3 gravMacro = texture2D(uGravelMap, antiRot * wpXZ * 0.21 + vec2(-0.41, 0.29)).rgb;
           vec3 gravMix = mix(gravClose, gravClose * gravMacro * 2.2, 0.42);

           // Scalar surface heights from luminance for crisp height-based pebble splatting
           float hSoil = dot(soilClose, vec3(0.32, 0.50, 0.18)) * 1.45;
           float hGrav = dot(gravClose, vec3(0.35, 0.48, 0.17)) * 1.65;
           float hDetail = tNoise(wpXZ * 8.5) * 0.18 + tNoise(wpXZ * 19.0) * 0.10;

           float macroEdge = tFbm(wpXZ * 0.21 + vec2(1.4, -2.3));
           float pathBias = clamp(vTerrainMask.x + (macroEdge - 0.5) * 0.38, 0.0, 1.0);
           // Physically sharp height blend: wet gravel pebbles poke crisply through dark mud!
           float gravWeight = smoothstep(-0.14, 0.16, (hGrav + pathBias * 0.88) - (hSoil + (1.0 - pathBias) * 0.58));
           vec3 baseAlbedo = mix(soilMix, gravMix, gravWeight);
           float surfHeight = mix(hSoil, hGrav, gravWeight) + hDetail;

           // Subtle macro organic color shift across forest clearings
           baseAlbedo *= mix(0.76, 1.18, tFbm(wpXZ * 0.095 + vec2(-3.2, 5.1)));

           // Height-driven puddle flooding: pebbles & ridges emerge as wet islands at puddle edges!
           float wLevel = tWaterLevel(wpXZ, vTerrainMask);
           float wDiff = (wLevel - 0.595) - (surfHeight * 0.28);
           float wetZone = smoothstep(-0.15, 0.025, wDiff);
           float waterDepth = smoothstep(0.0, 0.085, wDiff);

           // Physical porous-surface darkening (wet soil/stone loses internal scatter -> richer saturated darks!)
           vec3 darkPorous = pow(max(baseAlbedo, vec3(0.001)), vec3(1.22)) * 0.62;
           baseAlbedo = mix(baseAlbedo, darkPorous, wetZone * 0.78);
           // Standing water darkens substrate slightly so real Fresnel sky/lantern mirror pops cleanly!
           baseAlbedo = mix(baseAlbedo, baseAlbedo * vec3(0.56, 0.64, 0.74), waterDepth * 0.72);

           diffuseColor.rgb = baseAlbedo * vColor.rgb;`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float gravRough = texture2D(uGravelRough, vTerrainWorldPos.xz * 0.72).g;
           // Keep soil, needles & crushed gravel authentically matte-satin (0.68..0.95) even under flashlight glare!
           float dryRough = mix(max(roughnessFactor, 0.88), clamp(gravRough * 1.08, 0.66, 0.94), gravWeight);
           // Tight capillary damp meniscus rim -> glassy rainwater puddle (roughness 0.04!)
           float wetRough = mix(dryRough, 0.56, wetZone);
           roughnessFactor = mix(wetRough, 0.042, waterDepth);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
           // 1. Subtle high-frequency close-up stone/needle micro-grit normal (crisp without shiny bubble-wrap!)
           float camDistT = length(vViewPosition);
           float detailFade = clamp(1.0 - camDistT / 15.0, 0.0, 1.0);
           float epsM = 0.018;
           float d0 = tNoise(wpXZ * 18.0) * 0.55 + tNoise(wpXZ * 42.0) * 0.45;
           float dxM = tNoise((wpXZ + vec2(epsM, 0.0)) * 18.0) * 0.55 + tNoise((wpXZ + vec2(epsM, 0.0)) * 42.0) * 0.45;
           float dzM = tNoise((wpXZ + vec2(0.0, epsM)) * 18.0) * 0.55 + tNoise((wpXZ + vec2(0.0, epsM)) * 42.0) * 0.45;
           vec3 gritGradW = vec3(-(dxM - d0), 0.0, -(dzM - d0)) * (1.25 * detailFade * (1.0 - waterDepth * 0.95));
           normal = normalize(normal + mat3(viewMatrix) * gritGradW);

           // 2. Real analytic 3-layer damped capillary wave-packet ripple normals inside puddles & damp rims!
           float ripMask = clamp(waterDepth * 1.0 + wetZone * 0.14, 0.0, 1.0);
           if (ripMask > 0.01 && camDistT < 38.0) {
             float rFade = smoothstep(38.0, 4.5, camDistT) * ripMask;
             mat2 rRot1 = mat2(0.84, -0.54, 0.54, 0.84);
             mat2 rRot2 = mat2(-0.42, -0.91, 0.91, -0.42);
             vec2 rip1 = tComputeRipple(wpXZ * 0.92, uTime * 0.72, 36.0, 30.0);
             vec2 rip2 = tComputeRipple(rRot1 * wpXZ * 1.38 + vec2(3.7, -2.1), uTime * 0.86 + 0.37, 44.0, 36.0);
             vec2 rip3 = tComputeRipple(rRot2 * wpXZ * 2.05 + vec2(-5.2, 4.4), uTime * 1.02 + 0.63, 52.0, 44.0);
             // Gentle storm-breeze micro capillary shimmer across open water surface
             vec2 breeze = vec2(
               cos(wpXZ.x * 8.5 + uTime * 2.4) * sin(wpXZ.y * 5.8 - uTime * 1.6),
               sin(wpXZ.x * 6.9 - uTime * 1.9) * cos(wpXZ.y * 8.7 + uTime * 2.2)
             ) * 0.025;
             vec2 totalGrad = (rip1 * 0.54 + rip2 * 0.38 + rip3 * 0.24) * 0.38 + breeze;
             vec3 waterNormW = normalize(vec3(-totalGrad.x * rFade, 1.0, -totalGrad.y * rFade));
             vec3 waterNormV = normalize(mat3(viewMatrix) * waterNormW);
             normal = normalize(mix(normal, waterNormV, waterDepth * 0.98 + wetZone * 0.10));
           }`
        );
    };

    const terrain = new THREE.Mesh(geo, terrainMat);
    terrain.receiveShadow = true;
    terrain.userData.isTerrain = true;
    this.scene.add(terrain);
    this.terrainMatRef = terrainMat;
  }

  private terrainMatRef!: THREE.MeshPhysicalMaterial;

  private buildWorld(): void {
    const landmarkCols = buildLandmarkColliders();
    const props = generateWorldProps();
    this.circles = [...landmarkCols.circles, ...props.treeColliders, ...props.boulderColliders];
    this.obbs = [...landmarkCols.obbs];

    // 1. Landmarks
    const gate = buildGateLandmark(this.materials);
    this.gateLeft = gate.leftDoor;
    this.gateRight = gate.rightDoor;
    this.scene.add(gate.group);

    this.scene.add(buildChapelLandmark(this.materials));
    this.cabinsBundle = buildAllCabins(this.textures, this.materials);
    this.scene.add(this.cabinsBundle.group);
    this.scene.add(buildCemeteryLandmark(this.materials));
    this.scene.add(buildWellLandmark(this.materials));

    const tower = buildRadioTowerLandmark(this.materials);
    this.towerBeacon = tower.beaconMesh;
    this.towerLamp = tower.statusLamp;
    this.genFlywheel = tower.genFlywheel;
    this.scene.add(tower.group);

    // Subtle warm chapel altar light + radio tower red point light
    const chapelGlow = new THREE.PointLight(0xff9b42, 7.5, 16, 1.8);
    chapelGlow.position.set(
      LANDMARK_POSITIONS.chapel.x,
      groundHeightAt(LANDMARK_POSITIONS.chapel.x, LANDMARK_POSITIONS.chapel.z) + 2.6,
      LANDMARK_POSITIONS.chapel.z - 3.6
    );
    this.scene.add(chapelGlow);

    // 2. Warm Oil Lanterns guiding the open world (cap active PointLights to 4 for mobile perf!)
    props.lanterns.forEach((pos, idx) => {
      const l = buildOilLantern(this.materials, 2.55);
      const y = groundHeightAt(pos.x, pos.z);
      l.group.position.set(pos.x, y, pos.z);
      l.group.rotation.y = pos.x < 0 ? 0.3 : Math.PI - 0.3;
      this.scene.add(l.group);

      let light: THREE.PointLight | undefined;
      if (idx < 4 || idx === props.lanterns.length - 1) {
        light = new THREE.PointLight(0xff9e44, 6.2, 13.5, 1.75);
        light.position.set(0, -0.45, 0);
        l.pivot.add(light);
      }
      this.lanterns.push({
        pivot: l.pivot,
        light,
        baseIntensity: 6.2,
        phase: idx * 1.73,
      });
    });

    // Warm amber ground-bounce fill under the Iron Gate so wet gravel realistically bounces lantern light upward onto stone pillars & archway
    const gateBounce = new THREE.PointLight(0xd98438, 3.6, 16, 1.85);
    gateBounce.position.set(0, groundHeightAt(0, LANDMARK_POSITIONS.gate.z) + 0.65, LANDMARK_POSITIONS.gate.z + 1.2);
    this.scene.add(gateBounce);

    // 3. Hyperrealistic Golden-Angle Phyllotaxis Pine Forest (3D curved V-folded bough fronds + gnarled surface roots + tree-base needle mats + wet pebbles/twigs!)
    const treeCount = props.trees.length;

    // Sculpted flared root-buttress trunk with slight organic bend, vertical ridges & basal AO grounding
    const trunkGeo = new THREE.CylinderGeometry(0.1, 0.36, 11.8, 12, 9);
    trunkGeo.translate(0, 5.9, 0);
    const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
    const tCol = new Float32Array(tPos.count * 3);
    for (let i = 0; i < tPos.count; i++) {
      let x = tPos.getX(i);
      const y = tPos.getY(i);
      let z = tPos.getZ(i);
      const ang = Math.atan2(z, x);
      const barkRib = 1 + 0.06 * Math.sin(ang * 7 + y * 0.8);
      x *= barkRib;
      z *= barkRib;
      if (y < 2.2) {
        const rootT = 1 - y / 2.2;
        const flare = 1 + rootT * rootT * (0.68 + 0.42 * Math.sin(ang * 5 + 0.6));
        x *= flare;
        z *= flare;
      }
      x += Math.sin(y * 0.28) * 0.14;
      z += Math.cos(y * 0.22) * 0.08;
      tPos.setX(i, x);
      tPos.setZ(i, z);

      const baseAo = 0.32 + 0.68 * Math.min(1, y / 2.4);
      const topAo = 1.0 - 0.28 * Math.max(0, (y - 6.4) / 5.4);
      const shade = baseAo * topAo;
      tCol[i * 3] = shade;
      tCol[i * 3 + 1] = shade;
      tCol[i * 3 + 2] = shade;
    }
    trunkGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    trunkGeo.computeVertexNormals();

    // Sculpted gnarled arched surface root tendril (4 per tree gripping the forest soil!)
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.18, 0.72, 0),
      new THREE.Vector3(0.55, 0.38, 0.08),
      new THREE.Vector3(1.12, 0.14, -0.06),
      new THREE.Vector3(1.68, -0.18, 0.04),
    ]);
    const rootGeo = new THREE.TubeGeometry(rootCurve, 8, 0.13, 6, false);
    const rPos = rootGeo.attributes.position as THREE.BufferAttribute;
    const rCol = new Float32Array(rPos.count * 3);
    for (let i = 0; i < rPos.count; i++) {
      const rx = rPos.getX(i);
      const ry = rPos.getY(i);
      const rz = rPos.getZ(i);
      const tOut = Math.max(0, Math.min(1, (rx - 0.18) / 1.5));
      // Taper root radius cleanly from thick trunk buttress down into buried soil tip
      const center = rootCurve.getPoint(tOut);
      const taper = 1.15 * (1 - tOut * 0.72);
      rPos.setXYZ(i, center.x + (rx - center.x) * taper, center.y + (ry - center.y) * taper, center.z + (rz - center.z) * taper);
      const rShade = 0.34 + 0.36 * (1 - tOut) * Math.max(0, Math.min(1, ry + 0.2));
      rCol[i * 3] = rShade;
      rCol[i * 3 + 1] = rShade;
      rCol[i * 3 + 2] = rShade;
    }
    rootGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
    rootGeo.computeVertexNormals();

    // Sculpted lush curved 3D pine-bough frond blade (deep V-dihedral midrib + natural heavy rain droop + upturned tip!)
    const frondW = 2.45;
    const frondL = 2.95;
    const boughCardGeo = new THREE.PlaneGeometry(frondW, frondL, 4, 5);
    boughCardGeo.translate(0, frondL * 0.5, 0); // pivot at trunk attachment edge (v=0)
    const bcPos = boughCardGeo.attributes.position as THREE.BufferAttribute;
    const bcCol = new Float32Array(bcPos.count * 3);
    for (let i = 0; i < bcPos.count; i++) {
      const uX = Math.max(-1, Math.min(1, bcPos.getX(i) / (frondW * 0.5))); // -1..1 across bough width
      const vT = Math.max(0, Math.min(1, bcPos.getY(i) / frondL)); // 0=trunk core, 1=outer needle tip (clamp avoids -eps NaN!)
      // Rotate out horizontally (+Z outward) with graceful rain-heavy arch downward + upturned outer tip
      const outZ = vT * frondL * 0.95;
      const archY = -Math.pow(vT, 1.42) * 0.78 + Math.pow(Math.max(0, vT - 0.64) / 0.36, 2) * 0.26;
      const vFold = -Math.abs(uX) * 0.30 * (1 - vT * 0.3);
      bcPos.setXYZ(i, bcPos.getX(i) * (0.88 + Math.sin(vT * Math.PI) * 0.22), archY + vFold, outZ);

      // Balanced self-AO: deeply shaded interior core -> legible cool evergreen moonlit outer tips
      const ao = 0.34 + vT * 0.66 * (0.86 + Math.abs(uX) * 0.16);
      bcCol[i * 3] = Math.min(1, ao * 0.84);
      bcCol[i * 3 + 1] = Math.min(1, ao * 1.0);
      bcCol[i * 3 + 2] = Math.min(1, ao * 0.92);
    }
    boughCardGeo.setAttribute('color', new THREE.BufferAttribute(bcCol, 3));
    boughCardGeo.computeVertexNormals();

    const trunkMat = this.materials.bark.clone();
    trunkMat.vertexColors = true;
    this.materials.pineNeedles.vertexColors = true;

    const instTrunk = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const rootsPerTree = 4;
    const instRoots = new THREE.InstancedMesh(rootGeo, trunkMat, treeCount * rootsPerTree);
    // Dense overlapping 3D fronds arranged in Golden Angle (137.508°) phyllotaxis for full towering spruce silhouettes!
    const frondsPerTree = this.isSoftwareGl ? 32 : 48;
    const instBoughs = new THREE.InstancedMesh(boughCardGeo, this.materials.pineNeedles, treeCount * frondsPerTree);

    // Tree-base dark humus & radial fallen-needle AO pads hugging every tree root flare
    const baseMat = new THREE.MeshBasicMaterial({
      map: this.textures.treeBase,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const baseGeo = new THREE.PlaneGeometry(5.8, 5.8);
    baseGeo.rotateX(-Math.PI / 2);
    const instTreeBase = new THREE.InstancedMesh(baseGeo, baseMat, treeCount);

    // Scattered wet dark forest-floor pebbles & fallen mossy twigs around tree bases & path edges
    const pebbleCount = this.isSoftwareGl ? 240 : 520;
    const pebGeo = new THREE.DodecahedronGeometry(0.08, 0);
    pebGeo.scale(1.32, 0.52, 0.95);
    const instPebbles = new THREE.InstancedMesh(pebGeo, this.materials.rock, pebbleCount);
    instPebbles.receiveShadow = true;

    const twigCount = this.isSoftwareGl ? 130 : 280;
    const twigGeo = new THREE.CylinderGeometry(0.016, 0.032, 0.95, 5);
    twigGeo.rotateZ(Math.PI / 2);
    const instTwigs = new THREE.InstancedMesh(twigGeo, this.materials.wood, twigCount);
    instTwigs.receiveShadow = true;

    instTrunk.castShadow = !this.isSoftwareGl;
    instTrunk.receiveShadow = true;
    instRoots.receiveShadow = true;
    instBoughs.castShadow = !this.isSoftwareGl;

    const GOLDEN_ANGLE = 2.3999632297;
    let bIdx = 0;
    let rIdx = 0;
    let pIdx = 0;
    let twIdx = 0;

    for (let i = 0; i < treeCount; i++) {
      const t = props.trees[i];
      const gy = groundHeightAt(t.x, t.z);
      const y = gy - 0.2;
      _euler.set(Math.sin(i * 3.1) * 0.028, t.rotY, Math.cos(i * 2.4) * 0.028);
      _quat.setFromEuler(_euler);
      _v1.set(t.x, y, t.z);
      _v2.set(t.scale, t.scale * (0.94 + (i % 5) * 0.06), t.scale);
      _mat4.compose(_v1, _quat, _v2);
      instTrunk.setMatrixAt(i, _mat4);

      // Grounding needle/humus AO pad under tree roots
      _euler.set(0, t.rotY + i * 0.5, 0);
      _quat.setFromEuler(_euler);
      _v1.set(t.x, gy + 0.03, t.z);
      const padS = t.scale * (0.92 + (i % 3) * 0.14);
      _v2.set(padS, 1, padS);
      _mat4.compose(_v1, _quat, _v2);
      instTreeBase.setMatrixAt(i, _mat4);

      // 4 gnarled surface roots radiating asymmetrically into forest soil
      for (let r = 0; r < rootsPerTree; r++) {
        const ra = t.rotY + (r / rootsPerTree) * Math.PI * 2 + Math.sin(i * 4.1 + r * 2.7) * 0.42;
        _euler.set(0, ra, Math.sin(i + r) * 0.06);
        _quat.setFromEuler(_euler);
        _v1.set(t.x, gy - 0.04, t.z);
        const rs = t.scale * (0.85 + ((i * 7 + r * 3) % 5) * 0.1);
        _v2.set(rs, rs * 0.9, rs);
        _mat4.compose(_v1, _quat, _v2);
        instRoots.setMatrixAt(rIdx++, _mat4);
      }

      // Golden-Angle spiraling 3D pine-bough fronds (dense natural conical spruce crown clear above fence line!)
      for (let f = 0; f < frondsPerTree; f++) {
        const ht = f / (frondsPerTree - 1); // 0=lower wide crown, 1=narrow spire tip
        const fy = y + (2.95 + ht * 8.4) * t.scale * (0.94 + (i % 5) * 0.06);
        const az = t.rotY + f * GOLDEN_ANGLE + Math.sin(i * 2.3 + f) * 0.16;
        // Lower branches droop gently (-0.22 rad), upper branches lift upward toward sky (+0.55 rad)
        const pitch = -0.22 + ht * 0.78 + Math.sin(i + f * 3.1) * 0.08;
        const roll = Math.sin(f * 2.7 + i) * 0.16;
        _euler.set(-pitch, az, roll, 'YXZ');
        _quat.setFromEuler(_euler);
        _v1.set(t.x, fy, t.z);
        const fLen = t.scale * (1.42 - ht * 0.96) * (0.9 + ((f * 13 + i) % 5) * 0.05);
        const fWid = t.scale * (1.32 - ht * 0.82) * (0.92 + ((f * 7 + i) % 4) * 0.06);
        _v2.set(fWid, fLen, fLen);
        _mat4.compose(_v1, _quat, _v2);
        instBoughs.setMatrixAt(bIdx, _mat4);
        const bShade = (0.64 + ht * 0.30) * t.tint;
        _color.setRGB(bShade * 0.84, bShade * 1.0, bShade * 0.92);
        instBoughs.setColorAt(bIdx, _color);
        bIdx++;
      }

      // Scatter wet pebbles & fallen branches near tree roots
      if (pIdx < pebbleCount) {
        for (let k = 0; k < 2 && pIdx < pebbleCount; k++) {
          const ang = i * 2.1 + k * 2.9;
          const dist = 0.75 + ((i * 11 + k * 17) % 10) * 0.24;
          const px = t.x + Math.cos(ang) * dist;
          const pz = t.z + Math.sin(ang) * dist;
          _euler.set(k * 0.3, ang, i * 0.2);
          _quat.setFromEuler(_euler);
          _v1.set(px, groundHeightAt(px, pz) + 0.015, pz);
          const ps = 0.65 + ((i + k * 5) % 6) * 0.24;
          _v2.set(ps, ps, ps);
          _mat4.compose(_v1, _quat, _v2);
          instPebbles.setMatrixAt(pIdx, _mat4);
          _color.setRGB(0.42 + (pIdx % 5) * 0.08, 0.44 + (pIdx % 5) * 0.08, 0.46 + (pIdx % 5) * 0.08);
          instPebbles.setColorAt(pIdx, _color);
          pIdx++;
        }
      }
      if (twIdx < twigCount) {
        const ang = i * 3.7;
        const dist = 0.9 + (i % 7) * 0.32;
        const tx = t.x + Math.cos(ang) * dist;
        const tz = t.z + Math.sin(ang) * dist;
        _euler.set(0.05, ang + 0.8, (i % 3 - 1) * 0.06);
        _quat.setFromEuler(_euler);
        _v1.set(tx, groundHeightAt(tx, tz) + 0.02, tz);
        const ts = 0.7 + (i % 5) * 0.18;
        _v2.set(ts, ts, ts);
        _mat4.compose(_v1, _quat, _v2);
        instTwigs.setMatrixAt(twIdx++, _mat4);
      }
    }

    // Extra pebbles scattered visibly right along spawn trail foreground for crisp mobile detail
    for (; pIdx < pebbleCount; pIdx++) {
      const px = (Math.sin(pIdx * 19.7) * 0.5) * 14;
      const pz = 22 + (Math.cos(pIdx * 11.3) * 0.5 + 0.5) * 20;
      _euler.set(pIdx * 0.4, pIdx * 1.3, 0);
      _quat.setFromEuler(_euler);
      _v1.set(px, groundHeightAt(px, pz) + 0.014, pz);
      const ps = 0.45 + (pIdx % 5) * 0.18;
      _v2.set(ps, ps, ps);
      _mat4.compose(_v1, _quat, _v2);
      instPebbles.setMatrixAt(pIdx, _mat4);
      _color.setRGB(0.46, 0.47, 0.49);
      instPebbles.setColorAt(pIdx, _color);
    }

    instTrunk.computeBoundingSphere();
    instRoots.computeBoundingSphere();
    instBoughs.computeBoundingSphere();
    instTreeBase.computeBoundingSphere();
    instPebbles.computeBoundingSphere();
    instTwigs.computeBoundingSphere();
    this.scene.add(instTrunk, instRoots, instBoughs, instTreeBase, instPebbles, instTwigs);

    // 4. Instanced Mossy Boulders
    const rockGeo = new THREE.DodecahedronGeometry(0.95, 1);
    rockGeo.scale(1.2, 0.72, 1.0);
    const instRock = new THREE.InstancedMesh(rockGeo, this.materials.rock, props.boulders.length);
    instRock.castShadow = !this.isSoftwareGl;
    instRock.receiveShadow = true;
    props.boulders.forEach((b, i) => {
      const y = groundHeightAt(b.x, b.z) + 0.14 * b.scale;
      _euler.set(i * 0.4, b.rotY, i * 0.25);
      _quat.setFromEuler(_euler);
      _v1.set(b.x, y, b.z);
      _v2.set(b.scale, b.scale * 0.85, b.scale);
      _mat4.compose(_v1, _quat, _v2);
      instRock.setMatrixAt(i, _mat4);
      _color.setRGB(0.55 * b.tint, 0.58 * b.tint, 0.62 * b.tint);
      instRock.setColorAt(i, _color);
    });
    instRock.computeBoundingSphere();
    this.scene.add(instRock);

    // 5. Instanced Botanical Ferns (3 crossed angled alpha-cutout fronds per cluster — zero inverted cones!)
    const frondGeo = new THREE.PlaneGeometry(0.95, 0.92, 1, 2);
    const fPos = frondGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < fPos.count; i++) {
      const fy = fPos.getY(i);
      if (fy > 0.2) fPos.setZ(i, 0.24); // subtle graceful droop
      else if (fy < -0.2) fPos.setZ(i, 0.0);
    }
    frondGeo.translate(0, 0.42, 0);
    frondGeo.computeVertexNormals();

    const fernCount = props.ferns.length;
    const instFernA = new THREE.InstancedMesh(frondGeo, this.materials.fernMat, fernCount);
    const instFernB = new THREE.InstancedMesh(frondGeo, this.materials.fernMat, fernCount);
    const instFernC = new THREE.InstancedMesh(frondGeo, this.materials.fernMat, fernCount);
    props.ferns.forEach((f, i) => {
      const y = groundHeightAt(f.x, f.z) - 0.04;
      _v1.set(f.x, y, f.z);
      _v2.set(f.scale, f.scale * 0.88, f.scale);

      const writeFrond = (mesh: THREE.InstancedMesh, rotOffset: number, tilt: number) => {
        _euler.set(tilt, f.rotY + rotOffset, 0);
        _quat.setFromEuler(_euler);
        _mat4.compose(_v1, _quat, _v2);
        mesh.setMatrixAt(i, _mat4);
        _color.setRGB(0.75 * f.tint, 0.88 * f.tint, 0.72 * f.tint);
        mesh.setColorAt(i, _color);
      };
      writeFrond(instFernA, 0, 0.42);
      writeFrond(instFernB, (Math.PI * 2) / 3, 0.48);
      writeFrond(instFernC, (Math.PI * 4) / 3, 0.38);
    });
    instFernA.computeBoundingSphere();
    instFernB.computeBoundingSphere();
    instFernC.computeBoundingSphere();
    this.scene.add(instFernA, instFernB, instFernC);

    // 6. Perimeter Rocky Cliffs
    const cliffGeo = new THREE.DodecahedronGeometry(9.5, 1);
    cliffGeo.scale(1.4, 1.35, 0.9);
    const instCliff = new THREE.InstancedMesh(cliffGeo, this.materials.darkStone, props.cliffs.length);
    props.cliffs.forEach((c, i) => {
      const y = groundHeightAt(c.x, c.z) + 2.5;
      _euler.set(0.12, c.rotY, -0.06);
      _quat.setFromEuler(_euler);
      _v1.set(c.x, y, c.z);
      _v2.set(c.scale, c.scale * 1.15, c.scale);
      _mat4.compose(_v1, _quat, _v2);
      instCliff.setMatrixAt(i, _mat4);
    });
    instCliff.computeBoundingSphere();
    this.scene.add(instCliff);

    // 7. Crooked Cemetery Headstones
    const hsGeo = new THREE.BoxGeometry(0.68, 1.25, 0.16);
    hsGeo.translate(0, 0.62, 0);
    const instHs = new THREE.InstancedMesh(hsGeo, this.materials.stone, props.headstones.length);
    instHs.castShadow = !this.isSoftwareGl;
    instHs.receiveShadow = true;
    props.headstones.forEach((h, i) => {
      const y = groundHeightAt(h.x, h.z) - 0.06;
      _euler.set((i % 3 - 1) * 0.12, h.rotY, ((i * 7) % 5 - 2) * 0.06);
      _quat.setFromEuler(_euler);
      _v1.set(h.x, y, h.z);
      _v2.set(h.scale, h.scale, h.scale);
      _mat4.compose(_v1, _quat, _v2);
      instHs.setMatrixAt(i, _mat4);
    });
    instHs.computeBoundingSphere();
    this.scene.add(instHs);

    // 8. Interactables (5 Fuses, 3 Batteries, 2 Flares, 1 Generator target)
    this.buildInteractables();
  }

  private buildInteractables(): void {
    // Clear existing meshes if restarting
    for (const r of this.interactableRefs) {
      if (r.def.kind !== 'generator') this.scene.remove(r.group);
    }
    this.interactableRefs = [];

    const defs = createInitialInteractables();
    for (const def of defs) {
      if (def.kind === 'generator') {
        const dummy = new THREE.Group();
        dummy.position.set(def.x, groundHeightAt(def.x, def.z) + def.yOffset, def.z);
        this.interactableRefs.push({
          def,
          group: dummy,
          core: this.towerLamp,
          baseY: dummy.position.y,
        });
        continue;
      }

      const built = buildInteractableMesh(def.kind, this.materials);
      const baseY = groundHeightAt(def.x, def.z) + def.yOffset;
      built.group.position.set(def.x, baseY, def.z);
      this.scene.add(built.group);

      this.interactableRefs.push({
        def,
        group: built.group,
        core: built.core,
        baseY,
      });
    }
  }

  /**
   * Pure-GPU camera-aligned volumetric rain ribbon quads (replaces 1px WebGL ES LineSegments!).
   * Zero CPU buffer updates per frame: toroidal wrap, wind shear, velocity-stretched Gaussian streaks,
   * backlit flashlight tungsten scatter, warm lantern proximity glow & lightning flashes all run in GLSL!
   */
  private buildRainSystem(): THREE.Mesh {
    const count = this.isSoftwareGl ? 1050 : 2400;
    const baseGeo = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseGeo.index;
    geo.attributes.position = baseGeo.attributes.position;
    geo.attributes.uv = baseGeo.attributes.uv;
    geo.instanceCount = count;

    const seeds = new Float32Array(count * 3);
    const params = new Float32Array(count * 4); // x: speed, y: length, z: width, w: shell flag (0=near, 1=mid)
    for (let i = 0; i < count; i++) {
      const isNear = i < count * 0.45;
      const boxXZ = isNear ? 12.5 : 29.0;
      const boxY = isNear ? 9.5 : 17.0;
      seeds[i * 3] = Math.random() * boxXZ;
      seeds[i * 3 + 1] = Math.random() * boxY;
      seeds[i * 3 + 2] = Math.random() * boxXZ;
      const spd = (isNear ? 21.5 : 18.0) + Math.random() * 4.5;
      params[i * 4] = spd;
      params[i * 4 + 1] = (isNear ? 0.78 : 1.18) + Math.random() * 0.42; // sleek realistic motion-blur streak length
      params[i * 4 + 2] = isNear ? 0.011 : 0.0145; // fine delicate rain ribbon width readable on mobile!
      params[i * 4 + 3] = isNear ? 0.0 : 1.0;
    }
    geo.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(seeds, 3));
    geo.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 4));
    baseGeo.dispose();

    const cabinVecs = CABIN_SPECS.map((c) => new THREE.Vector4(c.x, c.z, Math.cos(c.rotY), Math.sin(c.rotY)));

    this.rainMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFlash: { value: 0 },
        uCamPos: { value: new THREE.Vector3() },
        uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
        uLightOn: { value: 1 },
        uCabins: { value: cabinVecs },
        uCabinBox: {
          value: new THREE.Vector4(
            CABIN_DIM.centerX - 1.15,
            CABIN_DIM.halfW + 1.55,
            CABIN_DIM.halfD + 0.5,
            CABIN_DIM.floorY + CABIN_DIM.wallHeight + 1.4
          ),
        },
      },
      vertexShader: `
        attribute vec3 aSeedPos;
        attribute vec4 aParam;
        uniform float uTime;
        uniform vec3 uCamPos;
        uniform vec3 uCamFwd;
        uniform float uLightOn;
        uniform vec4 uCabins[4];
        uniform vec4 uCabinBox;
        varying vec2 vUv;
        varying float vBeam;
        varying float vDist;
        varying float vShell;
        varying float vLantern;
        varying float vIndoor;
        void main() {
          vUv = uv;
          float spd = aParam.x;
          float len = aParam.y;
          float wid = aParam.z;
          vShell = aParam.w;

          // Nested toroidal volume sizes: tight near-field shell + wide storm curtain
          vec3 boxSz = mix(vec3(12.5, 9.5, 12.5), vec3(29.0, 17.0, 29.0), vShell);

          // Gusting storm wind trajectory (~10° slanted rain sheet)
          float gustX = -3.4 - sin(uTime * 0.72) * 1.45;
          float gustZ = -1.6 - cos(uTime * 0.56) * 0.85;

          // Infinite toroidal wrap around player camera (100% GPU!)
          vec3 adv = aSeedPos + vec3(gustX * uTime * 0.75, -uTime * spd, gustZ * uTime * 0.75);
          vec3 rel = mod(adv - uCamPos + boxSz * 0.5, boxSz) - boxSz * 0.5;
          vec3 headPos = uCamPos + rel;

          vec3 fallDir = normalize(vec3(gustX, -spd, gustZ));
          vec3 toCam = uCamPos - headPos;
          vDist = length(toCam);
          vec3 side = normalize(cross(fallDir, toCam / max(vDist, 0.001)));

          // Expand sleek ribbon billboard perpendicular to velocity & view ray
          vec3 wp = headPos - fallDir * (uv.y * len) + side * (position.x * wid * (0.9 + vDist * 0.042));

          // Keep cabin interiors & covered porches completely dry!
          vIndoor = 0.0;
          for (int i = 0; i < 4; i++) {
            vec2 d = wp.xz - uCabins[i].xy;
            float c = uCabins[i].z;
            float s = uCabins[i].w;
            float lx = d.x * c - d.y * s;
            float lz = d.x * s + d.y * c;
            if (abs(lx - uCabinBox.x) < uCabinBox.y && abs(lz) < uCabinBox.z) {
              vIndoor = 1.0;
            }
          }

          // Subtle flashlight volumetric backlight scattering
          vec3 dirFromCam = (wp - uCamPos) / max(length(wp - uCamPos), 0.001);
          float cone = smoothstep(0.84, 0.975, dot(dirFromCam, uCamFwd));
          vBeam = cone * smoothstep(16.0, 2.0, vDist) * smoothstep(0.6, 1.4, vDist) * uLightOn;

          // Warm scatter near Iron Gate oil lanterns
          float lDistL = length(wp - vec3(-4.5, 2.3, 30.0));
          float lDistR = length(wp - vec3(4.5, 2.3, 30.0));
          vLantern = smoothstep(8.0, 1.0, min(lDistL, lDistR));

          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        varying float vBeam;
        varying float vDist;
        varying float vShell;
        varying float vLantern;
        varying float vIndoor;
        uniform float uFlash;
        void main() {
          if (vIndoor > 0.5) discard;
          // Soft Gaussian horizontal profile + falling head bead (uv.y=0 bottom head, uv.y=1 tail)
          float horiz = exp(-pow((vUv.x - 0.5) * 4.2, 2.0));
          float vert = smoothstep(1.0, 0.1, vUv.y) * smoothstep(0.0, 0.05, vUv.y);
          float bead = exp(-pow((vUv.y - 0.07) * 16.0, 2.0)) * 0.45;
          float shape = horiz * (vert + bead);

          float nearFade = smoothstep(0.55, 1.65, vDist);
          float farLimit = mix(7.2, 16.5, vShell);
          float farFade = smoothstep(farLimit, 2.2, vDist);
          float baseAlpha = shape * nearFade * farFade * mix(0.32, 0.22, vShell);

          vec3 baseCol = vec3(0.66, 0.78, 0.95);
          vec3 beamCol = vec3(1.0, 0.89, 0.68) * vBeam * 0.52;
          vec3 lanternCol = vec3(1.0, 0.68, 0.34) * vLantern * 0.45;
          vec3 flashCol = vec3(0.90, 0.95, 1.0) * uFlash * 0.55;

          vec3 col = baseCol * baseAlpha + (beamCol + lanternCol + flashCol) * shape * nearFade;
          float alpha = clamp(baseAlpha + (vBeam * 0.34 + vLantern * 0.24 + uFlash * 0.26) * shape * nearFade, 0.0, 0.68);
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, this.rainMat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  /** Delicate vertical micro crown water splashes popping strictly inside wet paths & puddles (zero giant white donuts!) */
  private buildSplashSystem(): void {
    const count = this.isSoftwareGl ? 36 : 84;
    const geo = new THREE.PlaneGeometry(0.16, 0.14);
    geo.translate(0, 0.065, 0); // anchored right at terrain surface
    const mat = new THREE.MeshBasicMaterial({
      map: this.textures.splashRing,
      color: 0xb8cfe8,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.splashMesh = new THREE.InstancedMesh(geo, mat, count);
    this.splashMesh.frustumCulled = false;
    this.splashes = [];
    for (let i = 0; i < count; i++) {
      this.splashes.push({
        x: this.px + (Math.random() - 0.5) * 18,
        z: this.pz + (Math.random() - 0.5) * 18,
        t: Math.random(),
        speed: 3.6 + Math.random() * 2.2, // snappy 0.18s–0.28s real water crown lifetime!
        scale: 0.72 + Math.random() * 0.65,
        yaw: Math.random() * Math.PI,
      });
    }
    this.scene.add(this.splashMesh);
  }

  private buildDustMotes(): THREE.Points {
    const count = 90;
    this.dustPositions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.dustPositions[i * 3] = (Math.random() - 0.5) * 32;
      this.dustPositions[i * 3 + 1] = 0.6 + Math.random() * 4.5;
      this.dustPositions[i * 3 + 2] = (Math.random() - 0.5) * 32;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    const mat = new THREE.PointsMaterial({
      map: this.textures.spark,
      color: 0xc2d4eb,
      size: 0.16,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.scene.add(pts);
    return pts;
  }

  private buildFogSheets(): void {
    const geo = new THREE.PlaneGeometry(24, 24);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: this.textures.fogCloud,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const coords = [
      [0, 18],
      [-12, 4],
      [14, -4],
      [-26, 2],
      [-2, -22],
      [20, -18],
      [-22, -24],
      [6, -12],
    ];
    coords.forEach(([x, z], i) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, groundHeightAt(x, z) + 0.55 + (i % 2) * 0.35, z);
      m.rotation.z = i * 0.9;
      this.scene.add(m);
      this.fogSheets.push({ mesh: m, baseX: x, baseZ: z, speed: 0.18 + (i % 3) * 0.06, phase: i * 1.4 });
    });
  }

  private buildFlarePool(): void {
    const bodyGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.24, 10);
    const capGeo = new THREE.CylinderGeometry(0.025, 0.024, 0.032, 10);
    const tipGeo = new THREE.SphereGeometry(0.02, 8, 8);
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffe6cc });
    const glowMat = new THREE.SpriteMaterial({
      map: this.textures.spark,
      color: 0xff3b22,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });

    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, this.materials.flareBody);
      body.rotation.z = Math.PI / 2;
      const cap = new THREE.Mesh(capGeo, this.materials.rustIron);
      cap.rotation.z = Math.PI / 2;
      cap.position.x = 0.115;
      const tip = new THREE.Mesh(tipGeo, coreMat);
      tip.position.x = 0.132;
      const glow = new THREE.Sprite(glowMat);
      glow.position.x = 0.138;
      glow.scale.set(0.48, 0.48, 1);
      g.add(body, cap, tip, glow);
      g.userData.glow = glow;
      g.visible = false;
      const light = new THREE.PointLight(0xff3824, 0, 20, 1.75);
      light.position.x = 0.138;
      g.add(light);
      this.scene.add(g);
      this.flarePool.push({
        mesh: g,
        light,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 16,
        active: false,
      });
    }
  }

  private spawnEnemies(): void {
    for (const e of this.enemies) this.scene.remove(e.model.root);
    this.enemies = [];

    const defs: Array<{
      id: string;
      archetype: EnemyArchetype;
      homeX: number;
      homeZ: number;
      waypoints: Array<{ x: number; z: number }>;
    }> = [
      {
        id: 'stalker-1',
        archetype: 'stalker',
        homeX: -6,
        homeZ: -14,
        waypoints: [
          { x: -6, z: -14 },
          { x: 6, z: -8 },
          { x: 14, z: 4 },
          { x: 4, z: 12 },
          { x: -16, z: 6 },
        ],
      },
      {
        id: 'hound-1',
        archetype: 'hound',
        homeX: 16,
        homeZ: -10,
        waypoints: [
          { x: 16, z: -10 },
          { x: 24, z: 6 },
          { x: 12, z: -22 },
          { x: 4, z: -12 },
        ],
      },
      {
        id: 'sentinel-1',
        archetype: 'sentinel',
        homeX: -24,
        homeZ: -20,
        waypoints: [
          { x: -24, z: -20 },
          { x: -26, z: 0 },
          { x: -12, z: -22 },
        ],
      },
    ];

    for (const d of defs) {
      const model = buildCreatureModel(d.archetype, this.materials);
      const y = groundHeightAt(d.homeX, d.homeZ);
      model.root.position.set(d.homeX, y, d.homeZ);
      this.scene.add(model.root);
      this.enemies.push({
        id: d.id,
        archetype: d.archetype,
        model,
        x: d.homeX,
        z: d.homeZ,
        yaw: 0,
        speed: 0,
        state: 'patrol',
        stateTimer: 0,
        gaitPhase: Math.random() * Math.PI * 2,
        waypoints: d.waypoints,
        wpIdx: 0,
        blindExposure: 0,
        homeX: d.homeX,
        homeZ: d.homeZ,
      });
    }
  }

  // --- Public API for React Shell & Touch Controls ---

  public startGame(): void {
    this.audio.unlock();
    this.resetRunState();
    this.phase = 'playing';
    document.body.dataset.state = 'playing';
    this.audio.setPaused(false);
    this.showHint('Encuentra los 5 fusibles para activar la torre de radio', 5.0);
    this.emitHud();
  }

  public restartGame(): void {
    this.startGame();
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      document.body.dataset.state = 'paused';
      this.audio.setPaused(true);
      this.clearHeldInputs();
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      document.body.dataset.state = 'playing';
      this.audio.setPaused(false);
      this.emitHud();
    }
  }

  public returnToTitle(): void {
    this.phase = 'title';
    document.body.dataset.state = 'title';
    this.audio.setPaused(true);
    this.clearHeldInputs();
    this.resetRunState();
    this.emitHud();
  }

  public setTouchMove(x: number, y: number): void {
    this.touch.moveX = x;
    this.touch.moveY = y;
  }

  public addLookDelta(dx: number, dy: number): void {
    if (this.phase !== 'playing') return;
    this.touch.lookDeltaX += dx;
    this.touch.lookDeltaY += dy;
  }

  public setSprintHeld(held: boolean): void {
    this.touch.sprintHeld = held;
  }

  public toggleCrouch(): void {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    this.crouching = !this.crouching;
    this.emitHud();
  }

  public toggleFlashlight(): void {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (!this.flashlightOn && this.battery <= 2) {
      this.showHint('Batería agotada — espera recarga o busca pilas', 2.4);
      return;
    }
    this.flashlightOn = !this.flashlightOn;
    this.flashlightFlickTimer = 1.0;
    this.audio.playFlashlightClick(this.flashlightOn);
    this.emitHud();
  }

  public setInteractHeld(held: boolean): void {
    this.touch.interactHeld = held;
    if (held && this.phase === 'playing') {
      this.audio.unlock();
      this.tryInstantPickup();
    }
  }

  public throwFlare(): void {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (this.flaresLeft <= 0) {
      this.showHint('Sin bengalas disponibles', 2.0);
      return;
    }
    this.flareThrowTimer = 1.0;
    const slot = this.flarePool.find((f) => !f.active) || this.flarePool[0];
    this.flaresLeft--;
    slot.active = true;
    slot.life = 0;
    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    // Spawn realistically ahead and to the left hand of the protagonist
    slot.x = this.px + fwdX * 0.85 - rightX * 0.34;
    slot.y = this.py + (this.crouching ? 1.05 : 1.52);
    slot.z = this.pz + fwdZ * 0.85 - rightZ * 0.34;
    slot.vx = fwdX * 11.2;
    slot.vy = 3.5 + Math.sin(this.pitch) * 3.4;
    slot.vz = fwdZ * 11.2;
    slot.mesh.position.set(slot.x, slot.y, slot.z);
    slot.mesh.rotation.set(0.18, this.yaw + 0.4, 0.22);
    slot.mesh.visible = true;
    slot.light.intensity = 10;
    this.audio.playFlareThrow();
    this.showHint('Bengala lanzada — distrae a las criaturas', 2.2);
    this.emitHud();
  }

  public updateSettings(partial: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...partial };
    if (partial.muted !== undefined) {
      this.audio.setMuted(partial.muted);
    }
    if (partial.quality !== undefined && !this.isSoftwareGl) {
      this.renderer.setPixelRatio(
        Math.min(window.devicePixelRatio || 1, this.settings.quality === 'high' ? 1.8 : 1.2)
      );
    }
    this.onSettingsSync?.({ ...this.settings });
  }

  private resetRunState(): void {
    this.px = SPAWN_POINT.x;
    this.pz = SPAWN_POINT.z;
    this.py = walkHeightAt(this.px, this.pz);
    this.yaw = SPAWN_POINT.yaw;
    this.pitch = 0;
    this.targetYaw = SPAWN_POINT.yaw;
    this.targetPitch = 0;
    this.vx = 0;
    this.vz = 0;
    this.eyeHeight = STAND_EYE_HEIGHT;
    this.camCurDist = 3.0;
    this.flareThrowTimer = 0;
    this.flashlightFlickTimer = 0;
    this.health = this.maxHealth;
    this.damageTaken = 0;
    this.stamina = 100;
    this.battery = 100;
    this.flashlightOn = true;
    this.crouching = false;
    this.sprinting = false;
    this.flaresLeft = 2;
    this.fusesCollected = 0;
    this.generatorActive = false;
    this.generatorProgress = 0;
    this.elapsedSec = 0;
    this.invulnTimer = 0;
    this.hurtFlash = 0;
    this.hitstopTimer = 0;
    this.trauma = 0;
    this.threatLevel = 0;
    this.bobDist = 0;
    this.lastStepDist = 0;

    for (const f of this.flarePool) {
      f.active = false;
      f.mesh.visible = false;
      f.light.intensity = 0;
    }

    this.towerLamp.material = this.materials.beaconRed;
    this.buildInteractables();
    this.spawnEnemies();
    this.clearHeldInputs();
  }

  private clearHeldInputs(): void {
    this.keysHeld.clear();
    this.touch.moveX = 0;
    this.touch.moveY = 0;
    this.touch.lookDeltaX = 0;
    this.touch.lookDeltaY = 0;
    this.touch.sprintHeld = false;
    this.touch.interactHeld = false;
  }

  private showHint(msg: string, duration = 2.8): void {
    this.hintMessage = msg;
    this.hintTimer = duration;
  }

  // --- Minimal keyboard fallback for desktop/automated checks (UI remains 100% touch-first) ---
  private handleKeyDown = (e: KeyboardEvent): void => {
    const k = e.code;
    if (this.phase === 'title' && (k === 'Enter' || k === 'Space')) {
      e.preventDefault();
      this.startGame();
      return;
    }
    if (k === 'Escape' || k === 'KeyP') {
      if (this.phase === 'playing' || this.phase === 'paused') {
        e.preventDefault();
        this.togglePause();
      }
      return;
    }
    if (this.phase !== 'playing') return;
    if (k === 'KeyF' && !e.repeat) this.toggleFlashlight();
    if (k === 'KeyC' && !e.repeat) this.toggleCrouch();
    if (k === 'KeyG' && !e.repeat) this.throwFlare();
    if (k === 'KeyE' && !e.repeat) this.tryInstantPickup();
    if (k === 'KeyM' && !e.repeat) this.updateSettings({ muted: !this.settings.muted });
    this.keysHeld.add(k);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keysHeld.delete(e.code);
  };

  private handleBlur = (): void => {
    this.clearHeldInputs();
  };

  private handleResize(): void {
    if (this.disposed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private findNearestInteractable(): InteractableRef | null {
    let best: InteractableRef | null = null;
    let bestDist = 3.2;
    for (const r of this.interactableRefs) {
      if (r.def.collected) continue;
      if (r.def.kind === 'generator' && this.generatorActive) continue;
      const d = Math.hypot(r.def.x - this.px, r.def.z - this.pz);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    return best;
  }

  private tryInstantPickup(): void {
    const target = this.findNearestInteractable();
    if (!target) return;
    if (target.def.kind === 'generator') {
      if (this.fusesCollected < TOTAL_FUSES) {
        this.showHint(`Faltan ${TOTAL_FUSES - this.fusesCollected} fusibles para encender el generador`, 2.6);
      }
      return;
    }
    target.def.collected = true;
    target.group.visible = false;
    if (target.def.kind === 'fuse') {
      this.fusesCollected++;
      this.audio.playPickup('fuse');
      if (this.fusesCollected >= TOTAL_FUSES) {
        this.showHint('Todos los fusibles listos — regresa a la Torre de Radio', 4.5);
      } else {
        this.showHint(`Fusible recuperado (${this.fusesCollected}/${TOTAL_FUSES})`, 2.6);
      }
    } else if (target.def.kind === 'battery') {
      this.battery = Math.min(100, this.battery + 60);
      this.audio.playPickup('battery');
      this.showHint('Batería +60%', 2.0);
    } else if (target.def.kind === 'flare') {
      this.flaresLeft++;
      this.audio.playPickup('flare');
      this.showHint('Bengala +1', 2.0);
    }
    this.emitHud();
  }

  // --- Main Fixed-Clamped Loop ---
  private tick = (nowMs: number): void => {
    if (this.disposed) return;

    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    this.lastFrameMs = nowMs;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    this.updateAtmosphere(dt);

    if (this.phase === 'title') {
      this.updateTitleTour(dt);
    } else if (this.phase === 'playing') {
      if (this.hitstopTimer > 0) {
        this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
        this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.4);
        this.trauma = Math.max(0, this.trauma - dt * 1.9);
        this.updateCameraRig(dt);
      } else {
        this.updateGameplay(dt);
      }
    }

    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) {
      this.scheduleAfterDraw();
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private scheduleAfterDraw(): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(() => this.tick(performance.now()), 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(() => this.tick(performance.now()), 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private updateTitleTour(dt: number): void {
    this.titleTourTime += dt * 0.16;
    const t = this.titleTourTime;
    const gy = groundHeightAt(SPAWN_POINT.x, SPAWN_POINT.z);
    // Frame the detailed 3rd-person protagonist standing in the rain outside the Iron Gate!
    updateProtagonistAnimation(this.playerRig, {
      vx: 0,
      vz: 0,
      yaw: Math.sin(t * 0.55) * 0.24,
      pitch: 0.04,
      crouching: false,
      sprinting: false,
      bobDist: 0,
      time: this.clockTime,
      dt,
      flashlightOn: true,
      hurtFlash: 0,
      slopeX: 0,
      slopeZ: 0,
      groundY: gy,
      posX: SPAWN_POINT.x,
      posZ: SPAWN_POINT.z,
      flareThrowTimer: 0,
      flashlightFlickTimer: 0,
      flaresLeft: 2,
      battery: 100,
    });
    this.playerRig.root.updateMatrixWorld(true);
    this.playerRig.flashlightAnchor.getWorldPosition(_v1);
    const fTargetX = SPAWN_POINT.x - Math.sin(Math.sin(t * 0.55) * 0.24) * 18;
    const fTargetY = gy + 1.68;
    const fTargetZ = SPAWN_POINT.z - 20;
    // Offset SpotLight ahead of gloved hand so sleeve/backpack never blow out chalk white
    _v2.set(fTargetX - _v1.x, fTargetY - _v1.y, fTargetZ - _v1.z).normalize();
    this.flashlight.position.copy(_v1).addScaledVector(_v2, 0.36);
    this.flashlight.intensity = 32;
    this.volumetricCone.visible = true;
    this.volumetricMat.uniforms.uIntensity.value = 0.15;
    this.flashlightTarget.position.set(fTargetX, fTargetY, fTargetZ);

    // Frame protagonist heroically slightly left of center so UMBRA & JUGAR float cleanly beside him!
    const camX = Math.sin(t * 0.65) * 2.2 + 2.35;
    const camZ = SPAWN_POINT.z + 3.25 + Math.cos(t * 0.45) * 0.55;
    const camY = groundHeightAt(camX, camZ) + 1.65 + Math.sin(t * 1.1) * 0.08;
    this.camera.position.set(camX, camY, camZ);
    _v2.set(SPAWN_POINT.x + 0.85, gy + 1.32, SPAWN_POINT.z - 1.2);
    this.camera.lookAt(_v2);

    // Gentle sway of iron gates & lanterns
    this.gateLeft.rotation.y = 0.85 + Math.sin(this.clockTime * 0.45) * 0.04;
    this.gateRight.rotation.y = -1.12 - Math.cos(this.clockTime * 0.38) * 0.05;
  }

  private updateAtmosphere(dt: number): void {
    this.clockTime += dt;
    this.skyMat.uniforms.uTime.value = this.clockTime;
    if (this.terrainMatRef?.userData?.uTime) {
      this.terrainMatRef.userData.uTime.value = this.clockTime;
    }
    if (this.materials.pineNeedles.userData?.uTime) {
      this.materials.pineNeedles.userData.uTime.value = this.clockTime;
    }
    if (this.materials.fernMat.userData?.uTime) {
      this.materials.fernMat.userData.uTime.value = this.clockTime;
    }

    // Dynamic storm lightning flash, bolt azimuth & delayed thunder rumble
    this.lightningTimer -= dt;
    if (this.lightningTimer <= 0) {
      this.lightningFlash = 1.0;
      this.lightningSeed = Math.random();
      this.skyMat.uniforms.uBoltSeed.value = this.lightningSeed;
      this.lightningTimer = 14 + Math.random() * 14;
      this.thunderDelay = 0.45 + Math.random() * 1.1;
    }
    if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 2.5);
      // Realistic subtle double-flicker discharge curve
      const pulse = this.lightningFlash * (0.78 + 0.22 * Math.sin(this.clockTime * 68));
      this.moonLight.intensity = 1.38 + pulse * 5.8;
      this.hemiLight.intensity = 0.62 + pulse * 1.75;
      this.skyMat.uniforms.uFlash.value = pulse;
      if (this.rainMat) this.rainMat.uniforms.uFlash.value = pulse;
    } else {
      this.moonLight.intensity = 1.38;
      this.hemiLight.intensity = 0.62;
      this.skyMat.uniforms.uFlash.value = 0;
      if (this.rainMat) this.rainMat.uniforms.uFlash.value = 0;
    }

    if (this.thunderDelay > 0) {
      this.thunderDelay -= dt;
      if (this.thunderDelay <= 0 && this.phase === 'playing') {
        this.audio.playThunder();
        this.trauma = Math.min(1, this.trauma + 0.14);
      }
    }

    // Aviation beacon blink on Radio Tower
    const blinkOn = Math.sin(this.clockTime * 3.1) > 0.35;
    this.towerBeacon.material = blinkOn ? this.materials.beaconRed : this.materials.beaconOff;
    if (this.generatorActive) {
      this.genFlywheel.rotation.z += dt * 16;
      this.towerLamp.material = this.materials.batteryBody;
    }

    // Swaying oil lanterns with organic flame flicker
    for (const l of this.lanterns) {
      l.pivot.rotation.z = Math.sin(this.clockTime * 1.35 + l.phase) * 0.095;
      if (l.light) {
        const flicker =
          0.86 +
          Math.sin(this.clockTime * 9.5 + l.phase) * 0.09 +
          Math.cos(this.clockTime * 17.2 + l.phase * 2) * 0.05;
        l.light.intensity = l.baseIntensity * flicker;
      }
    }

    // Animate 4 sculpted cabins (swaying ceiling lanterns, pulsing embers, nearest-2 active hearth lights)
    if (this.cabinsBundle) {
      const cabins = this.cabinsBundle.cabins;
      let nearestA = -1;
      let nearestB = -1;
      let distA = Infinity;
      let distB = Infinity;
      for (let i = 0; i < cabins.length; i++) {
        const spec = cabins[i].spec;
        const dSq = (spec.x - this.px) * (spec.x - this.px) + (spec.z - this.pz) * (spec.z - this.pz);
        if (dSq < distA) {
          distB = distA;
          nearestB = nearestA;
          distA = dSq;
          nearestA = i;
        } else if (dSq < distB) {
          distB = dSq;
          nearestB = i;
        }
      }
      for (let i = 0; i < cabins.length; i++) {
        const cb = cabins[i];
        cb.ceilingLanternPivot.rotation.z = Math.sin(this.clockTime * 1.15 + cb.phase) * 0.065;
        cb.ceilingLanternPivot.rotation.x = Math.cos(this.clockTime * 0.85 + cb.phase * 1.3) * 0.032;
        const flicker =
          0.86 +
          Math.sin(this.clockTime * 8.4 + cb.phase) * 0.09 +
          Math.cos(this.clockTime * 15.6 + cb.phase * 2.1) * 0.05;
        const emMat = cb.emberMesh.material as THREE.MeshStandardMaterial;
        if (emMat && 'emissiveIntensity' in emMat) {
          emMat.emissiveIntensity = 1.65 * flicker;
        }
        const active = i === nearestA || i === nearestB;
        cb.emberLight.intensity = active ? cb.baseEmberIntensity * flicker : 0;
        if (cb.tableLampMesh) {
          const lampScale = 0.92 + Math.sin(this.clockTime * 12.2 + cb.phase) * 0.08;
          cb.tableLampMesh.scale.set(lampScale, lampScale * 1.05, lampScale);
        }
      }
    }

    // Pure-GPU volumetric rain uniforms (zero per-frame CPU vertex writes!)
    const cx = this.camera.position.x;
    const cy = this.camera.position.y;
    const cz = this.camera.position.z;
    if (this.rainMat) {
      this.rainMat.uniforms.uTime.value = this.clockTime;
      this.rainMat.uniforms.uCamPos.value.copy(this.camera.position);
      _v2.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.rainMat.uniforms.uCamFwd.value.copy(_v2);
      this.rainMat.uniforms.uLightOn.value = this.flashlightOn ? 1.0 : 0.0;
    }

    // Animated snappy vertical water crown micro-splashes strictly on wet outdoor ground/puddles around player
    if (this.splashMesh) {
      for (let i = 0; i < this.splashes.length; i++) {
        const s = this.splashes[i];
        s.t += dt * s.speed;
        if (s.t >= 1) {
          s.t -= 1;
          // Bias splashes onto wet outdoor paths & puddle zones near the player camera
          const ang = Math.random() * Math.PI * 2;
          const dist = 1.4 + Math.random() * 12.5;
          s.x = cx + Math.cos(ang) * dist;
          s.z = cz + Math.sin(ang) * dist;
          s.yaw = Math.atan2(cx - s.x, cz - s.z);
        }
        if (surfaceTypeAt(s.x, s.z) === 'wood') {
          _mat4.makeScale(0, 0, 0);
          this.splashMesh.setMatrixAt(i, _mat4);
          continue;
        }
        const sy = groundHeightAt(s.x, s.z) + 0.008;
        const arcH = Math.sin(s.t * Math.PI); // springs upward fast then drops back
        const scX = s.scale * (0.45 + s.t * 0.95);
        const scY = s.scale * (0.2 + arcH * 1.15);
        _v1.set(s.x, sy, s.z);
        _euler.set(0, s.yaw, 0);
        _quat.setFromEuler(_euler);
        _v2.set(scX, scY, 1);
        _mat4.compose(_v1, _quat, _v2);
        this.splashMesh.setMatrixAt(i, _mat4);
      }
      this.splashMesh.instanceMatrix.needsUpdate = true;
    }

    // Floating dust / spore motes
    const dp = this.dustPositions;
    for (let i = 0; i < dp.length; i += 3) {
      dp[i] += Math.sin(this.clockTime * 0.5 + i) * 0.18 * dt;
      dp[i + 1] += Math.cos(this.clockTime * 0.4 + i * 0.7) * 0.12 * dt;
      if (Math.hypot(dp[i] - cx, dp[i + 2] - cz) > 18) {
        dp[i] = cx + (Math.random() - 0.5) * 28;
        dp[i + 1] = groundHeightAt(dp[i], cz) + 0.8 + Math.random() * 3.8;
        dp[i + 2] = cz + (Math.random() - 0.5) * 28;
      }
    }
    this.dustPoints.geometry.attributes.position.needsUpdate = true;

    // Ground fog sheets gently gliding
    for (const fs of this.fogSheets) {
      fs.mesh.position.x = fs.baseX + Math.sin(this.clockTime * fs.speed + fs.phase) * 3.2;
      fs.mesh.position.z = fs.baseZ + Math.cos(this.clockTime * fs.speed * 0.8 + fs.phase) * 2.4;
      fs.mesh.rotation.y += dt * 0.04;
    }

    // Floating pulse on uncollected relics
    for (const r of this.interactableRefs) {
      if (r.def.collected || r.def.kind === 'generator') continue;
      r.group.position.y = r.baseY + Math.sin(this.clockTime * 2.2 + r.def.x) * 0.11;
      r.group.rotation.y += dt * 0.85;
    }

    // Volumetric beam shader timer
    this.volumetricMat.uniforms.uTime.value = this.clockTime;
  }

  private updateGameplay(dt: number): void {
    this.elapsedSec += dt;
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.6);
    this.trauma = Math.max(0, this.trauma - dt * 1.85);
    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) this.hintMessage = null;
    }

    // 1. Combine Touch Look + Keyboard Look
    const sens = 0.0042 * this.settings.sensitivity;
    this.targetYaw -= this.touch.lookDeltaX * sens;
    this.targetPitch = Math.max(-1.15, Math.min(1.15, this.targetPitch - this.touch.lookDeltaY * sens));
    this.touch.lookDeltaX = 0;
    this.touch.lookDeltaY = 0;

    if (this.keysHeld.has('ArrowLeft')) this.targetYaw += dt * 1.9;
    if (this.keysHeld.has('ArrowRight')) this.targetYaw -= dt * 1.9;

    const lookDamp = 1 - Math.exp(-18 * dt);
    this.yaw += (this.targetYaw - this.yaw) * lookDamp;
    this.pitch += (this.targetPitch - this.pitch) * lookDamp;

    // 2. Movement vector (Touch Joystick + WASD fallback)
    let moveX = this.touch.moveX;
    let moveY = this.touch.moveY;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) moveY += 1;
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) moveY -= 1;
    if (this.keysHeld.has('KeyD')) moveX += 1;
    if (this.keysHeld.has('KeyA')) moveX -= 1;

    const mag = Math.hypot(moveX, moveY);
    if (mag > 1) {
      moveX /= mag;
      moveY /= mag;
    }

    const wantsSprint = (this.touch.sprintHeld || this.keysHeld.has('ShiftLeft')) && mag > 0.25 && !this.crouching;
    this.sprinting = wantsSprint && this.stamina > 3;

    if (this.sprinting) {
      this.stamina = Math.max(0, this.stamina - dt * 22);
    } else {
      const regen = mag > 0.15 ? 10 : 18;
      this.stamina = Math.min(100, this.stamina + dt * regen);
    }

    // Move speed calibrated for atmospheric open-world tension
    const baseSpeed = this.crouching ? 2.55 : this.sprinting ? 6.8 : 4.25;
    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const desiredVx = (fwdX * moveY + rightX * moveX) * baseSpeed;
    const desiredVz = (fwdZ * moveY + rightZ * moveX) * baseSpeed;
    const accel = 1 - Math.exp(-11 * dt);
    this.vx += (desiredVx - this.vx) * accel;
    this.vz += (desiredVz - this.vz) * accel;

    // Resolve sliding collisions smoothly against trees, rocks, walls, fences, and valley cliffs
    const nextPos = resolveCollisions(
      this.px + this.vx * dt,
      this.pz + this.vz * dt,
      PLAYER_RADIUS,
      this.circles,
      this.obbs
    );
    const moved = Math.hypot(nextPos.x - this.px, nextPos.z - this.pz);
    this.px = nextPos.x;
    this.pz = nextPos.z;
    this.py = walkHeightAt(this.px, this.pz);

    // Distance-synced head bob & surface footsteps (zero skating!)
    this.bobDist += moved;
    const stepSpacing = this.crouching ? 1.45 : this.sprinting ? 1.95 : 1.7;
    if (this.bobDist - this.lastStepDist >= stepSpacing && moved > 0.008) {
      this.lastStepDist = this.bobDist;
      const surf = surfaceTypeAt(this.px, this.pz);
      this.audio.playFootstep(surf, this.sprinting, this.crouching);
    }

    // 3. Flashlight battery management (slow dynamo recharge when OFF so player is never softlocked!)
    if (this.flashlightOn) {
      this.battery = Math.max(0, this.battery - dt * 1.45);
      if (this.battery <= 0.1) {
        this.flashlightOn = false;
        this.audio.playFlashlightClick(false);
        this.showHint('Linterna agotada — recargando dinamo...', 2.4);
      }
    } else {
      this.battery = Math.min(100, this.battery + dt * 3.2);
    }

    // 4. Generator activation hold
    const nearest = this.findNearestInteractable();
    if (
      nearest?.def.kind === 'generator' &&
      this.fusesCollected >= TOTAL_FUSES &&
      (this.touch.interactHeld || this.keysHeld.has('KeyE'))
    ) {
      this.generatorProgress = Math.min(1, this.generatorProgress + dt * 0.45);
      this.trauma = Math.max(this.trauma, 0.08 + this.generatorProgress * 0.16);
      if (this.generatorProgress >= 1) {
        this.generatorActive = true;
        this.phase = 'victory';
        document.body.dataset.state = 'gameover';
        this.audio.playVictory();
        this.emitHud();
        return;
      }
    } else {
      this.generatorProgress = Math.max(0, this.generatorProgress - dt * 0.5);
    }

    // 5. Update thrown flares physics
    this.updateFlares(dt);

    // 6. Update articulated horror entities & AI
    this.updateEnemies(dt);

    // 7. Follow shadow frustum with player position for razor-sharp shadows everywhere!
    this.moonLight.position.set(this.px - 28, 44, this.pz - 36);
    this.moonLight.target.position.set(this.px, this.py, this.pz);

    // 8. Camera rig & flashlight inertia
    this.updateCameraRig(dt);

    // 9. Heartbeat & threat audio
    this.audio.setThreat(this.threatLevel);
    if (this.threatLevel > 0.25 || this.health < 45) {
      this.heartbeatTimer -= dt;
      if (this.heartbeatTimer <= 0) {
        const urgency = Math.max(this.threatLevel, 1 - this.health / 100);
        this.audio.playHeartbeat(0.35 + urgency * 0.65);
        this.heartbeatTimer = Math.max(0.42, 1.25 - urgency * 0.78);
      }
    }

    // 10. Throttled HUD snapshot update (<= 12Hz)
    this.hudThrottleTimer += dt;
    if (this.hudThrottleTimer >= 0.085) {
      this.hudThrottleTimer = 0;
      this.emitHud();
    }
  }

  private updateCameraRig(dt: number): void {
    // Advance one-shot protagonist gesture timers
    if (this.flareThrowTimer > 0) this.flareThrowTimer = Math.max(0, this.flareThrowTimer - dt * 2.1);
    if (this.flashlightFlickTimer > 0) this.flashlightFlickTimer = Math.max(0, this.flashlightFlickTimer - dt * 5.2);

    const targetEye = this.crouching ? CROUCH_EYE_HEIGHT : STAND_EYE_HEIGHT;
    this.eyeHeight += (targetEye - this.eyeHeight) * (1 - Math.exp(-10 * dt));

    // Update full articulated third-person protagonist BEFORE placing light & camera
    const slopeEps = 0.35;
    const sx = (groundHeightAt(this.px - slopeEps, this.pz) - groundHeightAt(this.px + slopeEps, this.pz)) / (slopeEps * 2);
    const sz = (groundHeightAt(this.px, this.pz - slopeEps) - groundHeightAt(this.px, this.pz + slopeEps)) / (slopeEps * 2);

    updateProtagonistAnimation(this.playerRig, {
      vx: this.vx,
      vz: this.vz,
      yaw: this.yaw,
      pitch: this.pitch,
      crouching: this.crouching,
      sprinting: this.sprinting,
      bobDist: this.bobDist,
      time: this.clockTime,
      dt,
      flashlightOn: this.flashlightOn,
      hurtFlash: this.hurtFlash,
      slopeX: sx,
      slopeZ: sz,
      groundY: this.py,
      posX: this.px,
      posZ: this.pz,
      flareThrowTimer: this.flareThrowTimer,
      flashlightFlickTimer: this.flashlightFlickTimer,
      flaresLeft: this.flaresLeft,
      battery: this.battery,
    });
    this.playerRig.root.updateMatrixWorld(true);

    // Over-the-shoulder survival horror camera geometry (responsive on portrait phones & desktop!)
    const isPortrait = this.camera.aspect < 0.85;
    const shoulderOffset = isPortrait ? 0.34 : 0.48;
    const baseDist = isPortrait ? 3.55 : 2.95;
    const targetDist =
      baseDist + (this.sprinting ? 0.48 : 0) - (this.crouching ? 0.42 : 0);

    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    const pivotX = this.px + rightX * shoulderOffset;
    const pivotY = this.py + 1.24 + (this.eyeHeight - CROUCH_EYE_HEIGHT) * 0.56;
    const pivotZ = this.pz + rightZ * shoulderOffset;

    const pitchClamped = Math.max(-0.78, Math.min(0.75, this.pitch));
    const cosP = Math.cos(pitchClamped);
    const dirX = -Math.sin(this.yaw) * cosP;
    const dirY = Math.sin(pitchClamped);
    const dirZ = -Math.cos(this.yaw) * cosP;

    // Collision-safe spring-arm raycast against trees, walls, pillars, boulders & terrain!
    const desX = pivotX - dirX * targetDist;
    const desY = pivotY - dirY * targetDist + 0.16;
    const desZ = pivotZ - dirZ * targetDist;
    const hit = resolveCameraSpringArm(
      pivotX,
      pivotY,
      pivotZ,
      desX,
      desY,
      desZ,
      this.circles,
      this.obbs,
      0.34
    );
    const safeDist = targetDist * hit.hitFraction;
    const distRate = safeDist < this.camCurDist ? 22 : 6.5; // pull in instantly, glide back out smoothly
    this.camCurDist += (safeDist - this.camCurDist) * (1 - Math.exp(-distRate * dt));

    const speedRatio = Math.min(1, Math.hypot(this.vx, this.vz) / 6.2);
    const bobAmp = this.crouching ? 0.015 : this.sprinting ? 0.045 : 0.022;
    const bobY = Math.sin(this.bobDist * 3.1) * bobAmp * speedRatio;
    const bobX = Math.cos(this.bobDist * 1.55) * bobAmp * 0.45 * speedRatio;

    const shake = this.trauma * this.trauma;
    const shakeX = (Math.random() - 0.5) * 0.12 * shake;
    const shakeY = (Math.random() - 0.5) * 0.12 * shake;
    const shakeRoll = (Math.random() - 0.5) * 0.045 * shake;

    const camX = pivotX - dirX * this.camCurDist + rightX * bobX;
    const camZ = pivotZ - dirZ * this.camCurDist + rightZ * bobX;
    const minGroundY = walkHeightAt(camX, camZ) + 0.45;
    const camY = Math.max(minGroundY, pivotY - dirY * this.camCurDist + 0.16 + bobY);

    this.camera.position.set(camX, camY, camZ);
    _euler.set(pitchClamped + shakeY, this.yaw + shakeX, shakeRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    // Sprint / crouch dynamic FOV kick
    const targetFov = this.sprinting ? 69 : this.crouching ? 58 : 62;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }

    // Flashlight beam originates straight from the protagonist's real gloved right hand bezel!
    const lowFlicker =
      this.battery < 18 && this.flashlightOn
        ? Math.sin(this.clockTime * 31) > -0.35
          ? 0.55
          : 0.1
        : 1.0;

    if (this.flashlightOn) {
      this.flashlight.intensity = 38 * lowFlicker;
      this.volumetricCone.visible = true;
      this.volumetricMat.uniforms.uIntensity.value = 0.3 * lowFlicker;
    } else {
      this.flashlight.intensity = 0;
      this.volumetricCone.visible = false;
    }

    this.playerRig.flashlightAnchor.getWorldPosition(_v1);
    // Offset SpotLight 0.36m ahead of bezel along beam ray so sleeve/arm never blow out white!
    this.flashlight.position.set(
      _v1.x + dirX * 0.36,
      _v1.y + dirY * 0.36,
      _v1.z + dirZ * 0.36
    );
    _v2.set(pivotX + dirX * 26, pivotY + dirY * 26, pivotZ + dirZ * 26);
    this.flashlightTarget.position.copy(_v2);
  }

  private updateFlares(dt: number): void {
    for (const f of this.flarePool) {
      if (!f.active) continue;
      f.life += dt;
      if (f.life >= f.maxLife) {
        f.active = false;
        f.mesh.visible = false;
        f.light.intensity = 0;
        continue;
      }
      f.vy -= 14.5 * dt;
      const next = resolveCollisions(f.x + f.vx * dt, f.z + f.vz * dt, 0.22, this.circles, this.obbs);
      if (next.collided) {
        f.vx *= -0.45;
        f.vz *= -0.45;
      }
      f.x = next.x;
      f.z = next.z;
      f.y += f.vy * dt;
      const gy = groundHeightAt(f.x, f.z) + 0.035;
      if (f.y < gy) {
        f.y = gy;
        f.vy *= -0.35;
        f.vx *= 0.62;
        f.vz *= 0.62;
        f.mesh.rotation.x *= 0.5;
        f.mesh.rotation.z *= 0.5;
      } else {
        f.mesh.rotation.z += 2.6 * dt;
      }
      f.mesh.position.set(f.x, f.y, f.z);
      f.mesh.rotation.y += f.vx * dt * 0.5;
      const fade = 1 - Math.max(0, (f.life - f.maxLife * 0.72) / (f.maxLife * 0.28));
      const flicker = 0.82 + Math.sin(this.clockTime * 28 + f.x) * 0.18;
      f.light.intensity = 11.5 * fade * flicker;
      const glow = f.mesh.userData.glow as THREE.Sprite | undefined;
      if (glow) {
        const gs = (0.38 + 0.14 * flicker) * Math.max(0.2, fade);
        glow.scale.set(gs, gs, 1);
      }
    }
  }

  private updateEnemies(dt: number): void {
    let maxThreat = 0;
    const activeFlare = this.flarePool.find((f) => f.active);
    const camFwdX = -Math.sin(this.yaw);
    const camFwdZ = -Math.cos(this.yaw);

    for (const e of this.enemies) {
      const dxP = this.px - e.x;
      const dzP = this.pz - e.z;
      const distP = Math.hypot(dxP, dzP) || 0.001;

      const detRange = computeDetectionRange(e.archetype, this.flashlightOn, this.crouching, this.sprinting);
      const seesPlayer = distP < detRange && hasLineOfSight(e.x, e.z, this.px, this.pz, this.obbs);

      // Threat contribution for heartbeat & drone audio
      const threatContrib = Math.max(0, 1 - distP / 26) * (e.state === 'chase' || e.state === 'windup' ? 1.0 : 0.65);
      if (threatContrib > maxThreat) maxThreat = threatContrib;

      // Check flashlight stun on Stalker
      if (e.archetype === 'stalker' && this.flashlightOn && distP < 16 && e.state !== 'stagger') {
        const dot = (-(dxP / distP)) * camFwdX + (-(dzP / distP)) * camFwdZ;
        if (dot > 0.88 && hasLineOfSight(this.px, this.pz, e.x, e.z, this.obbs)) {
          e.blindExposure += dt;
          if (e.blindExposure >= 1.1) {
            e.state = 'stagger';
            e.stateTimer = 2.6;
            e.blindExposure = 0;
            this.showHint('El Acechador retrocede ante la luz', 1.8);
          }
        } else {
          e.blindExposure = Math.max(0, e.blindExposure - dt * 0.5);
        }
      }

      // Flare distraction override
      let targetX = e.waypoints[e.wpIdx].x;
      let targetZ = e.waypoints[e.wpIdx].z;
      let targetSpeed = e.archetype === 'hound' ? 2.8 : e.archetype === 'stalker' ? 2.1 : 1.75;

      if (activeFlare && Math.hypot(activeFlare.x - e.x, activeFlare.z - e.z) < 28 && e.state !== 'stagger') {
        targetX = activeFlare.x;
        targetZ = activeFlare.z;
        targetSpeed = 3.2;
        if (e.state === 'chase') e.state = 'patrol';
      } else if (e.state === 'stagger') {
        e.stateTimer -= dt;
        targetSpeed = 0;
        if (e.stateTimer <= 0) e.state = 'patrol';
      } else if (e.state === 'cooldown') {
        e.stateTimer -= dt;
        // Brief retreat arc
        targetX = e.x - (dxP / distP) * 8;
        targetZ = e.z - (dzP / distP) * 8;
        targetSpeed = 3.2;
        if (e.stateTimer <= 0) e.state = 'patrol';
      } else if (e.state === 'windup') {
        e.stateTimer -= dt;
        targetX = this.px;
        targetZ = this.pz;
        targetSpeed = 0.2;
        if (e.stateTimer <= 0) {
          e.state = 'chase';
          e.stateTimer = 6.5;
        }
      } else if (e.state === 'chase') {
        targetX = this.px;
        targetZ = this.pz;
        targetSpeed = e.archetype === 'hound' ? 5.65 : e.archetype === 'stalker' ? 4.65 : 3.35;
        if (!seesPlayer) e.stateTimer -= dt;
        else e.stateTimer = 4.5;
        if (e.stateTimer <= 0 || distP > 32) {
          e.state = 'patrol';
        }
      } else if (seesPlayer) {
        // Begin unmistakable telegraph windup!
        e.state = 'windup';
        e.stateTimer = e.archetype === 'hound' ? 0.45 : e.archetype === 'stalker' ? 0.65 : 0.78;
        this.audio.playTelegraph(e.archetype);
      } else {
        // Advance patrol waypoint
        if (Math.hypot(targetX - e.x, targetZ - e.z) < 2.2) {
          e.wpIdx = (e.wpIdx + 1) % e.waypoints.length;
        }
      }

      // Steer & collide smoothly
      const dtx = targetX - e.x;
      const dtz = targetZ - e.z;
      const dtl = Math.hypot(dtx, dtz) || 0.001;
      const moveStep = targetSpeed * dt;
      if (targetSpeed > 0.05) {
        const next = resolveCollisions(
          e.x + (dtx / dtl) * moveStep,
          e.z + (dtz / dtl) * moveStep,
          0.55,
          this.circles,
          this.obbs
        );
        e.speed = Math.hypot(next.x - e.x, next.z - e.z) / dt;
        e.x = next.x;
        e.z = next.z;
        const desiredYaw = Math.atan2(-(dtx / dtl), -(dtz / dtl));
        let diff = desiredYaw - e.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        e.yaw += diff * (1 - Math.exp(-8 * dt));
      } else {
        e.speed = 0;
        const facePlayer = Math.atan2(-dxP, -dzP);
        let diff = facePlayer - e.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        e.yaw += diff * (1 - Math.exp(-10 * dt));
      }

      // Grounding + articulated procedural joint animation!
      const gy = groundHeightAt(e.x, e.z);
      e.model.root.position.set(e.x, gy, e.z);
      e.model.root.rotation.y = e.yaw;
      this.animateCreature(e, dt);

      // Attack collision check
      const hitRadius = e.archetype === 'sentinel' ? 2.15 : 1.55;
      if (distP < hitRadius && e.state !== 'stagger' && e.state !== 'cooldown' && this.invulnTimer <= 0) {
        const dmg = e.archetype === 'stalker' ? 34 : e.archetype === 'hound' ? 24 : 28;
        this.applyPlayerDamage(dmg, dxP / distP, dzP / distP);
        e.state = 'cooldown';
        e.stateTimer = 2.8;
      }
    }

    this.threatLevel += (maxThreat - this.threatLevel) * (1 - Math.exp(-4 * dt));
  }

  private animateCreature(e: ActiveEnemy, dt: number): void {
    e.gaitPhase += dt * (2.2 + e.speed * 1.9);
    const p = e.gaitPhase;
    const m = e.model;
    const walkFactor = Math.min(1, e.speed / 3.5);

    if (e.archetype === 'stalker') {
      // Jerky terrifying elongated gait + breathing + stagger shield pose
      m.body.position.y = Math.abs(Math.sin(p)) * 0.08 * walkFactor;
      m.body.rotation.x = e.state === 'windup' ? 0.34 : e.state === 'chase' ? 0.18 : 0.06;
      m.head.rotation.z = Math.sin(p * 0.7) * 0.12 + (e.state === 'windup' ? 0.35 : 0);
      m.legL.rotation.x = Math.sin(p) * 0.58 * walkFactor;
      m.legR.rotation.x = -Math.sin(p) * 0.58 * walkFactor;
      if (e.state === 'stagger') {
        m.armL.rotation.x = -1.6;
        m.armR.rotation.x = -1.6;
        m.body.rotation.x = -0.22;
      } else if (e.state === 'windup') {
        m.armL.rotation.x = -1.25;
        m.armR.rotation.x = -1.25;
      } else {
        m.armL.rotation.x = -0.2 - Math.sin(p) * 0.45 * walkFactor;
        m.armR.rotation.x = -0.2 + Math.sin(p) * 0.45 * walkFactor;
      }
    } else if (e.archetype === 'hound') {
      // Fast low quadruped galloping wave
      const gallop = p * 1.45;
      m.body.position.y = Math.abs(Math.sin(gallop)) * 0.12 * walkFactor;
      m.body.rotation.x = Math.cos(gallop) * 0.12 * walkFactor + (e.state === 'windup' ? 0.25 : 0);
      m.armL.rotation.x = Math.sin(gallop) * 0.75 * walkFactor;
      m.armR.rotation.x = Math.sin(gallop + 0.45) * 0.75 * walkFactor;
      m.legL.rotation.x = -Math.sin(gallop) * 0.75 * walkFactor;
      m.legR.rotation.x = -Math.sin(gallop + 0.45) * 0.75 * walkFactor;
    } else {
      // Floating sentinel + glowing shock ring windup telegraph
      m.body.position.y = 0.24 + Math.sin(this.clockTime * 2.2) * 0.16;
      m.armL.rotation.z = Math.sin(this.clockTime * 1.6) * 0.18 - 0.1;
      m.armR.rotation.z = -Math.sin(this.clockTime * 1.6) * 0.18 + 0.1;
      if (m.telegraphRing) {
        const ringMat = m.telegraphRing.material as THREE.MeshBasicMaterial;
        if (e.state === 'windup') {
          ringMat.opacity = 0.75;
          const sc = 0.65 + (1 - Math.max(0, e.stateTimer / 0.78)) * 0.75;
          m.telegraphRing.scale.set(sc, sc, 1);
        } else {
          ringMat.opacity = 0;
        }
      }
    }
  }

  private applyPlayerDamage(dmg: number, nx: number, nz: number): void {
    this.health = Math.max(0, this.health - dmg);
    this.damageTaken += dmg;
    this.invulnTimer = 1.45;
    this.hitstopTimer = 0.055; // Weight-scaled heavy impact hitstop!
    this.hurtFlash = 1.0;
    this.trauma = Math.min(1, this.trauma + 0.85);
    // Physical knockback impulse
    this.vx += nx * 7.8;
    this.vz += nz * 7.8;
    this.audio.playDamage();

    if (this.health <= 0) {
      this.phase = 'gameover';
      document.body.dataset.state = 'gameover';
      this.audio.setPaused(true);
    }
    this.emitHud();
  }

  private emitHud(): void {
    const nearest = this.findNearestInteractable();
    let prompt: InteractionPrompt | null = null;
    if (nearest) {
      prompt = {
        id: nearest.def.id,
        kind: nearest.def.kind,
        label: nearest.def.label,
        actionText:
          nearest.def.kind === 'generator'
            ? this.fusesCollected >= TOTAL_FUSES
              ? 'Mantén para encender'
              : `Faltan ${TOTAL_FUSES - this.fusesCollected} fusibles`
            : 'Recoger',
        progress: nearest.def.kind === 'generator' ? this.generatorProgress : 0,
      };
    }

    const compassTargets = buildCompassTargets(
      this.px,
      this.pz,
      this.yaw,
      this.interactableRefs.map((r) => r.def),
      this.fusesCollected
    );

    const snapshot: HudSnapshot = {
      phase: this.phase,
      health: Math.round(this.health),
      maxHealth: this.maxHealth,
      stamina: Math.round(this.stamina),
      battery: Math.round(this.battery),
      flashlightOn: this.flashlightOn,
      crouching: this.crouching,
      sprinting: this.sprinting,
      fuses: this.fusesCollected,
      totalFuses: TOTAL_FUSES,
      flares: this.flaresLeft,
      yawDeg: Math.round(((-this.yaw * 180) / Math.PI + 360) % 360),
      threatLevel: this.threatLevel,
      hurtFlash: this.hurtFlash,
      generatorActive: this.generatorActive,
      generatorProgress: this.generatorProgress,
      elapsedSec: this.elapsedSec,
      prompt,
      compassTargets,
      zoneName: getZoneName(this.px, this.pz),
      stats: {
        elapsedSec: this.elapsedSec,
        fusesCollected: this.fusesCollected,
        totalFuses: TOTAL_FUSES,
        flaresLeft: this.flaresLeft,
        healthLeft: Math.round(this.health),
        damageTaken: Math.round(this.damageTaken),
      },
      hintMessage: this.hintMessage,
    };

    // Expose live test state on body data attributes for verification
    document.body.dataset.health = String(snapshot.health);
    document.body.dataset.fuses = String(snapshot.fuses);
    document.body.dataset.flares = String(snapshot.flares);
    document.body.dataset.px = this.px.toFixed(1);
    document.body.dataset.pz = this.pz.toFixed(1);
    document.body.dataset.flashlight = this.flashlightOn ? 'on' : 'off';

    this.onHudUpdate(snapshot);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleBlur);
    this.resizeObserver.disconnect();
    this.audio.dispose();
    this.cabinsBundle?.dispose();
    this.playerRig.dispose();
    this.textures.dispose();
    this.materials.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

// Keep unused scratch vectors referenced cleanly
void _v3;
void _up;
