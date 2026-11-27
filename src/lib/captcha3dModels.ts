import * as THREE from 'three';

export type CaptchaShapeId = 'ship' | 'anchor' | 'sword' | 'key';

function createMaterialPalette() {
  const gold = new THREE.MeshPhysicalMaterial({
    color: 0xf6c445,
    metalness: 0.94,
    roughness: 0.18,
    clearcoat: 0.4,
    clearcoatRoughness: 0.2,
  });

  const antiqueBrass = new THREE.MeshStandardMaterial({
    color: 0xc98a2c,
    metalness: 0.85,
    roughness: 0.32,
  });

  const darkWood = new THREE.MeshStandardMaterial({
    color: 0x5c3317,
    metalness: 0.05,
    roughness: 0.76,
  });

  const teakWood = new THREE.MeshStandardMaterial({
    color: 0x9b6232,
    metalness: 0.04,
    roughness: 0.68,
  });

  const steel = new THREE.MeshPhysicalMaterial({
    color: 0xe2e8f0,
    metalness: 0.95,
    roughness: 0.16,
    clearcoat: 0.3,
  });

  const gunmetal = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.86,
    roughness: 0.34,
  });

  const sailCloth = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    metalness: 0.02,
    roughness: 0.86,
  });

  const crimson = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    metalness: 0.08,
    roughness: 0.55,
  });

  const leather = new THREE.MeshStandardMaterial({
    color: 0x2b1b12,
    metalness: 0.05,
    roughness: 0.84,
  });

  const cyanGem = new THREE.MeshPhysicalMaterial({
    color: 0x22d3ee,
    emissive: 0x0891b2,
    emissiveIntensity: 0.35,
    metalness: 0.15,
    roughness: 0.1,
    clearcoat: 1.0,
  });

  const rubyGem = new THREE.MeshPhysicalMaterial({
    color: 0xf43f5e,
    emissive: 0x9f1239,
    emissiveIntensity: 0.3,
    metalness: 0.15,
    roughness: 0.12,
    clearcoat: 1.0,
  });

  return {
    gold,
    antiqueBrass,
    darkWood,
    teakWood,
    steel,
    gunmetal,
    sailCloth,
    crimson,
    leather,
    cyanGem,
    rubyGem,
  };
}

function buildPirateShip(m: ReturnType<typeof createMaterialPalette>): THREE.Group {
  const group = new THREE.Group();

  // 1. Primary silhouette: tapered ship hull pointing straight UP (+Y)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 1.02);
  hullShape.bezierCurveTo(0.46, 0.55, 0.52, -0.2, 0.36, -0.82);
  hullShape.lineTo(0.24, -0.96);
  hullShape.lineTo(-0.24, -0.96);
  hullShape.lineTo(-0.36, -0.82);
  hullShape.bezierCurveTo(-0.52, -0.2, -0.46, 0.55, 0, 1.02);

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.28,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 3,
  });
  hullGeo.translate(0, 0, -0.14);
  const hullMesh = new THREE.Mesh(hullGeo, m.darkWood);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // 2. Inner raised teak deck
  const deckShape = new THREE.Shape();
  deckShape.moveTo(0, 0.84);
  deckShape.bezierCurveTo(0.34, 0.45, 0.38, -0.18, 0.25, -0.76);
  deckShape.lineTo(-0.25, -0.76);
  deckShape.bezierCurveTo(-0.38, -0.18, -0.34, 0.45, 0, 0.84);

  const deckGeo = new THREE.ExtrudeGeometry(deckShape, {
    depth: 0.08,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  deckGeo.translate(0, 0, 0.14);
  const deckMesh = new THREE.Mesh(deckGeo, m.teakWood);
  deckMesh.receiveShadow = true;
  group.add(deckMesh);

  // 3. Sharp golden bowsprit / prow spike pointing UP (+Y)
  const prowGeo = new THREE.ConeGeometry(0.11, 0.48, 12);
  const prowMesh = new THREE.Mesh(prowGeo, m.gold);
  prowMesh.position.set(0, 1.15, 0.14);
  prowMesh.castShadow = true;
  group.add(prowMesh);

  // 4. Stern golden cabin crown at bottom (-Y)
  const sternGeo = new THREE.BoxGeometry(0.46, 0.2, 0.18);
  const sternMesh = new THREE.Mesh(sternGeo, m.antiqueBrass);
  sternMesh.position.set(0, -0.78, 0.22);
  sternMesh.castShadow = true;
  group.add(sternMesh);

  // 5. Main mast rising forward (+Z) + finial orb
  const mastGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.72, 16);
  mastGeo.rotateX(Math.PI / 2);
  const mastMesh = new THREE.Mesh(mastGeo, m.antiqueBrass);
  mastMesh.position.set(0, 0.06, 0.46);
  mastMesh.castShadow = true;
  group.add(mastMesh);

  const finialMesh = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 16), m.gold);
  finialMesh.position.set(0, 0.06, 0.84);
  group.add(finialMesh);

  // 6. Main billowing sail (curved arc across X)
  const sailShape = new THREE.Shape();
  sailShape.moveTo(-0.62, 0.22);
  sailShape.quadraticCurveTo(0, 0.34, 0.62, 0.22);
  sailShape.lineTo(0.56, 0.02);
  sailShape.quadraticCurveTo(0, 0.14, -0.56, 0.02);
  sailShape.closePath();

  const sailGeo = new THREE.ExtrudeGeometry(sailShape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  sailGeo.translate(0, 0, 0.38);
  const sailMesh = new THREE.Mesh(sailGeo, m.sailCloth);
  sailMesh.castShadow = true;
  group.add(sailMesh);

  // Crimson stripe on main sail
  const stripeGeo = new THREE.BoxGeometry(0.32, 0.12, 0.27);
  const stripeMesh = new THREE.Mesh(stripeGeo, m.crimson);
  stripeMesh.position.set(0, 0.18, 0.51);
  group.add(stripeMesh);

  // 7. Fore sail near prow
  const foreSailGeo = new THREE.BoxGeometry(0.76, 0.11, 0.18);
  const foreSailMesh = new THREE.Mesh(foreSailGeo, m.sailCloth);
  foreSailMesh.position.set(0, 0.54, 0.36);
  foreSailMesh.castShadow = true;
  group.add(foreSailMesh);

  // 8. Port & Starboard cannons
  const cannonGeo = new THREE.CylinderGeometry(0.036, 0.052, 0.22, 12);
  [-1, 1].forEach((side) => {
    [-0.14, -0.44].forEach((yPos) => {
      const cannon = new THREE.Mesh(cannonGeo, m.gunmetal);
      cannon.rotation.z = side * (Math.PI / 2);
      cannon.position.set(side * 0.44, yPos, 0.14);
      cannon.castShadow = true;
      group.add(cannon);
    });
  });

  // 9. Cyan navigational gem on bow deck
  const bowGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), m.cyanGem);
  bowGem.position.set(0, 0.78, 0.24);
  group.add(bowGem);

  return group;
}

