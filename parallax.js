// ==============================================================
// Floating Expression — Motion Parallax
//
// Turns the device's motion sensors or the mouse pointer into a
// normalised tilt in [-1, 1] per axis. The renderer decides what
// that tilt means in CSS.
//
// Full orientation readings track where the screen points. The tilt
// follows the screen axes even as the device changes posture. When
// heading is unavailable, gravity still provides a basic tilt input.
//
// The neutral pose can follow the device as well: held still for a
// while, the current posture becomes the new centre, so the sprite
// eases back instead of staying parked where the hand stopped.
//
// The tilt reaches the renderer through a spring rather than easing
// straight onto the reading. That is what gives the sprite weight: it
// starts off slowly, carries on after the device has stopped, and can
// coast a little past the target before it settles.
// ==============================================================

import { motionTrace } from './motion-diagnostics.js';

/** Frame time the smoothing factors are calibrated against, in ms. */
const FRAME_MS = 16.7;
/** Below this the animation has settled and the loop stops. */
const EPSILON = 0.002;
/** Below this speed, in tilt per second, the glide counts as over. */
const VELOCITY_EPSILON = 0.02;
/** Damping ratio at full glide. Lower coasts further past the target. */
const GLIDE_MIN_DAMPING = 0.35;
/** How much faster the spring runs than the easing the Smoothing slider means. */
const SPRING_RATE_FACTOR = 1.3;
/** Impulse follow speed. Snappier than the accelerometer signal. */
const IMPULSE_SMOOTHING = 0.35;
/** Rotation rate, in degrees per second, that asks for a full impulse. */
const IMPULSE_RATE_SCALE = 400;
/** Gravity, in metres per second squared, for taking it out of a reading. */
const GRAVITY_ACCEL = 9.81;
/** How far the device has to be moved out from under the sprite, in tilt per
 *  m/s² of sideways acceleration, for the whole slide to be reached. */
const PAN_GAIN = 0.3;
/** Follow speed of the acceleration reading. A hand is never perfectly still. */
const PAN_SMOOTHING = 0.25;
/** Sideways acceleration below this is noise, in m/s². */
const PAN_DEADZONE = 0.15;
/** Readings older than this count as the device resting, in ms. */
const PAN_STALE_MS = 150;
/** Per-frame fade of a stale acceleration reading. */
const PAN_FADE = 0.12;
/** Device tilt, from the neutral pose, that saturates the effect. */
const TILT_RANGE_MARGIN = 1;
/** Gravity component at which the device counts as lying flat. */
const FLAT_GRAVITY = 0.94;
/** Fade very large turns out before the screen faces the opposite way. */
const FADE_TURN_START = 90;
const FADE_TURN_END = 150;
/** Posture difference below which the neutral pose snaps onto the reading. */
const SETTLE_ANGLE = 0.05;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = window.matchMedia('(pointer: coarse)');

/** Reads the tuning values, supplied by the caller on start. */
let readParams = () => ({});
/** Hands the damped tilt to the renderer, once per animation frame. */
let emitFrame = () => {};

let running = false;
/** 'motion' | 'pointer' while running, null otherwise. */
let resolvedSource = null;
/** 'unknown' | 'granted' | 'denied' */
let permission = 'unknown';

/** Reference screen normal, or device-frame gravity in fallback mode. */
let neutral = null;
let latestPose = null;
let latestOrientation = null;
/** Kept in device axes for removing gravity from acceleration readings. */
let latestGravity = null;
/** Full orientation, or device-frame gravity, at the last detected movement. */
let stillAnchor = null;
let anchorTime = 0;
/** Wakes the loop once the stillness delay has passed. */
let wakeUpTimer = null;
let wakeUpAt = 0;
/** Fades the remaining slide during a large-angle recenter. */
let recenterWeight = 1;

/** Target tilt in [-1, 1] per axis, before the impulse, scaled by intensity. */
const raw = { x: 0, y: 0 };
const impulse = { x: 0, y: 0 };
const impulseTarget = { x: 0, y: 0 };
/** Sideways acceleration of the whole device, in the screen frame, m/s². */
const linearAccel = { x: 0, y: 0 };
/** When the last motion reading arrived, against the clock. */
let lastMotionTime = 0;
/** How far the device has been moved out from under the sprite, in tilt. */
const pan = { x: 0, y: 0 };
/** Spring output handed to the renderer. */
const tilt = { x: 0, y: 0 };
/** Speed of that output, per axis, in tilt per second. */
const tiltVel = { x: 0, y: 0 };
/** Fades the effect out while the device lies nearly flat. */
let flatWeight = 1;

