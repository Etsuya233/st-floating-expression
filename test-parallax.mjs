import assert from 'node:assert/strict';
import test from 'node:test';

const params = {
    intensity: 1, inputRange: 20, deadzone: 1, smoothing: 0.06, glide: 0.7,
    inertia: 0, autoRecenter: true, recenterDelay: 1500, recenterTime: 1.2, recenterThreshold: 3,
};

globalThis.window = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false }), DeviceOrientationEvent: class {}, isSecureContext: true,
    innerWidth: 800, innerHeight: 600,
});
globalThis.document = Object.assign(new EventTarget(), { documentElement: new EventTarget(), hidden: false });
globalThis.screen = { orientation: Object.assign(new EventTarget(), { angle: 0 }) };
const { getParallaxTilt, getParallaxStatus, recenterParallax, refreshRecenterTiming, startParallax, stopParallax } = await import('./parallax.js');

function start(t, options = {}, source = 'motion') {
    let now = 0;
    let id = 0;
    const frames = new Map();
    const timers = new Map();
    t.mock.method(performance, 'now', () => now);
    t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
        timers.set(++id, { callback, time: now + delay });
        return id;
    });
    t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer));
    globalThis.requestAnimationFrame = callback => {
        frames.set(++id, callback);
        return id;
    };
    globalThis.cancelAnimationFrame = frame => frames.delete(frame);
    screen.orientation.angle = 0;
    document.hidden = false;
    assert.ok(startParallax({ params: () => ({ ...params, ...options }), source, onFrame() {} }));
    t.after(stopParallax);

    return {
        advance(ms) {
            const end = now + ms;
            while (now < end) {
                now = Math.min(now + 1000 / 60, end);
                for (const [timer, { callback, time }] of timers) {
                    if (time > now) continue;
                    timers.delete(timer);
                    callback();
                }
                const callbacks = [...frames.values()];
                frames.clear();
                callbacks.forEach(callback => callback(now));
            }
        },
        orient(alpha, beta, gamma) {
            window.dispatchEvent(Object.assign(new Event('deviceorientation'), { alpha, beta, gamma }));
        },
    };
}

function assertHorizontal(direction = 1) {
    const { x, y } = getParallaxTilt();
    assert.ok(direction * x > 0.95 && Math.abs(y) < 0.01, `x=${x}, y=${y}`);
}

test('a turn around the phone’s long edge stays horizontal even when it rests on that edge', t => {
    const { orient, advance } = start(t);
    orient(0, 0, -89);
    orient(0, 0, -69);
    advance(1000);
    assertHorizontal();
});

test('a turn follows the current screen axes before recentering after a change of grip', t => {
    const { orient, advance } = start(t);
    orient(0, 0, 0);
    orient(90, 0, 0);
    advance(200);
    assert.equal(getParallaxTilt().x, 0);
    assert.equal(getParallaxTilt().y, 0);
    orient(90, 0, 20);
    advance(1000);
    assertHorizontal();
});

test('an upright turn counts as movement and recenters after it stops', t => {
    const { orient, advance } = start(t);
    orient(350, 90, 0);
    advance(1800);
    orient(10, 90, 0);
    advance(1000);
    assertHorizontal();
    assert.equal(getParallaxStatus().recentring, false);
    advance(900);
    assert.equal(getParallaxStatus().recentring, true);
    advance(5000);
    assert.ok(Math.abs(getParallaxTilt().x) < 0.01);
});

test('steady sensor readings share one wake-up while the spring is parked', t => {
    const { orient, advance } = start(t, { recenterDelay: 6000 });
    orient(0, 90, 0);
    orient(20, 90, 0);
    advance(3500);
    assert.equal(setTimeout.mock.callCount(), 1);
    for (let i = 0; i < 60; i++) {
        orient(20, 90, 0);
        advance(17);
    }
    assert.equal(setTimeout.mock.callCount(), 1);
    advance(1700);
    assert.equal(getParallaxStatus().recentring, true);
});

test('a shorter delay advances the wake-up even if sensor readings then stop', t => {
    const options = { recenterDelay: 5000 };
    const { orient, advance } = start(t, options);
    orient(0, 90, 0);
    orient(20, 90, 0);
    advance(3200);
    assert.equal(setTimeout.mock.callCount(), 1);

    options.recenterDelay = 3500;
    orient(20, 90, 0);
    advance(200);
    assertHorizontal();
    advance(1300);
    assert.ok(getParallaxTilt().x < 0.6);
});

