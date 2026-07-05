// ===========================================================================
// HOLLOW ROAD — a PS1-style walking-sim horror.
// Pure three.js, no build step. See README.md for how to run.
//
// Structure of this file:
//   1. Constants & seeded RNG
//   2. Renderer / low-res PS1 post pipeline (+ anxiety pass uniforms)
//   3. Scene, fog, lights, materials (with vertex-snap shader injection)
//   4. Level 1 world gen (branching path, trees, house, notes, key)
//   5. Player: pointer lock, movement (walk + sprint), collision
//   6. Audio (ambient loops w/ indoor filtering, footsteps, events, sfx)
//   7. Flashlight & battery
//   8. Interaction & UI state machine (title/playing/reading/map/code/…)
//   9. Level 2 hookup (see level2.js) + map overlay + code overlay
//  10. Main loop
//  11. Debug: #peek / #peek2 / #smoke
// ===========================================================================

import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { PS1_SNAP_CHUNK, POST_VERT, POST_FRAG } from './shaders.js';
import { createLevel2 } from './level2.js';

// ---------------------------------------------------------------------------
// 1. Constants & seeded RNG
// ---------------------------------------------------------------------------

const SEED = 1987;                       // change for a different layout
const RT_WIDTH = 320, RT_HEIGHT = 240;   // PS1-ish internal resolution
const BOUND_X = 50, BOUND_Z = 110;       // playable half-extents (fenced)
const PATH_WIDTH = 3.2;
const BRANCH_WIDTH = 2.3;
const PLAYER_RADIUS = 0.35;
const EYE_HEIGHT = 1.65;
const WALK_SPEED = 3.4;                  // m/s
const SPRINT_MULT = 1.7;                 // hold Shift — no stamina limit
const MOUSE_SENSITIVITY = 1.4;           // ~1.4x the old default look speed
const STEP_DISTANCE = 1.5;               // meters between footstep sounds
const START_GRACE = 2.0;                 // seconds of ambient-only before movement
const NOTE_COUNT = 4;
const FOG_COLOR = 0x353a36;              // desaturated gray-green
const BATTERY_SECONDS = 110;             // full charge → empty, light on
const FLASH_INTENSITY = 46;

// Mulberry32 — tiny seeded PRNG so the procedural layout is reproducible.
function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const rng = mulberry32(SEED);
const rngRange = (min, max) => min + rng() * (max - min);

// ---------------------------------------------------------------------------
// 2. Renderer + low-res render target + dithered upscale pass
// ---------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(FOG_COLOR);
document.body.appendChild(renderer.domElement);

// The whole scene renders into this tiny buffer, then gets stretched to the
// screen with NearestFilter — that's the chunky-pixel PS1 look.
const renderTarget = new THREE.WebGLRenderTarget(RT_WIDTH, RT_HEIGHT, {
    magFilter: THREE.NearestFilter,
    minFilter: THREE.NearestFilter,
    depthBuffer: true,
});

const postScene = new THREE.Scene();
const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const postMaterial = new THREE.ShaderMaterial({
    uniforms: {
        tDiffuse: { value: renderTarget.texture },
        uResolution: { value: new THREE.Vector2(RT_WIDTH, RT_HEIGHT) },
        uAberration: { value: 0 },  // chromatic aberration (anxiety pass)
        uVignette: { value: 0 },    // vignette (indoors + anxiety)
    },
    vertexShader: POST_VERT,
    fragmentShader: POST_FRAG,
    depthTest: false,
    depthWrite: false,
});
postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMaterial));

// ---------------------------------------------------------------------------
// 3. Scene, camera, fog, lights, material helpers
// ---------------------------------------------------------------------------

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.13); // ~10 m effective visibility

const camera = new THREE.PerspectiveCamera(
    70, window.innerWidth / window.innerHeight, 0.1, 120
);

// Dim, cold base light — the lamps do the rest.
scene.add(new THREE.HemisphereLight(0x8f9a94, 0x39332a, 0.75));

// Inject the PS1 vertex-snap chunk into any material.
function applyPS1(material) {
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
            '#include <project_vertex>', PS1_SNAP_CHUNK
        );
    };
    return material;
}

// Small procedural canvas textures — deliberately tiny + NearestFilter +
// no mipmaps for that crunchy PS1 texel look.
function makeTexture(size, painter, repeatX = 1, repeatY = 1) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    painter(cv.getContext('2d'), size);
    const tex = new THREE.CanvasTexture(cv);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function noisePaint(ctx, size, baseR, baseG, baseB, variation) {
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const n = (rng() - 0.5) * 2 * variation;
            ctx.fillStyle = `rgb(${(baseR + n) | 0},${(baseG + n) | 0},${(baseB + n) | 0})`;
            ctx.fillRect(x, y, 1, 1);
        }
    }
}

const grassTex = makeTexture(64, (ctx, s) => noisePaint(ctx, s, 58, 66, 52, 14), 50, 100);
const dirtTex = makeTexture(64, (ctx, s) => noisePaint(ctx, s, 118, 104, 82, 16), 1, 60);
const plankTex = makeTexture(64, (ctx, s) => {
    noisePaint(ctx, s, 82, 72, 58, 12);
    // vertical plank seams
    ctx.fillStyle = 'rgba(20,16,12,0.65)';
    for (let x = 0; x < s; x += 8) ctx.fillRect(x, 0, 1, s);
}, 2, 1);

// Shared low-poly materials (all Lambert + vertex snapping, muted palette).
const MAT = {
    grass:   applyPS1(new THREE.MeshLambertMaterial({ map: grassTex })),
    dirt:    applyPS1(new THREE.MeshLambertMaterial({ map: dirtTex })),
    plank:   applyPS1(new THREE.MeshLambertMaterial({ map: plankTex })),
    trunk:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x4a3f33 })),
    foliage: applyPS1(new THREE.MeshLambertMaterial({ color: 0x2f3b2c })),
    rock:    applyPS1(new THREE.MeshLambertMaterial({ color: 0x5b5d58 })),
    metal:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x3d4245 })),
    rust:    applyPS1(new THREE.MeshLambertMaterial({ color: 0x4e4038 })),
    wood:    applyPS1(new THREE.MeshLambertMaterial({ color: 0x54483a })),
    roof:    applyPS1(new THREE.MeshLambertMaterial({ color: 0x2e2a24 })),
    glass:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x0c100c, emissive: 0x060906 })),
    paper:   applyPS1(new THREE.MeshLambertMaterial({
                 color: 0xd8d2bd, emissive: 0x36342b, side: THREE.DoubleSide })),
    bulb:    applyPS1(new THREE.MeshLambertMaterial({
                 color: 0xd9e6c9, emissive: 0x9aa886 })),
    door:    applyPS1(new THREE.MeshLambertMaterial({ color: 0x5a3a33 })),
    gold:    applyPS1(new THREE.MeshLambertMaterial({
                 color: 0xc9a44a, emissive: 0x6a5210 })),
};
// Invisible material for oversized interaction hitboxes (raycast-only).
const hitMat = new THREE.MeshBasicMaterial({ visible: false });

// ---------------------------------------------------------------------------
// 4. Level 1 world generation
// ---------------------------------------------------------------------------

// --- Colliders --------------------------------------------------------------
// Simple 2D collision world: circles (trees, rocks, poles) and AABBs
// (bench, car, house). The player is a circle; resolution pushes it out.
const circleColliders = []; // { x, z, r }
const boxColliders = [];    // { minX, maxX, minZ, maxZ }

function addCircle(x, z, r) { circleColliders.push({ x, z, r }); }
function addBox(cx, cz, hx, hz) {
    boxColliders.push({ minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz });
}

// --- Winding main path --------------------------------------------------------
const waypoints = [];
{
    let x = 0;
    for (let z = BOUND_Z - 6; z >= -(BOUND_Z - 14); z -= 12) {
        waypoints.push(new THREE.Vector3(x, 0, z));
        x = THREE.MathUtils.clamp(x + rngRange(-10, 10), -30, 30);
    }
}
const pathCurve = new THREE.CatmullRomCurve3(waypoints);