let rafId = null;
let lastFrameTime = 0;

const toRad = deg => deg * Math.PI / 180;
const toDeg = rad => rad * 180 / Math.PI;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Angle between two directions, in degrees. */
function angleBetween(a, b) {
    return toDeg(Math.acos(clamp(dot(a, b), -1, 1)));
}

/** Interpolates two directions while staying on the unit sphere. */
function nlerp(from, to, k) {
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k;
    const z = from.z + (to.z - from.z) * k;
    const length = Math.hypot(x, y, z) || 1;
    return { x: x / length, y: y / length, z: z / length };
}

// =============================================================
//  Capability
// =============================================================

function deviceOrientationAvailable() {
    return typeof window.DeviceOrientationEvent !== 'undefined';
}

function permissionRequired() {
    return deviceOrientationAvailable()
        && typeof window.DeviceOrientationEvent.requestPermission === 'function';
}

/**
 * @param {'auto'|'motion'|'pointer'} source
 * @returns {'motion'|'pointer'} The source that will actually be used
 */
export function resolveSource(source) {
    if (source === 'motion' || source === 'pointer') return source;
    return coarsePointer.matches ? 'motion' : 'pointer';
}

/**
 * @returns {{running: boolean, source: string|null, permission: string,
 *   supported: boolean, secure: boolean, needsPermission: boolean,
 *   hasSensorData: boolean, flatPose: boolean, recentring: boolean,
 *   reducedMotion: boolean}}
 */
export function getParallaxStatus() {
    return {
        running,
        source: resolvedSource,
        permission,
        supported: deviceOrientationAvailable(),
        secure: window.isSecureContext,
        needsPermission: permissionRequired(),
        hasSensorData: latestPose !== null,
        flatPose: flatWeight < 0.5,
        recentring: running && isAdapting(),
        reducedMotion: reducedMotion.matches,
    };
}

/**
 * @returns {{x: number, y: number, source: 'motion'|'pointer'}|null} Current
 *   tilt after the spring, null while stopped
 */
export function getParallaxTilt() {
    if (!running) return null;
    return { x: tilt.x, y: tilt.y, source: resolvedSource };
}

/** Reads a browser decision without triggering an authorization dialog. */
export async function checkMotionAccess() {
    if (permission !== 'unknown' || !window.isSecureContext || !permissionRequired()) return;

    // WebKit can forward the chat-opening gesture to timers, but not through a MessagePort.
    await new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
            port1.close();
            port2.close();
            resolve();
        };
        port2.postMessage(null);
    });

    // Browsers using transient activation may still allow a dialog in the new task.
    while (navigator.userActivation?.isActive && permission === 'unknown') {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (permission !== 'unknown') return;

    try {
        const result = await window.DeviceOrientationEvent.requestPermission();
        if (permission === 'unknown' && (result === 'granted' || result === 'denied')) {
            permission = result;
        }
    } catch {
        // A browser that needs a gesture to ask rejects with NotAllowedError.
        // Keep the state unknown so the user can still request access explicitly.
    }
}

/**
 * Asks the browser for sensor access. Must be called from a user
 * gesture on browsers that gate the sensors behind a permission
 * prompt.
 * @returns {Promise<'granted'|'denied'|'unsupported'|'insecure'>}
 */
export async function requestMotionAccess() {
    if (!deviceOrientationAvailable()) return 'unsupported';
    if (!window.isSecureContext) return 'insecure';

    if (typeof window.DeviceOrientationEvent.requestPermission !== 'function') {
        // Browsers without the permission API deliver the events straight away.
        permission = 'granted';
        return 'granted';
    }

    const requests = [window.DeviceOrientationEvent.requestPermission()];
    if (typeof window.DeviceMotionEvent !== 'undefined'
        && typeof window.DeviceMotionEvent.requestPermission === 'function') {
        // The same dialog covers both, so ask for the gyroscope upfront.
        requests.push(window.DeviceMotionEvent.requestPermission());
    }

    const [orientation] = await Promise.allSettled(requests);
    permission = orientation.status === 'fulfilled' && orientation.value === 'granted'
        ? 'granted'
        : 'denied';
    return permission;
}

