const phoneLayout = window.matchMedia('(max-width: 1000px)');
const BOTTOM_THRESHOLD = 5;
const MIN_MESSAGE_SPACE = 132;
const MIN_KEYBOARD_OCCLUSION = 100;
const MAX_MESSAGE_FADE = 36;

let layout;
let pendingScrollRestore;

function isAtBottom(chat) {
    return chat.scrollHeight - chat.clientHeight - chat.scrollTop < BOTTOM_THRESHOLD;
}

function restoreScroll(chat, top, atBottom) {
    chat.scrollTop = atBottom ? chat.scrollHeight : top;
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
        layout?.onScroll();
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

function createLayout(chat, sheld, form, holder) {
    const surface = document.createElement('div');
    surface.id = 'fe-vn-surface';
    surface.setAttribute('aria-hidden', 'true');
    chat.before(surface);

    const state = {
        chat, sheld, form, holder, surface,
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
    state.onResize = () => updateLayout(state);
    state.onFocusChange = () => queueMicrotask(() => {
        if (layout === state) state.onResize();
    });
    state.observer = new ResizeObserver(state.onResize);
    state.observer.observe(sheld);
    state.observer.observe(form);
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

function updateLayout(state, preserveReadingPosition = false) {
    const { chat, sheld, form, holder, surface, settings } = state;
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
    const surfaceFadeStart = Math.min(fadeStart, state.inset);
    state.messageFade = Math.min(MAX_MESSAGE_FADE, (state.inset - surfaceFadeStart) / 2);
    chat.style.setProperty('--fe-vn-inset', `${state.inset}px`);
    chat.style.setProperty('--fe-vn-message-fade', `${state.messageFade}px`);
    surface.style.setProperty('--fe-vn-fade-start', `${surfaceFadeStart}px`);
    surface.style.setProperty('--fe-vn-fade-end', `${state.inset}px`);
    surface.style.left = `${chat.offsetLeft}px`;
    surface.style.top = `${chat.offsetTop - state.inset}px`;
    surface.style.width = `${chat.offsetWidth}px`;
    surface.style.height = `${chat.offsetHeight + state.inset}px`;
    const chatLayer = Number.parseInt(sheldStyle.zIndex, 10);
    holder.style.zIndex = String((Number.isFinite(chatLayer) ? chatLayer : 30) - 1);

    state.height = chat.clientHeight;
    restoreScroll(chat, state.scrollTop, state.atBottom);
    if (preserveReadingPosition) preserveScrollAfterResize(chat, originalHeight, wasAtBottom);
    state.onScroll();
}

function applySurfaceOverrides(surface, settings) {
    const { tint_color: color, tint_alpha: alpha, blur } = settings;
    if (color || alpha !== null) {
        const channels = color
            ? [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)).join(' ')
            : 'r g b';
        surface.style.setProperty('--fe-vn-tint', `rgb(from var(--SmartThemeChatTintColor) ${channels} / ${alpha ?? 'alpha'})`);
    } else {
        surface.style.removeProperty('--fe-vn-tint');
    }
    surface.toggleAttribute('data-fe-vn-blur-override', blur !== null);
    if (blur === null) {
        surface.style.removeProperty('--fe-vn-blur');
    } else {
        surface.style.setProperty('--fe-vn-blur', `${blur}px`);
    }
}

/** Keep the native chat node in place and move its viewport below the fade. */
export function updateVisualNovel(holder, settings) {
    if (!settings) {
        if (!layout) return;
        const { chat, sheld, surface, observer, onScroll, onResize, onFocusChange } = layout;
        onScroll();
        const originalHeight = chat.offsetHeight;
        chat.removeEventListener('scroll', onScroll);
        sheld.removeEventListener('focusin', onFocusChange);
        sheld.removeEventListener('focusout', onFocusChange);
        document.removeEventListener('visibilitychange', onResize);
        phoneLayout.removeEventListener('change', onResize);
        window.visualViewport?.removeEventListener('resize', onResize);
        window.visualViewport?.removeEventListener('scroll', onResize);
        observer.disconnect();
        clearKeyboardHeight(sheld);
        chat.style.removeProperty('--fe-vn-inset');
        chat.style.removeProperty('--fe-vn-message-fade');
        surface.remove();
        restoreScroll(chat, layout.scrollTop, layout.atBottom);
        preserveScrollAfterResize(chat, originalHeight, layout.atBottom);
        chat.classList.remove('fe-vn-chat', 'fe-vn-message-fade');
        layout = undefined;
        return;
    }

    if (!layout) {
        const chat = document.querySelector('#sheld > #chat');
        const form = document.querySelector('#sheld > #form_sheld');
        if (!chat || !form) return;
        layout = createLayout(chat, chat.parentElement, form, holder);
    }
    layout.settings = settings;
    applySurfaceOverrides(layout.surface, settings);
    updateLayout(layout, true);
}
