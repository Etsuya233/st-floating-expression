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

    function refresh() {
        const memoryCoversChat = !desktop.matches && memoryPanel?.getAttribute('aria-hidden') === 'false';
        const next = document.hidden || !!panel?.open || memoryCoversChat;
        if (next === paused) return;
        paused = next;
        onChange(paused);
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
    bindHosts();
    refresh();
}