// =============================================================
//  Sensor Sampling
// =============================================================

function screenOrientationAngle() {
    if (typeof screen !== 'undefined' && screen.orientation
        && typeof screen.orientation.angle === 'number') {
        return screen.orientation.angle;
    }
    return window.orientation || 0;
}

/**
 * Rotates a vector from the device frame into the screen frame, so
 * the readings follow the displayed UI instead of the hardware.
 * @param {{x: number, y: number}} vector
 * @param {number} angle Screen orientation angle, in degrees
 */
function toScreenAxis(vector, angle) {
    const cos = Math.cos(toRad(angle));
    const sin = Math.sin(toRad(angle));
    return {
        x: vector.x * cos - vector.y * sin,
        y: vector.x * sin + vector.y * cos,
    };
}

/**
 * Columns of Rz(alpha) Rx(beta) Ry(gamma): the device's right, up and
 * outward axes expressed in the sensor's reference frame.
 */
function orientationBasis(alpha, beta, gamma) {
    const ca = Math.cos(alpha), sa = Math.sin(alpha);
    const cb = Math.cos(beta), sb = Math.sin(beta);
    const cg = Math.cos(gamma), sg = Math.sin(gamma);
    return {
        right: { x: ca * cg - sa * sb * sg, y: sa * cg + ca * sb * sg, z: -cb * sg },
        up: { x: -sa * cb, y: ca * cb, z: sb },
        normal: { x: ca * sg + sa * sb * cg, y: sa * sg - ca * sb * cg, z: cb * cg },
    };
}

/**
 * Maps a device tilt, in degrees, onto [-1, 1] with a dead zone
 * around the neutral pose and a saturation distance.
 * @param {number} degrees
 * @param {object} params
 * @returns {number}
 */
function normalizeTilt(degrees, params) {
    const magnitude = Math.max(0, Math.abs(degrees) - params.deadzone);
    const range = Math.max(TILT_RANGE_MARGIN, params.inputRange - params.deadzone);
    return Math.sign(degrees) * Math.min(1, magnitude / range);
}

function onDeviceOrientation(event) {
    if (!Number.isFinite(event.beta) || !Number.isFinite(event.gamma)) return;
    if (motionTrace) motionTrace.orientation++;
    const beta = toRad(event.beta);
    const gamma = toRad(event.gamma);
    const absolute = event.absolute === true;
    const orientation = Number.isFinite(event.alpha)
        ? { ...orientationBasis(toRad(event.alpha), beta, gamma), absolute }
        : null;
    latestGravity = {
        x: Math.cos(beta) * Math.sin(gamma),
        y: -Math.sin(beta),
        z: -Math.cos(beta) * Math.cos(gamma),
    };
    latestPose = orientation?.normal ?? latestGravity;

    // Readings with and without heading use different frames. The same
    // applies when the browser switches between relative and absolute data.
    if (!neutral || orientation?.absolute !== latestOrientation?.absolute) {
        neutral = latestPose;
        stillAnchor = null;
    }
    latestOrientation = orientation;
    trackStillness();
    updateTiltTarget();
    requestTick();
}

/**
 * How long the device has held its posture, in ms.
 *
 * Read from the clock rather than accumulated per event. Browsers only fire
 * deviceorientation when the reading changes by a significant amount, so a
 * device that is genuinely still stops producing events — which is exactly
 * the state this timer is meant to detect.
 */
function stillnessMs() {
    return stillAnchor ? performance.now() - anchorTime : 0;
}

function postureAngle(from, to) {
    if (!to.normal) return angleBetween(from, to);

    // The relative rotation's trace measures the whole turn, including
    // rotations in the screen plane that leave its normal unchanged.
    const trace = dot(from.right, to.right) + dot(from.up, to.up) + dot(from.normal, to.normal);
    return toDeg(Math.acos(clamp((trace - 1) / 2, -1, 1)));
}

function trackStillness() {
    const posture = latestOrientation ?? latestPose;
    if (!stillAnchor || postureAngle(stillAnchor, posture) > readParams().recenterThreshold) {
        stillAnchor = posture;
        anchorTime = performance.now();
        recenterWeight = 1;
    }
}

