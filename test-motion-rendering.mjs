import assert from 'node:assert/strict';
import test from 'node:test';
import { bindDrawerTouchFocus, observeMotionVisibility, setMotionTransform } from './motion-rendering.js';

test('only a physical touch releases the same focused drawer icon while motion runs', t => {
    const listeners = {};
    const bar = { addEventListener(type, handler) { listeners[type] = handler; } };
    const frames = [];
    const released = [];
    let moving = true;
    globalThis.document = { getElementById: () => bar };
    globalThis.requestAnimationFrame = callback => frames.push(callback);
    t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.document; });
    bindDrawerTouchFocus(() => moving, name => released.push(name));
    const toggle = { parentElement: { id: 'rightNavHolder' }, contains: el => el === icon };
    const icon = {
        closest: () => toggle,
        matches: () => true,
        blur: () => { document.activeElement = null; },
    };
    const click = { target: icon, isTrusted: true, detail: 1 };
    function tap(pointerType = 'touch', event = click) {
        document.activeElement = icon;
        listeners.pointerdown({ target: icon, pointerType });
        listeners.click(event);
    }
    tap();
    assert.equal(document.activeElement, icon);
    frames.shift()();
    assert.equal(document.activeElement, null);
    assert.deepEqual(released, ['characters']);
    tap();
    const editor = {};
    document.activeElement = editor;
    frames.shift()();
    assert.equal(document.activeElement, editor);
    tap('mouse');
    tap('touch', { ...click, detail: 0 });
    tap('touch', { ...click, isTrusted: false });
    tap('touch', { ...click, target: { closest: () => null } });
    for (const cancel of ['pointercancel', 'keydown']) {
        listeners.pointerdown({ target: icon, pointerType: 'touch' });
        listeners[cancel]();
        listeners.click(click);
    }
    moving = false;
    tap();
    assert.equal(frames.length, 0);
    assert.deepEqual(released, ['characters']);
});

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
