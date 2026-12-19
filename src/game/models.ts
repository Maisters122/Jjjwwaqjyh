import * as THREE from 'three';
import type { TextureLibrary } from './textures';
import { LANDMARK_POSITIONS, groundHeightAt } from './physics';
import type { EnemyArchetype, InteractableKind } from './types';

export interface MaterialBank {
  stone: THREE.MeshPhysicalMaterial;
  darkStone: THREE.MeshPhysicalMaterial;
  wood: THREE.MeshPhysicalMaterial;
  roofShingle: THREE.MeshPhysicalMaterial;
  rustIron: THREE.MeshPhysicalMaterial;
  brass: THREE.MeshPhysicalMaterial;
  bark: THREE.MeshPhysicalMaterial;
  pineNeedles: THREE.MeshStandardMaterial;
  fernMat: THREE.MeshStandardMaterial;
  rock: THREE.MeshPhysicalMaterial;
  lanternGlass: THREE.MeshPhysicalMaterial;
  lanternGlowMat: THREE.SpriteMaterial;
  lanternFlame: THREE.MeshBasicMaterial;
  beaconRed: THREE.MeshBasicMaterial;
  beaconOff: THREE.MeshStandardMaterial;
  fuseCore: THREE.MeshStandardMaterial;
  batteryBody: THREE.MeshStandardMaterial;
  flareBody: THREE.MeshStandardMaterial;
  flesh: THREE.MeshPhysicalMaterial;
  shroud: THREE.MeshPhysicalMaterial;
  houndSkin: THREE.MeshPhysicalMaterial;
  eyeGlow: THREE.MeshBasicMaterial;
  sentinelEye: THREE.MeshBasicMaterial;
  contactShadow: THREE.MeshBasicMaterial;
  windowGlow: THREE.MeshBasicMaterial;
  dispose: () => void;
}

