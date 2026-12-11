const phoneLayout = window.matchMedia('(max-width: 1000px)');
const BOTTOM_THRESHOLD = 5;
const MIN_MESSAGE_SPACE = 132;
const MIN_KEYBOARD_OCCLUSION = 100;
const MAX_MESSAGE_FADE = 36;

let scene;
let pendingScrollRestore;

function isAtBottom(chat) {
    return chat.scrollHeight - chat.clientHeight - chat.scrollTop < BOTTOM_THRESHOLD;
}

function restoreScroll(chat, top, atBottom) {
    chat.scrollTop = atBottom ? chat.scrollHeight : top;
}

export function captureChatScroll() {
    const chat = scene?.chat;
    if (!chat) return null;
    const { scrollTop } = chat;
    const atBottom = isAtBottom(chat);
    return () => restoreScroll(chat, scrollTop, atBottom);
}

function finishScrollRestore(snapshot) {
    if (pendingScrollRestore !== snapshot) return;
    pendingScrollRestore = undefined;
    const { chat, originalHeight, height, top, scrollHeight } = snapshot;
    if (chat.offsetHeight !== height || chat.scrollHeight !== scrollHeight || isAtBottom(chat)) return;

    // A host resize listener may shift the scroll position to keep the same
    // bottom edge. Correct that shift only if the position still matches it.
    const maxTop = chat.scrollHeight - chat.clientHeight;
    const compensatedTop = Math.min(maxTop, Math.max(0, top - (height - originalHeight)));
    if (Math.abs(chat.scrollTop - compensatedTop) <= 1) {
        restoreScroll(chat, top, false);
        scene?.fade?.onScroll();
    }
}

function preserveScrollAfterResize(chat, originalHeight, wasAtBottom) {
    const height = chat.offsetHeight;
    if (height === originalHeight || wasAtBottom) return;

    const previous = pendingScrollRestore;
    const snapshot = {
        chat,
        originalHeight: previous?.chat === chat && previous.height === originalHeight
            ? previous.originalHeight
            : originalHeight,
        height,
        top: chat.scrollTop,
        scrollHeight: chat.scrollHeight,
    };
    pendingScrollRestore = snapshot;
    // Animation callbacks run before resize observation. Two frames let the
    // host finish reacting to this resize before we check the scroll position.
    requestAnimationFrame(() => requestAnimationFrame(() => finishScrollRestore(snapshot)));
}

function insertLayer(id, anchor) {
    const element = document.createElement('div');
    element.id = id;
    element.setAttribute('aria-hidden', 'true');
    anchor.before(element);
    return element;
}

function createFadeLayout({ chat, sheld, form, onResize }) {
    const surface = insertLayer('fe-chat-surface', chat);
    const state = {
        chat, sheld, form, surface, onResize,
        inset: 0,
        messageFade: 0,
        height: chat.clientHeight,
        atBottom: isAtBottom(chat),
        scrollTop: chat.scrollTop,
    };

    state.onScroll = () => {
        const scrollTop = chat.scrollTop;
        chat.classList.toggle('fe-vn-message-fade', state.messageFade > 0 && scrollTop > 0.5);
        const atBottom = isAtBottom(chat);
        // Keep the previous reading position through a resize, but honor a
        // native scroll to the bottom that happens before the observer runs.
        if (chat.clientHeight !== state.height && !atBottom) return;
        state.atBottom = atBottom;
        state.scrollTop = scrollTop;
    };
    state.onFocusChange = () => queueMicrotask(() => {
        if (scene?.fade === state) onResize();
    });
    chat.addEventListener('scroll', state.onScroll, { passive: true });
    sheld.addEventListener('focusin', state.onFocusChange);
    sheld.addEventListener('focusout', state.onFocusChange);
    document.addEventListener('visibilitychange', state.onResize);
    phoneLayout.addEventListener('change', state.onResize);
    window.visualViewport?.addEventListener('resize', state.onResize);
    window.visualViewport?.addEventListener('scroll', state.onResize);
    chat.classList.add('fe-vn-chat');
    return state;
}

function clearKeyboardHeight(sheld) {
    sheld.classList.remove('fe-vn-keyboard');
    sheld.style.removeProperty('--fe-vn-visible-height');
}