/**
 * Pose difference at which the recentring counts as done. Inside the dead
 * zone the tilt is already zero, so folding the neutral pose onto the reading
 * there cannot show up on screen, and the loop can park that much sooner.
 * @returns {number} degrees
 */
function recenterFinishAngle() {
    return Math.max(SETTLE_ANGLE, readParams().deadzone || 0);
}

function turnFade(angle) {
    return clamp((FADE_TURN_END - angle) / (FADE_TURN_END - FADE_TURN_START), 0, 1);
}

/**
 * Drifts the neutral pose towards the current posture once the device has
 * been held still long enough. The tilt is measured against the neutral
 * pose, so moving that is all it takes for the sprite to come back.
 * @param {object} params
 * @param {number} delta Frame time in ms
 */
function adaptNeutral(params, delta) {
    if (!isAdapting()) return;

    const angle = angleBetween(neutral, latestPose);
    if (angle >= FADE_TURN_END) {
        neutral = latestPose;
    } else {
        const decay = Math.exp(-delta / (Math.max(0.1, params.recenterTime) * 1000));
        if (latestOrientation && (angle > FADE_TURN_START || recenterWeight < 1)) {
            // Moving the reference reduces the angle and would lift the
            // fade. Start from the visible offset and taper it to zero.
            recenterWeight = Math.min(recenterWeight, turnFade(angle)) * decay;
        }
        neutral = nlerp(neutral, latestPose, 1 - decay);
        if (recenterWeight < 1 && angleBetween(neutral, latestPose) <= recenterFinishAngle()) {
            neutral = latestPose;
            recenterWeight = 1;
        }
    }

    updateTiltTarget();
}

/**
 * Whether the neutral pose is on its way to the current posture. The frame
 * loop has to know: a drift of a fraction of a degree per frame moves the
 * output slower than the easing catches up, so the usual "output reached
 * target" test would park the loop and strand the sprite off centre.
 * @returns {boolean}
 */
function isAdapting() {
    if (!neutral || !latestPose) return false;
    const params = readParams();
    if (!params.autoRecenter) return false;
    if (stillnessMs() < params.recenterDelay) return false;
    return angleBetween(neutral, latestPose) > recenterFinishAngle();
}

/**
 * Schedules a single wake-up for the moment the stillness delay runs out.
 * Nothing else would restart the loop afterwards, since the sensor has gone
 * quiet for good at that point.
 */
function armRecenterWakeUp() {
    if (!running || !neutral || !latestPose || !stillAnchor) return;
    const params = readParams();
    if (!params.autoRecenter) return;
    // Keep an earlier wake-up: it will recheck the posture and delay.
    // Only a shorter wait needs to replace an already scheduled timer.
    const deadline = anchorTime + params.recenterDelay;
    if (wakeUpTimer !== null && wakeUpAt <= deadline) return;
    if (angleBetween(neutral, latestPose) <= recenterFinishAngle()) return;

    if (wakeUpTimer !== null) clearTimeout(wakeUpTimer);
    wakeUpAt = deadline;
    const remaining = Math.max(0, deadline - performance.now());
    wakeUpTimer = setTimeout(() => {
        wakeUpTimer = null;
        requestTick();
    }, remaining + FRAME_MS);
}

/** Settings can change after the last sensor event. */
export function refreshRecenterTiming() {
    if (latestPose) requestTick();
}