// --- Side branches -------------------------------------------------------------
// Three forks off the main path: one leads to a note, one is a true dead end
// (nothing at the end — just the walk back), one is where the key will appear.
const UP = new THREE.Vector3(0, 1, 0);
function makeBranch(t, side, len) {
    const start = pathCurve.getPointAt(t);
    const tan = pathCurve.getTangentAt(t);
    const dir = new THREE.Vector3(-tan.z, 0, tan.x).multiplyScalar(side).normalize();
    const pts = [start.clone()];
    const p = start.clone();
    for (let i = 0; i < 4; i++) {
        dir.applyAxisAngle(UP, rngRange(-0.45, 0.45));
        p.addScaledVector(dir, len / 4);
        p.x = THREE.MathUtils.clamp(p.x, -BOUND_X + 5, BOUND_X - 5);
        p.z = THREE.MathUtils.clamp(p.z, -BOUND_Z + 5, BOUND_Z - 5);
        pts.push(p.clone());
    }
    return new THREE.CatmullRomCurve3(pts);
}
const branchNote = makeBranch(0.30, 1, 27);   // → note 2
const branchDead = makeBranch(0.52, -1, 34);  // → nothing at all
const branchKey = makeBranch(0.74, 1, 26);    // → the key, once it exists

// Combined sample points for "how far is (x,z) from any walkable path".
const pathPoints = [
    ...pathCurve.getSpacedPoints(260),
    ...branchNote.getSpacedPoints(50),
    ...branchDead.getSpacedPoints(50),
    ...branchKey.getSpacedPoints(50),
];

function distToPath(x, z) {
    let best = Infinity;
    for (const p of pathPoints) {
        const dx = x - p.x, dz = z - p.z;
        const d = dx * dx + dz * dz;
        if (d < best) best = d;
    }
    return Math.sqrt(best);
}

// Point on the main path at parameter t, offset sideways by `side` meters.
function pathSpot(t, side) {
    const p = pathCurve.getPointAt(t);
    const tan = pathCurve.getTangentAt(t);
    const nx = -tan.z, nz = tan.x; // left normal in XZ
    return new THREE.Vector3(p.x + nx * side, 0, p.z + nz * side);
}

// --- Ground -----------------------------------------------------------------
const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(BOUND_X * 2 + 4, BOUND_Z * 2 + 4), MAT.grass
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

// --- Path ribbons (strips of quads following each curve) ---------------------
function buildRibbon(curve, width, segs) {
    const positions = new Float32Array((segs + 1) * 2 * 3);
    const uvs = new Float32Array((segs + 1) * 2 * 2);
    const indices = [];
    for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const p = curve.getPointAt(t);
        const tan = curve.getTangentAt(t);
        const nx = -tan.z, nz = tan.x;
        const w = width / 2;
        positions.set([p.x + nx * w, 0.03, p.z + nz * w], i * 6);
        positions.set([p.x - nx * w, 0.03, p.z - nz * w], i * 6 + 3);
        uvs.set([0, t], i * 4);
        uvs.set([1, t], i * 4 + 2);
        if (i < segs) {
            const a = i * 2;
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, MAT.dirt);
}
scene.add(buildRibbon(pathCurve, PATH_WIDTH, 200));
scene.add(buildRibbon(branchNote, BRANCH_WIDTH, 50));
scene.add(buildRibbon(branchDead, BRANCH_WIDTH, 50));
scene.add(buildRibbon(branchKey, BRANCH_WIDTH, 50));

// --- Key landmark spots (used for clearings before scattering trees) ---------
const noteSpots = [
    pathSpot(0.05, 1.2),                 // near the start — teaches the mechanic
    branchNote.getPointAt(0.94),         // deep down a side branch
    pathSpot(0.88, -1.3),                // near the far end of the main path
    pathSpot(0.45, -8.5),                // off-path, screened behind dense trees
];
const keySpot = branchKey.getPointAt(0.94);
const housePos = new THREE.Vector3();
let houseRotY = 0;
{
    const anchor = pathCurve.getPointAt(0.995);
    const tan = pathCurve.getTangentAt(0.98);
    // snap to a world axis so the house AABB collider stays honest
    houseRotY = Math.round(Math.atan2(tan.x, tan.z) / (Math.PI / 2)) * (Math.PI / 2);
    const fwd = new THREE.Vector3(Math.sin(houseRotY), 0, Math.cos(houseRotY));
    housePos.copy(anchor).addScaledVector(fwd, 5.6);
    housePos.x = THREE.MathUtils.clamp(housePos.x, -BOUND_X + 6, BOUND_X - 6);
    housePos.z = THREE.MathUtils.clamp(housePos.z, -BOUND_Z + 6, BOUND_Z - 6);
}
const clearings = [
    ...noteSpots.map(p => ({ x: p.x, z: p.z, r: 1.3 })),
    { x: keySpot.x, z: keySpot.z, r: 1.5 },
    { x: housePos.x, z: housePos.z, r: 7.5 },
];
const inClearing = (x, z) =>
    clearings.some(c => (c.x - x) ** 2 + (c.z - z) ** 2 < c.r * c.r);

// --- Perimeter fence (instanced wall segments) -------------------------------
{
    const SEG = 4;
    const segGeo = new THREE.BoxGeometry(SEG, 2.5, 0.14);
    segGeo.translate(0, 1.25, 0);
    const placements = [];
    for (let x = -BOUND_X + SEG / 2; x < BOUND_X; x += SEG) {
        placements.push([x, BOUND_Z, 0], [x, -BOUND_Z, 0]);
    }
    for (let z = -BOUND_Z + SEG / 2; z < BOUND_Z; z += SEG) {
        placements.push([BOUND_X, z, Math.PI / 2], [-BOUND_X, z, Math.PI / 2]);
    }
    const fence = new THREE.InstancedMesh(segGeo, MAT.plank, placements.length);
    const m = new THREE.Matrix4();
    placements.forEach(([x, z, ry], i) => {
        m.makeRotationY(ry).setPosition(x, 0, z);
        fence.setMatrixAt(i, m);
    });
    scene.add(fence);
    // (No per-segment colliders — the player position is clamped to bounds.)
}

// --- Trees (two instanced meshes: trunks + foliage cones) --------------------
const treeSpots = [];
{
    const TREES = 300;
    const trunkGeo = new THREE.CylinderGeometry(0.15, 0.28, 2.6, 5);
    trunkGeo.translate(0, 1.3, 0);
    const foliageGeo = new THREE.ConeGeometry(1.5, 3.4, 6);
    foliageGeo.translate(0, 4.1, 0);
    const trunks = new THREE.InstancedMesh(trunkGeo, MAT.trunk, TREES);
    const crowns = new THREE.InstancedMesh(foliageGeo, MAT.foliage, TREES);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    let placed = 0;

    function placeTree(x, z, s) {
        q.setFromAxisAngle(UP, rng() * Math.PI * 2);
        m.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(s, s, s));
        trunks.setMatrixAt(placed, m);
        crowns.setMatrixAt(placed, m);
        treeSpots.push({ x, z });
        addCircle(x, z, 0.32 * s);
        placed++;
    }

    // A deliberate screen of dense trees between the path and the hidden note,
    // so it's only spotted by players who step off the road and look.
    {
        const hidden = noteSpots[3];
        const anchor = pathSpot(0.45, 0);
        const toward = new THREE.Vector3().subVectors(anchor, hidden).setY(0).normalize();
        const perp = new THREE.Vector3(-toward.z, 0, toward.x);
        for (let k = 0; k < 6; k++) {
            const along = rngRange(2.4, 4.6);
            const side = rngRange(-3.2, 3.2);
            const x = hidden.x + toward.x * along + perp.x * side;
            const z = hidden.z + toward.z * along + perp.z * side;
            if (distToPath(x, z) < PATH_WIDTH / 2 + 1.2) continue;
            placeTree(x, z, rngRange(1.2, 1.7));
        }
    }

    let guard = 0;
    while (placed < TREES && guard++ < TREES * 40) {
        const x = rngRange(-BOUND_X + 2, BOUND_X - 2);
        const z = rngRange(-BOUND_Z + 2, BOUND_Z - 2);
        if (distToPath(x, z) < PATH_WIDTH / 2 + 1.8) continue;
        if (inClearing(x, z)) continue;
        if (treeSpots.some(t => (t.x - x) ** 2 + (t.z - z) ** 2 < 1.8 ** 2)) continue;
        placeTree(x, z, rngRange(0.8, 1.7));
    }
    trunks.count = crowns.count = placed;
    scene.add(trunks, crowns);
}