test('a settings change can start recentering without another sensor event', t => {
    const options = { recenterDelay: 5000 };
    const { orient, advance } = start(t, options);
    orient(0, 90, 0);
    orient(20, 90, 0);
    advance(3200);
    assertHorizontal();
    options.recenterDelay = 1500;
    refreshRecenterTiming();
    advance(1200);
    assert.ok(getParallaxTilt().x < 0.6);
});

test('rotating the phone in the screen plane restarts the recenter delay', t => {
    const { orient, advance } = start(t);
    orient(0, 0, 0);
    orient(0, 20, 0);
    advance(1400);
    orient(90, 0, -20); // Same screen normal, with the phone rolled by 90°.
    advance(150);
    assert.equal(getParallaxStatus().recentring, false);
    advance(1450);
    assert.equal(getParallaxStatus().recentring, true);
});

test('automatic recentering after a large turn does not increase the offset', t => {
    const { orient, advance } = start(t);
    orient(0, 0, 0);
    orient(0, 145, 0);
    advance(1400);
    const initial = Math.abs(getParallaxTilt().y);
    assert.ok(initial > 0.05 && initial < 0.12, `initial offset: ${initial}`);

    let peak = initial;
    for (let i = 0; i < 18; i++) {
        advance(50);
        peak = Math.max(peak, Math.abs(getParallaxTilt().y));
    }
    assert.ok(peak <= initial + 0.01, `offset grew from ${initial} to ${peak}`);
    assert.ok(Math.abs(getParallaxTilt().y) < initial * 0.75);
    advance(6000);
    assert.ok(Math.abs(getParallaxTilt().y) < 0.01);
});

test('the sampler recenters manually after a crossing of the sensor’s angle boundary', t => {
    const { orient, advance } = start(t, { autoRecenter: false });
    orient(0, 0, -89);
    orient(180, -180, 71); // Same pose as gamma -109°, within the API's angle ranges.
    advance(1000);
    assertHorizontal(-1);
    recenterParallax();
    advance(2200);
    assert.ok(Math.abs(getParallaxTilt().x) < 0.01);
});

test('screen orientation changes remap an existing offset in both landscape directions', t => {
    const { orient, advance } = start(t, { autoRecenter: false });
    orient(0, 0, -89);
    orient(0, 0, -69);
    for (const [angle, direction] of [[90, -1], [270, 1]]) {
        screen.orientation.angle = angle;
        screen.orientation.dispatchEvent(new Event('change'));
        advance(2200);
        const { x, y } = getParallaxTilt();
        assert.ok(Math.abs(x) < 0.01 && y * direction > 0.95, `angle=${angle}, x=${x}, y=${y}`);
    }
});

test('gravity remains available when heading drops out and full orientation can resume', t => {
    const { orient, advance } = start(t, { autoRecenter: false });
    orient(0, 90, 0);
    orient(20, 90, 0);
    advance(1000);
    assertHorizontal();

    orient(null, 70, 0);
    advance(2200);
    assert.ok(Math.abs(getParallaxTilt().x) < 0.01);
    orient(null, 50, 0);
    advance(1000);
    assert.ok(getParallaxTilt().y < -0.75);

    orient(160, 50, 0);
    advance(2200);
    const { x, y } = getParallaxTilt();
    assert.ok(Math.hypot(x, y) < 0.01, `x=${x}, y=${y}`);
});

test('the first sample after returning to the page provides a fresh reference', t => {
    const { orient, advance } = start(t, { autoRecenter: false });
    orient(0, 90, 0);
    orient(20, 90, 0);
    advance(1000);
    assertHorizontal();

    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    orient(160, 90, 0);
    advance(2200);
    assert.ok(Math.abs(getParallaxTilt().x) < 0.01);
    orient(180, 90, 0);
    advance(1000);
    assertHorizontal();
});

test('pointer input still represents the mouse position across the whole viewport', t => {
    const { advance } = start(t, {}, 'pointer');
    document.dispatchEvent(Object.assign(new Event('pointermove'), {
        pointerType: 'mouse', clientX: 800, clientY: 150,
    }));
    advance(2200);
    const { x, y, source } = getParallaxTilt();
    assert.equal(source, 'pointer');
    assert.ok(Math.abs(x - 1) < 0.01 && Math.abs(y + 0.5) < 0.01, `x=${x}, y=${y}`);
});