function updateTiltTarget() {
    if (!latestPose) return;
    const angle = screenOrientationAngle();
    const params = readParams();
    if (latestOrientation) {
        const { right, up, normal } = latestOrientation;
        // Express the neutral normal in today's screen axes. Using the
        // neutral axes here would swap directions after changing grip.
        const screen = toScreenAxis({ x: -dot(right, neutral), y: -dot(up, neutral) }, angle);
        const length = Math.hypot(screen.x, screen.y);
        const turn = toDeg(Math.atan2(length, dot(normal, neutral)));
        const weight = Math.min(turnFade(turn), recenterWeight);
        const degreesPerUnit = length > 1e-8 ? turn / length : 0;
        raw.x = normalizeTilt(screen.x * degreesPerUnit, params) * params.intensity * weight;
        raw.y = normalizeTilt(-screen.y * degreesPerUnit, params) * params.intensity * weight;
        flatWeight = 1;
        return;
    }

    const lean = toScreenAxis(latestGravity, angle);
    const neutralLean = toScreenAxis(neutral, angle);

    // asin() converts a change in the gravity direction into an angle,
    // which keeps the settings expressed in plain degrees of tilt.
    const leanDegrees = toDeg(Math.asin(clamp(lean.x - neutralLean.x, -1, 1)));
    const pitchDegrees = toDeg(Math.asin(clamp(latestGravity.z - neutral.z, -1, 1)));

    raw.x = normalizeTilt(leanDegrees, params) * params.intensity;
    raw.y = normalizeTilt(pitchDegrees, params) * params.intensity;

    // Close to horizontal the lean reading loses its direction, so the
    // whole effect fades out over the last stretch before flat.
    flatWeight = clamp((1 - Math.abs(latestGravity.z)) / (1 - FLAT_GRAVITY), 0, 1);
}

function onDeviceMotion(event) {
    if (motionTrace) motionTrace.motion++;
    const params = readParams();
    const rate = event.rotationRate;

    updateLinearAccel(event, params);

    if (!params.inertia || !rate
        || rate.alpha === null || rate.beta === null || rate.gamma === null) {
        impulseTarget.x = 0;
        impulseTarget.y = 0;
        requestTick();
        return;
    }

    // rotationRate is in the device frame: beta about X, gamma about Y,
    // alpha about Z. The rates about the screen's own axes are what the
    // renderer can use.
    const screen = toScreenAxis({ x: rate.beta || 0, y: rate.gamma || 0 }, screenOrientationAngle());

    impulseTarget.x = clamp(screen.y / IMPULSE_RATE_SCALE, -1, 1) * params.inertia * params.intensity;
    impulseTarget.y = clamp(screen.x / IMPULSE_RATE_SCALE, -1, 1) * params.inertia * params.intensity;
    requestTick();
}

/**
 * Sideways acceleration of the device itself, in the screen frame, m/s².
 *
 * Moving the phone across a plane is the one motion gravity cannot describe,
 * so this is read from the accelerometer instead: the reading with gravity
 * already removed where the browser provides it, and otherwise the raw one
 * with the gravity the orientation readings describe taken out of it.
 * @param {DeviceMotionEvent} event
 * @param {object} params
 */
function updateLinearAccel(event, params) {
    const declared = event.acceleration;
    const withGravity = event.accelerationIncludingGravity;
    let linear = declared;

    if ((!linear || linear.x === null) && withGravity && latestGravity) {
        linear = {
            x: (withGravity.x || 0) + GRAVITY_ACCEL * latestGravity.x,
            y: (withGravity.y || 0) + GRAVITY_ACCEL * latestGravity.y,
        };
    }

    if (!linear || linear.x === null || linear.y === null) return;

    const screen = toScreenAxis({ x: linear.x, y: linear.y }, screenOrientationAngle());
    const pastDeadzone = value => Math.abs(value) < PAN_DEADZONE
        ? 0
        : value - Math.sign(value) * PAN_DEADZONE;

    linearAccel.x += (pastDeadzone(screen.x) - linearAccel.x) * PAN_SMOOTHING;
    linearAccel.y += (pastDeadzone(screen.y) - linearAccel.y) * PAN_SMOOTHING;
    lastMotionTime = performance.now();
    updatePan(params);
}

/**
 * How far the device being moved out from under it has pushed the sprite.
 *
 * Kept a plain function of the acceleration reading so that the wake-up test
 * in requestTick() can see the push the moment a reading arrives, without
 * waiting for a frame to compute it.
 * @param {object} params
 */
function updatePan(params) {
    pan.x = clamp(linearAccel.x * PAN_GAIN * params.intensity, -1, 1);
    pan.y = clamp(linearAccel.y * PAN_GAIN * params.intensity, -1, 1);
}

function onPointerMove(event) {
    if (event.pointerType !== 'mouse') return;

    const params = readParams();
    raw.x = clamp((event.clientX / window.innerWidth) * 2 - 1, -1, 1) * params.intensity;
    raw.y = clamp((event.clientY / window.innerHeight) * 2 - 1, -1, 1) * params.intensity;
    requestTick();
}

function onPointerLeave() {
    raw.x = 0;
    raw.y = 0;
    requestTick();
}

