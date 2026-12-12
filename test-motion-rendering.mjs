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

test('motion resumes only when the page is visible and STE Phone is closed', t => {
    const watches = new Map();
    const nodes = new Map();
    const body = {};
    const root = { getElementById: id => nodes.get(id) };
    const panel = { open: true };
    const page = Object.assign(new EventTarget(), {
        body, hidden: false, getElementById: id => nodes.get(id),
    });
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
        delete globalThis.document;
        delete globalThis.MutationObserver;
    });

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