function updateKeyboardHeight({ chat, sheld, form }) {
    const viewport = window.visualViewport;
    const focused = document.activeElement;
    const acceptsText = focused instanceof HTMLTextAreaElement || focused?.isContentEditable
        || (focused instanceof HTMLInputElement && ['text', 'search', 'tel', 'url', 'email', 'password', 'number'].includes(focused.type));
    const keyboardOverlaysLayout = viewport && Math.abs(viewport.scale - 1) < 0.05
        && document.documentElement.clientHeight - viewport.height >= MIN_KEYBOARD_OCCLUSION;

    if (!phoneLayout.matches || document.hidden || !keyboardOverlaysLayout || !acceptsText
        || !(chat.contains(focused) || form.contains(focused))) {
        clearKeyboardHeight(sheld);
        return;
    }

    // On browsers that resize only the visual viewport, keep the composer
    // above the keyboard while leaving its native layout and handlers intact.
    const visibleHeight = viewport.offsetTop + viewport.height - sheld.getBoundingClientRect().top;
    sheld.style.setProperty('--fe-vn-visible-height', `${Math.max(0, Math.floor(visibleHeight))}px`);
    sheld.classList.add('fe-vn-keyboard');
}

function applyFadeMask(layer, { fadeStart, inset }) {
    layer.style.setProperty('--fe-vn-fade-start', `${fadeStart}px`);
    layer.style.setProperty('--fe-vn-fade-end', `${inset}px`);
}

function updateFadeLayout(state, preserveReadingPosition = false) {
    const { chat, sheld, form, surface, settings } = state;
    state.onScroll();
    const originalHeight = chat.offsetHeight;
    const wasAtBottom = state.atBottom;
    updateKeyboardHeight(state);

    const chatStyle = getComputedStyle(chat);
    const sheldStyle = getComputedStyle(sheld);
    const formStyle = getComputedStyle(form);
    const nativeTop = chat.offsetTop - state.inset;
    const formSpace = form.offsetHeight + parseFloat(formStyle.marginTop) + parseFloat(formStyle.marginBottom);
    const available = sheld.clientHeight - parseFloat(sheldStyle.paddingBottom) - nativeTop - formSpace;
    const nativeMax = chatStyle.maxHeight.endsWith('px') ? parseFloat(chatStyle.maxHeight) : Infinity;
    const usable = Math.max(0, Math.min(available, nativeMax));
    const start = phoneLayout.matches ? settings.phone_start ?? settings.start : settings.start;

    // Preserve room for conversation when the keyboard, a short screen or a
    // tall composer reduces the space available between the toolbar and input.
    const maxInset = Math.max(0, usable - MIN_MESSAGE_SPACE);
    const fadeStart = Math.min(maxInset, usable * start / 100);
    const textStart = Math.min(maxInset, fadeStart + usable * settings.fade / 100);

    // offsetTop is rounded to a whole pixel, so keep the inset on that same grid.
    state.inset = Math.floor(textStart);
    state.fadeStart = Math.min(fadeStart, state.inset);
    state.messageFade = Math.min(MAX_MESSAGE_FADE, (state.inset - state.fadeStart) / 2);
    chat.style.setProperty('--fe-vn-inset', `${state.inset}px`);
    chat.style.setProperty('--fe-vn-message-fade', `${state.messageFade}px`);
    applyFadeMask(surface, state);
    surface.style.left = `${chat.offsetLeft}px`;
    surface.style.top = `${chat.offsetTop - state.inset}px`;
    surface.style.width = `${chat.offsetWidth}px`;
    surface.style.height = `${chat.offsetHeight + state.inset}px`;

    state.height = chat.clientHeight;
    restoreScroll(chat, state.scrollTop, state.atBottom);
    if (preserveReadingPosition) preserveScrollAfterResize(chat, originalHeight, wasAtBottom);
    state.onScroll();
}

function applyTintOverride(surface, { tint_color: color = null, tint_alpha: alpha = null } = {}) {
    const override = !!color || alpha !== null;
    surface.toggleAttribute('data-fe-chat-tint', override);
    if (override) {
        const channels = color
            ? [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)).join(' ')
            : 'r g b';
        surface.style.setProperty('--fe-chat-tint', `rgb(from var(--SmartThemeChatTintColor) ${channels} / ${alpha ?? 'alpha'})`);
    } else {
        surface.style.removeProperty('--fe-chat-tint');
    }
}

function applyBlurOverride(element, blur) {
    element.toggleAttribute('data-fe-chat-blur', blur !== null);
    if (blur === null) {
        element.style.removeProperty('--fe-chat-blur');
    } else {
        element.style.setProperty('--fe-chat-blur', `${blur}px`);
    }
}

