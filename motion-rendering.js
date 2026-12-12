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

/** STE Phone mounts asynchronously and keeps the same dialog between opens.
 * Only watch the body for host changes, then the dialog's own open flag.
 * Do not subscribe to the chat stream or Phone's app DOM.
 */
export function observeMotionVisibility(onChange) {
    let root;
    let panel;
    let paused = false;

    function refresh() {
        const next = document.hidden || !!panel?.open;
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

    function bindHost() {
        const next = document.getElementById('ste-phone-host')?.shadowRoot;
        if (next === root) return;
        root = next;
        bindDialog();
    }

    new MutationObserver(bindHost).observe(document.body, { childList: true });
    document.addEventListener('visibilitychange', refresh);
    bindHost();
    refresh();
}