// --- Rocks (instanced, half-buried) ------------------------------------------
{
    const ROCKS = 60;
    const rockGeo = new THREE.DodecahedronGeometry(0.5, 0);
    const rocks = new THREE.InstancedMesh(rockGeo, MAT.rock, ROCKS);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    let placed = 0, guard = 0;
    while (placed < ROCKS && guard++ < ROCKS * 40) {
        const x = rngRange(-BOUND_X + 2, BOUND_X - 2);
        const z = rngRange(-BOUND_Z + 2, BOUND_Z - 2);
        if (distToPath(x, z) < PATH_WIDTH / 2 + 0.9) continue;
        if (inClearing(x, z)) continue;
        const s = rngRange(0.4, 1.3);
        e.set(rng() * 0.5, rng() * Math.PI * 2, rng() * 0.5);
        q.setFromEuler(e);
        m.compose(new THREE.Vector3(x, s * 0.18, z), q, new THREE.Vector3(s, s * 0.7, s));
        rocks.setMatrixAt(placed, m);
        if (s > 0.7) addCircle(x, z, 0.5 * s);
        placed++;
    }
    rocks.count = placed;
    scene.add(rocks);
}

// --- Streetlamps along the path -----------------------------------------------
const lampLights = [];
{
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.1, 3.6, 6);
    poleGeo.translate(0, 1.8, 0);
    const headGeo = new THREE.BoxGeometry(0.35, 0.22, 0.35);
    function placeLamp(spot, flicker) {
        const pole = new THREE.Mesh(poleGeo, MAT.metal);
        pole.position.copy(spot);
        const head = new THREE.Mesh(headGeo, MAT.bulb);
        head.position.set(spot.x, 3.55, spot.z);
        // r160 uses physical light units — point lights need real intensity.
        const light = new THREE.PointLight(0xd8e6c0, 26, 12, 2);
        light.position.set(spot.x, 3.3, spot.z);
        scene.add(pole, head, light);
        lampLights.push({ light, base: 26, flicker });
        addCircle(spot.x, spot.z, 0.16);
    }
    for (let i = 0; i < 10; i++) {
        const t = 0.05 + i * 0.099;
        // A couple of lamps get a nervous flicker; the rest just breathe.
        placeLamp(pathSpot(t, (i % 2 === 0 ? 1 : -1) * (PATH_WIDTH / 2 + 0.7)),
            i === 3 || i === 7);
    }
    // one lamp partway down each branch, so forks read as "somewhere to go"
    for (const b of [branchNote, branchDead, branchKey]) {
        const p = b.getPointAt(0.55);
        const tan = b.getTangentAt(0.55);
        placeLamp(new THREE.Vector3(p.x - tan.z * 1.6, 0, p.z + tan.x * 1.6), true);
    }
}

// --- Props: a bench and a broken car ------------------------------------------
{
    // Bench beside the path.
    const spot = pathSpot(0.48, PATH_WIDTH / 2 + 1.2);
    const bench = new THREE.Group();
    const seat = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.5), MAT.wood);
    seat.position.y = 0.5;
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 0.08), MAT.wood);
    back.position.set(0, 0.85, -0.23);
    const legGeo = new THREE.BoxGeometry(0.08, 0.5, 0.45);
    const legL = new THREE.Mesh(legGeo, MAT.metal); legL.position.set(-0.75, 0.25, 0);
    const legR = new THREE.Mesh(legGeo, MAT.metal); legR.position.set(0.75, 0.25, 0);
    bench.add(seat, back, legL, legR);
    bench.position.copy(spot);
    bench.rotation.y = rng() * Math.PI * 2;
    scene.add(bench);
    addBox(spot.x, spot.z, 1.1, 1.1);
}
{
    // Abandoned car, slightly sunk and tilted.
    const spot = pathSpot(0.26, -(PATH_WIDTH / 2 + 1.6));
    const car = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.9, 1.8), MAT.rust);
    body.position.y = 0.55;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.7, 1.6), MAT.rust);
    cabin.position.set(-0.2, 1.3, 0);
    const wheelGeo = new THREE.CylinderGeometry(0.35, 0.35, 0.25, 8);
    wheelGeo.rotateX(Math.PI / 2);
    for (const [wx, wz] of [[-1.4, 0.95], [1.4, 0.95], [-1.4, -0.95], [1.4, -0.95]]) {
        const w = new THREE.Mesh(wheelGeo, MAT.metal);
        w.position.set(wx, 0.3, wz);
        car.add(w);
    }
    car.add(body, cabin);
    car.position.set(spot.x, -0.08, spot.z);
    car.rotation.set(0, rngRange(0.2, 0.6), 0.045);
    scene.add(car);
    addBox(spot.x, spot.z, 2.5, 2.0);
}

// --- Notes ---------------------------------------------------------------------

// HTML content for each note (styles: fragmented / trailing off / repetition /
// second person + redaction). Rendered into the paper overlay.
const NOTE_TEXTS = [
`cold again. third night.

the lamps stay lit. nobody comes to light them.

counted the fence posts on the way home. wrong number.

counted the <span class="strike">people</span> posts again.

worse.`,

`i thought it was the wind at first because the wind here sounds like breathing if you stand still long enough but on tuesday the wind stopped completely and the sound didnt it kept going under the fog low and patient and a little closer every night and tonight it is right outside the`,

`the house at the end was not always at the end.

some nights it stands closer. it is patient about it.

i locked the door and threw the key off the road, where the walking gives up.

it was on my table again this morning. the key wants to be found.

the house wants to be entered. don't. <span class="strike">don't.</span> you will anyway.`,

`you found this one. that means you stepped off the road.

that's how it starts. first you look. then you wander.

then the road stops pretending to know you.

get back on the path. count your steps home.

if the steps start counting themselves, run.`,
];

const interactables = []; // hit meshes; userData: { kind, label, ... }
const paperMeshes = [];   // for the idle sway animation
const notes = [];         // { group, hit, collected }

{
    const postGeo = new THREE.BoxGeometry(0.06, 0.95, 0.06);
    postGeo.translate(0, 0.475, 0);
    const paperGeo = new THREE.PlaneGeometry(0.28, 0.38);
    for (let i = 0; i < NOTE_COUNT; i++) {
        const group = new THREE.Group();
        group.position.copy(noteSpots[i]);
        group.rotation.y = rng() * Math.PI * 2;

        const post = new THREE.Mesh(postGeo, MAT.wood);
        const paper = new THREE.Mesh(paperGeo, MAT.paper);
        paper.position.set(0, 0.98, 0.04);
        paper.rotation.x = -0.15;
        paperMeshes.push(paper);

        // Generous invisible hitbox so aiming at the note is forgiving.
        const hit = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), hitMat);
        hit.position.y = 0.9;
        hit.userData = { kind: 'note', index: i, label: 'read the note' };

        group.add(post, paper, hit);
        scene.add(group);
        interactables.push(hit);
        notes.push({ group, hit, collected: false });
    }
}

// --- The house at the end of the road -------------------------------------------
// It's there from the start — a dark shape past the last lamp, with one warm
// porch light. The door stays locked until the key is found.
let porchLight, houseDoorPivot;
{
    const house = new THREE.Group();
    house.position.copy(housePos);
    house.rotation.y = houseRotY + Math.PI; // front (+z local) faces the path

    const body = new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.0, 5.2), MAT.plank);
    body.position.y = 1.5;
    house.add(body);

    // simple gabled roof: two slanted slabs + a filler board at each gable
    for (const s of [-1, 1]) {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.14, 5.8), MAT.roof);
        slab.position.set(s * 1.55, 3.85, 0);
        slab.rotation.z = -s * 0.52;
        house.add(slab);
    }
    for (const s of [-1, 1]) {
        const gable = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.15, 0.14), MAT.plank);
        gable.position.set(0, 3.5, s * 2.55);
        house.add(gable);
    }

    // door: jambs + a hinged slab (it swings when the game moves indoors)
    const jambGeo = new THREE.BoxGeometry(0.16, 2.3, 0.16);
    const jambL = new THREE.Mesh(jambGeo, MAT.wood); jambL.position.set(-0.62, 1.15, 2.62);
    const jambR = new THREE.Mesh(jambGeo, MAT.wood); jambR.position.set(0.62, 1.15, 2.62);
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.16, 0.16), MAT.wood);
    lintel.position.set(0, 2.35, 2.62);
    houseDoorPivot = new THREE.Group();
    houseDoorPivot.position.set(-0.53, 0, 2.62);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(1.06, 2.2, 0.09), MAT.door);
    slab.position.set(0.53, 1.1, 0);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 5), MAT.gold);
    knob.position.set(0.91, 1.05, 0.08);
    houseDoorPivot.add(slab, knob);
    house.add(jambL, jambR, lintel, houseDoorPivot);

    // two dark windows either side of the door
    for (const s of [-1, 1]) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.08), MAT.glass);
        win.position.set(s * 2.0, 1.7, 2.62);
        house.add(win);
    }

    // porch light — the beacon that makes the house readable through the fog
    const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.22), MAT.bulb);
    bulb.position.set(0, 2.62, 2.8);
    porchLight = new THREE.PointLight(0xe8c58a, 24, 16, 2);
    porchLight.position.set(0, 2.55, 3.0);
    house.add(bulb, porchLight);

    const hit = new THREE.Mesh(new THREE.SphereGeometry(0.95, 8, 6), hitMat);
    hit.position.set(0, 1.1, 2.62);
    hit.userData = {
        kind: 'housedoor',
        label: () => inventory.houseKey ? 'unlock the door' : 'try the door',
    };
    house.add(hit);
    interactables.push(hit);

    scene.add(house);
    // axis-snapped rotation → the AABB is exact (swap extents for 90°/270°)
    const odd = Math.abs(Math.round(houseRotY / (Math.PI / 2))) % 2 === 1;
    addBox(housePos.x, housePos.z, odd ? 2.7 : 3.3, odd ? 3.3 : 2.7);
}

