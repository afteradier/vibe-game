// ===========================================================================
// level2.js — the house interior ("the otherworld").
//
// The whole level is generated from ROOM_DEFS + DOOR_DEFS, a small room
// graph. The same data drives the 3D geometry, the collision boxes AND the
// paper map overlay (see buildMap in main.js). Aesthetic: the outside world's
// wood gives way to rusted metal panels and grates — but the floorboards
// stay wooden, untouched by whatever transformed the walls.
//
// Puzzle chain:
//   flashlight + map on the start-room table
//   → one-way door slams shut behind you
//   → 3 code digits scattered across the room graph
//   → keypad on the generator → generator on → Door A + Door B unlock
//   → shortcut back → final room → lever sequence → safe → exit key → hatch.
// ===========================================================================

import * as THREE from 'three';

export function createLevel2(ctx) {
    const { applyPS1, makeTexture, noisePaint, rng, rngRange, hitMat, api } = ctx;

    // --- Constants ---------------------------------------------------------
    const CELL = 1.4;                 // grid unit → meters
    const WALL_H = 3.2, WALL_T = 0.3;
    const DOOR_W = 1.3, DOOR_H = 2.3;
    const FOG_COLOR = 0x140c08;       // near-black rust brown

    const G = (v) => v * CELL;

    // --- Scene, fog, base light ---------------------------------------------
    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(FOG_COLOR, 0.11);
    // Barely-there warm ambient: enough to crawl by, not enough to see.
    scene.add(new THREE.HemisphereLight(0x40281a, 0x0d0806, 0.35));

    // --- Materials (procedural rust/grate/wood — no photo textures) ---------
    const rustTex = makeTexture(64, (c, s) => {
        noisePaint(c, s, 96, 54, 34, 26);
        // darker drip streaks
        c.fillStyle = 'rgba(30,14,8,0.5)';
        for (let i = 0; i < 9; i++) {
            const x = (rng() * s) | 0;
            c.fillRect(x, (rng() * s * 0.4) | 0, 1 + ((rng() * 2) | 0), (s * (0.3 + rng() * 0.6)) | 0);
        }
    }, 2, 2);
    const rustTex2 = makeTexture(64, (c, s) => {
        noisePaint(c, s, 70, 44, 32, 20);
        c.fillStyle = 'rgba(140,80,40,0.35)';
        for (let i = 0; i < 14; i++) {
            c.fillRect((rng() * s) | 0, (rng() * s) | 0, 2 + ((rng() * 5) | 0), 1 + ((rng() * 3) | 0));
        }
    }, 2, 2);
    const grateTex = makeTexture(64, (c, s) => {
        noisePaint(c, s, 62, 44, 32, 16);
        // caged/grated grid lines
        c.fillStyle = 'rgba(14,10,8,0.9)';
        for (let i = 0; i < s; i += 8) { c.fillRect(i, 0, 2, s); c.fillRect(0, i, s, 2); }
    }, 3, 2);
    const boardTex = makeTexture(64, (c, s) => {
        noisePaint(c, s, 76, 60, 44, 12);
        // floorboard seams (the boards the rust never touched)
        c.fillStyle = 'rgba(20,13,8,0.75)';
        for (let y = 0; y < s; y += 8) c.fillRect(0, y, s, 1);
        c.fillStyle = 'rgba(26,18,10,0.5)';
        for (let y = 0; y < s; y += 8) c.fillRect(((y * 3.7) | 0) % s, y, 1, 8);
    }, 1, 1);

    const M = {
        rust:   applyPS1(new THREE.MeshLambertMaterial({ map: rustTex })),
        rust2:  applyPS1(new THREE.MeshLambertMaterial({ map: rustTex2 })),
        grate:  applyPS1(new THREE.MeshLambertMaterial({ map: grateTex })),
        floor:  applyPS1(new THREE.MeshLambertMaterial({ map: boardTex })),
        ceil:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x2a1a10 })),
        metal:  applyPS1(new THREE.MeshLambertMaterial({ color: 0x37312b })),
        slab:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x59392a })),
        wood:   applyPS1(new THREE.MeshLambertMaterial({ color: 0x4a3c2c })),
        paper:  applyPS1(new THREE.MeshLambertMaterial({
                    color: 0xd8d2bd, emissive: 0x4a4436, side: THREE.DoubleSide })),
        bulb:   applyPS1(new THREE.MeshLambertMaterial({
                    color: 0xffd9a0, emissive: 0xa87840 })),
        gold:   applyPS1(new THREE.MeshLambertMaterial({
                    color: 0xc9a44a, emissive: 0x6a5210 })),
    };

    // --- Room graph ----------------------------------------------------------
    // [id, x0, x1, z0, z1] in grid units. North = -z.
    const ROOM_DEFS = [
        ['S',    0,  8,   0,  8],   // start room (lamp, table, map, flashlight)
        ['A',    0,  8,  -8,  0],   // atrium: Door A (north), Door B (west)
        ['F',    0,  8, -16, -8],   // final room: levers, safe, hatch
        ['W',   -4,  0,  -8,  0],   // shortcut corridor (south half)
        ['W2',  -4,  0, -24, -8],   // shortcut corridor (north half)
        ['GEN',  0,  8, -24, -16],  // generator room
        ['R1',   8, 16,  -8,  0],   // one-way door slams behind you here
        ['D1',   8, 16, -16, -8],   // dead end — code digit 1
        ['R2',  16, 24,  -8,  0],
        ['D2',  24, 30,  -8,  0],   // dead end — maybe a battery, maybe nothing
        ['D4',  16, 24,   0,  8],   // dead end — code digit 2
        ['R3',  16, 24, -16, -8],
        ['R4',  16, 24, -24, -16],  // code digit 3
        ['D3',  16, 24, -32, -24],  // dead end — lore note
        ['R5',   8, 16, -24, -16],
    ];
    const rooms = ROOM_DEFS.map(([id, x0, x1, z0, z1]) => ({
        id,
        x0: G(x0), x1: G(x1), z0: G(z0), z1: G(z1),
        cx: G((x0 + x1) / 2), cz: G((z0 + z1) / 2),
        visited: false,
    }));
    const roomById = Object.fromEntries(rooms.map(r => [r.id, r]));

    // axis 'z': wall runs along x at z = coord, door centered at x = at.
    // axis 'x': wall runs along z at x = coord, door centered at z = at.
    const DOOR_DEFS = [
        { id: 'sA',     a: 'S',  b: 'A',   axis: 'z', coord:   0, at:   4 },
        { id: 'doorA',  a: 'A',  b: 'F',   axis: 'z', coord:  -8, at:   4, slab: 'metal' },
        { id: 'doorB',  a: 'A',  b: 'W',   axis: 'x', coord:   0, at:  -4, slab: 'metal' },
        { id: 'wW2',    a: 'W',  b: 'W2',  axis: 'z', coord:  -8, at:  -2 },
        { id: 'w2G',    a: 'W2', b: 'GEN', axis: 'x', coord:   0, at: -20 },
        { id: 'oneway', a: 'A',  b: 'R1',  axis: 'x', coord:   8, at:  -4, slab: 'metal', startOpen: true },
        { id: 'r1d1',   a: 'R1', b: 'D1',  axis: 'z', coord:  -8, at:  12 },
        { id: 'r1r2',   a: 'R1', b: 'R2',  axis: 'x', coord:  16, at:  -4 },
        { id: 'r2d2',   a: 'R2', b: 'D2',  axis: 'x', coord:  24, at:  -4 },
        { id: 'r2d4',   a: 'R2', b: 'D4',  axis: 'z', coord:   0, at:  20 },
        { id: 'r2r3',   a: 'R2', b: 'R3',  axis: 'z', coord:  -8, at:  20 },
        { id: 'r3r4',   a: 'R3', b: 'R4',  axis: 'z', coord: -16, at:  20 },
        { id: 'r4d3',   a: 'R4', b: 'D3',  axis: 'z', coord: -24, at:  20 },
        { id: 'r4r5',   a: 'R4', b: 'R5',  axis: 'x', coord:  16, at: -20 },
        { id: 'r5g',    a: 'R5', b: 'GEN', axis: 'x', coord:   8, at: -20 },
        { id: 'entry',  a: 'S',  b: null,  axis: 'z', coord:   8, at:   4, slab: 'wood' },
    ];

    // --- Colliders -----------------------------------------------------------
    const circleColliders = [];
    const boxColliders = [];
    const addCircle = (x, z, r) => circleColliders.push({ x, z, r });
    function addBox(cx, cz, hx, hz) {
        const b = { minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz };
        boxColliders.push(b);
        return b;
    }
    const removeBox = (b) => {
        const i = boxColliders.indexOf(b);
        if (i >= 0) boxColliders.splice(i, 1);
    };

    const interactables = [];

    // --- Floors & ceilings (per room, wood floor / rusted metal ceiling) -----
    for (const r of rooms) {
        const w = r.x1 - r.x0, d = r.z1 - r.z0;
        const floorGeo = new THREE.PlaneGeometry(w, d);
        // keep texel density constant regardless of room size
        const uv = floorGeo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 2.2, uv.getY(i) * d / 2.2);
        const floor = new THREE.Mesh(floorGeo, M.floor);
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(r.cx, 0, r.cz);
        const ceil = new THREE.Mesh(new THREE.PlaneGeometry(w + WALL_T, d + WALL_T), M.ceil);
        ceil.rotation.x = Math.PI / 2;
        ceil.position.set(r.cx, WALL_H - 0.02, r.cz);
        scene.add(floor, ceil);
    }
    // catch-all dark plane under everything (hides any hairline floor seams)
    {
        const base = new THREE.Mesh(new THREE.PlaneGeometry(160, 160),
            applyPS1(new THREE.MeshLambertMaterial({ color: 0x080504 })));
        base.rotation.x = -Math.PI / 2;
        base.position.set(G(13), -0.05, G(-12));
        scene.add(base);
    }

    // --- Walls ---------------------------------------------------------------
    // Collect every room edge, merge collinear overlaps into single runs,
    // punch door gaps, and emit boxes (+ colliders). Merging means shared
    // walls between adjacent rooms are built exactly once — no z-fighting.
    {
        const runs = new Map(); // "axis|coord" -> intervals [f, t]
        for (const r of rooms) {
            const edges = [
                ['z', r.z0, r.x0, r.x1], ['z', r.z1, r.x0, r.x1],
                ['x', r.x0, r.z0, r.z1], ['x', r.x1, r.z0, r.z1],
            ];
            for (const [axis, coord, f, t] of edges) {
                const key = `${axis}|${coord.toFixed(2)}`;
                if (!runs.has(key)) runs.set(key, { axis, coord, ints: [] });
                runs.get(key).ints.push([f, t]);
            }
        }
        const wallGeoCache = new Map();
        function wallBox(axis, coord, f, t, y0, y1, withCollider) {
            const len = t - f + WALL_T, h = y1 - y0;
            const key = `${len.toFixed(2)}|${h.toFixed(2)}`;
            if (!wallGeoCache.has(key)) {
                wallGeoCache.set(key, new THREE.BoxGeometry(len, h, WALL_T));
            }
            const roll = rng();
            const mat = roll < 0.6 ? M.rust : (roll < 0.85 ? M.rust2 : M.grate);
            const mesh = new THREE.Mesh(wallGeoCache.get(key), mat);
            const mid = (f + t) / 2, y = (y0 + y1) / 2;
            if (axis === 'z') mesh.position.set(mid, y, coord);
            else { mesh.rotation.y = Math.PI / 2; mesh.position.set(coord, y, mid); }
            scene.add(mesh);
            if (withCollider) {
                if (axis === 'z') addBox(mid, coord, len / 2, WALL_T / 2);
                else addBox(coord, mid, WALL_T / 2, len / 2);
            }
        }
        for (const { axis, coord, ints } of runs.values()) {
            // merge overlapping intervals
            ints.sort((a, b) => a[0] - b[0]);
            const merged = [];
            for (const [f, t] of ints) {
                const last = merged[merged.length - 1];
                if (last && f <= last[1] + 0.01) last[1] = Math.max(last[1], t);
                else merged.push([f, t]);
            }
            // punch door gaps
            const gaps = DOOR_DEFS
                .filter(d => d.axis === axis && Math.abs(G(d.coord) - coord) < 0.01)
                .map(d => [G(d.at) - DOOR_W / 2, G(d.at) + DOOR_W / 2]);
            for (const [f0, t0] of merged) {
                let pieces = [[f0, t0]];
                for (const [gf, gt] of gaps) {
                    const next = [];
                    for (const [f, t] of pieces) {
                        if (gt <= f || gf >= t) { next.push([f, t]); continue; }
                        if (gf > f) next.push([f, gf]);
                        if (gt < t) next.push([gt, t]);
                        // header above the doorway
                        wallBox(axis, coord, gf, gt, DOOR_H, WALL_H, false);
                    }
                    pieces = next;
                }
                for (const [f, t] of pieces) {
                    if (t - f > 0.05) wallBox(axis, coord, f, t, 0, WALL_H, true);
                }
            }
        }
    }

    // --- Door slabs (interactive doors only) ----------------------------------
    const doors = {}; // id -> door record
    let generatorOn = false, codeOk = false;

    function buildSlabDoor(def) {
        const cx = def.axis === 'z' ? G(def.at) : G(def.coord);
        const cz = def.axis === 'z' ? G(def.coord) : G(def.at);
        const pivot = new THREE.Group();
        const baseRot = def.axis === 'z' ? 0 : -Math.PI / 2;
        // hinge at one side of the opening
        if (def.axis === 'z') pivot.position.set(G(def.at) - DOOR_W / 2, 0, cz);
        else pivot.position.set(cx, 0, G(def.at) - DOOR_W / 2);
        pivot.rotation.y = baseRot;

        const mat = def.slab === 'wood' ? M.slab : M.metal;
        const slab = new THREE.Mesh(
            new THREE.BoxGeometry(DOOR_W - 0.06, DOOR_H - 0.08, 0.09), mat);
        slab.position.set(DOOR_W / 2, (DOOR_H - 0.08) / 2, 0);
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.05), M.gold);
        handle.position.set(DOOR_W - 0.22, 1.05, 0.08);
        pivot.add(slab, handle);
        scene.add(pivot);

        const hit = new THREE.Mesh(new THREE.SphereGeometry(1.0, 8, 6), hitMat);
        hit.position.set(cx, 1.2, cz);
        scene.add(hit);

        const door = {
            def, pivot, baseRot, hit,
            open: !!def.startOpen,
            closedBehind: false,     // one-way only
            collider: null,
            animTarget: null,
        };
        hit.userData = { kind: 'l2door', door, label: 'try the door' };
        if (def.startOpen) {
            pivot.rotation.y = baseRot + 1.85; // starts wide open, no collider
        } else {
            door.collider = def.axis === 'z'
                ? addBox(cx, cz, DOOR_W / 2, 0.22)
                : addBox(cx, cz, 0.22, DOOR_W / 2);
            interactables.push(hit);
        }
        doors[def.id] = door;
        return door;
    }
    for (const def of DOOR_DEFS) if (def.slab) buildSlabDoor(def);

    function lockedFeedback(msg) {
        api.playSfx('doorLocked', 0.85);
        api.showToast(msg);
    }
    function openDoor(door) {
        if (door.open) return;
        door.open = true;
        api.playSfx('doorOpen', 0.9);
        if (door.collider) { removeBox(door.collider); door.collider = null; }
        door.animTarget = door.baseRot + 1.85;
        const i = interactables.indexOf(door.hit);
        if (i >= 0) interactables.splice(i, 1);
    }
    function closeOneway() {
        const d = doors.oneway;
        if (!d.open || d.closedBehind) return;
        d.open = false;
        d.closedBehind = true;
        api.playSfx('doorClose', 0.95);
        api.showToast('the door slams shut behind you.');
        d.animTarget = d.baseRot;
        d.collider = addBox(G(8), G(-4), 0.22, DOOR_W / 2);
        interactables.push(d.hit); // now it's a lockable thing you can rattle
    }

    // --- Wall-mounted readables (code digits, lore, plaque, map) -------------
    function wallMount(mesh, room, side, along = 0.5, y = 1.5) {
        const inset = WALL_T / 2 + 0.03;
        if (side === 'n') {
            mesh.position.set(THREE.MathUtils.lerp(room.x0 + 1, room.x1 - 1, along), y, room.z0 + inset);
        } else if (side === 's') {
            mesh.position.set(THREE.MathUtils.lerp(room.x0 + 1, room.x1 - 1, along), y, room.z1 - inset);
            mesh.rotation.y = Math.PI;
        } else if (side === 'w') {
            mesh.position.set(room.x0 + inset, y, THREE.MathUtils.lerp(room.z0 + 1, room.z1 - 1, along));
            mesh.rotation.y = Math.PI / 2;
        } else {
            mesh.position.set(room.x1 - inset, y, THREE.MathUtils.lerp(room.z0 + 1, room.z1 - 1, along));
            mesh.rotation.y = -Math.PI / 2;
        }
        scene.add(mesh);
        return mesh;
    }
    function addReadable(room, side, along, html, label = 'read') {
        const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.3), M.paper);
        wallMount(paper, room, side, along, 1.45);
        const hit = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), hitMat);
        hit.position.copy(paper.position);
        hit.userData = { kind: 'readable', html, label };
        scene.add(hit);
        interactables.push(hit);
        return hit;
    }

    // 3-digit code, split across three rooms far from the generator.
    const codeDigits = [0, 1, 2].map(() => Math.floor(Math.random() * 10));
    const code = codeDigits.join('');
    const digitHits = [
        addReadable(roomById.D1, 'n', 0.5,
            `<p>scratched into the panel, over and over, the same thing:</p>
             <div class="bigdigit">FIRST &mdash; ${codeDigits[0]}</div>`,
            'read the scratches'),
        addReadable(roomById.D4, 's', 0.4,
            `<p>written in something dark, at eye height:</p>
             <div class="bigdigit">SECOND &mdash; ${codeDigits[1]}</div>`,
            'read the writing'),
        addReadable(roomById.R4, 'e', 0.6,
            `<p>a torn scrap of paper, nailed through the middle:</p>
             <div class="bigdigit">THIRD &mdash; ${codeDigits[2]}</div>`,
            'read the scrap'),
    ];
    // lore note in the D3 dead end
    addReadable(roomById.D3, 'n', 0.5,
        `the walls weren't like this when we moved in. the rust comes up from under at night, like a tide.

the floorboards stay clean. it keeps them clean. i don't ask why anymore.

i put the generator behind a number so it couldn't reach the switch.

three rooms remember the number. i don't. i made sure i don't.`,
        'read the note');

    // --- Start room: lamp, table, flashlight, map -----------------------------
    const startLamp = new THREE.PointLight(0xffb46b, 11, 14, 2);
    {
        const S = roomById.S;
        startLamp.position.set(S.x1 - 2.2, 2.1, S.cz);
        scene.add(startLamp);

        // table
        const table = new THREE.Group();
        const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 0.9), M.wood);
        top.position.y = 0.78;
        table.add(top);
        for (const [lx, lz] of [[-0.7, -0.35], [0.7, -0.35], [-0.7, 0.35], [0.7, 0.35]]) {
            const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.78, 0.08), M.wood);
            leg.position.set(lx, 0.39, lz);
            table.add(leg);
        }
        table.position.set(S.x1 - 2.2, 0, S.cz);
        scene.add(table);
        addBox(S.x1 - 2.2, S.cz, 0.9, 0.55);

        // dying lamp on the table
        const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 0.34, 6), M.metal);
        lampBase.position.set(S.x1 - 2.2, 0.99, S.cz - 0.25);
        const lampBulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 5), M.bulb);
        lampBulb.position.set(S.x1 - 2.2, 1.2, S.cz - 0.25);
        scene.add(lampBase, lampBulb);

        // flashlight on the table
        const flash = new THREE.Group();
        const bodyMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.34, 7), M.metal);
        bodyMesh.rotation.z = Math.PI / 2;
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.05, 7), M.bulb);
        lens.rotation.z = Math.PI / 2;
        lens.position.x = 0.19;
        flash.add(bodyMesh, lens);
        flash.position.set(S.x1 - 2.4, 0.87, S.cz + 0.15);
        flash.rotation.y = 0.6;
        scene.add(flash);
        const flashHit = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), hitMat);
        flashHit.position.copy(flash.position);
        flashHit.userData = {
            kind: 'flashlightPickup', label: 'take the flashlight',
            remove: () => scene.remove(flash),
        };
        scene.add(flashHit);
        interactables.push(flashHit);

        // paper map pinned to the west wall
        const mapPaper = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.42), M.paper);
        wallMount(mapPaper, S, 'w', 0.5, 1.55);
        const mapHit = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), hitMat);
        mapHit.position.copy(mapPaper.position);
        mapHit.userData = {
            kind: 'mapPickup', label: 'take the map',
            remove: () => scene.remove(mapPaper),
        };
        scene.add(mapHit);
        interactables.push(mapHit);

        // a chair, knocked slightly askew
        const chair = buildChair();
        chair.position.set(S.x1 - 3.4, 0, S.cz + 1.1);
        chair.rotation.y = 2.4;
        scene.add(chair);
        addCircle(S.x1 - 3.4, S.cz + 1.1, 0.4);
    }

    // --- Generator room --------------------------------------------------------
    const genGroup = new THREE.Group();
    const genLights = [];
    let genOnAt = 0, lastNow = 0;
    let generatorHit;
    {
        const R = roomById.GEN;
        const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.4, 1.1), M.metal);
        body.position.y = 0.7;
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.9, 8), M.rust2);
        tank.rotation.z = Math.PI / 2;
        tank.position.set(0, 1.62, 0);
        const panel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.65, 0.12), M.rust);
        panel.position.set(0.6, 1.05, 0.6);
        const keypad = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.3), M.bulb);
        keypad.position.set(0.6, 1.05, 0.67);
        genGroup.add(body, tank, panel, keypad);
        genGroup.position.set(R.cx, 0, R.z0 + 1.3);
        scene.add(genGroup);
        addBox(R.cx, R.z0 + 1.3, 1.3, 0.8);

        generatorHit = new THREE.Mesh(new THREE.SphereGeometry(1.2, 8, 6), hitMat);
        generatorHit.position.set(R.cx, 1.1, R.z0 + 2.0);
        generatorHit.userData = {
            kind: 'generator',
            label: () => codeOk ? 'start the generator' : 'inspect the keypad',
        };
        scene.add(generatorHit);
        interactables.push(generatorHit);

        // lights that come alive when the generator does
        for (const [x, z] of [[R.cx, R.cz], [roomById.R5.cx, roomById.R5.cz],
                              [roomById.W2.cx, roomById.W2.cz]]) {
            const l = new THREE.PointLight(0xff8b4d, 0, 13, 2);
            l.position.set(x, 2.7, z);
            scene.add(l);
            genLights.push({ light: l, base: 14 });
        }

        // two fixed rusted barrels for set dressing
        for (const [bx, bz] of [[R.x0 + 1.3, R.z1 - 1.4], [R.x0 + 2.4, R.z1 - 1.1]]) {
            const barrel = buildBarrel();
            barrel.position.set(bx, 0, bz);
            scene.add(barrel);
            addCircle(bx, bz, 0.5);
        }
    }

    function activateGenerator() {
        generatorOn = true;
        genOnAt = lastNow;
        api.playSfx('genSwitch', 0.9);
        api.attachHum(genGroup);
        api.showToast('you hear a distant click. something unlocked.');
        api.setObjective('RETURN TO THE FIRST HALL');
        // one event, two doors: A unlocks, B unlocks from this side
        doors.doorA.hit.userData.label = 'open the door';
        doors.doorB.hit.userData.label = 'open the door';
        const i = interactables.indexOf(generatorHit);
        if (i >= 0) interactables.splice(i, 1);
    }

    // --- Final room: red gloom, levers, plaque, safe, hatch --------------------
    const LEVER_ORDER = [1, 2, 0];  // pull 2nd, then 3rd, then 1st ("2 — 3 — 1")
    const levers = [];
    let leverProgress = 0, leversSolved = false, safeOpen = false;
    let safePanel, exitKeyGroup, exitKeyHit, fLight;
    {
        const F = roomById.F;
        fLight = new THREE.PointLight(0xff3822, 4.5, 15, 2);
        fLight.position.set(F.cx, 2.8, F.cz);
        scene.add(fLight);

        // three levers on the north wall
        for (let i = 0; i < 3; i++) {
            const base = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.55, 0.12), M.metal);
            const x = F.x0 + 3.4 + i * 1.4;
            base.position.set(x, 1.5, F.z0 + WALL_T / 2 + 0.06);
            const indMat = applyPS1(new THREE.MeshLambertMaterial({
                color: 0x1a0d0a, emissive: 0x330d08 }));
            const ind = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.09, 0.06), indMat);
            ind.position.set(x, 1.86, F.z0 + WALL_T / 2 + 0.1);
            const handlePivot = new THREE.Group();
            handlePivot.position.set(x, 1.5, F.z0 + WALL_T / 2 + 0.12);
            const handle = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.42, 0.07), M.rust2);
            handle.position.y = 0.19;
            handlePivot.add(handle);
            handlePivot.rotation.x = 0.9; // resting: tilted out/up
            scene.add(base, ind, handlePivot);

            const hit = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), hitMat);
            hit.position.set(x, 1.5, F.z0 + 0.6);
            hit.userData = { kind: 'lever', idx: i, label: 'pull the lever' };
            scene.add(hit);
            interactables.push(hit);
            levers.push({ hit, handlePivot, indMat, down: false });
        }

        // the hint plaque, in the same room as the levers
        addReadable(F, 'n', 0.85,
            `<p>three tallies, carved deep into the plate:</p>
             <div class="bigdigit">2 &mdash; 3 &mdash; 1</div>`,
            'read the plate');

        // safe / compartment against the east wall — holds the exit key
        const safe = new THREE.Group();
        const shell = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.1, 0.8), M.metal);
        shell.position.y = 0.55;
        safe.add(shell);
        safePanel = new THREE.Group();
        safePanel.position.set(-0.45, 0, -0.4); // hinge at front-left edge
        const panelMesh = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.02, 0.06), M.rust);
        panelMesh.position.set(0.44, 0.55, 0);
        safePanel.add(panelMesh);
        safe.add(safePanel);
        safe.position.set(F.x1 - 0.85, 0, F.cz + 2.2);
        safe.rotation.y = -Math.PI / 2; // opening faces into the room
        scene.add(safe);
        addBox(F.x1 - 0.85, F.cz + 2.2, 0.6, 0.6);

        const safeHit = new THREE.Mesh(new THREE.SphereGeometry(0.75, 8, 6), hitMat);
        safeHit.position.set(F.x1 - 1.1, 0.7, F.cz + 2.2);
        safeHit.userData = { kind: 'safe', label: 'open the cabinet' };
        scene.add(safeHit);
        interactables.push(safeHit);

        // exit key inside (revealed when the safe opens)
        exitKeyGroup = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.025, 6, 10), M.gold);
        const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.045, 0.02), M.gold);
        shaft.position.x = 0.14;
        const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.09, 0.02), M.gold);
        tooth.position.set(0.19, -0.06, 0);
        exitKeyGroup.add(ring, shaft, tooth);
        exitKeyGroup.position.set(F.x1 - 0.9, 0.62, F.cz + 2.2);
        exitKeyGroup.rotation.y = -Math.PI / 2;
        scene.add(exitKeyGroup);
        exitKeyHit = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), hitMat);
        exitKeyHit.position.copy(exitKeyGroup.position);
        exitKeyHit.userData = { kind: 'exitKey', label: 'take the key' };
        scene.add(exitKeyHit);
        // NOT in interactables until the safe opens

        // the hatch in the floor — the way out, and the end of the game
        const hatch = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.1, 1.5), M.slab);
        hatch.position.set(F.cx, 0.06, F.cz);
        const lock = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 0.2), M.gold);
        lock.position.set(F.cx, 0.14, F.cz - 0.6);
        scene.add(hatch, lock);
        const hatchHit = new THREE.Mesh(new THREE.SphereGeometry(0.9, 8, 6), hitMat);
        hatchHit.position.set(F.cx, 0.3, F.cz);
        hatchHit.userData = { kind: 'hatch', label: 'open the hatch' };
        scene.add(hatchHit);
        interactables.push(hatchHit);
    }

    function resetLevers() {
        leverProgress = 0;
        for (const l of levers) {
            l.down = false;
            l.handlePivot.rotation.x = 0.9;
            l.indMat.emissive.setHex(0x330d08);
            l.indMat.color.setHex(0x1a0d0a);
        }
    }
    function pullLever(idx) {
        if (leversSolved) return;
        api.playSfx('genSwitch', 0.7, 1.05);
        const l = levers[idx];
        if (l.down) return;
        if (idx === LEVER_ORDER[leverProgress]) {
            l.down = true;
            l.handlePivot.rotation.x = -0.9;
            l.indMat.emissive.setHex(0x1f8f3a);
            l.indMat.color.setHex(0x2faa4a);
            leverProgress++;
            if (leverProgress === 3) {
                leversSolved = true;
                openSafe();
            }
        } else {
            // wrong order — everything quietly resets, no penalty
            resetLevers();
        }
    }
    function openSafe() {
        if (safeOpen) return;
        safeOpen = true;
        api.playSfx('doorOpen', 0.55);
        safePanel.rotation.y = -1.9;
        api.showToast('something clicks open across the room.');
        interactables.push(exitKeyHit);
        // the cabinet itself stops being a "try me" target
        const idx = interactables.findIndex(h => h.userData.kind === 'safe');
        if (idx >= 0) interactables.splice(idx, 1);
    }

    // --- Prop pool (primitives only, matching the PS1 look) --------------------
    function buildChair() {
        const g = new THREE.Group();
        const seat = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 0.45), M.wood);
        seat.position.y = 0.45;
        const back = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.5, 0.06), M.wood);
        back.position.set(0, 0.73, -0.2);
        g.add(seat, back);
        for (const [lx, lz] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) {
            const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.45, 0.05), M.wood);
            leg.position.set(lx, 0.22, lz);
            g.add(leg);
        }
        return g;
    }
    function buildBarrel() {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 1.0, 8), M.rust2);
        body.position.y = 0.5;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.06, 8), M.metal);
        rim.position.y = 0.75;
        g.add(body, rim);
        return g;
    }
    const PROP_BUILDERS = [
        function table() {
            const g = new THREE.Group();
            const top = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.08, 0.8), M.wood);
            top.position.y = 0.75;
            g.add(top);
            for (const [lx, lz] of [[-0.55, -0.3], [0.55, -0.3], [-0.55, 0.3], [0.55, 0.3]]) {
                const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.75, 0.08), M.wood);
                leg.position.set(lx, 0.37, lz);
                g.add(leg);
            }
            return { g, r: 0.8 };
        },
        function chair() { return { g: buildChair(), r: 0.4 }; },
        function brokenChair() {
            const g = buildChair();
            g.rotation.z = 1.45;
            g.position.y = 0.22;
            return { g, r: 0.5 };
        },
        function cabinet() {
            const g = new THREE.Group();
            const box = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.9, 0.45), M.wood);
            box.position.y = 0.95;
            const seam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.7, 0.02), M.metal);
            seam.position.set(0, 0.95, 0.235);
            g.add(box, seam);
            return { g, r: 0.7 };
        },
        function crate() {
            const g = new THREE.Group();
            const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), M.wood);
            box.position.y = 0.4;
            g.add(box);
            return { g, r: 0.6 };
        },
        function boxStack() {
            const g = new THREE.Group();
            const a = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), M.wood);
            a.position.y = 0.4;
            const b = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.65, 0.65), M.wood);
            b.position.set(0.15, 1.12, -0.1);
            b.rotation.y = 0.5;
            g.add(a, b);
            return { g, r: 0.7 };
        },
        function barrel() { return { g: buildBarrel(), r: 0.5 }; },
        function rubble() {
            const g = new THREE.Group();
            for (let i = 0; i < 5; i++) {
                const s = 0.12 + rng() * 0.22;
                const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), M.rust);
                rock.position.set(rngRange(-0.5, 0.5), s * 0.6, rngRange(-0.5, 0.5));
                rock.rotation.set(rng() * 3, rng() * 3, rng() * 3);
                g.add(rock);
            }
            return { g, r: 0.75 };
        },
        function pipe() {
            const g = new THREE.Group();
            const p = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), M.rust2);
            p.rotation.z = Math.PI / 2;
            p.position.y = 2.3;
            for (const bx of [-1.2, 1.2]) {
                const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.3, 0.14), M.metal);
                bracket.position.set(bx, 2.15, 0);
                g.add(bracket);
            }
            g.add(p);
            return { g, r: 0, wall: true }; // overhead — doesn't block walking
        },
        function chainlink() {
            const g = new THREE.Group();
            const panel = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.9, 0.05), M.grate);
            panel.position.y = 0.95;
            panel.rotation.x = -0.12; // leaning against the wall
            g.add(panel);
            return { g, r: 0.7, wall: true };
        },
    ];

    // 2–4 random props per room, hugging walls/corners, away from doorways.
    {
        const doorPts = DOOR_DEFS.map(d => d.axis === 'z'
            ? { x: G(d.at), z: G(d.coord) } : { x: G(d.coord), z: G(d.at) });
        const PROP_ROOMS = ['A', 'W', 'W2', 'R1', 'R2', 'R3', 'R4', 'R5', 'D1', 'D2', 'D3', 'D4'];
        for (const id of PROP_ROOMS) {
            const r = roomById[id];
            const m = 1.0;
            // candidate anchor spots: 4 corners + 4 wall midpoints
            const spots = [
                { x: r.x0 + m, z: r.z0 + m, ry: 0.7 },  { x: r.x1 - m, z: r.z0 + m, ry: -0.7 },
                { x: r.x0 + m, z: r.z1 - m, ry: 2.3 },  { x: r.x1 - m, z: r.z1 - m, ry: -2.3 },
                { x: r.cx, z: r.z0 + m, ry: 0 },        { x: r.cx, z: r.z1 - m, ry: Math.PI },
                { x: r.x0 + m, z: r.cz, ry: Math.PI / 2 }, { x: r.x1 - m, z: r.cz, ry: -Math.PI / 2 },
            ].filter(s => doorPts.every(p => (p.x - s.x) ** 2 + (p.z - s.z) ** 2 > 2.4 ** 2));
            // shuffle (seeded) and take 2–4
            for (let i = spots.length - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                [spots[i], spots[j]] = [spots[j], spots[i]];
            }
            const count = Math.min(spots.length, 2 + Math.floor(rng() * 3));
            for (let i = 0; i < count; i++) {
                const s = spots[i];
                const { g, r: rad } = PROP_BUILDERS[Math.floor(rng() * PROP_BUILDERS.length)]();
                g.position.set(s.x + rngRange(-0.3, 0.3), g.position.y, s.z + rngRange(-0.3, 0.3));
                g.rotation.y += s.ry + rngRange(-0.4, 0.4);
                scene.add(g);
                if (rad > 0) addCircle(g.position.x, g.position.z, rad);
            }
        }
    }

    // --- Spare batteries: 2 random rooms per session ---------------------------
    const batteryHits = [];
    {
        const pool = ['R1', 'R2', 'R3', 'R4', 'R5', 'D1', 'D2', 'D3', 'D4'];
        // per-session randomness (Math.random, not the seeded rng)
        for (let n = 0; n < 2; n++) {
            const id = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
            const r = roomById[id];
            const x = r.cx + (Math.random() - 0.5) * (r.x1 - r.x0 - 4);
            const z = r.cz + (Math.random() - 0.5) * (r.z1 - r.z0 - 4);
            const g = new THREE.Group();
            const cell = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.26, 0.14), M.metal);
            cell.position.y = 0.13;
            const cap = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.06, 0.15), M.bulb);
            cap.position.y = 0.28;
            g.add(cell, cap);
            g.position.set(x, 0, z);
            g.rotation.y = Math.random() * Math.PI;
            scene.add(g);
            const hit = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 6), hitMat);
            hit.position.set(x, 0.25, z);
            hit.userData = { kind: 'battery', label: 'take the battery', remove: () => scene.remove(g) };
            scene.add(hit);
            interactables.push(hit);
            batteryHits.push(hit);
        }
    }

    // --- Interaction dispatch ---------------------------------------------------
    function removeHit(hit) {
        const i = interactables.indexOf(hit);
        if (i >= 0) interactables.splice(i, 1);
        scene.remove(hit);
    }

    function onInteract(hit) {
        const u = hit.userData;
        switch (u.kind) {
            case 'l2door': {
                const d = u.door;
                if (d.open) return;
                switch (d.def.id) {
                    case 'entry':  lockedFeedback('it will not open again.'); break;
                    case 'doorA':  generatorOn ? openDoor(d)
                                               : lockedFeedback('this door needs power to open.'); break;
                    case 'doorB':  generatorOn ? openDoor(d)
                                               : lockedFeedback('locked from the other side.'); break;
                    case 'oneway': lockedFeedback("it won't budge."); break;
                }
                break;
            }
            case 'generator':
                if (!codeOk) {
                    api.openCodeInput((value) => {
                        if (value === code) {
                            codeOk = true;
                            api.showToast('the keypad accepts it. the panel swings loose.');
                            api.setObjective('START THE GENERATOR');
                            return true;
                        }
                        return false;
                    });
                } else if (!generatorOn) {
                    activateGenerator();
                }
                break;
            case 'lever': pullLever(u.idx); break;
            case 'safe':
                lockedFeedback('sealed shut. the levers must open it.');
                break;
            case 'exitKey':
                api.giveExitKey();
                scene.remove(exitKeyGroup);
                removeHit(hit);
                break;
            case 'hatch':
                if (api.hasExitKey()) api.endGame();
                else lockedFeedback('a heavy padlock. it needs a key.');
                break;
            case 'readable':
                api.openReadable(u.html);
                break;
            case 'flashlightPickup':
                u.remove();
                removeHit(hit);
                api.giveFlashlight();
                break;
            case 'mapPickup':
                u.remove();
                removeHit(hit);
                api.giveMap();
                break;
            case 'battery':
                u.remove();
                removeHit(hit);
                api.giveBattery();
                break;
        }
    }

    // --- Per-frame update ---------------------------------------------------------
    let currentRoomId = null;
    function roomAt(x, z) {
        for (const r of rooms) {
            if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
        }
        return null;
    }

    function update(dt, now, playerPos) {
        lastNow = now;

        // room visit tracking (drives the fog-of-war map)
        const room = roomAt(playerPos.x, playerPos.z);
        if (room && room.id !== currentRoomId) {
            currentRoomId = room.id;
            if (!room.visited) {
                room.visited = true;
                if (room.id === 'R1') api.setObjective('FIND THE GENERATOR');
            }
        }

        // the one-way door slams once you're properly inside R1
        // (only after the flashlight is taken — never strand a player in the dark)
        if (!doors.oneway.closedBehind && api.hasFlashlight()
            && currentRoomId === 'R1' && playerPos.x > G(8) + 0.8) {
            closeOneway();
        }

        // door swing animation
        for (const id in doors) {
            const d = doors[id];
            if (d.animTarget === null) continue;
            const diff = d.animTarget - d.pivot.rotation.y;
            d.pivot.rotation.y += diff * Math.min(1, dt * 6);
            if (Math.abs(diff) < 0.02) {
                d.pivot.rotation.y = d.animTarget;
                d.animTarget = null;
            }
        }

        // dying lamp in the start room
        startLamp.intensity = 11 * (0.82 + 0.18 * Math.sin(now * 1.9))
            * (Math.random() < 0.025 ? 0.35 : 1);

        // generator-area lights: violent flicker for 1.6 s, then a steady buzz
        if (generatorOn) {
            const t = now - genOnAt;
            genLights.forEach(({ light, base }, i) => {
                light.intensity = t < 1.6
                    ? base * (Math.random() < 0.5 ? 0.08 : 0.9)
                    : base * (0.9 + 0.1 * Math.sin(now * 13 + i * 2.4));
            });
        }

        // the red room breathes
        fLight.intensity = 4.5 * (0.8 + 0.2 * Math.sin(now * 0.9));
    }

    return {
        scene,
        fogColor: FOG_COLOR,
        circleColliders, boxColliders,
        interactables,
        rooms, roomById,
        // door links for the map overlay (a↔b pairs only)
        links: DOOR_DEFS.filter(d => d.a && d.b).map(d => [d.a, d.b]),
        spawn: { x: G(4), z: G(8) - 1.7 },
        bounds: { minX: G(-4) + 0.5, maxX: G(30) - 0.5, minZ: G(-32) + 0.5, maxZ: G(8) - 0.5 },
        code,
        update, onInteract,
        currentRoom: () => currentRoomId,
        // hooks for the automated smoke test (#smoke) — not used in normal play
        debug: {
            doors, code, levers, digitHits, batteryHits,
            generatorHit, hatchHit: interactables.find(h => h.userData.kind === 'hatch'),
            flashHit: interactables.find(h => h.userData.kind === 'flashlightPickup'),
            mapHit: interactables.find(h => h.userData.kind === 'mapPickup'),
            exitKeyHit: () => exitKeyHit,
            isGeneratorOn: () => generatorOn,
            isCodeOk: () => codeOk,
            leversSolved: () => leversSolved,
            isSafeOpen: () => safeOpen,
            resetLevers,
        },
    };
}
