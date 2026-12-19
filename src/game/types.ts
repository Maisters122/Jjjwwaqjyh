export type GamePhase = 'title' | 'playing' | 'paused' | 'victory' | 'gameover';

export type GraphicsQuality = 'high' | 'balanced';

export type SurfaceType = 'gravel' | 'puddle' | 'wood' | 'stone' | 'moss';

export type InteractableKind = 'fuse' | 'battery' | 'flare' | 'generator';

export type EnemyArchetype = 'stalker' | 'hound' | 'sentinel';

export interface CircleCollider {
  x: number;
  z: number;
  r: number;
  kind?: 'tree' | 'rock' | 'pillar' | 'well' | 'barrel' | 'cliff' | 'prop';
}

export interface ObbCollider {
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  rotY: number;
  kind?: 'wall' | 'fence' | 'cabin' | 'altar' | 'generator';
}

export interface PropPlacement {
  x: number;
  z: number;
  scale: number;
  rotY: number;
  tint: number;
}

export interface InteractableDef {
  id: string;
  kind: InteractableKind;
  label: string;
  x: number;
  z: number;
  yOffset: number;
  collected: boolean;
}

export interface CompassTarget {
  id: string;
  kind: 'fuse' | 'generator';
  bearingDeg: number; // Relative to player forward (-180..180)
  distance: number;
}

export interface InteractionPrompt {
  id: string;
  kind: InteractableKind;
  label: string;
  actionText: string;
  progress: number; // 0..1 when holding/activating
}

export interface RunStats {
  elapsedSec: number;
  fusesCollected: number;
  totalFuses: number;
  flaresLeft: number;
  healthLeft: number;
  damageTaken: number;
}

export interface HudSnapshot {
  phase: GamePhase;
  health: number;
  maxHealth: number;
  stamina: number; // 0..100
  battery: number; // 0..100
  flashlightOn: boolean;
  crouching: boolean;
  sprinting: boolean;
  fuses: number;
  totalFuses: number;
  flares: number;
  yawDeg: number; // 0 = North (-Z), 90 = East (+X)
  threatLevel: number; // 0..1
  hurtFlash: number; // 0..1
  generatorActive: boolean;
  generatorProgress: number; // 0..1
  elapsedSec: number;
  prompt: InteractionPrompt | null;
  compassTargets: CompassTarget[];
  zoneName: string;
  stats: RunStats;
  hintMessage: string | null;
}

export interface TouchInputState {
  moveX: number; // -1..1 (right positive)
  moveY: number; // -1..1 (forward positive)
  lookDeltaX: number;
  lookDeltaY: number;
  sprintHeld: boolean;
  crouchHeld: boolean;
  interactHeld: boolean;
}

export interface GameSettings {
  sensitivity: number; // 0.4..2.0
  muted: boolean;
  quality: GraphicsQuality;
}
