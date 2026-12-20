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

/** A touched drawer icon can keep motion slow even after the panel closes.
 * Let the host handle the click first. Never blur a new focus target. */
export function bindDrawerTouchFocus(isMoving, onRelease) {
    const bar = document.getElementById('top-settings-holder');
    if (!bar) return;
    const selector = ':is(#extensions-settings-button, #rightNavHolder) > .drawer-toggle';
    const capture = { capture: true, passive: true };
    let touched;
    const reset = () => { touched = null; };
    bar.addEventListener('pointerdown', event => {
        touched = event.pointerType === 'touch' ? event.target.closest(selector) : null;
    }, capture);
    bar.addEventListener('pointercancel', reset, capture);
    bar.addEventListener('keydown', reset, capture);
    bar.addEventListener('click', event => {
        const toggle = touched;
        reset();
        if (!toggle || !event.isTrusted || !event.detail || event.target.closest(selector) !== toggle) return;
        const icon = document.activeElement;
        if (!toggle.contains(icon) || !icon.matches('.drawer-icon, .drawer-toggle') || !isMoving()) return;
        requestAnimationFrame(() => {
            if (document.activeElement !== icon || !toggle.contains(icon) || !isMoving()) return;
            icon.blur();
            onRelease(toggle.parentElement.id === 'rightNavHolder' ? 'characters' : 'extensions');
        });
    }, capture);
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