function buildGoldenAnchor(m: ReturnType<typeof createMaterialPalette>): THREE.Group {
  const group = new THREE.Group();

  // 1. Top shackle ring (+Y)
  const ringGeo = new THREE.TorusGeometry(0.22, 0.065, 16, 36);
  const ringMesh = new THREE.Mesh(ringGeo, m.gold);
  ringMesh.position.set(0, 0.96, 0);
  ringMesh.castShadow = true;
  group.add(ringMesh);

  // Crown collar connecting ring to shank
  const collarGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.14, 18);
  const collarMesh = new THREE.Mesh(collarGeo, m.antiqueBrass);
  collarMesh.position.set(0, 0.72, 0);
  group.add(collarMesh);

  // 2. Central heavy forged shank
  const shankGeo = new THREE.CylinderGeometry(0.085, 0.115, 1.48, 20);
  const shankMesh = new THREE.Mesh(shankGeo, m.gold);
  shankMesh.position.set(0, -0.02, 0);
  shankMesh.castShadow = true;
  group.add(shankMesh);

  // 3. Horizontal wooden/brass stock crossbar near top
  const stockGeo = new THREE.BoxGeometry(0.96, 0.14, 0.18);
  const stockMesh = new THREE.Mesh(stockGeo, m.darkWood);
  stockMesh.position.set(0, 0.48, 0);
  stockMesh.castShadow = true;
  group.add(stockMesh);

  [-0.48, 0.48].forEach((xEnd) => {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.12, 16), m.gold);
    cap.rotation.z = Math.PI / 2;
    cap.position.set(xEnd, 0.48, 0);
    group.add(cap);
  });

  // 4. Curved bottom anchor arms (TubeGeometry along CatmullRomCurve3)
  const armCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.78, -0.18, 0),
    new THREE.Vector3(-0.56, -0.66, 0),
    new THREE.Vector3(0, -0.86, 0),
    new THREE.Vector3(0.56, -0.66, 0),
    new THREE.Vector3(0.78, -0.18, 0),
  ]);
  const armGeo = new THREE.TubeGeometry(armCurve, 36, 0.085, 16, false);
  const armMesh = new THREE.Mesh(armGeo, m.gold);
  armMesh.castShadow = true;
  group.add(armMesh);

  // 5. Twin sharp barbed flukes pointing upward at arm ends
  const flukeShape = new THREE.Shape();
  flukeShape.moveTo(0, 0.24);
  flukeShape.lineTo(0.18, -0.14);
  flukeShape.lineTo(0, -0.06);
  flukeShape.lineTo(-0.18, -0.14);
  flukeShape.closePath();

  const flukeGeo = new THREE.ExtrudeGeometry(flukeShape, {
    depth: 0.1,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  flukeGeo.translate(0, 0, -0.05);

  const leftFluke = new THREE.Mesh(flukeGeo, m.steel);
  leftFluke.position.set(-0.79, -0.12, 0);
  leftFluke.rotation.z = 0.34;
  leftFluke.castShadow = true;
  group.add(leftFluke);

  const rightFluke = new THREE.Mesh(flukeGeo, m.steel);
  rightFluke.position.set(0.79, -0.12, 0);
  rightFluke.rotation.z = -0.34;
  rightFluke.castShadow = true;
  group.add(rightFluke);

  // 6. Bottom crown sphere & jewel
  const crownBall = new THREE.Mesh(new THREE.SphereGeometry(0.14, 18, 18), m.antiqueBrass);
  crownBall.position.set(0, -0.88, 0);
  group.add(crownBall);

  const centerGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), m.cyanGem);
  centerGem.position.set(0, 0.48, 0.13);
  group.add(centerGem);

  return group;
}