// --- The house key (spawns once all notes are read) ------------------------------
const keyGroup = new THREE.Group();
let keyHit;
{
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.8, 6), MAT.wood);
    post.position.y = 0.4;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.028, 6, 10), MAT.gold);
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.022), MAT.gold);
    shaft.position.x = 0.15;
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.1, 0.022), MAT.gold);
    tooth.position.set(0.21, -0.065, 0);
    const key = new THREE.Group();
    key.add(ring, shaft, tooth);
    key.position.y = 1.05;
    key.name = 'key';
    const glint = new THREE.PointLight(0xd8b25a, 3, 4.5, 2);
    glint.position.y = 1.15;
    keyGroup.add(post, key, glint);
    keyGroup.position.copy(keySpot);
    keyGroup.visible = false;
    scene.add(keyGroup);

    keyHit = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), hitMat);
    keyHit.position.set(keySpot.x, 1.0, keySpot.z);
    keyHit.userData = { kind: 'key', label: 'take the key' };
    scene.add(keyHit);
    // NOT interactable until spawnHouseKey()
}

// ---------------------------------------------------------------------------
// 5. Player: pointer lock, movement, collision
// ---------------------------------------------------------------------------

const controls = new PointerLockControls(camera, document.body);
controls.pointerSpeed = MOUSE_SENSITIVITY;
scene.add(controls.getObject());

// Spawn at the start of the path, looking down it.
{
    const start = pathCurve.getPointAt(0.015);
    const ahead = pathCurve.getPointAt(0.06);
    camera.position.set(start.x, EYE_HEIGHT, start.z);
    camera.lookAt(ahead.x, EYE_HEIGHT, ahead.z);
}

const keys = { w: false, a: false, s: false, d: false, shift: false };
window.addEventListener('keydown', (e) => onKey(e.code, true));
window.addEventListener('keyup', (e) => onKey(e.code, false));
function onKey(code, down) {
    if (state === 'code') return; // typing the code — the input owns the keys
    switch (code) {
        case 'KeyW': case 'ArrowUp':    keys.w = down; break;
        case 'KeyS': case 'ArrowDown':  keys.s = down; break;
        case 'KeyA': case 'ArrowLeft':  keys.a = down; break;
        case 'KeyD': case 'ArrowRight': keys.d = down; break;
        case 'ShiftLeft': case 'ShiftRight': keys.shift = down; break;
        case 'KeyE': if (down) handleInteractKey(); break;
        case 'KeyM': if (down) toggleMap(); break;
    }
}

// Which world the player is currently in. `active` points at that level's
// collision arrays / interactables / scene, so the loop never branches much.
let level = 1;
const active = {
    scene,
    circles: circleColliders,
    boxes: boxColliders,
    interactables,
    bounds: {
        minX: -BOUND_X + 0.6, maxX: BOUND_X - 0.6,
        minZ: -BOUND_Z + 0.6, maxZ: BOUND_Z - 0.6,
    },
};

// Push the player circle out of every collider (two passes handles corners),
// then clamp to the level bounds.
function resolveCollisions(pos) {
    for (let pass = 0; pass < 2; pass++) {
        for (const c of active.circles) {
            const dx = pos.x - c.x, dz = pos.z - c.z;
            const r = c.r + PLAYER_RADIUS;
            const d2 = dx * dx + dz * dz;
            if (d2 < r * r) {
                if (d2 > 1e-8) {
                    const d = Math.sqrt(d2);
                    pos.x = c.x + (dx / d) * r;
                    pos.z = c.z + (dz / d) * r;
                } else {
                    pos.x = c.x + r; // dead-center: eject along +x
                }
            }
        }
        for (const b of active.boxes) {
            const cx = THREE.MathUtils.clamp(pos.x, b.minX, b.maxX);
            const cz = THREE.MathUtils.clamp(pos.z, b.minZ, b.maxZ);
            const dx = pos.x - cx, dz = pos.z - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 < PLAYER_RADIUS * PLAYER_RADIUS) {
                if (d2 > 1e-8) {
                    const d = Math.sqrt(d2);
                    pos.x = cx + (dx / d) * PLAYER_RADIUS;
                    pos.z = cz + (dz / d) * PLAYER_RADIUS;
                } else {
                    // Center is inside the box — eject through the nearest face.
                    const outs = [
                        [b.minX - PLAYER_RADIUS - pos.x, 0],
                        [b.maxX + PLAYER_RADIUS - pos.x, 0],
                        [0, b.minZ - PLAYER_RADIUS - pos.z],
                        [0, b.maxZ + PLAYER_RADIUS - pos.z],
                    ];
                    outs.sort((p, q) =>
                        (p[0] ** 2 + p[1] ** 2) - (q[0] ** 2 + q[1] ** 2));
                    pos.x += outs[0][0]; pos.z += outs[0][1];
                }
            }
        }
    }
    const b = active.bounds;
    pos.x = THREE.MathUtils.clamp(pos.x, b.minX, b.maxX);
    pos.z = THREE.MathUtils.clamp(pos.z, b.minZ, b.maxZ);
}

// ---------------------------------------------------------------------------
// 6. Audio
// ---------------------------------------------------------------------------

const listener = new THREE.AudioListener();
camera.add(listener);
const audioLoader = new THREE.AudioLoader();

const buffers = { steps: [], stepsWood: [] }; // filled asynchronously
let audioStarted = false;                     // true after the title-screen click

function loadBuffer(url, assign) {
    audioLoader.load(url, (buf) => { assign(buf); tryStartLoops(); });
}
const SFX_FILES = {
    wind:         './sounds/ambient/wind-loop.mp3',
    drone:        './sounds/ambient/dark-ambient-drone-loop.wav',
    roomtone:     './sounds/ambient/ambient-empty-room-noise.mp3',
    stinger:      './sounds/creepy/horror-stinger.mp3',
    roar:         './sounds/creepy/deep-distant-unknown-roar.mp3',
    distantSteps: './sounds/creepy/unknown-distant-steps.mp3',
    growl:        './sounds/creepy/monster-growl.mp3',
    seaRoar:      './sounds/creepy/deep-sea-monster-roar.mp3',
    clang:        './sounds/creepy/metallic-clang.mp3',
    doorOpen:     './sounds/doors/opening-door.mp3',
    doorClose:    './sounds/doors/door-closing.mp3',
    doorLocked:   './sounds/doors/check-closed-door.mp3',
    pickup:       './sounds/interact/pickup-item.mp3',
    flashlight:   './sounds/interact/flashlight-toggle.mp3',
    unfoldMap:    './sounds/interact/unfold-map.mp3',
    genHum:       './sounds/generator/electric-hum-loop.mp3',
    genSwitch:    './sounds/generator/homemade_sfx-light-switch-flip-272436.mp3',
};
for (const [name, url] of Object.entries(SFX_FILES)) {
    loadBuffer(url, b => buffers[name] = b);
}
for (let i = 1; i <= 21; i++) {
    const n = String(i).padStart(3, '0');
    loadBuffer(`./sounds/footsteps/Steps_dirt-${n}.ogg`, b => buffers.steps.push(b));
    loadBuffer(`./sounds/footsteps/wood/Steps_wood-${n}.ogg`, b => buffers.stepsWood.push(b));
}

