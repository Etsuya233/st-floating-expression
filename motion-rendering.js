// A write to `style` can invalidate the entire body under SillyTavern's
// :has(...[style]...) rules. Keep one paused effect per moving element and
// replace only its transform. The breath and spring provide their own timing.
const transforms = new WeakMap();

export function setMotionTransform(element, transform) {
    const previous = transforms.get(element);
    if (!transform) {
        previous?.animation.cancel();
        transforms.delete(element);
        return;
    }
    if (previous?.transform === transform) return;

    const frames = { transform: [transform, transform] };
    if (previous) {
        previous.animation.effect.setKeyframes(frames);
        previous.transform = transform;
    } else {
        const animation = element.animate(frames, { duration: 1, fill: 'both' });
        animation.pause();
        transforms.set(element, { animation, transform });
    }
}

// ST changes openDrawer before its closing transition finishes. Follow the
// actual box so the sampler stays parked until the drawer leaves the screen.
function observeDrawers(desktop, onChange) {
    const bar = document.getElementById('top-settings-holder');
    if (!bar) return;
    const drawers = bar.querySelectorAll('.drawer > .drawer-content');
    const extensions = document.getElementById('rm_extensions_block');
    const motion = document.getElementById('fe_motion_section');
    const preview = document.getElementById('fe_motion_preview');
    const covering = new Set();
    let previewTimer = null;
    let resumeFrame = null;

    function publish() {
        const canPreview = covering.size === 1 && covering.has(extensions);
        if (preview) preview.hidden = !canPreview;
        if (!canPreview) {
            clearTimeout(previewTimer);
            previewTimer = null;
        }
        onChange(covering.size > 0, previewTimer !== null);
    }

    function previewMotion() {
        if (covering.size !== 1 || !covering.has(extensions)) return;
        const starting = previewTimer === null;
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => {
            previewTimer = null;
            publish();
        }, 6000);
        if (starting) publish();
    }

    motion?.addEventListener('input', previewMotion);
    motion?.addEventListener('click', event => {
        if (event.target.closest('#fe_motion_preview, #fe_parallax_grant, #fe_parallax_reset')) previewMotion();
    });

    function resumeAfterLayout() {
        // A closing content box can reach zero before its display transition
        // ends. An incoming drawer may also still be below the size threshold.
        const pending = [];
        for (const drawer of drawers) {
            for (const animation of drawer.getAnimations()) {
                if (animation.playState === 'running' && ['height', 'display'].includes(animation.transitionProperty)) {
                    pending.push(animation.finished);
                }
            }
        }
        const resume = () => {
            if (desktop.matches || covering.size || resumeFrame !== null) return;
            resumeFrame = requestAnimationFrame(() => {
                resumeFrame = null;
                publish();
            });
        };
        if (pending.length) Promise.allSettled(pending).then(resume);
        else resume();
    }

    const observer = new ResizeObserver(entries => {
        if (desktop.matches) return;
        // WebKit's innerWidth can include horizontally overflowing content
        // after rotation. Compare with the layout viewport used by CSS.
        const viewportWidth = document.documentElement?.clientWidth || window.innerWidth;
        const viewportHeight = document.documentElement?.clientHeight || window.innerHeight;
        let changed = false;
        for (const { target, contentRect: { width, height } } of entries) {
            const covered = covering.has(target);
            // Ignore small popovers. A closing drawer shrinks through the
            // same threshold, but should only resume motion once hidden.
            const covers = target.classList.contains('openDrawer')
                ? width >= viewportWidth * 0.8 && height >= viewportHeight * 0.55
                : covered && width > 0 && height > 0;
            if (covered === covers) continue;
            if (covers) covering.add(target);
            else covering.delete(target);
            changed = true;
        }
        if (!changed) return;
        if (resumeFrame !== null) cancelAnimationFrame(resumeFrame);
        resumeFrame = null;
        if (covering.size) return publish();
        clearTimeout(previewTimer);
        previewTimer = null;
        // Restart after the final layout, outside the resize callback.
        resumeAfterLayout();
    });

    function watch() {
        if (desktop.matches) {
            observer.disconnect();
            covering.clear();
            if (resumeFrame !== null) cancelAnimationFrame(resumeFrame);
            resumeFrame = null;
            publish();
        } else {
            for (const drawer of drawers) observer.observe(drawer);
        }
    }
    desktop.addEventListener('change', watch);
    watch();
}

/** Both plugins mount asynchronously and keep their panels between opens.
 * Watch host changes and panel visibility, never the chat or app contents.
 * Memory covers the viewport below its desktop window breakpoint.
 */
export function observeMotionVisibility(onChange) {
    const desktop = window.matchMedia('(min-width: 768px)');
    let root;
    let panel;
    let memoryHost;
    let memoryPanel;
    let paused = false;
    let readingPaused = false;
    let drawerOpen = false;
    let previewing = false;

    function refresh() {
        const memoryCoversChat = !desktop.matches && memoryPanel?.getAttribute('aria-hidden') === 'false';
        const covered = document.hidden || !!panel?.open || memoryCoversChat;
        const next = covered || (drawerOpen && !previewing);
        const nextReading = covered || drawerOpen;
        if (next === paused && nextReading === readingPaused) return;
        paused = next;
        readingPaused = nextReading;
        onChange(paused, readingPaused);
    }

    const dialogObserver = new MutationObserver(bindDialog);
    function bindDialog() {
        dialogObserver.disconnect();
        panel = root?.getElementById('ste-phone-panel');
        if (panel) {
            dialogObserver.observe(panel, { attributeFilter: ['open'] });
        } else if (root) {
            // The React root can be present before its first render.
            dialogObserver.observe(root, { childList: true, subtree: true });
        }
        refresh();
    }

    const memoryHostObserver = new MutationObserver(bindMemory);
    const memoryObserver = new MutationObserver(refresh);
    function bindMemory() {
        const next = memoryHost?.querySelector('#ste-memory-app');
        if (memoryPanel === next) return;
        memoryObserver.disconnect();
        memoryPanel = next;
        if (memoryPanel) {
            memoryObserver.observe(memoryPanel, { attributeFilter: ['aria-hidden'] });
        }
        refresh();
    }

    function bindHosts() {
        const host = document.getElementById('ste-memory-frontend-host');
        if (host !== memoryHost) {
            memoryHostObserver.disconnect();
            memoryHost = host;
            if (memoryHost) memoryHostObserver.observe(memoryHost, { childList: true });
            bindMemory();
        }
        const next = document.getElementById('ste-phone-host')?.shadowRoot;
        if (next === root) return;
        root = next;
        bindDialog();
    }

    new MutationObserver(bindHosts).observe(document.body, { childList: true });
    desktop.addEventListener('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    observeDrawers(desktop, (open, preview) => {
        drawerOpen = open;
        previewing = preview;
        refresh();
    });
    bindHosts();
    refresh();
}