function removeFadeLayout(state) {
    const { fade } = state;
    if (!fade) return;
    const { chat, sheld, surface, onScroll, onResize, onFocusChange } = fade;
    onScroll();
    const originalHeight = chat.offsetHeight;
    chat.removeEventListener('scroll', onScroll);
    sheld.removeEventListener('focusin', onFocusChange);
    sheld.removeEventListener('focusout', onFocusChange);
    document.removeEventListener('visibilitychange', onResize);
    phoneLayout.removeEventListener('change', onResize);
    window.visualViewport?.removeEventListener('resize', onResize);
    window.visualViewport?.removeEventListener('scroll', onResize);
    clearKeyboardHeight(sheld);
    chat.classList.remove('fe-vn-chat', 'fe-vn-message-fade');
    chat.style.removeProperty('--fe-vn-inset');
    chat.style.removeProperty('--fe-vn-message-fade');
    surface.remove();
    restoreScroll(chat, fade.scrollTop, fade.atBottom);
    preserveScrollAfterResize(chat, originalHeight, fade.atBottom);
    state.fade = undefined;
}

function updateLayers({ holder, sheld, chat, fade, backgroundBlur }) {
    const chatLayer = Number.parseInt(getComputedStyle(sheld).zIndex, 10);
    const spriteLayer = (Number.isFinite(chatLayer) ? chatLayer : 30) - 1;
    holder.style.setProperty('--fe-sprite-z-index', String(spriteLayer));
    if (!backgroundBlur) return;

    const surface = fade?.surface ?? chat;
    const { style } = backgroundBlur;
    // The blur sits next to #sheld, so use its unscaled layout coordinates.
    style.left = `${sheld.offsetLeft + sheld.clientLeft + surface.offsetLeft}px`;
    style.top = `${sheld.offsetTop + sheld.clientTop + surface.offsetTop}px`;
    style.width = `${surface.offsetWidth}px`;
    style.height = `${surface.offsetHeight}px`;
    style.borderRadius = fade ? '' : getComputedStyle(chat).borderRadius;
    style.zIndex = String(spriteLayer - 1);
    backgroundBlur.classList.toggle('fe-chat-fade', !!fade);
    if (fade) applyFadeMask(backgroundBlur, fade);
}

function createScene(holder, chat, form) {
    const sheld = chat.parentElement;
    const state = { holder, sheld, chat, form };
    state.onResize = () => {
        if (scene !== state) return;
        if (state.fade) updateFadeLayout(state.fade);
        updateLayers(state);
    };
    state.resizeObserver = new ResizeObserver(state.onResize);
    state.resizeObserver.observe(sheld);
    state.resizeObserver.observe(form);
    // Moving UI can reposition #sheld or change its layer without resizing it.
    state.positionObserver = new MutationObserver(() => updateLayers(state));
    state.positionObserver.observe(sheld, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', state.onResize);
    return state;
}

function removeScene() {
    if (!scene) return;
    const { holder, sheld, chat, resizeObserver, positionObserver, onResize, backgroundBlur } = scene;
    resizeObserver.disconnect();
    positionObserver.disconnect();
    window.removeEventListener('resize', onResize);
    removeFadeLayout(scene);
    backgroundBlur?.remove();
    sheld.removeAttribute('data-fe-chat-blur-scope');
    applyTintOverride(chat);
    applyBlurOverride(chat, null);
    holder.style.removeProperty('--fe-sprite-z-index');
    scene = undefined;
}

/** Keep the native chat node and optionally inset its viewport below the fade. */
export function updateFullscreen(holder, settings, fadeEnabled) {
    if (!settings) {
        removeScene();
        return;
    }

    if (!scene) {
        const chat = document.querySelector('#sheld > #chat');
        const form = document.querySelector('#sheld > #form_sheld');
        if (!chat || !form) return;
        scene = createScene(holder, chat, form);
    }

    const { sheld, chat, resizeObserver } = scene;
    if (fadeEnabled) {
        scene.fade ??= createFadeLayout(scene);
        scene.fade.settings = settings;
    } else {
        removeFadeLayout(scene);
    }

    const scope = settings.blur_scope ?? 'scene';
    sheld.dataset.feChatBlurScope = scope;
    const nativeBlur = !fadeEnabled && scope === 'background';
    if (nativeBlur) resizeObserver.observe(chat);
    else resizeObserver.unobserve(chat);

    applyTintOverride(chat, fadeEnabled ? undefined : settings);
    applyBlurOverride(chat, !fadeEnabled && scope === 'scene' ? settings.blur : null);
    if (scene.fade) {
        applyTintOverride(scene.fade.surface, settings);
        applyBlurOverride(scene.fade.surface, scope === 'scene' ? settings.blur : null);
    }

    if (scope === 'background') {
        scene.backgroundBlur ??= insertLayer('fe-chat-background-blur', sheld);
        applyBlurOverride(scene.backgroundBlur, settings.blur);
    } else {
        scene.backgroundBlur?.remove();
        scene.backgroundBlur = undefined;
    }

    if (scene.fade) updateFadeLayout(scene.fade, true);
    updateLayers(scene);
}