// Generic one-shot pool (doors, pickups, switches, flashlight clicks…).
const sfxPool = Array.from({ length: 6 }, () => new THREE.Audio(listener));
let sfxIdx = 0;
function playSfx(name, volume = 0.8, rate = 1) {
    if (!audioStarted || !buffers[name]) return;
    const a = sfxPool[sfxIdx++ % sfxPool.length];
    if (a.isPlaying) a.stop();
    a.setBuffer(buffers[name]);
    a.setPlaybackRate(rate);
    a.setVolume(volume);
    a.play();
}

// Continuous background layers.
//   Level 1: quiet wind + a low, clear drone.
//   Level 2: an empty-room tone + the SAME drone through a lowpass filter —
//   muffled, like it's still out there, behind the walls.
const windAudio = new THREE.Audio(listener);
const droneAudio = new THREE.Audio(listener);
const roomAudio = new THREE.Audio(listener);
function tryStartLoops() {
    if (!audioStarted || level !== 1) return;
    if (buffers.wind && !windAudio.isPlaying) {
        windAudio.setBuffer(buffers.wind);
        windAudio.setLoop(true);
        windAudio.setVolume(0.22);
        windAudio.play();
    }
    if (buffers.drone && !droneAudio.isPlaying) {
        droneAudio.setBuffer(buffers.drone);
        droneAudio.setLoop(true);
        droneAudio.setVolume(0.26);
        droneAudio.play();
    }
}

// Tiny volume tweens for the outdoor→indoor crossfade.
const fades = [];
function fadeAudio(audio, to, dur, onDone) {
    fades.push({ audio, from: audio.getVolume(), to, t: 0, dur, onDone });
}
function updateFades(dt) {
    for (let i = fades.length - 1; i >= 0; i--) {
        const f = fades[i];
        f.t += dt;
        const k = Math.min(1, f.t / f.dur);
        f.audio.setVolume(f.from + (f.to - f.from) * k);
        if (k === 1) {
            fades.splice(i, 1);
            if (f.onDone) f.onDone();
        }
    }
}

function goIndoorsAudio() {
    if (!audioStarted) return;
    // wind belongs entirely to the outside — fade it away
    if (windAudio.isPlaying) fadeAudio(windAudio, 0, 1.6, () => windAudio.stop());
    // the drone survives, but muffled behind a lowpass — under the floor now
    if (droneAudio.isPlaying) {
        fadeAudio(droneAudio, 0, 1.1, () => {
            droneAudio.stop();
            const lp = listener.context.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 550;
            droneAudio.setFilters([lp]);
            droneAudio.setVolume(0);
            droneAudio.play();
            fadeAudio(droneAudio, 0.24, 2.6);
        });
    }
    if (buffers.roomtone && !roomAudio.isPlaying) {
        roomAudio.setBuffer(buffers.roomtone);
        roomAudio.setLoop(true);
        roomAudio.setVolume(0);
        roomAudio.play();
        fadeAudio(roomAudio, 0.26, 2.8);
    }
}

// Footsteps: small round-robin pool so quick steps can overlap; never the
// same file twice in a row, with slight rate/volume randomization. While
// sprinting the steps trigger by distance (so they come faster) and pitch
// slightly higher/harsher.
const stepPool = Array.from({ length: 4 }, () => new THREE.Audio(listener));
let stepPoolIdx = 0, lastStepIdx = -1;
function playFootstep(sprint) {
    const set = level === 2 ? buffers.stepsWood : buffers.steps;
    if (!audioStarted || set.length < 2) return;
    let i;
    do { i = Math.floor(Math.random() * set.length); }
    while (i === lastStepIdx);
    lastStepIdx = i;
    const a = stepPool[stepPoolIdx++ % stepPool.length];
    if (a.isPlaying) a.stop();
    a.setBuffer(set[i]);
    a.setPlaybackRate(sprint
        ? 1.05 + Math.random() * 0.15   // sprint: faster, a little harsher
        : 0.9 + Math.random() * 0.2);
    a.setVolume(0.7 * (0.8 + Math.random() * 0.2));
    a.play();
}

// Rare one-shot scares, spaced a minute or two apart, never overlapping.
// Indoors, the metallic clang fits the rusted walls, so it comes up oftener —
// and each indoor event drives the anxiety post-processing pass for a while.
const eventAudio = new THREE.Audio(listener);
let nextEventAt = Infinity;
let eventEndsAt = 0;
let lastEventKey = null;
function pickWeighted(defs) {
    const pool = defs.filter(([k]) => buffers[k] && k !== lastEventKey);
    let total = 0;
    for (const [, w] of pool) total += w;
    let roll = Math.random() * total;
    for (const [k, w] of pool) {
        roll -= w;
        if (roll <= 0) return k;
    }
    return pool.length ? pool[pool.length - 1][0] : null;
}
function updateRareEvents(now) {
    if (!audioStarted || now < nextEventAt || now < eventEndsAt) return;
    const key = pickWeighted(level === 2
        ? [['clang', 3], ['growl', 1], ['seaRoar', 1], ['roar', 1],
           ['distantSteps', 1], ['stinger', 0.6]]
        : [['stinger', 1], ['roar', 1], ['distantSteps', 1],
           ['growl', 1], ['seaRoar', 1], ['clang', 0.4]]);
    if (!key) return;
    lastEventKey = key;
    if (eventAudio.isPlaying) eventAudio.stop();
    eventAudio.setBuffer(buffers[key]);
    eventAudio.setVolume(0.45);
    eventAudio.play();
    eventEndsAt = now + buffers[key].duration;
    nextEventAt = eventEndsAt + (level === 2 ? 50 + Math.random() * 60
                                             : 60 + Math.random() * 60);
    if (level === 2) anxietyBurst(Math.min(buffers[key].duration, 7));
}

// The generator's hum lives IN the world (positional), not on the mix bus.
function attachHum(obj) {
    if (!buffers.genHum) return;
    const hum = new THREE.PositionalAudio(listener);
    hum.setBuffer(buffers.genHum);
    hum.setRefDistance(3.5);
    hum.setRolloffFactor(1.6);
    hum.setLoop(true);
    hum.setVolume(0.9);
    obj.add(hum);
    if (audioStarted) hum.play();
}

// ---------------------------------------------------------------------------
// 7. Flashlight & battery (level 2)
// ---------------------------------------------------------------------------

const flashlight = new THREE.SpotLight(0xffe2b0, 0, 18, 0.46, 0.5, 1.3);
flashlight.position.set(0.14, -0.12, 0.1);
flashlight.target.position.set(0, -0.15, -4);
camera.add(flashlight);
camera.add(flashlight.target);

let flashOn = false;
let charge = 1.0;

function toggleFlashlight() {
    if (!inventory.flashlight) return;
    if (!flashOn && charge <= 0) {
        playSfx('flashlight', 0.7);
        showToast('the batteries are dead.');
        return;
    }
    flashOn = !flashOn;
    flashlight.intensity = flashOn ? FLASH_INTENSITY : 0;
    playSfx('flashlight', 0.8);
}

// LMB is the flashlight and nothing else — E stays the only interact key.
document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!controls.isLocked || state !== 'playing' || level !== 2) return;
    toggleFlashlight();
});

function updateFlashlight(dt) {
    if (!inventory.flashlight) return;
    if (flashOn) {
        charge = Math.max(0, charge - dt / BATTERY_SECONDS);
        if (charge === 0) {
            flashOn = false;
            flashlight.intensity = 0;
            playSfx('flashlight', 0.7);
            showToast('the flashlight dies.');
        } else {
            // dying bulb stutter below ~18% charge
            flashlight.intensity = FLASH_INTENSITY *
                (charge < 0.18 && Math.random() < 0.08 ? 0.25 : 1);
        }
    }
    ui.batteryFill.style.width = `${(charge * 100).toFixed(1)}%`;
    ui.batteryFill.classList.toggle('low', charge < 0.25);
}

// ---------------------------------------------------------------------------
// 8. Interaction & UI state machine
// ---------------------------------------------------------------------------