// =============================================================
//  Animation Loop
// =============================================================

/**
 * Natural frequency of the follow spring, read off the Smoothing slider.
 *
 * A spring spends its first moments gathering speed, which reads as lag, so
 * it needs a higher rate than the exponential easing the slider stood for to
 * track the device as closely. Beyond that it settles at the same pace.
 * @param {number} smoothing Easing per frame at 60 Hz
 * @returns {number} rad/s
 */
function springRate(smoothing) {
    const easing = -Math.log(1 - clamp(smoothing, 0.01, 0.9)) * 1000 / FRAME_MS;
    return clamp(easing * SPRING_RATE_FACTOR, 0.5, 60);
}

/**
 * Advances one axis of a damped spring by a frame.
 *
 * Solved in closed form instead of stepped with Euler, so a late frame can
 * neither overshoot wildly nor change how heavy the sprite feels.
 *
 * @param {number} position Current offset
 * @param {number} velocity Current speed, in units per second
 * @param {number} target Offset the spring is pulling towards
 * @param {number} omega Natural frequency, in rad/s — how fast it reacts
 * @param {number} damping 1 is critically damped, below that coasts past
 * @param {number} delta Frame time in seconds
 * @returns {[number, number]} Next position and velocity
 */
function springAxis(position, velocity, target, omega, damping, delta) {
    const offset = position - target;

    if (damping >= 1) {
        const decay = Math.exp(-omega * delta);
        const drift = delta * (velocity + omega * offset);
        return [
            target + decay * (offset + drift),
            decay * (velocity - omega * drift),
        ];
    }

    const ring = omega * Math.sqrt(1 - damping * damping);
    const decay = Math.exp(-damping * omega * delta);
    const cos = Math.cos(ring * delta);
    const sin = Math.sin(ring * delta);
    return [
        target + decay * (offset * cos + ((velocity + damping * omega * offset) / ring) * sin),
        decay * (velocity * cos - ((omega * omega * offset + damping * omega * velocity) / ring) * sin),
    ];
}

/** The tilt the sampler is steering towards right now. */
function desired() {
    // The pan rides on top of the tilt reading and stays outside the flat
    // fade: a phone lying on a table can still be pushed around.
    const held = {
        x: clamp(raw.x + impulse.x, -2, 2) * flatWeight,
        y: clamp(raw.y + impulse.y, -2, 2) * flatWeight,
    };
    return {
        x: clamp(held.x + pan.x, -2, 2),
        y: clamp(held.y + pan.y, -2, 2),
    };
}

/** Whether the output has caught up with the values the loop is steering to. */
function hasCaughtUp(want) {
    return Math.abs(want.x - tilt.x) < EPSILON
        && Math.abs(want.y - tilt.y) < EPSILON
        && Math.abs(tiltVel.x) < VELOCITY_EPSILON
        && Math.abs(tiltVel.y) < VELOCITY_EPSILON
        && Math.abs(impulseTarget.x - impulse.x) < EPSILON
        && Math.abs(impulseTarget.y - impulse.y) < EPSILON;
}

function requestTick() {
    if (rafId !== null || !running) return;

    // A device that is resting still keeps emitting readings. Leave the loop
    // parked while the output already matches them, unless the neutral pose
    // is still on its way to the current posture.
    if (hasCaughtUp(desired()) && !isAdapting()) {
        armRecenterWakeUp();
        return;
    }

    lastFrameTime = 0;
    rafId = requestAnimationFrame(step);
}