export function createMaterialBank(tex: TextureLibrary): MaterialBank {
  const stone = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tex.stone.map,
    normalMap: tex.stone.normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: tex.stone.roughnessMap,
    roughness: 0.9,
    metalness: 0.04,
    clearcoat: 0.22, // Rain-slicked masonry catches warm lantern bounce & moon rim
    clearcoatRoughness: 0.42,
  });

  const darkStone = new THREE.MeshPhysicalMaterial({
    color: 0x9ca3ab,
    map: tex.stone.map,
    normalMap: tex.stone.normalMap,
    normalScale: new THREE.Vector2(1.35, 1.35),
    roughnessMap: tex.stone.roughnessMap,
    roughness: 0.84,
    metalness: 0.08,
    clearcoat: 0.28,
    clearcoatRoughness: 0.36,
  });

  const wood = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tex.wood.map,
    normalMap: tex.wood.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: tex.wood.roughnessMap,
    roughness: 0.86,
    metalness: 0.02,
    clearcoat: 0.14,
    clearcoatRoughness: 0.48,
  });

  const roofShingle = new THREE.MeshPhysicalMaterial({
    color: 0x626973,
    map: tex.wood.map,
    normalMap: tex.wood.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.48, // Wet slate/wood shingles gleam faintly under moonlight & lightning
    metalness: 0.1,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
  });

  const rustIron = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tex.rustMetal.map,
    normalMap: tex.rustMetal.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: tex.rustMetal.roughnessMap,
    roughness: 0.66,
    metalness: 0.86,
    clearcoat: 0.38, // Wet rainwater film over pitted iron
    clearcoatRoughness: 0.2,
  });

  const brass = new THREE.MeshPhysicalMaterial({
    color: 0xc2954d,
    roughness: 0.32,
    metalness: 0.92,
    clearcoat: 0.42,
    clearcoatRoughness: 0.18,
  });

  const bark = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tex.bark.map,
    normalMap: tex.bark.normalMap,
    normalScale: new THREE.Vector2(1.75, 1.75),
    roughnessMap: tex.bark.roughnessMap,
    roughness: 0.92,
    metalness: 0.0,
    clearcoat: 0.1,
    clearcoatRoughness: 0.55,
  });

  // Living storm-sway shader injected cleanly into pine foliage & ferns (zero CPU overhead!)
  const injectWindSway = (
    mat: THREE.MeshStandardMaterial,
    amp: number,
    axisScale: number,
    useZ = false
  ) => {
    mat.userData.uTime = { value: 0 };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = mat.userData.uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec3 wpWind = vec3(0.0);
           #ifdef USE_INSTANCING
             wpWind = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
           #else
             wpWind = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
           #endif
           float hWeight = clamp(${useZ ? 'position.z' : 'position.y'} * ${axisScale.toFixed(3)}, 0.0, 1.0);
           float gust = sin(uTime * 1.45 + wpWind.x * 0.22 + wpWind.z * 0.17) * 0.65
                      + sin(uTime * 2.95 + wpWind.z * 0.41 + position.x * 0.8) * 0.35;
           transformed.x += gust * hWeight * ${amp.toFixed(4)};
           transformed.y += cos(uTime * 1.75 + wpWind.z * 0.27 + position.z * 0.5) * hWeight * ${(amp * (useZ ? 0.38 : 0.0)).toFixed(4)};
           transformed.z += cos(uTime * 1.15 + wpWind.x * 0.19) * hWeight * ${(amp * 0.55).toFixed(4)};`
        );
    };
  };

  const pineNeedles = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.pineBranch,
    alphaTest: 0.36,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  injectWindSway(pineNeedles, 0.22, 0.32, true);

  const fernMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.fern,
    alphaTest: 0.35,
    roughness: 0.58,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  injectWindSway(fernMat, 0.085, 1.25, false);

  const rock = new THREE.MeshPhysicalMaterial({
    color: 0x767d85,
    map: tex.stone.map,
    normalMap: tex.stone.normalMap,
    normalScale: new THREE.Vector2(1.5, 1.5),
    roughnessMap: tex.stone.roughnessMap,
    roughness: 0.62,
    metalness: 0.05,
    clearcoat: 0.3,
    clearcoatRoughness: 0.32,
  });

  const lanternGlass = new THREE.MeshPhysicalMaterial({
    color: 0xffd29a,
    emissive: 0xff9338,
    emissiveIntensity: 1.6,
    roughness: 0.14,
    metalness: 0.05,
    transparent: true,
    opacity: 0.82,
    clearcoat: 1.0,
  });

  const lanternFlame = new THREE.MeshBasicMaterial({ color: 0xffe4ad });
  const beaconRed = new THREE.MeshBasicMaterial({ color: 0xff2b2b });
  const beaconOff = new THREE.MeshStandardMaterial({ color: 0x3b1515, roughness: 0.3 });

  const fuseCore = new THREE.MeshStandardMaterial({
    color: 0xffdfa2,
    emissive: 0xffa63d,
    emissiveIntensity: 2.2,
    roughness: 0.15,
    metalness: 0.25,
  });

  const batteryBody = new THREE.MeshStandardMaterial({
    color: 0x67b5a8,
    emissive: 0x266e64,
    emissiveIntensity: 0.9,
    roughness: 0.32,
    metalness: 0.6,
  });

  const flareBody = new THREE.MeshStandardMaterial({
    color: 0xc93a2e,
    emissive: 0x6e130c,
    emissiveIntensity: 0.8,
    roughness: 0.4,
    metalness: 0.2,
  });

  // Advanced wet organic PBR for Stalker
  const flesh = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tex.flesh.map,
    normalMap: tex.flesh.normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: tex.flesh.roughnessMap,
    roughness: 0.44,
    metalness: 0.04,
    clearcoat: 0.58, // Wet rain-slicked pale horror skin
    clearcoatRoughness: 0.22,
  });

  // Tattered cloth shroud with velvet sheen
  const shroud = new THREE.MeshPhysicalMaterial({
    color: 0x1e2024,
    roughness: 0.92,
    metalness: 0.0,
    sheen: 0.72,
    sheenColor: new THREE.Color(0x4c586b),
    sheenRoughness: 0.65,
    side: THREE.DoubleSide,
  });

  // Obsidian rain-slicked Hound skin
  const houndSkin = new THREE.MeshPhysicalMaterial({
    color: 0x242022,
    normalMap: tex.flesh.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.34,
    metalness: 0.12,
    clearcoat: 0.78,
    clearcoatRoughness: 0.18,
  });

  const eyeGlow = new THREE.MeshBasicMaterial({ color: 0xffe9b5 });
  const sentinelEye = new THREE.MeshBasicMaterial({ color: 0x9be2ff });
  const windowGlow = new THREE.MeshBasicMaterial({ color: 0xd9873d, transparent: true, opacity: 0.78 });

  const contactShadow = new THREE.MeshBasicMaterial({
    map: tex.contactShadow,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
  });

  const lanternGlowMat = new THREE.SpriteMaterial({
    map: tex.lanternGlow,
    color: 0xffb363,
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const all = [
    stone, darkStone, wood, roofShingle, rustIron, brass, bark, pineNeedles, fernMat, rock,
    lanternGlass, lanternGlowMat, lanternFlame, beaconRed, beaconOff, fuseCore, batteryBody, flareBody,
    flesh, shroud, houndSkin, eyeGlow, sentinelEye, contactShadow, windowGlow,
  ];
  return {
    stone, darkStone, wood, roofShingle, rustIron, brass, bark, pineNeedles, fernMat, rock,
    lanternGlass, lanternGlowMat, lanternFlame, beaconRed, beaconOff, fuseCore, batteryBody, flareBody,
    flesh, shroud, houndSkin, eyeGlow, sentinelEye, contactShadow, windowGlow,
    dispose: () => {
      all.forEach((m) => m.dispose());
    },
  };
}

function addShadowDisc(parent: THREE.Object3D, mat: THREE.Material, radius: number, yOffset = 0.03): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 18), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = yOffset;
  m.renderOrder = 1;
  parent.add(m);
  return m;
}

/** 6-part composite iron & glass oil lantern */
export function buildOilLantern(mat: MaterialBank, postHeight = 2.6): {
  group: THREE.Group;
  flame: THREE.Mesh;
  glass: THREE.Mesh;
  pivot: THREE.Group;
} {
  const group = new THREE.Group();

  // Weathered timber/iron post
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.35, 8), mat.darkStone);
  base.position.y = 0.175;
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.095, postHeight, 8), mat.wood);
  post.position.y = postHeight / 2;
  post.castShadow = true;
  group.add(post);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.07, 0.07), mat.rustIron);
  arm.position.set(0.32, postHeight - 0.14, 0);
  arm.castShadow = true;
  group.add(arm);

  const brace = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.05), mat.rustIron);
  brace.position.set(0.18, postHeight - 0.32, 0);
  brace.rotation.z = Math.PI * 0.25;
  group.add(brace);

  // Hanging lantern pivot (sways gently in storm wind!)
  const pivot = new THREE.Group();
  pivot.position.set(0.62, postHeight - 0.18, 0);
  group.add(pivot);

  const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.22, 6), mat.rustIron);
  chain.position.y = -0.11;
  pivot.add(chain);

  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.12, 6), mat.rustIron);
  cap.position.y = -0.25;
  pivot.add(cap);

  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.09, 0.24, 8), mat.lanternGlass);
  glass.position.y = -0.41;
  pivot.add(glass);

  const flame = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), mat.lanternFlame);
  flame.position.y = -0.41;
  pivot.add(flame);

  // Soft volumetric mist halo radiating around oil lantern flame
  const halo = new THREE.Sprite(mat.lanternGlowMat);
  halo.position.y = -0.41;
  halo.scale.set(2.35, 2.35, 1);
  pivot.add(halo);

  const pan = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.06, 8), mat.brass);
  pan.position.y = -0.54;
  pivot.add(pan);

  return { group, flame, glass, pivot };
}

/** Landmark 1: Puerta de Hierro (Spawn framing archway) */
export function buildGateLandmark(mat: MaterialBank): {
  group: THREE.Group;
  leftDoor: THREE.Group;
  rightDoor: THREE.Group;
} {
  const group = new THREE.Group();
  const gx = LANDMARK_POSITIONS.gate.x;
  const gz = LANDMARK_POSITIONS.gate.z;
  group.position.set(gx, groundHeightAt(gx, gz), gz);

  const buildPillar = (px: number) => {
    const p = new THREE.Group();
    p.position.x = px;
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 1.6), mat.darkStone);
    plinth.position.y = 0.25;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    p.add(plinth);

    const shaft = new THREE.Mesh(new THREE.BoxGeometry(1.25, 3.6, 1.25), mat.stone);
    shaft.position.y = 2.25;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    p.add(shaft);

    const cornice = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.28, 1.55), mat.darkStone);
    cornice.position.y = 4.1;
    cornice.castShadow = true;
    p.add(cornice);

    const finial = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.72, 4), mat.rustIron);
    finial.rotation.y = Math.PI / 4;
    finial.position.y = 4.58;
    p.add(finial);
    group.add(p);
  };

  buildPillar(-3.9);
  buildPillar(3.9);

  // Curved iron arch sign frame overhead
  const arch = new THREE.Mesh(new THREE.TorusGeometry(3.9, 0.09, 8, 28, Math.PI), mat.rustIron);
  arch.position.y = 4.05;
  arch.castShadow = true;
  group.add(arch);

  const archInner = new THREE.Mesh(new THREE.TorusGeometry(3.55, 0.045, 6, 24, Math.PI), mat.rustIron);
  archInner.position.y = 4.05;
  group.add(archInner);

  // Side fence walls + iron spikes
  for (const side of [-1, 1]) {
    const lowWall = new THREE.Mesh(new THREE.BoxGeometry(9.0, 0.95, 0.55), mat.stone);
    lowWall.position.set(side * 9.0, 0.45, 0);
    lowWall.castShadow = true;
    lowWall.receiveShadow = true;
    group.add(lowWall);

    for (let i = 0; i < 12; i++) {
      const rx = side * (5.1 + i * 0.7);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 1.85, 6), mat.rustIron);
      bar.position.set(rx, 1.85, 0);
      bar.castShadow = true;
      group.add(bar);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.22, 4), mat.rustIron);
      tip.position.set(rx, 2.86, 0);
      group.add(tip);
    }
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.08, 0.08), mat.rustIron);
    topRail.position.set(side * 9.0, 2.55, 0);
    group.add(topRail);
  }

  // Swinging double gates (ajar inviting the player in!)
  const makeDoor = (hingeX: number, dir: number): THREE.Group => {
    const d = new THREE.Group();
    d.position.set(hingeX, 0, 0);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.08, 0.08), mat.rustIron);
    frame.position.set(dir * 1.3, 0.45, 0);
    d.add(frame);
    const top = frame.clone();
    top.position.y = 2.85;
    d.add(top);
    const mid = frame.clone();
    mid.position.y = 1.65;
    d.add(mid);
    for (let i = 0; i < 7; i++) {
      const barH = 2.55 + Math.sin((i / 6) * Math.PI * 0.5) * 0.75;
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, barH, 6), mat.rustIron);
      bar.position.set(dir * (0.25 + i * 0.36), 0.35 + barH / 2, 0);
      bar.castShadow = true;
      d.add(bar);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.2, 4), mat.rustIron);
      tip.position.set(bar.position.x, 0.35 + barH + 0.09, 0);
      d.add(tip);
    }
    return d;
  };

  const leftDoor = makeDoor(-3.2, 1);
  leftDoor.rotation.y = 0.85;
  const rightDoor = makeDoor(3.2, -1);
  rightDoor.rotation.y = -1.12;
  group.add(leftDoor, rightDoor);

  return { group, leftDoor, rightDoor };
}

/** Landmark 2: Capilla en Ruinas (Tall Gothic Silhouette) */
export function buildChapelLandmark(mat: MaterialBank): THREE.Group {
  const group = new THREE.Group();
  const cx = LANDMARK_POSITIONS.chapel.x;
  const cz = LANDMARK_POSITIONS.chapel.z;
  group.position.set(cx, groundHeightAt(cx, cz), cz);

  // Flagstone floor slab
  const floor = new THREE.Mesh(new THREE.BoxGeometry(11.0, 0.36, 15.2), mat.darkStone);
  floor.position.y = 0.08;
  floor.receiveShadow = true;
  group.add(floor);

  // Side nave walls with external buttresses
  for (const s of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.92, 6.2, 14.4), mat.stone);
    wall.position.set(s * 5.1, 3.1, 0);
    wall.castShadow = true;
    wall.receiveShadow = true;
    group.add(wall);

    for (let i = -2; i <= 2; i++) {
      const butt = new THREE.Mesh(new THREE.BoxGeometry(1.1, 4.6, 0.85), mat.darkStone);
      butt.position.set(s * 5.75, 2.3, i * 2.8);
      butt.castShadow = true;
      group.add(butt);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.5, 1.0), mat.darkStone);
      cap.position.set(s * 5.72, 4.65, i * 2.8);
      cap.rotation.z = -s * 0.38;
      group.add(cap);
    }
  }

  // Rear apse wall + tall rose window frame
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(10.8, 7.6, 1.0), mat.stone);
  backWall.position.set(0, 3.8, -6.8);
  backWall.castShadow = true;
  backWall.receiveShadow = true;
  group.add(backWall);

  const roseOuter = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.18, 8, 24), mat.darkStone);
  roseOuter.position.set(0, 5.2, -6.25);
  group.add(roseOuter);
  const roseGlow = new THREE.Mesh(new THREE.CircleGeometry(1.62, 20), mat.windowGlow);
  roseGlow.position.set(0, 5.2, -6.27);
  group.add(roseGlow);

  // Front facade with wide 4.4m doorway facing south (+Z)
  for (const s of [-1, 1]) {
    const fWall = new THREE.Mesh(new THREE.BoxGeometry(3.3, 6.2, 0.95), mat.stone);
    fWall.position.set(s * 3.85, 3.1, 6.8);
    fWall.castShadow = true;
    fWall.receiveShadow = true;
    group.add(fWall);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.85, 1.05), mat.stone);
  lintel.position.set(0, 5.3, 6.8);
  lintel.castShadow = true;
  group.add(lintel);

  // Tall Gothic Bell Tower silhouette rising above the mist
  const tower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 13.5, 4.4), mat.stone);
  tower.position.set(0, 6.8, -8.8);
  tower.castShadow = true;
  tower.receiveShadow = true;
  group.add(tower);

  const towerCornice = new THREE.Mesh(new THREE.BoxGeometry(5.1, 0.55, 5.1), mat.darkStone);
  towerCornice.position.set(0, 13.4, -8.8);
  group.add(towerCornice);

  const spire = new THREE.Mesh(new THREE.ConeGeometry(3.3, 6.8, 4), mat.roofShingle);
  spire.rotation.y = Math.PI / 4;
  spire.position.set(0, 16.95, -8.8);
  spire.castShadow = true;
  group.add(spire);

  // Iron cross atop spire
  const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.9, 0.14), mat.rustIron);
  crossV.position.set(0, 21.1, -8.8);
  const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.14, 0.14), mat.rustIron);
  crossH.position.set(0, 21.45, -8.8);
  group.add(crossV, crossH);

  // Pitched partially collapsed roof beams (dramatic moonlight shafts!)
  for (let i = 0; i < 6; i++) {
    const z = -5.0 + i * 2.2;
    const beamL = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.28, 0.28), mat.wood);
    beamL.position.set(-2.5, 7.6, z);
    beamL.rotation.z = 0.52;
    beamL.castShadow = true;
    const beamR = beamL.clone();
    beamR.position.x = 2.5;
    beamR.rotation.z = -0.52;
    if (i !== 2) group.add(beamL);
    if (i !== 3 && i !== 4) group.add(beamR);
  }

  // Stone Altar & pews
  const altarBase = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.95, 1.35), mat.darkStone);
  altarBase.position.set(0, 0.58, -3.9);
  altarBase.castShadow = true;
  altarBase.receiveShadow = true;
  group.add(altarBase);
  const altarTop = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.18, 1.6), mat.stone);
  altarTop.position.set(0, 1.12, -3.9);
  group.add(altarTop);

  // Warm candles flanking altar
  for (const s of [-1, 1]) {
    const cand = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.45, 8), mat.brass);
    cand.position.set(s * 1.15, 1.42, -3.9);
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), mat.lanternFlame);
    flame.position.set(s * 1.15, 1.72, -3.9);
    group.add(cand, flame);
  }

  for (let p = 0; p < 3; p++) {
    for (const s of [-1, 1]) {
      const pew = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.5, 0.6), mat.wood);
      pew.position.set(s * 2.55, 0.45, 0.5 + p * 1.9);
      pew.rotation.y = p === 1 && s === -1 ? 0.18 : 0;
      pew.castShadow = true;
      pew.receiveShadow = true;
      group.add(pew);
    }
  }

  return group;
}

/** Landmark 3: Cabaña del Guardabosques */
export function buildCabinLandmark(mat: MaterialBank): THREE.Group {
  const group = new THREE.Group();
  const bx = LANDMARK_POSITIONS.cabin.x;
  const bz = LANDMARK_POSITIONS.cabin.z;
  group.position.set(bx, groundHeightAt(bx, bz), bz);

  // Stone foundation
  const found = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.65, 7.6), mat.darkStone);
  found.position.set(-0.2, 0.25, 0);
  found.receiveShadow = true;
  found.castShadow = true;
  group.add(found);

  // Porch deck facing west (-X)
  const deck = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.18, 7.5), mat.wood);
  deck.position.set(-3.1, 0.56, 0);
  deck.receiveShadow = true;
  group.add(deck);

  // Main timber cabin body
  const body = new THREE.Mesh(new THREE.BoxGeometry(6.0, 3.6, 6.7), mat.wood);
  body.position.set(1.0, 2.35, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Corner log trim beams
  for (const sx of [-1.95, 3.95]) {
    for (const sz of [-3.3, 3.3]) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 3.7, 8), mat.bark);
      log.position.set(sx, 2.38, sz);
      log.castShadow = true;
      group.add(log);
    }
  }

  // Pitched shingle roof overhanging porch
  for (const sz of [-1, 1]) {
    const slope = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.26, 4.8), mat.roofShingle);
    slope.position.set(0.2, 4.95, sz * 1.95);
    slope.rotation.x = sz * 0.54;
    slope.castShadow = true;
    slope.receiveShadow = true;
    group.add(slope);
  }
  // Gable stone chimney
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(1.1, 5.4, 1.1), mat.stone);
  chimney.position.set(2.4, 4.4, -2.5);
  chimney.castShadow = true;
  group.add(chimney);

  // Front door + porch posts + warm glowing boarded window
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.3, 1.25), mat.rustIron);
  door.position.set(-2.02, 1.78, -0.4);
  group.add(door);

  const winFrame = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.15, 1.45), mat.bark);
  winFrame.position.set(-2.01, 2.35, 1.85);
  const winGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.9), mat.windowGlow);
  winGlow.rotation.y = -Math.PI / 2;
  winGlow.position.set(-2.1, 2.35, 1.85);
  group.add(winFrame, winGlow);

  for (const pz of [-3.2, -1.6, 3.2]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 3.0, 8), mat.wood);
    post.position.set(-4.0, 2.1, pz);
    post.castShadow = true;
    group.add(post);
  }

  // Barrel & firewood stack on porch
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.34, 0.92, 12), mat.rustIron);
  barrel.position.set(-3.4, 1.1, 2.7);
  barrel.castShadow = true;
  group.add(barrel);

  return group;
}

/** Landmark 4: Cementerio Antiguo (Mausoleum + Stone perimeter) */
export function buildCemeteryLandmark(mat: MaterialBank): THREE.Group {
  const group = new THREE.Group();
  const mx = LANDMARK_POSITIONS.cemetery.x;
  const mz = LANDMARK_POSITIONS.cemetery.z;
  group.position.set(mx, groundHeightAt(mx, mz), mz);

  // Mausoleum at west edge
  const mBase = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.6, 6.8), mat.darkStone);
  mBase.position.set(-4.2, 0.28, 0);
  mBase.receiveShadow = true;
  group.add(mBase);

  const mBody = new THREE.Mesh(new THREE.BoxGeometry(4.8, 3.6, 5.8), mat.stone);
  mBody.position.set(-4.35, 2.35, 0);
  mBody.castShadow = true;
  mBody.receiveShadow = true;
  group.add(mBody);

  // Classical pediment roof
  const mRoof = new THREE.Mesh(new THREE.ConeGeometry(4.1, 2.2, 4), mat.roofShingle);
  mRoof.rotation.y = Math.PI / 4;
  mRoof.scale.set(1.05, 1, 1.15);
  mRoof.position.set(-4.35, 5.2, 0);
  mRoof.castShadow = true;
  group.add(mRoof);

  // Front columns + recessed iron crypt door
  for (const cz of [-1.75, 1.75]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 3.5, 12), mat.darkStone);
    col.position.set(-1.55, 2.3, cz);
    col.castShadow = true;
    group.add(col);
  }
  const cryptDoor = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2.35, 1.5), mat.rustIron);
  cryptDoor.position.set(-1.92, 1.75, 0);
  group.add(cryptDoor);

  // Perimeter low stone walls
  const northW = new THREE.Mesh(new THREE.BoxGeometry(15.2, 1.15, 0.62), mat.stone);
  northW.position.set(0, 0.55, -8.2);
  northW.castShadow = true;
  northW.receiveShadow = true;
  const southW = northW.clone();
  southW.position.z = 8.2;
  group.add(northW, southW);

  for (const sz of [-5.2, 5.2]) {
    const eastW = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.15, 6.0), mat.stone);
    eastW.position.set(7.2, 0.55, sz);
    eastW.castShadow = true;
    group.add(eastW);
  }

  return group;
}

/** Landmark 5: Pozo del Eco (Ancient Stone Well) */
export function buildWellLandmark(mat: MaterialBank): THREE.Group {
  const group = new THREE.Group();
  const wx = LANDMARK_POSITIONS.shrine.x;
  const wz = LANDMARK_POSITIONS.shrine.z;
  group.position.set(wx, groundHeightAt(wx, wz), wz);

  const ring = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.58, 1.25, 16, 1, true), mat.stone);
  ring.position.y = 0.6;
  ring.castShadow = true;
  ring.receiveShadow = true;
  group.add(ring);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.44, 0.22, 8, 20), mat.darkStone);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 1.22;
  group.add(rim);

  const darkWater = new THREE.Mesh(
    new THREE.CircleGeometry(1.3, 18),
    new THREE.MeshStandardMaterial({ color: 0x05090e, roughness: 0.05, metalness: 0.6 })
  );
  darkWater.rotation.x = -Math.PI / 2;
  darkWater.position.y = 0.5;
  group.add(darkWater);

  for (const sx of [-1.25, 1.25]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 2.8, 8), mat.wood);
    post.position.set(sx, 2.0, 0);
    post.castShadow = true;
    group.add(post);
  }
  const crank = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.6, 8), mat.rustIron);
  crank.rotation.z = Math.PI / 2;
  crank.position.set(0, 2.25, 0);
  group.add(crank);

  const roof = new THREE.Mesh(new THREE.ConeGeometry(2.15, 1.25, 4), mat.roofShingle);
  roof.rotation.y = Math.PI / 4;
  roof.position.y = 3.65;
  roof.castShadow = true;
  group.add(roof);

  return group;
}

/** Landmark 6: Torre de Radio & Diesel Generator (Objective & tall red-beacon landmark!) */
export function buildRadioTowerLandmark(mat: MaterialBank): {
  group: THREE.Group;
  beaconMesh: THREE.Mesh;
  statusLamp: THREE.Mesh;
  genFlywheel: THREE.Mesh;
} {
  const group = new THREE.Group();
  const rx = LANDMARK_POSITIONS.generator.x;
  const rz = LANDMARK_POSITIONS.generator.z;
  group.position.set(rx, groundHeightAt(rx, rz), rz);

  // Concrete pad
  const slab = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.36, 8.8), mat.darkStone);
  slab.position.y = 0.08;
  slab.receiveShadow = true;
  group.add(slab);

  // Steel Lattice Radio Tower (26m tall landmark beacon visible from spawn!)
  const tx = 2.8;
  const tz = -2.6;
  const towerH = 26;
  const legPositions = [
    [-1.1, -1.1],
    [1.1, -1.1],
    [-1.1, 1.1],
    [1.1, 1.1],
  ];
  for (const [lx, lz] of legPositions) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.11, towerH, 6), mat.rustIron);
    leg.position.set(tx + lx * 0.55, towerH / 2, tz + lz * 0.55);
    leg.rotation.z = lx * 0.032;
    leg.rotation.x = -lz * 0.032;
    leg.castShadow = true;
    group.add(leg);
  }
  // Cross braces
  for (let i = 1; i < 7; i++) {
    const y = i * 3.6;
    const w = 2.15 * (1 - i * 0.11);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, w), mat.rustIron);
    bar.position.set(tx, y, tz);
    group.add(bar);
  }
  // Antenna mast + blinking aviation red beacon
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 5.2, 6), mat.rustIron);
  mast.position.set(tx, towerH + 2.4, tz);
  group.add(mast);

  const beaconMesh = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 12), mat.beaconRed);
  beaconMesh.position.set(tx, towerH + 5.1, tz);
  group.add(beaconMesh);

  // Diesel Generator Unit
  const gx = -1.5;
  const gz = 1.0;
  const genBase = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.35, 1.75), mat.darkStone);
  genBase.position.set(gx, 0.4, gz);
  genBase.castShadow = true;
  group.add(genBase);

  const engineHull = new THREE.Mesh(new THREE.BoxGeometry(2.45, 1.25, 1.45), mat.rustIron);
  engineHull.position.set(gx, 1.2, gz);
  engineHull.castShadow = true;
  engineHull.receiveShadow = true;
  group.add(engineHull);

  const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 1.85, 8), mat.rustIron);
  exhaust.position.set(gx - 0.85, 2.35, gz - 0.4);
  exhaust.castShadow = true;
  group.add(exhaust);

  const genFlywheel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.18, 16), mat.brass);
  genFlywheel.rotation.x = Math.PI / 2;
  genFlywheel.position.set(gx + 0.45, 1.15, gz + 0.78);
  group.add(genFlywheel);

  const controlBox = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.65, 0.25), mat.darkStone);
  controlBox.position.set(gx - 0.55, 1.38, gz + 0.78);
  group.add(controlBox);

  const statusLamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), mat.beaconRed);
  statusLamp.position.set(gx - 0.55, 1.56, gz + 0.92);
  group.add(statusLamp);

  // Fuel drums
  for (const [dx, dz] of [
    [1.4, 2.2],
    [2.3, 1.6],
  ]) {
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.05, 14), mat.rustIron);
    drum.position.set(dx, 0.76, dz);
    drum.castShadow = true;
    drum.receiveShadow = true;
    group.add(drum);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.16, 14), mat.brass);
    band.position.set(dx, 0.76, dz);
    group.add(band);
  }

  return { group, beaconMesh, statusLamp, genFlywheel };
}

/** Composite 5-part pickup models (Fuse, Battery, Flare) with brass/glass craft */
export function buildInteractableMesh(kind: InteractableKind, mat: MaterialBank): {
  group: THREE.Group;
  core: THREE.Mesh;
} {
  const group = new THREE.Group();

  if (kind === 'fuse') {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.12, 12), mat.brass);
    base.position.y = -0.34;
    const top = base.clone();
    top.position.y = 0.34;
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.58, 12), mat.fuseCore);
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.56, 12, 1, true), mat.lanternGlass);
    shield.material = mat.lanternGlass.clone();
    (shield.material as THREE.MeshPhysicalMaterial).opacity = 0.28;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.025, 6, 18), mat.rustIron);
    group.add(base, top, core, shield, ring);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.68, 6), mat.brass);
      rod.position.set(Math.cos(a) * 0.2, 0, Math.sin(a) * 0.2);
      group.add(rod);
    }
    return { group, core };
  }

  if (kind === 'battery') {
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.36, 0.2), mat.batteryBody);
    const termL = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.08, 8), mat.brass);
    termL.position.set(-0.07, 0.22, 0);
    const termR = termL.clone();
    termR.position.x = 0.07;
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.22), mat.rustIron);
    strap.position.y = -0.05;
    group.add(core, termL, termR, strap);
    return { group, core };
  }

  // Flare
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.38, 10), mat.flareBody);
  core.rotation.z = Math.PI / 2;
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.08, 10), mat.brass);
  cap.rotation.z = Math.PI / 2;
  cap.position.x = 0.19;
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.06, 10), mat.rustIron);
  tail.rotation.z = Math.PI / 2;
  tail.position.x = -0.19;
  group.add(core, cap, tail);
  return { group, core };
}

/** First-person tactical flashlight rig (inertia-lagged hand model!) */
export function buildFlashlightRig(mat: MaterialBank): THREE.Group {
  const rig = new THREE.Group();

  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.028, 0.24, 16), mat.rustIron);
  body.rotation.x = Math.PI / 2;
  rig.add(body);

  const rubberMat = new THREE.MeshPhysicalMaterial({
    color: 0x16181c,
    roughness: 0.78,
    metalness: 0.05,
    clearcoat: 0.15,
    clearcoatRoughness: 0.5,
  });
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0345, 0.0345, 0.1, 14), rubberMat);
  grip.rotation.x = Math.PI / 2;
  grip.position.z = 0.04;
  rig.add(grip);

  // Subtle knurled metal rings for realistic silhouette catchlights
  for (const rz of [-0.015, 0.015, 0.045, 0.075]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.0028, 6, 16), mat.rustIron);
    ring.position.z = rz;
    rig.add(ring);
  }

  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.036, 0.075, 18), mat.brass);
  bezel.rotation.x = Math.PI / 2;
  bezel.position.z = -0.14;
  rig.add(bezel);

  const lens = new THREE.Mesh(
    new THREE.CircleGeometry(0.044, 16),
    new THREE.MeshBasicMaterial({ color: 0xfff3dc })
  );
  lens.position.z = -0.179;
  lens.rotation.y = Math.PI;
  rig.add(lens);

  rig.scale.setScalar(0.76);
  rig.rotation.set(0.03, 0.08, 0);
  rig.position.set(0.24, -0.22, -0.44);
  return rig;
}

export interface ArticulatedCreature {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  eyes: THREE.Mesh[];
  archetype: EnemyArchetype;
  telegraphRing?: THREE.Mesh;
}

/**
 * Articulated hierarchical multi-part horror entities with joint pivots
 * so procedural gait cycles, breathing, head-tracking, and attack windups look deeply lifelike!
 */
export function buildCreatureModel(archetype: EnemyArchetype, mat: MaterialBank): ArticulatedCreature {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  addShadowDisc(root, mat.contactShadow, archetype === 'stalker' ? 1.1 : archetype === 'hound' ? 0.95 : 1.3);

  const eyes: THREE.Mesh[] = [];

  if (archetype === 'stalker') {
    // Tall weeping elongated nightmare (2.75m tall!)
    const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.28, 10), mat.shroud);
    pelvis.position.y = 1.18;
    body.add(pelvis);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.18, 0.95, 12), mat.flesh);
    torso.position.y = 1.72;
    torso.castShadow = true;
    body.add(torso);

    // Tattered shroud cloak hanging behind shoulders
    const cloak = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.85, 10, 1, true), mat.shroud);
    cloak.position.set(0, 1.25, 0.16);
    cloak.rotation.x = 0.14;
    body.add(cloak);

    // Rib ridges
    for (let i = 0; i < 4; i++) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.23 - i * 0.015, 0.025, 6, 12), mat.flesh);
      rib.rotation.x = Math.PI / 2;
      rib.position.set(0, 1.55 + i * 0.14, -0.06);
      body.add(rib);
    }

    // Elongated neck + gaunt skull
    const head = new THREE.Group();
    head.position.set(0, 2.24, -0.08);
    body.add(head);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.34, 8), mat.flesh);
    neck.position.y = 0.14;
    head.add(neck);

    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 14), mat.flesh);
    skull.scale.set(0.84, 1.22, 0.96);
    skull.position.y = 0.38;
    skull.castShadow = true;
    head.add(skull);

    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.14), mat.flesh);
    jaw.position.set(0, 0.18, -0.08);
    head.add(jaw);

    for (const sx of [-0.075, 0.075]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), mat.eyeGlow);
      eye.position.set(sx, 0.42, -0.17);
      head.add(eye);
      eyes.push(eye);
    }

    const makeArm = (sx: number): THREE.Group => {
      const g = new THREE.Group();
      g.position.set(sx * 0.36, 2.08, 0);
      const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.045, 0.85, 8), mat.flesh);
      upper.position.y = -0.42;
      upper.castShadow = true;
      g.add(upper);
      const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.032, 0.92, 8), mat.flesh);
      fore.position.set(0, -1.18, -0.14);
      fore.rotation.x = 0.32;
      g.add(fore);
      for (let c = -1; c <= 1; c++) {
        const claw = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.24, 5), mat.darkStone);
        claw.position.set(c * 0.03, -1.62, -0.28);
        claw.rotation.x = Math.PI * 0.78;
        g.add(claw);
      }
      body.add(g);
      return g;
    };

    const makeLeg = (sx: number): THREE.Group => {
      const g = new THREE.Group();
      g.position.set(sx * 0.18, 1.15, 0);
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.055, 0.62, 8), mat.flesh);
      thigh.position.y = -0.31;
      thigh.castShadow = true;
      const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.038, 0.62, 8), mat.flesh);
      shin.position.set(0, -0.88, 0.04);
      g.add(thigh, shin);
      root.add(g);
      return g;
    };

    return {
      root,
      body,
      head,
      armL: makeArm(-1),
      armR: makeArm(1),
      legL: makeLeg(-1),
      legR: makeLeg(1),
      eyes,
      archetype,
    };
  }

  if (archetype === 'hound') {
    // Low fast obsidian quadruped stalker
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 1.05), mat.houndSkin);
    spine.position.y = 0.64;
    spine.castShadow = true;
    body.add(spine);

    // Jagged spine ridges
    for (let i = 0; i < 5; i++) {
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.26, 5), mat.darkStone);
      spike.position.set(0, 0.88, -0.35 + i * 0.2);
      spike.rotation.x = -0.35;
      body.add(spike);
    }

    const head = new THREE.Group();
    head.position.set(0, 0.72, -0.58);
    body.add(head);

    const skull = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.26, 0.44), mat.houndSkin);
    skull.position.z = -0.18;
    skull.castShadow = true;
    head.add(skull);

    for (const sx of [-0.095, 0.095]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), mat.beaconRed);
      eye.position.set(sx, 0.04, -0.39);
      head.add(eye);
      eyes.push(eye);
    }

    const makeLeg = (px: number, pz: number): THREE.Group => {
      const g = new THREE.Group();
      g.position.set(px, 0.56, pz);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.038, 0.62, 8), mat.houndSkin);
      leg.position.y = -0.28;
      leg.castShadow = true;
      g.add(leg);
      body.add(g);
      return g;
    };

    return {
      root,
      body,
      head,
      armL: makeLeg(-0.26, -0.36),
      armR: makeLeg(0.26, -0.36),
      legL: makeLeg(-0.26, 0.38),
      legR: makeLeg(0.26, 0.38),
      eyes,
      archetype,
    };
  }

  // Sentinel: hovering hooded monolith guarding relics with shock ring telegraph
  const robe = new THREE.Mesh(new THREE.ConeGeometry(0.72, 2.45, 10), mat.shroud);
  robe.position.y = 1.65;
  robe.castShadow = true;
  body.add(robe);

  const shoulders = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.35, 0.5), mat.rustIron);
  shoulders.position.y = 2.48;
  body.add(shoulders);

  const head = new THREE.Group();
  head.position.set(0, 2.75, 0);
  body.add(head);

  const cowl = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.68, 8), mat.shroud);
  cowl.position.y = 0.25;
  head.add(cowl);

  const coreEye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 10), mat.sentinelEye);
  coreEye.position.set(0, 0.14, -0.22);
  head.add(coreEye);
  eyes.push(coreEye);

  const armL = new THREE.Group();
  armL.position.set(-0.62, 2.4, 0);
  const censerL = new THREE.Mesh(new THREE.OctahedronGeometry(0.18), mat.brass);
  censerL.position.y = -0.6;
  armL.add(censerL);
  body.add(armL);

  const armR = new THREE.Group();
  armR.position.set(0.62, 2.4, 0);
  const censerR = censerL.clone();
  armR.add(censerR);
  body.add(armR);

  const telegraphRing = new THREE.Mesh(
    new THREE.RingGeometry(1.8, 2.15, 28),
    new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  telegraphRing.rotation.x = -Math.PI / 2;
  telegraphRing.position.y = 0.08;
  root.add(telegraphRing);

  return {
    root,
    body,
    head,
    armL,
    armR,
    legL: new THREE.Group(),
    legR: new THREE.Group(),
    eyes,
    archetype,
    telegraphRing,
  };
}
