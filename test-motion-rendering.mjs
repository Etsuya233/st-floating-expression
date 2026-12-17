import assert from 'node:assert/strict';
import test from 'node:test';
import { observeMotionVisibility, setMotionTransform } from './motion-rendering.js';

test('sprite and scene each reuse one paused effect, skip duplicates and release it on reset', () => {
    const effects = [];
    function animate(keyframes) {
        const calls = [keyframes.transform[0]];
        effects.push(calls);
        return {
            pause: () => calls.push('pause'),
            cancel: () => calls.push('cancel'),
            effect: { setKeyframes: frames => calls.push(frames.transform[0]) },
        };
    }
    const sprite = { animate };
    const scene = { animate };
    setMotionTransform(sprite, 'scale(1.1)');
    setMotionTransform(scene, 'translateX(2vw)');
    setMotionTransform(sprite, 'scale(1.1)');
    setMotionTransform(sprite, 'scale(1.2)');
    setMotionTransform(sprite, '');
    setMotionTransform(sprite, '');
    setMotionTransform(sprite, 'scale(1.3)');
    assert.deepEqual(effects, [
        ['scale(1.1)', 'pause', 'scale(1.2)', 'cancel'],
        ['translateX(2vw)', 'pause'],
        ['scale(1.3)', 'pause'],
    ]);
});

function visibilityFixture(t) {
    const watches = new Map();
    const nodes = new Map();
    const body = {};
    const root = { getElementById: id => nodes.get(id) };
    const panel = { open: true };
    const desktop = Object.assign(new EventTarget(), { matches: false });
    const memoryHost = { querySelector: selector => nodes.get(selector.slice(1)) };
    const memoryPanel = {
        ariaHidden: 'false',
        getAttribute(name) {
            assert.equal(name, 'aria-hidden');
            return this.ariaHidden;
        },
    };
    const page = Object.assign(new EventTarget(), {
        body, hidden: false, getElementById: id => nodes.get(id),
    });
    globalThis.window = {
        matchMedia(query) {
            assert.equal(query, '(min-width: 768px)');
            return desktop;
        },
    };
    globalThis.document = page;
    globalThis.MutationObserver = class {
        constructor(callback) { this.callback = callback; }
        observe(target, options) {
            this.target = target;
            watches.set(target, { callback: this.callback, options });
        }
        disconnect() { watches.delete(this.target); }
    };
    t.after(() => {
        delete globalThis.window;
        delete globalThis.document;
        delete globalThis.MutationObserver;
    });
    return { watches, nodes, body, root, panel, page, desktop, memoryHost, memoryPanel };
}

function drawerFixture(t) {
    const fixture = visibilityFixture(t);
    const { nodes } = fixture;
    const drawer = () => ({ classList: { contains: () => false }, getAnimations: () => [] });
    const extensions = drawer(), characters = drawer();
    const controls = new EventTarget();
    const preview = { hidden: true };
    const changes = [];
    nodes.set('top-settings-holder', { querySelectorAll: () => [extensions, characters] });
    nodes.set('rm_extensions_block', extensions);
    nodes.set('fe_motion_section', controls);
    nodes.set('fe_motion_preview', preview);
    Object.assign(window, { innerWidth: 390, innerHeight: 844 });
    let frame, resize;
    const observed = new Set();
    globalThis.ResizeObserver = class {
        constructor(callback) { resize = callback; }
        observe(el) { observed.add(el); }
        disconnect() { observed.clear(); }
    };
    globalThis.requestAnimationFrame = fn => frame = fn;
    globalThis.cancelAnimationFrame = () => frame = null;
    t.after(() => {
        delete globalThis.ResizeObserver;
        delete globalThis.requestAnimationFrame;
        delete globalThis.cancelAnimationFrame;
    });
    observeMotionVisibility((motion, reading) => changes.push([motion, reading]));
    function measure(target, open, height, width = 390) {
        assert.ok(observed.has(target));
        target.classList = { contains: name => name === 'openDrawer' && open };
        resize([{ target, contentRect: { height, width } }]);
    }
    return { ...fixture, changes, extensions, characters, controls, preview, observed, measure, paint: () => frame?.() };
}