const ui = {
    title: document.getElementById('title'),
    pause: document.getElementById('pause'),
    hud: document.getElementById('hud'),
    counter: document.getElementById('counter'),
    prompt: document.getElementById('prompt'),
    toast: document.getElementById('toast'),
    noteOverlay: document.getElementById('noteOverlay'),
    noteText: document.getElementById('noteText'),
    fade: document.getElementById('fade'),
    endScreen: document.getElementById('endScreen'),
    battery: document.getElementById('battery'),
    batteryFill: document.getElementById('batteryFill'),
    mapOverlay: document.getElementById('mapOverlay'),
    mapSvg: document.getElementById('mapSvg'),
    codeOverlay: document.getElementById('codeOverlay'),
    codeInput: document.getElementById('codeInput'),
    codeMsg: document.getElementById('codeMsg'),
};

// state: 'title' | 'playing' | 'reading' | 'map' | 'code' | 'transition' | 'ended'
let state = 'title';
let notesFound = 0;
let keySpawned = false;
let gameStartTime = 0;     // for the 2 s ambient-only grace period
let toastTimer = null;

const inventory = {
    houseKey: false,   // level 1: opens the house
    flashlight: false, // level 2
    map: false,        // level 2
    exitKey: false,    // level 2: opens the hatch
};

function showToast(text, ms = 4500) {
    ui.toast.textContent = text;
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('show'), ms);
}
function setObjective(text) {
    ui.counter.textContent = text;
}

// --- Readables (notes, wall writing, plaques) --------------------------------
function openReadable(html) {
    ui.noteText.innerHTML = html;
    ui.noteOverlay.classList.remove('hidden');
    ui.prompt.classList.add('hidden');
    state = 'reading';
}

function openNote(index) {
    const note = notes[index];
    openReadable(NOTE_TEXTS[index]);
    if (!note.collected) {
        note.collected = true;
        notesFound++;
        setObjective(`NOTES FOUND: ${notesFound}/${NOTE_COUNT}`);
        playSfx('pickup', 0.8);
        // The physical note is taken; remove it from the world.
        scene.remove(note.group);
        interactables.splice(interactables.indexOf(note.hit), 1);
    }
}

function closeReadable() {
    ui.noteOverlay.classList.add('hidden');
    state = 'playing';
    if (level === 1 && notesFound >= NOTE_COUNT && !keySpawned) spawnHouseKey();
}

// --- Level 1: key & house door -------------------------------------------------
function spawnHouseKey() {
    keySpawned = true;
    keyGroup.visible = true;
    interactables.push(keyHit);
    setObjective('FIND THE KEY');
    showToast('somewhere off the road, metal remembers you.');
}

function pickUpHouseKey() {
    if (inventory.houseKey) return;
    inventory.houseKey = true;
    playSfx('pickup', 0.8);
    scene.remove(keyGroup);
    const i = interactables.indexOf(keyHit);
    if (i >= 0) interactables.splice(i, 1);
    setObjective('OPEN THE HOUSE');
    showToast('an old key. cold. heavier than it looks.');
}

function houseDoorInteract() {
    if (!inventory.houseKey) {
        playSfx('doorLocked', 0.85);
        showToast(notesFound >= NOTE_COUNT
            ? 'you need a key to open this.'
            : 'the door is locked.');
        return;
    }
    startHouseTransition();
}

// --- Level 2 world (built now, entered later) ------------------------------------
const api = {
    playSfx, showToast, openReadable, setObjective, attachHum,
    openCodeInput,
    giveFlashlight() {
        inventory.flashlight = true;
        playSfx('pickup', 0.8);
        ui.battery.classList.remove('hidden');
        showToast('a flashlight. [LMB] switches it on.');
    },
    giveMap() {
        inventory.map = true;
        playSfx('pickup', 0.8);
        buildMapSvg();
        showToast('a hand-drawn map of the house. [M] unfolds it.');
    },
    giveBattery() {
        charge = Math.min(1, charge + 0.6);
        playSfx('pickup', 0.8);
        showToast('a spare battery.');
    },
    giveExitKey() {
        inventory.exitKey = true;
        playSfx('pickup', 0.8);
        setObjective('OPEN THE HATCH');
        showToast('a key from inside the cabinet. it is warm.');
    },
    hasFlashlight: () => inventory.flashlight,
    hasExitKey: () => inventory.exitKey,
    endGame() {
        playSfx('doorOpen', 0.9);
        triggerEnding();
    },
    triggerAnxiety: (sec) => anxietyBurst(sec),
};

const L2 = createLevel2({ applyPS1, makeTexture, noisePaint, rng, rngRange, hitMat, api });

function startHouseTransition() {
    state = 'transition';
    ui.prompt.classList.add('hidden');
    playSfx('doorOpen', 0.9);
    houseDoorOpening = true; // the slab swings while the screen fades
    ui.fade.classList.add('quick');
    // force a style flush so the transition duration applies before 'on'
    void ui.fade.offsetWidth;
    ui.fade.classList.add('on');
    setTimeout(() => {
        enterLevel2();
        ui.fade.classList.remove('on');
        setTimeout(() => {
            ui.fade.classList.remove('quick');
            if (state === 'transition') state = 'playing';
        }, 1100);
    }, 1300);
}

function enterLevel2() {
    level = 2;
    L2.scene.add(camera); // reparents the player (and its flashlight/listener)
    camera.position.set(L2.spawn.x, EYE_HEIGHT, L2.spawn.z);
    camera.lookAt(L2.spawn.x, EYE_HEIGHT, L2.spawn.z - 4);
    active.scene = L2.scene;
    active.circles = L2.circleColliders;
    active.boxes = L2.boxColliders;
    active.interactables = L2.interactables;
    active.bounds = L2.bounds;
    renderer.setClearColor(L2.fogColor);
    goIndoorsAudio();
    setObjective('SEARCH THE ROOM');
    showToast('the outside is gone.');
}

// --- The paper map (level 2) -----------------------------------------------------
// Rendered once as SVG straight from the room graph; each frame only the
// visited-flags and the YOU ARE HERE marker are refreshed. Projection:
// screenX = room.x, screenY = room.z (the viewBox does offset+scale).
const SVGNS = 'http://www.w3.org/2000/svg';
const mapEls = { rooms: new Map(), links: [], you: null, youText: null };
let mapBuilt = false;

function buildMapSvg() {
    if (mapBuilt) return;
    mapBuilt = true;
    const rs = L2.rooms;
    const minX = Math.min(...rs.map(r => r.x0)) - 3;
    const minZ = Math.min(...rs.map(r => r.z0)) - 3;
    const maxX = Math.max(...rs.map(r => r.x1)) + 3;
    const maxZ = Math.max(...rs.map(r => r.z1)) + 3;
    ui.mapSvg.setAttribute('viewBox', `${minX} ${minZ} ${maxX - minX} ${maxZ - minZ}`);

    for (const [a, b] of L2.links) {
        const ra = L2.roomById[a], rb = L2.roomById[b];
        const line = document.createElementNS(SVGNS, 'line');
        line.setAttribute('x1', ra.cx); line.setAttribute('y1', ra.cz);
        line.setAttribute('x2', rb.cx); line.setAttribute('y2', rb.cz);
        line.setAttribute('class', 'map-link');
        line.dataset.a = a; line.dataset.b = b;
        ui.mapSvg.appendChild(line);
        mapEls.links.push(line);
    }
    for (const r of rs) {
        const rect = document.createElementNS(SVGNS, 'rect');
        rect.setAttribute('x', r.x0 + 0.35); rect.setAttribute('y', r.z0 + 0.35);
        rect.setAttribute('width', r.x1 - r.x0 - 0.7);
        rect.setAttribute('height', r.z1 - r.z0 - 0.7);
        rect.setAttribute('rx', 0.4);
        rect.setAttribute('class', 'map-room');
        ui.mapSvg.appendChild(rect);
        mapEls.rooms.set(r.id, rect);
    }
    mapEls.you = document.createElementNS(SVGNS, 'circle');
    mapEls.you.setAttribute('r', 0.8);
    mapEls.you.setAttribute('id', 'mapYou');
    mapEls.youText = document.createElementNS(SVGNS, 'text');
    mapEls.youText.setAttribute('id', 'mapYouText');
    mapEls.youText.textContent = 'YOU ARE HERE';
    ui.mapSvg.appendChild(mapEls.you);
    ui.mapSvg.appendChild(mapEls.youText);
}