function buildPirateSword(m: ReturnType<typeof createMaterialPalette>): THREE.Group {
  const group = new THREE.Group();

  // 1. Primary steel blade pointing straight UP (+Y) with beveled edges
  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(0, 1.24);
  bladeShape.lineTo(0.19, 0.86);
  bladeShape.lineTo(0.17, -0.34);
  bladeShape.lineTo(-0.17, -0.34);
  bladeShape.lineTo(-0.19, 0.86);
  bladeShape.closePath();

  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.035,
    bevelSegments: 2,
  });
  bladeGeo.translate(0, 0, -0.03);
  const bladeMesh = new THREE.Mesh(bladeGeo, m.steel);
  bladeMesh.castShadow = true;
  group.add(bladeMesh);

  // 2. Central golden fuller spine on both sides
  const fullerGeo = new THREE.BoxGeometry(0.055, 1.15, 0.14);
  const fullerMesh = new THREE.Mesh(fullerGeo, m.antiqueBrass);
  fullerMesh.position.set(0, 0.34, 0);
  group.add(fullerMesh);

  // 3. Ornate pirate crossguard with upturned wing tips
  const guardShape = new THREE.Shape();
  guardShape.moveTo(-0.56, -0.22);
  guardShape.quadraticCurveTo(-0.28, -0.38, 0, -0.36);
  guardShape.quadraticCurveTo(0.28, -0.38, 0.56, -0.22);
  guardShape.lineTo(0.46, -0.44);
  guardShape.quadraticCurveTo(0, -0.52, -0.46, -0.44);
  guardShape.closePath();

  const guardGeo = new THREE.ExtrudeGeometry(guardShape, {
    depth: 0.18,
    bevelEnabled: true,
    bevelThickness: 0.035,
    bevelSize: 0.03,
    bevelSegments: 3,
  });
  guardGeo.translate(0, 0, -0.09);
  const guardMesh = new THREE.Mesh(guardGeo, m.gold);
  guardMesh.castShadow = true;
  group.add(guardMesh);

  // Guard ruby jewel
  const ruby = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), m.rubyGem);
  ruby.position.set(0, -0.38, 0.12);
  group.add(ruby);

  // 4. Turned ribbed leather grip (LatheGeometry)
  const gripPoints = [
    new THREE.Vector2(0.075, 0),
    new THREE.Vector2(0.09, 0.08),
    new THREE.Vector2(0.072, 0.15),
    new THREE.Vector2(0.092, 0.23),
    new THREE.Vector2(0.074, 0.31),
    new THREE.Vector2(0.092, 0.39),
    new THREE.Vector2(0.08, 0.46),
  ];
  const gripGeo = new THREE.LatheGeometry(gripPoints, 20);
  const gripMesh = new THREE.Mesh(gripGeo, m.leather);
  gripMesh.position.set(0, -0.92, 0);
  gripMesh.castShadow = true;
  group.add(gripMesh);

  // 5. Heavy golden pommel at bottom (-Y)
  const pommelGeo = new THREE.DodecahedronGeometry(0.16, 0);
  const pommelMesh = new THREE.Mesh(pommelGeo, m.gold);
  pommelMesh.position.set(0, -1.04, 0);
  pommelMesh.castShadow = true;
  group.add(pommelMesh);

  return group;
}

