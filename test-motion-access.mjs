import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Load the permission UI without importing the SillyTavern host modules.
const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const start = source.indexOf('function grantMotionAccessIfNeeded(');
const end = source.indexOf('function updateParallaxStatus(', start);
assert.ok(start >= 0 && end > start, 'motion permission UI source not found');

const loadPermissionUi = new Function(
    'getSettings', 'isFullscreen', 'getParallaxStatus', 'resolveSource',
    'requestMotionAccess', 'checkMotionAccess', 'toastr', 'onParallaxChanged',
    `${source.slice(start, end)}\nreturn { promptForMotionAccess, grantMotionAccessWithFeedback };`,
);

let pageNumber = 0;

async function openPage({ browserPermission = 'prompt', secure = true, source = 'motion' } = {}) {
    const activation = { isActive: false };
    Object.defineProperty(globalThis.navigator, 'userActivation', { configurable: true, value: activation });
    const requests = [];
    globalThis.window = {
        isSecureContext: secure,
        matchMedia: () => ({ matches: false }),
        DeviceOrientationEvent: {
            async requestPermission() {
                requests.push(activation.isActive);
                if (browserPermission === 'prompt') {
                    if (!activation.isActive) throw new DOMException('A gesture is required', 'NotAllowedError');
                    browserPermission = 'granted';
                }
                return browserPermission;
            },
        },
    };
    const parallax = await import(`./parallax.js?page=${++pageNumber}`);
    const settings = { enabled: true, displayMode: 'fullscreen', fullscreen: { parallax: { enabled: true, source } } };
    const notifications = [];
    const updates = [];
    const ui = loadPermissionUi(
        () => settings, mode => mode === 'fullscreen', parallax.getParallaxStatus, parallax.resolveSource,
        parallax.requestMotionAccess, parallax.checkMotionAccess,
        {
            info(message) { notifications.push(message); return message; },
            clear(notification) { notifications.splice(notifications.indexOf(notification), 1); },
            success() {},
        },
        () => updates.push(parallax.getParallaxStatus().permission),
    );
    return { ...ui, activation, requests, notifications, updates, settings, getParallaxStatus: parallax.getParallaxStatus };
}

test('opening a page with a browser grant refreshes parallax without showing a permission reminder', async () => {
    const page = await openPage({ browserPermission: 'granted' });
    assert.equal(page.getParallaxStatus().permission, 'unknown');
    await page.promptForMotionAccess();
    assert.deepEqual(page.notifications, []);
    assert.equal(page.getParallaxStatus().permission, 'granted');
    assert.deepEqual(page.updates, ['granted']);
});

test('opening a chat during a click waits to check and still offers first-time access once', async t => {
    const page = await openPage();
    const retryScheduled = Promise.withResolvers();
    t.mock.method(globalThis, 'setTimeout', retryScheduled.resolve);

    page.activation.isActive = true;
    const check = page.promptForMotionAccess();
    await page.promptForMotionAccess();
    const retry = await Promise.race([retryScheduled.promise, check]);
    assert.equal(typeof retry, 'function', 'check must wait for transient activation to expire');
    assert.deepEqual(page.requests, []);
    assert.deepEqual(page.notifications, []);

    page.activation.isActive = false;
    retry();
    await check;
    assert.deepEqual(page.requests, [false]);
    assert.equal(page.getParallaxStatus().permission, 'unknown');
    assert.equal(page.notifications.length, 1);
    await page.promptForMotionAccess();
    assert.equal(page.notifications.length, 1);

    page.activation.isActive = true;
    await page.grantMotionAccessWithFeedback();
    assert.deepEqual(page.requests, [false, true]);
    assert.equal(page.getParallaxStatus().permission, 'granted');
    assert.deepEqual(page.notifications, []);
});

test('changing the input during the check prevents a stale reminder', async () => {
    const page = await openPage();
    const check = page.promptForMotionAccess();
    page.settings.fullscreen.parallax.source = 'pointer';
    await check;
    assert.deepEqual(page.requests, [false]);
    assert.deepEqual(page.notifications, []);
});

test('an explicit grant in progress prevents a reminder after the background check', async () => {
    const page = await openPage();
    const backgroundRequest = Promise.withResolvers();
    const backgroundResult = Promise.withResolvers();
    const explicitResult = Promise.withResolvers();
    window.DeviceOrientationEvent.requestPermission = () => {
        if (page.activation.isActive) return explicitResult.promise;
        backgroundRequest.resolve();
        return backgroundResult.promise;
    };

    const check = page.promptForMotionAccess();
    await backgroundRequest.promise;
    page.activation.isActive = true;
    const grant = page.grantMotionAccessWithFeedback();
    backgroundResult.reject(new DOMException('A gesture is required', 'NotAllowedError'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.notifications, []);

    explicitResult.resolve('granted');
    await Promise.all([check, grant]);
    assert.equal(page.getParallaxStatus().permission, 'granted');
    assert.deepEqual(page.notifications, []);
});

test('a browser denial is reflected in the panel without offering a grant that cannot be made', async () => {
    const page = await openPage({ browserPermission: 'denied' });
    await page.promptForMotionAccess();
    assert.equal(page.getParallaxStatus().permission, 'denied');
    assert.deepEqual(page.updates, ['denied']);
    assert.deepEqual(page.notifications, []);
});

test('pointer input and insecure pages skip the permission check and reminder', async () => {
    for (const options of [{ source: 'pointer' }, { secure: false }]) {
        const page = await openPage(options);
        await page.promptForMotionAccess();
        assert.deepEqual(page.requests, []);
        assert.deepEqual(page.notifications, []);
    }
});