function refreshMap() {
    if (!mapBuilt) return;
    for (const r of L2.rooms) {
        mapEls.rooms.get(r.id).classList.toggle('seen', r.visited);
    }
    for (const line of mapEls.links) {
        line.classList.toggle('seen',
            L2.roomById[line.dataset.a].visited && L2.roomById[line.dataset.b].visited);
    }
    // dynamic marker — same projection as the rooms (world x/z straight in)
    mapEls.you.setAttribute('cx', camera.position.x);
    mapEls.you.setAttribute('cy', camera.position.z);
    mapEls.youText.setAttribute('x', camera.position.x + 1.4);
    mapEls.youText.setAttribute('y', camera.position.z - 1.2);
}

function toggleMap() {
    if (level !== 2 || !inventory.map) return;
    if (state === 'map') {
        ui.mapOverlay.classList.add('hidden');
        state = 'playing';
    } else if (state === 'playing') {
        refreshMap();
        ui.mapOverlay.classList.remove('hidden');
        state = 'map'; // movement pauses while the map is up
        playSfx('unfoldMap', 0.85);
    }
}

// --- Code lock overlay (level 2 generator) -----------------------------------
let codeValidator = null;

function openCodeInput(validator) {
    codeValidator = validator;
    state = 'code';
    ui.codeMsg.textContent = '';
    ui.codeInput.value = '';
    ui.codeOverlay.classList.remove('hidden');
    setTimeout(() => ui.codeInput.focus(), 0);
}
function closeCodeOverlay() {
    ui.codeOverlay.classList.add('hidden');
    codeValidator = null;
    if (state === 'code') state = 'playing';
}
function submitCode() {
    const value = ui.codeInput.value.trim();
    if (codeValidator && codeValidator(value)) {
        playSfx('genSwitch', 0.6);
        closeCodeOverlay();
    } else {
        playSfx('doorLocked', 0.7);
        ui.codeMsg.textContent = 'nothing happens.';
        ui.codeInput.value = '';
        ui.codeInput.focus();
    }
}
ui.codeInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // don't let WASD/E leak into the game
    if (e.key === 'Enter') submitCode();
});