function buildTreasureKey(m: ReturnType<typeof createMaterialPalette>): THREE.Group {
  const group = new THREE.Group();

  // 1. Ornate top bow ring (+Y)
  const bowOuter = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.075, 18, 40), m.gold);
  bowOuter.position.set(0, 0.78, 0);
  bowOuter.castShadow = true;
  group.add(bowOuter);

  // Decorative crown lugs around bow (north, east, west)
  [
    [0, 1.15, 0],
    [-0.36, 0.78, 0],
    [0.36, 0.78, 0],
  ].forEach(([x, y, z]) => {
    const lug = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 14), m.gold);
    lug.position.set(x, y, z);
    group.add(lug);
  });

  // Glowing cyan jewel centered inside bow
  const bowGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.17, 0), m.cyanGem);
  bowGem.position.set(0, 0.78, 0);
  group.add(bowGem);

  // 2. Turned ornamental shaft (LatheGeometry) extending down (-Y)
  const shaftPoints = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.1, 0.05),
    new THREE.Vector2(0.085, 0.25),
    new THREE.Vector2(0.085, 1.12),
    new THREE.Vector2(0.15, 1.18),
    new THREE.Vector2(0.09, 1.26),
    new THREE.Vector2(0.14, 1.32),
  ];
  const shaftGeo = new THREE.LatheGeometry(shaftPoints, 24);
  const shaftMesh = new THREE.Mesh(shaftGeo, m.gold);
  shaftMesh.position.set(0, -0.92, 0);
  shaftMesh.castShadow = true;
  group.add(shaftMesh);

  // 3. Asymmetric beveled key teeth extending firmly to the RIGHT (+X) near bottom (-Y)
  const teethShape = new THREE.Shape();
  teethShape.moveTo(0.06, -0.28);
  teethShape.lineTo(0.56, -0.28);
  teethShape.lineTo(0.56, -0.44);
  teethShape.lineTo(0.32, -0.44);
  teethShape.lineTo(0.32, -0.58);
  teethShape.lineTo(0.52, -0.58);
  teethShape.lineTo(0.52, -0.78);
  teethShape.lineTo(0.06, -0.78);
  teethShape.closePath();

  const teethGeo = new THREE.ExtrudeGeometry(teethShape, {
    depth: 0.11,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  teethGeo.translate(0, 0, -0.055);
  const teethMesh = new THREE.Mesh(teethGeo, m.antiqueBrass);
  teethMesh.castShadow = true;
  group.add(teethMesh);

  // End tip ruby on bottom of shaft
  const tipRing = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.035, 12, 24), m.antiqueBrass);
  tipRing.rotation.x = Math.PI / 2;
  tipRing.position.set(0, -0.92, 0);
  group.add(tipRing);

  return group;
}

export function buildCaptchaSubjectGroup(shapeId: CaptchaShapeId | string): THREE.Group {
  const palette = createMaterialPalette();
  switch (shapeId) {
    case 'anchor':
      return buildGoldenAnchor(palette);
    case 'sword':
      return buildPirateSword(palette);
    case 'key':
      return buildTreasureKey(palette);
    case 'ship':
    default:
      return buildPirateShip(palette);
  }
}

export function buildCompassDialBackdrop(accentHex: number): THREE.Group {
  const group = new THREE.Group();

  // Recessed abyssal plate
  const plateGeo = new THREE.CylinderGeometry(1.52, 1.56, 0.1, 48);
  plateGeo.rotateX(Math.PI / 2);
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x071426,
    metalness: 0.35,
    roughness: 0.65,
  });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.z = -0.34;
  plate.receiveShadow = true;
  group.add(plate);

  // Outer glowing accent bezel ring
  const bezelGeo = new THREE.TorusGeometry(1.52, 0.055, 16, 64);
  const bezelMat = new THREE.MeshPhysicalMaterial({
    color: accentHex,
    metalness: 0.88,
    roughness: 0.22,
    emissive: accentHex,
    emissiveIntensity: 0.14,
  });
  const bezel = new THREE.Mesh(bezelGeo, bezelMat);
  bezel.position.z = -0.26;
  group.add(bezel);

  // Instanced 8 compass ticks (every 45 degrees)
  const tickGeo = new THREE.BoxGeometry(0.06, 0.18, 0.05);
  const tickMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.85,
    roughness: 0.25,
  });
  const ticks = new THREE.InstancedMesh(tickGeo, tickMat, 8);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 8; i++) {
    const rad = (i * Math.PI) / 4;
    const radius = 1.36;
    dummy.position.set(Math.sin(rad) * radius, Math.cos(rad) * radius, -0.27);
    dummy.rotation.set(0, 0, -rad);
    dummy.scale.set(i % 2 === 0 ? 1.25 : 0.85, i % 2 === 0 ? 1.15 : 0.85, 1);
    dummy.updateMatrix();
    ticks.setMatrixAt(i, dummy.matrix);
  }
  ticks.instanceMatrix.needsUpdate = true;
  ticks.computeBoundingSphere();
  group.add(ticks);

  return group;
}

export function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((mat) => materials.add(mat));
      } else {
        materials.add(mesh.material);
      }
    }
  });

  geometries.forEach((g) => g.dispose());
  materials.forEach((mat) => mat.dispose());
}