test('only large mobile drawers pause, through closing transitions and drawer switches', t => {
    const { changes, measure, extensions, characters, paint, observed, desktop } = drawerFixture(t);
    measure(extensions, true, 270);
    measure(characters, true, 799, 180);
    assert.deepEqual(changes, []);
    measure(extensions, true, 799);
    measure(extensions, false, 100);
    paint();
    assert.deepEqual(changes, [[true, true]]);
    measure(extensions, false, 0);
    measure(characters, true, 799);
    paint();
    assert.deepEqual(changes, [[true, true]]);
    measure(characters, false, 0);
    paint();
    assert.deepEqual(changes.at(-1), [false, false]);
    measure(characters, true, 799);
    desktop.matches = true;
    desktop.dispatchEvent(new Event('change'));
    assert.equal(observed.size, 0);
    assert.deepEqual(changes.slice(-2), [[true, true], [false, false]]);
});

test('a mobile drawer still covers the layout viewport when content overflows', t => {
    const { changes, measure, page, characters } = drawerFixture(t);
    page.documentElement = { clientWidth: 390, clientHeight: 844 };
    window.innerWidth = 1100;
    measure(characters, true, 799);
    assert.deepEqual(changes, [[true, true]]);
});

test('wait for the incoming drawer to settle before resuming across a gap', async t => {
    const { changes, measure, extensions, characters, paint } = drawerFixture(t);
    const transition = Promise.withResolvers();
    characters.getAnimations = () => [{ transitionProperty: 'height', playState: 'running', finished: transition.promise }];
    measure(extensions, true, 799);
    measure(characters, true, 30);
    measure(extensions, false, 0);
    paint();
    assert.deepEqual(changes, [[true, true]]);
    measure(characters, true, 799);
    characters.getAnimations = () => [];
    transition.resolve();
    await Promise.resolve();
    await Promise.resolve();
    paint();
    assert.deepEqual(changes, [[true, true]]);
    measure(characters, false, 0);
    paint();
    assert.deepEqual(changes.at(-1), [false, false]);
});

test('an interrupted display transition releases the pause even without transitionend', async t => {
    const { changes, measure, extensions, paint } = drawerFixture(t);
    const transition = Promise.withResolvers();
    measure(extensions, true, 799);
    extensions.getAnimations = () => [{ transitionProperty: 'display', playState: 'running', finished: transition.promise }];
    measure(extensions, false, 0);
    paint();
    assert.deepEqual(changes, [[true, true]]);
    transition.reject(new Error('cancelled'));
    await Promise.resolve();
    await Promise.resolve();
    paint();
    assert.deepEqual(changes.at(-1), [false, false]);
});

test('motion editing previews without advancing reading or overriding Phone, Memory or hidden tabs', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { changes, measure, extensions, controls, preview, page, paint, nodes, watches, body, memoryHost, memoryPanel, panel, root } = drawerFixture(t);
    measure(extensions, true, 799);
    assert.equal(preview.hidden, false);
    controls.dispatchEvent(new Event('input'));
    assert.deepEqual(changes.at(-1), [false, true]);
    t.mock.timers.tick(5000);
    controls.dispatchEvent(new Event('input'));
    t.mock.timers.tick(5000);
    assert.equal(changes.length, 2);
    t.mock.timers.tick(1000);
    assert.deepEqual(changes.at(-1), [true, true]);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    controls.dispatchEvent(new Event('input'));
    assert.equal(changes.length, 3);
    nodes.set('ste-phone-host', { shadowRoot: root });
    nodes.set('ste-phone-panel', panel);
    nodes.set('ste-memory-frontend-host', memoryHost);
    nodes.set('ste-memory-app', memoryPanel);
    watches.get(body).callback();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    measure(extensions, false, 0);
    paint();
    assert.ok(preview.hidden);
    panel.open = false;
    watches.get(panel).callback();
    assert.equal(changes.length, 3);
    memoryPanel.ariaHidden = 'true';
    watches.get(memoryPanel).callback();
    t.mock.timers.tick(6000);
    assert.deepEqual(changes.slice(3), [[false, false]]);
});