// Debug/smoke-test helper: open the page with #peek (or #peek=0.5 for a spot
// along the path) to skip the title screen and just look at the world.
// #peek2 (or #peek2=R3 for a room id) does the same for the house interior.
const peek = location.hash.match(/^#peek(?:=([\d.]+))?$/);
if (peek) {
    state = 'playing';
    ui.title.classList.add('hidden');
    ui.hud.classList.remove('hidden');
    const t = Math.min(peek[1] ? parseFloat(peek[1]) : 0.015, 0.96);
    const p = pathCurve.getPointAt(t);
    const ahead = pathCurve.getPointAt(Math.min(t + 0.04, 1));
    camera.position.set(p.x, EYE_HEIGHT, p.z);
    camera.lookAt(ahead.x, EYE_HEIGHT, ahead.z);
}
const peek2 = location.hash.match(/^#peek2(?:=(\w+))?$/)
    || location.hash.match(/^#peek(map|code)$/) && ['#peek2'];
if (peek2) {
    state = 'playing';
    ui.title.classList.add('hidden');
    ui.hud.classList.remove('hidden');
    enterLevel2();
    const room = peek2[1] && L2.roomById[peek2[1]];
    if (room) {
        camera.position.set(room.cx, EYE_HEIGHT, room.cz);
        camera.lookAt(room.cx, EYE_HEIGHT, room.cz - 4);
    }
    // peeking implies seeing — hand over a lit flashlight
    inventory.flashlight = true;
    ui.battery.classList.remove('hidden');
    flashOn = true;
    flashlight.intensity = FLASH_INTENSITY;
}
if (peek || peek2) {
    // Smoke-test hooks (peek modes only): let an automated test drive the
    // whole flow without a mouse.
    window.__dbg = {
        openNote, closeReadable, notes, camera, pathCurve, L2,
        resolveCollisions, spawnHouseKey, pickUpHouseKey,
    };
}
// Overlay previews for headless screenshots.
if (location.hash === '#peekmap') {
    inventory.map = true;
    buildMapSvg();
    for (const id of ['S', 'A', 'R1', 'R2', 'D1']) L2.roomById[id].visited = true;
    camera.position.set(L2.roomById.R2.cx, EYE_HEIGHT, L2.roomById.R2.cz);
    toggleMap();
}
if (location.hash === '#peekcode') {
    openCodeInput(() => false);
}

// The single click that starts everything: fades the title, locks the
// pointer, resumes the AudioContext and starts the ambient loops.
ui.title.addEventListener('click', () => {
    if (state !== 'title') return;
    state = 'playing';
    gameStartTime = clock.elapsedTime;
    nextEventAt = gameStartTime + 40 + Math.random() * 40;
    ui.title.classList.add('fading');
    ui.hud.classList.remove('hidden');
    setTimeout(() => ui.title.classList.add('hidden'), 1300);
    listener.context.resume();
    audioStarted = true;
    tryStartLoops();
    controls.lock();
});

ui.pause.addEventListener('click', () => {
    if (state === 'playing' || state === 'reading') controls.lock();
});

controls.addEventListener('lock', () => ui.pause.classList.add('hidden'));
controls.addEventListener('unlock', () => {
    // Esc closes whatever overlay is up first, then shows the pause screen.
    if (state === 'map') {
        ui.mapOverlay.classList.add('hidden');
        state = 'playing';
    }
    if (state === 'code') closeCodeOverlay();
    if (state === 'playing' || state === 'reading') {
        ui.pause.classList.remove('hidden');
    }
});

// Center-screen raycast against interactable hitboxes.
const raycaster = new THREE.Raycaster();
raycaster.far = 2.6;
let aimedAt = null; // hit mesh currently under the crosshair, or null
function updateAim() {
    aimedAt = null;
    if (state !== 'playing') { ui.prompt.classList.add('hidden'); return; }
    raycaster.setFromCamera({ x: 0, y: 0 }, camera);
    const hits = raycaster.intersectObjects(active.interactables, false);
    if (hits.length > 0) {
        aimedAt = hits[0].object;
        const label = aimedAt.userData.label;
        ui.prompt.textContent =
            `[ E ]  ${typeof label === 'function' ? label() : (label || 'interact')}`;
        ui.prompt.classList.remove('hidden');
    } else {
        ui.prompt.classList.add('hidden');
    }
}

function handleInteractKey() {
    if (state === 'reading') { closeReadable(); return; }
    if (state !== 'playing' || !aimedAt) return;
    if (level === 2) { L2.onInteract(aimedAt); return; }
    const { kind, index } = aimedAt.userData;
    if (kind === 'note') openNote(index);
    else if (kind === 'housedoor') houseDoorInteract();
    else if (kind === 'key') pickUpHouseKey();
}

function triggerEnding() {
    state = 'ended';
    ui.prompt.classList.add('hidden');
    ui.fade.classList.add('on');
    setTimeout(() => {
        ui.endScreen.classList.add('on');
        controls.unlock();
        ui.pause.classList.add('hidden');
        ui.hud.classList.add('hidden');
    }, 3000);
}

// ---------------------------------------------------------------------------
// 9. Anxiety post-processing (chromatic aberration + vignette + micro-shake)
// ---------------------------------------------------------------------------

let anxiety = 0;
let anxietyUntil = 0;
function anxietyBurst(sec) {
    anxietyUntil = Math.max(anxietyUntil, clock.elapsedTime + sec);
}
const shakeQuat = new THREE.Quaternion();
const shakeTmp = new THREE.Quaternion();
const shakeEuler = new THREE.Euler();

// ---------------------------------------------------------------------------
// 10. Main loop
// ---------------------------------------------------------------------------

const clock = new THREE.Clock();
let stepAccum = 0;   // distance walked since the last footstep sound
let bobPhase = 0;    // head-bob oscillator, driven by distance walked
let houseDoorOpening = false;

function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const now = clock.elapsedTime;

    // --- Movement (only while playing, pointer locked, past the grace pause)
    const canMove = state === 'playing' && controls.isLocked
        && (now - gameStartTime) > START_GRACE;
    if (canMove) {
        const fwd = (keys.w ? 1 : 0) - (keys.s ? 1 : 0);
        const strafe = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
        const sprinting = keys.shift; // unlimited stamina
        if (fwd !== 0 || strafe !== 0) {
            const speed = WALK_SPEED * (sprinting ? SPRINT_MULT : 1);
            const inv = 1 / Math.hypot(fwd, strafe);
            const prevX = camera.position.x, prevZ = camera.position.z;
            controls.moveForward(fwd * inv * speed * dt);
            controls.moveRight(strafe * inv * speed * dt);
            resolveCollisions(camera.position);
            const moved = Math.hypot(
                camera.position.x - prevX, camera.position.z - prevZ);
            stepAccum += moved;
            bobPhase += moved * 2.1;
            if (stepAccum >= STEP_DISTANCE) {
                stepAccum = 0;
                playFootstep(sprinting);
            }
        }
        camera.position.y = EYE_HEIGHT + Math.sin(bobPhase) * 0.035;
    }

    // --- Ambience & per-level updates
    updateRareEvents(now);
    updateFades(dt);
    if (level === 1) {
        for (const l of lampLights) {
            l.light.intensity = l.flicker
                ? l.base * (Math.random() < 0.06 ? 0.15 : 0.9 + Math.random() * 0.15)
                : l.base * (0.95 + 0.05 * Math.sin(now * 2.3 + l.light.position.x));
        }
        porchLight.intensity = 24 * (Math.random() < 0.03 ? 0.3 : 0.9 + Math.random() * 0.1);
        // Papers sway faintly on their posts.
        for (let i = 0; i < paperMeshes.length; i++) {
            paperMeshes[i].rotation.z = Math.sin(now * 1.3 + i * 2.1) * 0.06;
        }
        if (keyGroup.visible) {
            const key = keyGroup.getObjectByName('key');
            key.rotation.y = now * 0.8;
            key.position.y = 1.05 + Math.sin(now * 1.6) * 0.05;
        }
        if (houseDoorOpening) {
            houseDoorPivot.rotation.y =
                Math.min(houseDoorPivot.rotation.y + dt * 1.6, 1.9);
        }
    } else {
        L2.update(dt, now, camera.position);
        if (state === 'map') refreshMap();
    }
    updateFlashlight(dt);

    // Let the world go quiet under the end screen.
    if (state === 'ended') {
        const v = Math.max(0.05, listener.getMasterVolume() - dt * 0.15);
        listener.setMasterVolume(v);
    }

    updateAim();

    // --- Anxiety pass: ramps up fast on indoor scares, decays slowly.
    {
        const target = now < anxietyUntil ? 1 : 0;
        anxiety += (target - anxiety) * Math.min(1, dt * (target > anxiety ? 2.5 : 0.7));
        postMaterial.uniforms.uAberration.value = anxiety * 0.005;
        postMaterial.uniforms.uVignette.value =
            (level === 2 ? 0.26 : 0) + anxiety * 0.3;
    }
    let shook = false;
    if (anxiety > 0.02 && state !== 'ended') {
        shakeQuat.copy(camera.quaternion);
        shakeEuler.set(
            (Math.random() - 0.5) * 0.007 * anxiety,
            (Math.random() - 0.5) * 0.007 * anxiety, 0);
        camera.quaternion.multiply(shakeTmp.setFromEuler(shakeEuler));
        shook = true;
    }

    // --- Render: scene → tiny target → dithered fullscreen upscale
    renderer.setRenderTarget(renderTarget);
    renderer.render(active.scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCamera);

    if (shook) camera.quaternion.copy(shakeQuat); // undo the jitter post-render
}

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();

// ---------------------------------------------------------------------------
// 11. Automated smoke test (#smoke) — drives the whole game flow headlessly.
//     Results land in document.title and a <pre id="smokeLog"> for dump-dom.
// ---------------------------------------------------------------------------

async function runSmoke() {
    const results = [];
    let failed = false;
    const ok = (name, cond) => {
        results.push(`${cond ? 'PASS' : 'FAIL'}: ${name}`);
        if (!cond) failed = true;
    };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    try {
        // ----- level 1: notes → key → house door → transition
        for (let i = 0; i < NOTE_COUNT; i++) { openNote(i); closeReadable(); }
        ok('all notes collected', notesFound === NOTE_COUNT);
        ok('key spawned after notes', keySpawned && keyGroup.visible);
        houseDoorInteract();
        ok('door locked without key', level === 1);
        pickUpHouseKey();
        ok('house key held', inventory.houseKey);
        houseDoorInteract();
        await sleep(1500);
        ok('reached level 2', level === 2);
        await sleep(1300);
        ok('back to playing after fade', state === 'playing');

        const D = L2.debug;
        // ----- pickups
        L2.onInteract(D.flashHit);
        ok('flashlight owned', inventory.flashlight);
        L2.onInteract(D.mapHit);
        ok('map owned', inventory.map);
        toggleMap();
        ok('map opens', state === 'map');
        toggleMap();
        ok('map closes', state === 'playing');

        // ----- walk into R1 → the one-way door slams
        // (drive the level update directly — headless rAF is unreliable)
        L2.update(0.016, 0.5, camera.position); // registers the start room
        camera.position.set(L2.roomById.R1.cx, EYE_HEIGHT, L2.roomById.R1.cz);
        L2.update(0.016, 0.6, camera.position);
        ok('one-way door slammed shut', D.doors.oneway.closedBehind);
        ok('start room marked visited', L2.roomById.S.visited);
        ok('R1 marked visited', L2.roomById.R1.visited);
        ok('map svg has all rooms', mapEls.rooms.size === L2.rooms.length);

        // ----- collision sanity: walls push back, doorways stay open
        const A = L2.roomById.A;
        camera.position.set(A.cx + 3, EYE_HEIGHT, A.z0); // dead on a wall line
        resolveCollisions(camera.position);
        ok('walls push the player out', Math.abs(camera.position.z - A.z0) > 0.3);
        camera.position.set(A.cx, EYE_HEIGHT, A.z1); // the S↔A doorway center
        resolveCollisions(camera.position);
        ok('doorways stay passable', Math.abs(camera.position.z - A.z1) < 0.01);

        // ----- locked doors give feedback, stay shut
        L2.onInteract(D.doors.doorA.hit);
        ok('door A locked before power', !D.doors.doorA.open);
        L2.onInteract(D.doors.doorB.hit);
        ok('door B locked before power', !D.doors.doorB.open);

        // ----- digits are readable
        for (const h of D.digitHits) {
            L2.onInteract(h);
            ok('digit readable opens', state === 'reading');
            closeReadable();
        }

        // ----- code lock: wrong then right
        L2.onInteract(D.generatorHit);
        ok('code overlay opens', state === 'code');
        ui.codeInput.value = D.code === '999' ? '998' : '999';
        submitCode();
        ok('wrong code rejected', state === 'code' && !D.isCodeOk());
        ui.codeInput.value = D.code;
        submitCode();
        ok('right code accepted', state === 'playing' && D.isCodeOk());

        // ----- generator on → both doors unlock
        L2.onInteract(D.generatorHit);
        ok('generator running', D.isGeneratorOn());
        L2.onInteract(D.doors.doorB.hit);
        ok('door B opens (shortcut back)', D.doors.doorB.open);
        L2.onInteract(D.doors.doorA.hit);
        ok('door A opens (power)', D.doors.doorA.open);

        // ----- levers: wrong first press resets, then 2-3-1 solves
        L2.onInteract(D.levers[0].hit);
        ok('wrong lever resets', !D.levers[0].down && !D.leversSolved());
        L2.onInteract(D.levers[1].hit);
        L2.onInteract(D.levers[2].hit);
        L2.onInteract(D.levers[0].hit);
        ok('levers solved in order 2-3-1', D.leversSolved());
        ok('safe opened', D.isSafeOpen());

        // ----- exit key → hatch → ending
        L2.onInteract(D.exitKeyHit());
        ok('exit key held', inventory.exitKey);
        L2.onInteract(D.hatchHit);
        ok('game ended', state === 'ended');
    } catch (e) {
        failed = true;
        results.push('EXCEPTION: ' + (e && e.stack || e));
    }
    const pre = document.createElement('pre');
    pre.id = 'smokeLog';
    pre.textContent = results.join('\n');
    document.body.appendChild(pre);
    document.title = failed ? 'SMOKE FAIL' : 'SMOKE PASS';
}

if (location.hash === '#smoke') {
    state = 'playing';
    ui.title.classList.add('hidden');
    ui.hud.classList.remove('hidden');
    setTimeout(runSmoke, 400);
}