function step(now) {
    rafId = null;
    if (motionTrace) motionTrace.frames++;

    const delta = lastFrameTime ? Math.min(64, now - lastFrameTime) : FRAME_MS;
    lastFrameTime = now;
    const params = readParams();

    adaptNeutral(params, delta);

    // The phone being carried across a plane is pushed out from under the
    // sprite, which leans the other way and swings back once it stops. The
    // reading is smoothed per event, and fades on its own when the device
    // settles and the readings dry up.
    if (performance.now() - lastMotionTime > PAN_STALE_MS) {
        const fade = 1 - Math.pow(1 - PAN_FADE, delta / FRAME_MS);
        linearAccel.x -= linearAccel.x * fade;
        linearAccel.y -= linearAccel.y * fade;
    }
    updatePan(params);

    // Expressed per 16.7 ms, then scaled to the real frame time so the
    // feel does not change with the refresh rate.
    const impulseFollow = 1 - Math.pow(1 - IMPULSE_SMOOTHING, delta / FRAME_MS);

    impulse.x += (impulseTarget.x - impulse.x) * impulseFollow;
    impulse.y += (impulseTarget.y - impulse.y) * impulseFollow;

    const want = desired();
    const omega = springRate(params.smoothing);
    const damping = 1 - clamp(params.glide, 0, 1) * (1 - GLIDE_MIN_DAMPING);
    const seconds = delta / 1000;

    [tilt.x, tiltVel.x] = springAxis(tilt.x, tiltVel.x, want.x, omega, damping, seconds);
    [tilt.y, tiltVel.y] = springAxis(tilt.y, tiltVel.y, want.y, omega, damping, seconds);

    emitFrame(tilt);

    if (!hasCaughtUp(want) || isAdapting()) {
        rafId = requestAnimationFrame(step);
    } else {
        armRecenterWakeUp();
    }
}

// =============================================================
//  Lifecycle
// =============================================================

function resetMotionExtras() {
    impulse.x = impulse.y = impulseTarget.x = impulseTarget.y = 0;
    linearAccel.x = linearAccel.y = 0;
    pan.x = pan.y = 0;
    lastMotionTime = 0;
}

function resetInput() {
    neutral = latestPose = latestOrientation = latestGravity = null;
    stillAnchor = null;
    anchorTime = 0;
    recenterWeight = 1;
    raw.x = raw.y = 0;
    flatWeight = 1;
    resetMotionExtras();
}

function onVisibilityChange() {
    if (!document.hidden) return;
    // The sensor's reference frame may change while the page is suspended.
    resetInput();
    requestTick();
}

function onScreenOrientationChange() {
    resetMotionExtras();
    updateTiltTarget();
    requestTick();
}

/**
 * @param {object} options
 * @param {() => object} options.params Reads the current tuning values
 * @param {'auto'|'motion'|'pointer'} options.source
 * @param {(tilt: {x: number, y: number}) => void} options.onFrame
 * @returns {boolean} Whether the sampler started
 */
export function startParallax({ params, source, onFrame }) {
    stopParallax();

    readParams = params;
    emitFrame = onFrame;

    const wanted = resolveSource(source);
    if (wanted === 'motion') {
        if (!deviceOrientationAvailable() || !window.isSecureContext) return false;
        if (permissionRequired() && permission !== 'granted') return false;
        window.addEventListener('deviceorientation', onDeviceOrientation);
        window.addEventListener('devicemotion', onDeviceMotion);
        window.addEventListener('orientationchange', onScreenOrientationChange);
        globalThis.screen?.orientation?.addEventListener?.('change', onScreenOrientationChange);
        document.addEventListener('visibilitychange', onVisibilityChange);
    } else {
        document.addEventListener('pointermove', onPointerMove);
        document.documentElement.addEventListener('pointerleave', onPointerLeave);
    }

    resolvedSource = wanted;
    running = true;
    resetInput();
    tilt.x = tilt.y = 0;
    tiltVel.x = tiltVel.y = 0;

    emitFrame(tilt);
    return true;
}

/** Re-reads the neutral pose from the current orientation. */
export function recenterParallax() {
    if (!running || !latestPose) return;
    neutral = latestPose;
    stillAnchor = null;
    trackStillness();
    updateTiltTarget();
    requestTick();
}

export function stopParallax() {
    if (!running) return;

    running = false;
    window.removeEventListener('deviceorientation', onDeviceOrientation);
    window.removeEventListener('devicemotion', onDeviceMotion);
    window.removeEventListener('orientationchange', onScreenOrientationChange);
    globalThis.screen?.orientation?.removeEventListener?.('change', onScreenOrientationChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('pointermove', onPointerMove);
    document.documentElement.removeEventListener('pointerleave', onPointerLeave);

    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    lastFrameTime = 0;
    if (wakeUpTimer !== null) {
        clearTimeout(wakeUpTimer);
        wakeUpTimer = null;
    }

    resolvedSource = null;
    resetInput();
    tilt.x = tilt.y = 0;
    tiltVel.x = tiltVel.y = 0;

    emitFrame(tilt);
}