test('motion resumes only when the page is visible and STE Phone is closed', t => {
    const { watches, nodes, body, root, panel, page } = visibilityFixture(t);
    const changes = [];
    observeMotionVisibility(paused => changes.push(paused));
    assert.deepEqual(watches.get(body).options, { childList: true });
    nodes.set('ste-phone-host', { shadowRoot: root });
    watches.get(body).callback();
    nodes.set('ste-phone-panel', panel);
    watches.get(root).callback();
    assert.deepEqual(changes, [true]);
    assert.equal(watches.has(root), false);
    assert.deepEqual(watches.get(panel).options, { attributeFilter: ['open'] });

    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    panel.open = false;
    watches.get(panel).callback();
    assert.deepEqual(changes, [true]);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.deepEqual(changes, [true, false]);

    panel.open = true;
    watches.get(panel).callback();
    nodes.delete('ste-phone-host');
    watches.get(body).callback();
    assert.equal(watches.has(panel), false);
    assert.deepEqual(changes, [true, false, true, false]);
});

test('a pre-mounted Memory panel covers chat only below the desktop breakpoint', t => {
    const { watches, nodes, body, desktop, memoryHost, memoryPanel } = visibilityFixture(t);
    nodes.set('ste-memory-frontend-host', memoryHost);
    nodes.set('ste-memory-app', memoryPanel);
    const changes = [];
    observeMotionVisibility(paused => changes.push(paused));
    assert.deepEqual(changes, [true]);
    desktop.matches = true;
    desktop.dispatchEvent(new Event('change'));
    assert.deepEqual(changes, [true, false]);
    desktop.matches = false;
    desktop.dispatchEvent(new Event('change'));
    nodes.delete('ste-memory-app');
    watches.get(memoryHost).callback();
    assert.equal(watches.has(memoryPanel), false);
    assert.deepEqual(changes, [true, false, true, false]);
    nodes.set('ste-memory-app', memoryPanel);
    watches.get(memoryHost).callback();
    nodes.delete('ste-memory-frontend-host');
    watches.get(body).callback();
    assert.equal(watches.has(memoryHost), false);
    assert.equal(watches.has(memoryPanel), false);
    assert.deepEqual(changes, [true, false, true, false, true, false]);
});

test('Memory mounts asynchronously and closing it does not override Phone or a hidden page', t => {
    const { watches, nodes, body, root, panel, page, memoryHost, memoryPanel } = visibilityFixture(t);
    const changes = [];
    observeMotionVisibility(paused => changes.push(paused));
    nodes.set('ste-memory-frontend-host', memoryHost);
    watches.get(body).callback();
    assert.deepEqual(watches.get(memoryHost).options, { childList: true });
    memoryPanel.ariaHidden = 'true';
    nodes.set('ste-memory-app', memoryPanel);
    watches.get(memoryHost).callback();
    assert.deepEqual(watches.get(memoryPanel).options, { attributeFilter: ['aria-hidden'] });
    assert.deepEqual(changes, []);
    memoryPanel.ariaHidden = 'false';
    watches.get(memoryPanel).callback();
    assert.deepEqual(changes, [true]);
    nodes.set('ste-phone-host', { shadowRoot: root });
    nodes.set('ste-phone-panel', panel);
    watches.get(body).callback();
    memoryPanel.ariaHidden = 'true';
    watches.get(memoryPanel).callback();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    panel.open = false;
    watches.get(panel).callback();
    assert.deepEqual(changes, [true]);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.deepEqual(changes, [true, false]);
});
