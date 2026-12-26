// ==============================================================
// Floating Expression — SillyTavern Extension
//
// Detects expression labels in chat messages (via regex or HTML
// tags) and renders matching sprite images in a configurable
// floating container.
// ==============================================================

import {
    eventSource, event_types, extension_prompt_types, getRequestHeaders, saveSettingsDebounced, setExtensionPrompt,
} from '../../../../script.js';
import { getContext, extension_settings } from '../../../extensions.js';
import { getCharaFilename } from '../../../utils.js';
import { Popup } from '../../../popup.js';
import {
    getBreathingOffset,
    isBreathingRunning,
    startBreathing,
    stopBreathing,
} from './breathing.js';
import {
    checkMotionAccess,
    getParallaxStatus,
    getParallaxTilt,
    recenterParallax,
    refreshRecenterTiming,
    requestMotionAccess,
    resolveSource,
    startParallax,
    stopParallax,
} from './parallax.js';
import { updateFullscreen } from './fullscreen.js';
import { observeMotionVisibility, setMotionTransform } from './motion-rendering.js';
import { bindMotionDiagnostics, motionTrace } from './motion-diagnostics.js';
import { initQuickControls } from './quick-controls.js';
import { DEFAULT_SCENE_RULE, initSceneBackground } from './scene-background.js';
import { initSpritePacks } from './sprite-packs.js';
import { createReader } from './reading.js';
import { setupReadingSettings } from './reading-settings.js';
import { createReadingLoader } from './reading-sprites.js';

// ── Constants ────────────────────────────────────────────────
const EXTENSION_NAME = 'st-floating-expression';
const FOLDER_PATH = `scripts/extensions/third-party/${EXTENSION_NAME}`;

const DEFAULT_CHAT_APPEARANCE = {
    tint_color: null,
    tint_alpha: null,
    blur: null,
    blur_scope: 'scene',
};

const DEFAULT_SETTINGS = {
    // General
    enabled: true,
    detectionMode: 'regex',
    regexPattern: '\\[expression[：:](.+?)\\]',
    htmlTagName: 'expression',
    streamDetection: true,
    streamDebounceMs: 300,
    fallbackExpression: '',
    spriteSelection: 'first',
    spritePacks: [],
    readingMode: false,
    readingGranularity: 'text',
    readingInterval: 3,
    readingLoop: false,
    readingLine: 40,
    readingPeople: [],

    // Display mode: 'window' | 'fullscreen' | 'custom'
    displayMode: 'window',

    quickControls: {
        character: true,
        background: true,
        chatMessages: true,
    },

    sceneBackground: {
        enabled: false,
        rule: DEFAULT_SCENE_RULE,
    },

    // The sprite swells as it breathes in, lifts with the swell and settles back.
    breathing: {
        enabled: false,
        rate: 12,                  // breaths per minute
        depth: 2,                  // percent of the sprite gained at the top of a breath
        rise: 1,                   // percent of the sprite lifted on the way up
        variation: 0.3,            // how much each breath differs from the last
        ignoreReducedMotion: false,
    },

    // Window mode
    window: {
        sizePreset: 'small',   // 'small' | 'medium' | 'large' | 'custom'
        width: 200,
        height: 200,
        objectFit: 'contain',
        bgColor: 'rgba(30,30,30,0.6)',
        opacity: 1,
        clickToggle: true,
        clickOpacity: 0.2,
        zIndex: 9990,
    },

    // Fullscreen mode
    fullscreen: {
        objectFit: 'cover',
        opacity: 0.15,
        chatFade: false,
        chat: { ...DEFAULT_CHAT_APPEARANCE },
        fadedChat: {
            ...DEFAULT_CHAT_APPEARANCE,
            start: 50,
            fade: 10,
            phone_start: null,
            sprite_mode: 'shared',
            sprite: null,
        },
        // Only applied while objectFit is 'manual'. Offsets are percentages
        // of the viewport, rendered as vw/vh units.
        transform: {
            scale: 1,
            x: 0,
            y: 0,
            rotation: 0,
        },
        // Tilts the sprite with the device's motion sensors, or with the
        // mouse pointer when there is no sensor to read. Movement between
        // frames is mostly translation: the sprite slides across the screen
        // and leans only a little while it does.
        parallax: {
            enabled: false,
            source: 'auto',            // 'auto' | 'motion' | 'pointer'
            intensity: 1,              // scales every tilt, 0 disables the motion
            maxAngle: 3,               // degrees of lean at full tilt
            maxShift: 8,               // viewport percent of slide at full tilt
            backgroundDrift: 1.2,      // scene background drift relative to the sprite
            inputRange: 20,            // device tilt that reaches full tilt
            deadzone: 1,               // device tilt ignored around the neutral pose
            smoothing: 0.06,           // easing per frame, lower is slower
            glide: 0.7,                // 0 follows closely, 1 coasts before settling
            perspective: 1200,         // pixels, larger is flatter
            zoomCompensation: 1.35,    // scale, hides the gaps opened by the movement
            inertia: 0,                // gyroscope kick while the device is turning
            autoRecenter: true,        // eases the sprite back once held still
            recenterDelay: 1500,       // ms of stillness before that starts
            recenterTime: 1.2,         // seconds, return time constant
            recenterThreshold: 3,      // degrees of movement that counts as moving
            invertX: false,
            invertY: false,
            swapAxes: false,
            ignoreReducedMotion: false,
        },
    },

    // Custom mode
    customHtml: '',
    customCss: '',
};

// Parallax values from before the slide became the main motion. A panel still
// sitting on all three was never tuned, so it should follow the new feel
// rather than mask it.
const UNTOUCHED_PARALLAX = {
    maxAngle: 8,
    maxShift: 1.2,
    zoomCompensation: 1.04,
};

const WINDOW_PRESETS = {
    small:  { width: 150, height: 150 },
    medium: { width: 300, height: 300 },
    large:  { width: 500, height: 500 },
};

const DISPLAY_MODES = ['window', 'fullscreen', 'custom'];

// Manual transform limits — shared by the sliders and the on-screen editor.
const TRANSFORM_LIMITS = {
    scale: { min: 0.1, max: 3 },
    x: { min: -100, max: 100 },
    y: { min: -100, max: 100 },
    rotation: { min: -180, max: 180 },
};

const ADJUST_FRAME_ID = 'fe-adjust-frame';
const ADJUST_TOOLBAR_ID = 'fe-adjust-toolbar';
const ADJUST_HANDLES = ['nw', 'ne', 'sw', 'se'];

const reducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
let motionPaused = false;
// ── State ────────────────────────────────────────────────────
/** @type {Map<string, Promise<{label: string, path: string}[] | null>>} */
const spriteCache = new Map();

let currentExpression = null;
let currentImageSrc = '';
let isOpacityToggled = false;
let streamDebounceTimer = null;
let sceneBackground = null;
let quickControls = null;
let spritePacks = null;
let spriteRenderVersion = 0;
let reader = null;
const readingLoader = createReadingLoader({ getSettings, resolveSpriteFolderName, fetchSpritesList, findSprite });

/** Active pointer drag on the on-screen editor, or null when idle. */
let adjustState = null;

/** Nav drawers hidden for the duration of an adjust session. */
let hiddenNavPanels = [];

// =============================================================
//  Settings
// =============================================================

/** @returns {typeof DEFAULT_SETTINGS} */
function getSettings() {
    return extension_settings[EXTENSION_NAME];
}

function isFullscreen(mode) {
    return mode === 'fullscreen';
}

function usesSeparateSprite(settings) {
    const { displayMode, fullscreen } = settings;
    return isFullscreen(displayMode) && fullscreen.chatFade && fullscreen.fadedChat.sprite_mode === 'separate';
}

function getSpriteSettings(settings = getSettings()) {
    return usesSeparateSprite(settings) ? settings.fullscreen.fadedChat.sprite : settings.fullscreen;
}

function copySpriteSettings({ objectFit, opacity, transform }) {
    const placement = objectFit === 'manual' ? transform : DEFAULT_SETTINGS.fullscreen.transform;
    return { objectFit, opacity, transform: { ...placement } };
}

/** Carry the old Visual Novel layout and sprite profile into Fullscreen. */
function migrateFullscreenSettings(settings) {
    const { fullscreen, visualNovel } = settings;
    if (settings.displayMode === 'visual-novel') {
        settings.displayMode = 'fullscreen';
        fullscreen.chatFade = true;
    }
    delete fullscreen.zIndex;
    if (!visualNovel || typeof visualNovel !== 'object') return;
    const previousKeys = ['object_fit', 'opacity', 'scale', 'x', 'y', 'rotation'];
    if (previousKeys.some(key => visualNovel[key] != null) && !visualNovel.sprite) {
        const sprite = copySpriteSettings(fullscreen);
        sprite.objectFit = visualNovel.object_fit ?? sprite.objectFit;
        sprite.opacity = visualNovel.opacity ?? sprite.opacity;
        for (const key of Object.keys(sprite.transform)) {
            sprite.transform[key] = visualNovel[key] ?? sprite.transform[key];
        }
        visualNovel.sprite = sprite;
        visualNovel.sprite_mode = 'separate';
    }
    for (const key of Object.keys(DEFAULT_SETTINGS.fullscreen.fadedChat)) {
        if (visualNovel[key] !== undefined) fullscreen.fadedChat[key] = visualNovel[key];
    }
    if (fullscreen.fadedChat.sprite_mode === 'separate' && !fullscreen.fadedChat.sprite) {
        fullscreen.fadedChat.sprite = copySpriteSettings(fullscreen);
    }
    delete settings.visualNovel;
}

/** Recursively fill in missing keys from defaults. Existing values win. */
function mergeDefaults(target, defaults) {
    for (const [key, value] of Object.entries(defaults)) {
        const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
        if (isObject) {
            if (typeof target[key] !== 'object' || target[key] === null) {
                target[key] = {};
            }
            mergeDefaults(target[key], value);
        } else if (target[key] === undefined) {
            target[key] = value;
        }
    }
}

/**
 * Carries a panel that never moved off the old defaults onto the current
 * ones, so a saved copy of the old feel cannot hide the new one.
 */
function liftUntouchedParallax() {
    const parallax = getSettings().fullscreen.parallax;
    const stale = Object.entries(UNTOUCHED_PARALLAX);
    if (!stale.every(([key, value]) => parallax[key] === value)) return;

    for (const [key] of stale) {
        parallax[key] = DEFAULT_SETTINGS.fullscreen.parallax[key];
    }
}

function initSettings() {
    if (!extension_settings[EXTENSION_NAME]) {
        extension_settings[EXTENSION_NAME] = {};
    }
    mergeDefaults(extension_settings[EXTENSION_NAME], DEFAULT_SETTINGS);
    if (!Array.isArray(getSettings().spritePacks)) getSettings().spritePacks = [];
    if (!Array.isArray(getSettings().readingPeople)) getSettings().readingPeople = [];
    // The old Hide-tag checkbox never controlled anything; drop its stale key.
    delete getSettings().hideTag;
    migrateFullscreenSettings(getSettings());
    liftUntouchedParallax();
}

function saveSettings() {
    saveSettingsDebounced();
}

function formatPercent(value) {
    const number = Number(value);
    return Number.isFinite(number) ? `${Math.round(number * 100)}%` : '—';
}

/** Set a compact status badge and clear the previous tone. */
function setBadge($badge, text, tone = 'muted') {
    if (!$badge.length) return;
    $badge
        .text(text)
        .removeClass('fe-badge-muted fe-badge-off fe-badge-active fe-badge-warn fe-badge-waiting')
        .addClass(`fe-badge-${tone}`);
}

/** Show a one-line status below a card body, usually only while it needs attention. */
function setStatusDetail($detail, text, warning = false, show = true) {
    if (!$detail.length) return;
    $detail
        .text(text)
        .toggleClass('fe-show', show && !!text)
        .toggleClass('fe-warn', warning);
}

/** Push the window opacity values and the click-toggle disabled state into the panel. */
function syncWindowControls() {
    const w = getSettings().window;
    const clickEnabled = !!w.clickToggle;
    $('#fe_window_opacity_value').text(formatPercent(w.opacity));
    $('#fe_window_click_opacity_value').text(formatPercent(w.clickOpacity));
    $('#fe_window_click_opacity')
        .prop('disabled', !clickEnabled)
        .closest('.fe-field')
        .toggleClass('fe-disabled', !clickEnabled);
}

function updateSpriteOpacityLabel() {
    const { opacity } = getSpriteSettings();
    $('#fe_fs_opacity_value').text(formatPercent(opacity));
}

/** Show which sprite profile the Fullscreen controls are editing. */
function syncSpriteProfileBadge(settings = getSettings()) {
    const $badge = $('#fe_sprite_profile_badge');
    if (!$badge.length) return;

    const { fullscreen } = settings;
    $badge.toggle(fullscreen.chatFade);
    if (!fullscreen.chatFade) return;

    const separate = usesSeparateSprite(settings);
    setBadge($badge, separate ? 'Faded layout' : 'Shared', separate ? 'active' : 'muted');
    $badge.attr('title', separate
        ? 'These controls edit the layout used while chat fade is on.'
        : 'These controls edit the shared layout.');
}

/** Keep the Detection summary and the stream debounce state in sync. */
function updateDetectionSummary() {
    const s = getSettings();
    const isRegex = s.detectionMode === 'regex';
    const detail = isRegex ? s.regexPattern : `<${s.htmlTagName}>`;
    $('#fe_detection_summary')
        .text(isRegex ? 'Regex' : 'HTML tag')
        .attr('title', detail);

    $('#fe_stream_debounce_ms')
        .prop('disabled', !s.streamDetection)
        .closest('.fe-field')
        .toggleClass('fe-disabled', !s.streamDetection);
}

/** Populate UI controls from saved settings */
function loadSettingsUI() {
    const s = getSettings();

    // General
    $('#fe_enabled').prop('checked', s.enabled);
    $('#fe_detection_mode').val(s.detectionMode);
    $('#fe_regex_pattern').val(s.regexPattern);
    $('#fe_html_tag_name').val(s.htmlTagName);
    $('#fe_fallback_expression').val(s.fallbackExpression);
    $('#fe_sprite_selection').val(s.spriteSelection);
    $('#fe_stream_detection').prop('checked', s.streamDetection);
    $('#fe_stream_debounce_ms').val(s.streamDebounceMs);

    // Display mode
    const displayMode = DISPLAY_MODES.includes(s.displayMode) ? s.displayMode : 'window';
    if (displayMode !== s.displayMode) s.displayMode = displayMode;
    $(`input[name="fe_display_mode"][value="${displayMode}"]`).prop('checked', true);

    // Window
    $('#fe_window_size_preset').val(s.window.sizePreset);
    $('#fe_window_width').val(s.window.width);
    $('#fe_window_height').val(s.window.height);
    $('#fe_window_object_fit').val(s.window.objectFit);
    $('#fe_window_bg_color').val(s.window.bgColor);
    $('#fe_window_opacity').val(s.window.opacity);
    $('#fe_window_click_toggle').prop('checked', s.window.clickToggle);
    $('#fe_window_click_opacity').val(s.window.clickOpacity);
    $('#fe_window_z_index').val(s.window.zIndex);
    syncWindowControls();

    // Full-viewport sprite
    syncSpriteControls();
    syncParallaxControls();
    syncBreathingControls();
    syncFullscreenChatControls();

    // Custom
    $('#fe_custom_html').val(s.customHtml);
    $('#fe_custom_css').val(s.customCss);

    // Toggle visibility of sections
    toggleDetectionModeUI(s.detectionMode);
    toggleDisplayModeUI(s.displayMode);
    toggleWindowCustomSize(s.window.sizePreset);
}

function toggleDetectionModeUI(mode) {
    $('#fe_regex_settings').toggle(mode === 'regex');
    $('#fe_html_tag_settings').toggle(mode === 'html_tag');
    updateDetectionSummary();
}

function toggleDisplayModeUI(mode) {
    const fullscreen = isFullscreen(mode);
    $('#fe_window_settings').toggle(mode === 'window');
    $('#fe_fullscreen_settings').toggle(fullscreen);
    $('#fe_custom_settings').toggle(mode === 'custom');
    $('#fe_motion_section').toggle(mode !== 'custom');
    $('#fe_parallax_card').toggle(fullscreen);
}

function toggleWindowCustomSize(preset) {
    $('#fe_window_custom_size').toggle(preset === 'custom');
}

function syncSpriteControls() {
    const settings = getSettings();
    const { objectFit, opacity } = getSpriteSettings(settings);
    const manual = objectFit === 'manual';
    const separate = usesSeparateSprite(settings);
    const showPlacement = manual || separate;

    $('#fe_fs_object_fit').val(objectFit);
    $('#fe_fs_opacity').val(opacity);
    updateSpriteOpacityLabel();

    $('#fe_fs_manual_settings').toggle(showPlacement);
    $('#fe_fs_manual_hint').toggle(showPlacement).text(manual
        ? 'Starts from the full image (Contain), then applies your adjustments.'
        : 'Placement applies to this separate layout. Set Image fit to Manual to edit it on screen.');
    $('#fe_fs_adjust_toggle').toggle(manual);

    syncSpriteProfileBadge(settings);
    syncTransformControls();
}

function getFullscreenChatSettings() {
    const { fullscreen } = getSettings();
    return fullscreen.chatFade ? fullscreen.fadedChat : fullscreen.chat;
}

function syncFullscreenChatControls() {
    const { fullscreen } = getSettings();
    const { chatFade, fadedChat } = fullscreen;
    $('#fe_chat_fade_enabled').prop('checked', chatFade);
    setBadge($('#fe_chat_fade_state'), chatFade ? 'On' : 'Off', chatFade ? 'active' : 'muted');
    $('#fe_chat_fade_settings, #fe_chat_sprite_mode_setting').toggle(chatFade);
    const resetLabel = chatFade ? 'Reset faded layout' : 'Reset chat appearance';
    $('#fe_chat_reset').attr({ title: resetLabel, 'aria-label': resetLabel });
    for (const key of ['start', 'fade', 'phone_start', 'sprite_mode']) {
        $(`#fe_chat_${key}`).val(fadedChat[key] ?? '');
    }
    const appearance = getFullscreenChatSettings();
    for (const key of Object.keys(DEFAULT_CHAT_APPEARANCE)) {
        $(`#fe_chat_${key}`).val(appearance[key] ?? '');
    }
    $('#fe_chat_blur')
        .prop('disabled', appearance.blur_scope === 'none')
        .closest('.fe-field')
        .toggleClass('fe-disabled', appearance.blur_scope === 'none');
    updateFullscreenChatReadouts();
    syncSpriteProfileBadge();
}

function updateFullscreenChatReadouts() {
    const { start, fade } = getSettings().fullscreen.fadedChat;
    $('#fe_chat_start_value').text(`${start}%`);
    $('#fe_chat_fade_value').text(`${fade}%`);
}

function refreshFullscreen() {
    const settings = getSettings();
    const holder = document.getElementById('floating-expression-holder');
    // Recent Chats uses #chat too, even though no conversation is open.
    const hasChat = !!getContext().chatId;
    const fullscreen = isFullscreen(settings.displayMode);
    const active = !!holder && settings.enabled && hasChat;
    const fullscreenActive = active && fullscreen;
    updateFullscreen(holder, fullscreenActive ? getFullscreenChatSettings() : null, settings.fullscreen.chatFade);
    quickControls?.setAvailable(active, fullscreenActive);
    if (fullscreen && !hasChat) hideHolder();
}

function bindFullscreenChatControls() {
    const { fullscreen } = getSettings();
    $('#fe_chat_fade_enabled').on('change', function () {
        stopAdjusting();
        fullscreen.chatFade = this.checked;
        syncFullscreenChatControls();
        syncSpriteControls();
        applyFullViewportStyles();
        refreshFullscreen();
        saveSettings();
    });

    for (const key of ['start', 'fade', 'phone_start', ...Object.keys(DEFAULT_CHAT_APPEARANCE)]) {
        const control = $(`#fe_chat_${key}`);
        control.on('input change', function (event) {
            if (this.validity.badInput || this.validity.patternMismatch) return;
            let value = this.value || null;
            if (value !== null && (this.type === 'number' || this.type === 'range')) {
                value = clamp(this.valueAsNumber, Number(this.min), Number(this.max));
                if (!Number.isFinite(value)) return;
                if (event.type === 'change') this.value = String(value);
            }
            const settings = getFullscreenChatSettings();
            if (settings[key] === value) return;
            settings[key] = value;
            if (key === 'blur_scope') {
                $('#fe_chat_blur')
                    .prop('disabled', value === 'none')
                    .closest('.fe-field')
                    .toggleClass('fe-disabled', value === 'none');
            }
            updateFullscreenChatReadouts();
            refreshFullscreen();
            saveSettings();
        });
        control.on('blur', function () {
            this.value = getFullscreenChatSettings()[key] ?? '';
        });
    }

    $('#fe_chat_sprite_mode').on('change', function () {
        stopAdjusting();
        fullscreen.fadedChat.sprite_mode = this.value;
        if (this.value === 'separate') {
            fullscreen.fadedChat.sprite ??= copySpriteSettings(fullscreen);
        }
        syncSpriteControls();
        applyFullViewportStyles();
        saveSettings();
    });
    $('#fe_chat_reset').on('click', () => {
        stopAdjusting();
        const defaults = fullscreen.chatFade ? DEFAULT_SETTINGS.fullscreen.fadedChat : DEFAULT_CHAT_APPEARANCE;
        Object.assign(getFullscreenChatSettings(), defaults);
        syncFullscreenChatControls();
        syncSpriteControls();
        applyFullViewportStyles();
        refreshFullscreen();
        saveSettings();
    });
}

function bindSettingsListeners() {
    // ── General ──
    $('#fe_enabled').on('change', function () {
        getSettings().enabled = !!$(this).prop('checked');
        refreshFullscreen();
        sceneBackground?.onSettingsChanged();
        saveSettings();
        if (getSettings().enabled) {
            detectAndRenderFromLastMessage();
        } else {
            ++spriteRenderVersion;
            stopReading();
            stopAdjusting();
            hideHolder();
        }
    });

    $('#fe_detection_mode').on('change', function () {
        const mode = String($(this).val());
        getSettings().detectionMode = mode;
        toggleDetectionModeUI(mode);
        saveSettings();
        detectAndRenderFromLastMessage();
    });

    $('#fe_regex_pattern').on('input', function () {
        getSettings().regexPattern = String($(this).val());
        updateDetectionSummary();
        saveSettings();
    });

    $('#fe_html_tag_name').on('input', function () {
        getSettings().htmlTagName = String($(this).val());
        updateDetectionSummary();
        saveSettings();
    });

    $('#fe_copy_regex').on('click', function () {
        const regex = buildHideTagRegex();
        navigator.clipboard.writeText(regex).then(() => {
            toastr.success('Regex copied to clipboard! Create a new Regex script and paste it.');
        }).catch(() => {
            // Fallback: show in a prompt
            window.prompt('Copy this regex:', regex);
        });
    });

    $('#fe_fallback_expression').on('input', function () {
        getSettings().fallbackExpression = String($(this).val()).trim();
        reader?.refresh();
        saveSettings();
    });

    $('#fe_sprite_selection').on('change', function () {
        getSettings().spriteSelection = this.value;
        spriteChoices = new WeakMap();
        saveSettings();
        if (getSettings().enabled) detectAndRenderFromLastMessage();
    });

    $('#fe_stream_detection').on('change', function () {
        getSettings().streamDetection = !!$(this).prop('checked');
        reader?.refresh();
        updateDetectionSummary();
        saveSettings();
    });

    $('#fe_stream_debounce_ms').on('input', function () {
        getSettings().streamDebounceMs = parseInt($(this).val()) || 300;
        saveSettings();
    });

    $('#fe_force_refresh').on('click', function () {
        const button = $(this);
        button.addClass('fe-spinning');
        window.setTimeout(() => button.removeClass('fe-spinning'), 500);

        spriteCache.clear();
        readingLoader.clear();
        spritePacks?.refreshGallery();
        currentExpression = null;
        currentImageSrc = '';
        detectAndRenderFromLastMessage();
    });

    // ── Display mode ──
    $('input[name="fe_display_mode"]').on('change', function () {
        const mode = String(this.value);
        stopAdjusting();
        getSettings().displayMode = mode;
        toggleDisplayModeUI(mode);
        syncSpriteControls();
        syncFullscreenChatControls();
        applyDisplayMode();
        sceneBackground?.onSettingsChanged();
        if (getContext().chatId) void promptForMotionAccess();
        saveSettings();
    });
    bindFullscreenChatControls();

    // ── Breathing ──
    $('#fe_breathing_enabled').on('change', function () {
        getSettings().breathing.enabled = !!$(this).prop('checked');
        saveSettings();
        onBreathingChanged();
    });

    for (const [selector, key] of [
        ['#fe_breathing_rate', 'rate'],
        ['#fe_breathing_depth', 'depth'],
        ['#fe_breathing_rise', 'rise'],
        ['#fe_breathing_variation', 'variation'],
    ]) {
        $(selector).on('input', function () {
            const value = parseFloat($(this).val());
            if (!Number.isFinite(value)) return;
            getSettings().breathing[key] = value;
            saveSettings();
            onBreathingChanged();
        });
    }

    $('#fe_breathing_ignore_reduced_motion').on('change', function () {
        getSettings().breathing.ignoreReducedMotion = !!$(this).prop('checked');
        saveSettings();
        onBreathingChanged();
    });

    // ── Window settings ──
    $('#fe_window_size_preset').on('change', function () {
        const preset = String($(this).val());
        getSettings().window.sizePreset = preset;
        toggleWindowCustomSize(preset);
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_width').on('input', function () {
        getSettings().window.width = parseInt($(this).val()) || 200;
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_height').on('input', function () {
        getSettings().window.height = parseInt($(this).val()) || 200;
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_object_fit').on('change', function () {
        getSettings().window.objectFit = String($(this).val());
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_bg_color').on('input', function () {
        getSettings().window.bgColor = String($(this).val());
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_opacity').on('input', function () {
        const value = parseFloat($(this).val());
        if (!Number.isFinite(value)) return;
        getSettings().window.opacity = value;
        isOpacityToggled = false;
        syncWindowControls();
        applyWindowStyles();
        saveSettings();
    });

    $('#fe_window_click_toggle').on('change', function () {
        const enabled = !!$(this).prop('checked');
        getSettings().window.clickToggle = enabled;
        if (!enabled) {
            isOpacityToggled = false;
            applyWindowStyles();
        }
        syncWindowControls();
        saveSettings();
    });

    $('#fe_window_click_opacity').on('input', function () {
        const value = parseFloat($(this).val());
        if (!Number.isFinite(value)) return;
        getSettings().window.clickOpacity = value;
        if (isOpacityToggled) applyWindowStyles();
        syncWindowControls();
        saveSettings();
    });

    $('#fe_window_z_index').on('input', function () {
        const value = parseInt($(this).val());
        if (!Number.isFinite(value)) return;
        getSettings().window.zIndex = value;
        applyWindowStyles();
        saveSettings();
    });

    // ── Full-viewport sprite settings ──
    $('#fe_fs_object_fit').on('change', function () {
        const fit = String($(this).val());
        getSpriteSettings().objectFit = fit;
        if (fit !== 'manual') {
            stopAdjusting();
        }
        syncSpriteControls();
        applyFullViewportStyles();
        saveSettings();
    });

    $('#fe_fs_opacity').on('input', function () {
        if (!Number.isFinite(this.valueAsNumber)) return;
        getSpriteSettings().opacity = clamp(this.valueAsNumber, 0, 1);
        updateSpriteOpacityLabel();
        applyFullViewportStyles();
        saveSettings();
    });

    // ── Sprite placement ──
    for (const [selector, key] of [
        ['#fe_fs_scale', 'scale'],
        ['#fe_fs_offset_x', 'x'],
        ['#fe_fs_offset_y', 'y'],
        ['#fe_fs_rotation', 'rotation'],
    ]) {
        $(selector).on('input', function () {
            getSpriteSettings().transform[key] = parseFloat($(this).val());
            applyFullViewportStyles();
            updateAdjustFrame();
            updateTransformLabels();
            saveSettings();
        });
    }

    $('#fe_fs_transform_reset').on('click', resetTransform);

    $('#fe_fs_adjust_toggle').on('click', function () {
        if ($(`#${ADJUST_FRAME_ID}`).length) {
            stopAdjusting();
        } else {
            startAdjusting();
        }
    });

    // ── Shared motion parallax ──
    bindMotionDiagnostics(getParallaxStatus);
    $('#fe_parallax_enabled').on('change', async function () {
        getSettings().fullscreen.parallax.enabled = !!$(this).prop('checked');
        saveSettings();
        if (getSettings().fullscreen.parallax.enabled) {
            // Must run before any await to keep the user gesture alive.
            const granted = grantMotionAccessIfNeeded();
            if (granted) await granted;
        }
        onParallaxChanged();
    });

    $('#fe_parallax_source').on('change', async function () {
        getSettings().fullscreen.parallax.source = String($(this).val());
        saveSettings();
        // The source decides which listeners are attached, so restart.
        stopParallax();
        const granted = grantMotionAccessIfNeeded();
        if (granted) await granted;
        onParallaxChanged();
    });

    for (const [selector, key, parse] of [
        ['#fe_parallax_intensity', 'intensity', parseFloat],
        ['#fe_parallax_max_angle', 'maxAngle', parseFloat],
        ['#fe_parallax_max_shift', 'maxShift', parseFloat],
        ['#fe_parallax_background_drift', 'backgroundDrift', parseFloat],
        ['#fe_parallax_input_range', 'inputRange', parseFloat],
        ['#fe_parallax_deadzone', 'deadzone', parseFloat],
        ['#fe_parallax_smoothing', 'smoothing', parseFloat],
        ['#fe_parallax_glide', 'glide', parseFloat],
        ['#fe_parallax_perspective', 'perspective', parseFloat],
        ['#fe_parallax_zoom', 'zoomCompensation', parseFloat],
        ['#fe_parallax_inertia', 'inertia', parseFloat],
        ['#fe_parallax_recenter_delay', 'recenterDelay', parseFloat],
        ['#fe_parallax_recenter_time', 'recenterTime', parseFloat],
        ['#fe_parallax_recenter_threshold', 'recenterThreshold', parseFloat],
    ]) {
        $(selector).on('input', function () {
            const value = parse($(this).val());
            if (!Number.isFinite(value)) return;
            getSettings().fullscreen.parallax[key] = value;
            if (key === 'recenterDelay') refreshRecenterTiming();
            saveSettings();
            onParallaxChanged();
        });
    }

    for (const [selector, key] of [
        ['#fe_parallax_auto_recenter', 'autoRecenter'],
        ['#fe_parallax_invert_x', 'invertX'],
        ['#fe_parallax_invert_y', 'invertY'],
        ['#fe_parallax_swap_axes', 'swapAxes'],
        ['#fe_parallax_ignore_reduced_motion', 'ignoreReducedMotion'],
    ]) {
        $(selector).on('change', function () {
            getSettings().fullscreen.parallax[key] = !!$(this).prop('checked');
            if (key === 'autoRecenter') refreshRecenterTiming();
            saveSettings();
            onParallaxChanged();
        });
    }

    $('#fe_parallax_grant').on('click', () => void grantMotionAccessWithFeedback());

    $('#fe_parallax_recenter').on('click', function () {
        recenterParallax();
        toastr.info('Neutral pose updated.');
    });

    $('#fe_parallax_reset').on('click', async function () {
        const confirmed = await Popup.show.confirm(
            'Reset parallax settings?',
            'The motion parallax settings for Fullscreen go back to their defaults.');
        if (!confirmed) return;

        // The sampler reads the settings object directly, so restoring the
        // values in place is enough. The source may have changed, which needs
        // the listeners rebuilt.
        Object.assign(getSettings().fullscreen.parallax, DEFAULT_SETTINGS.fullscreen.parallax);
        saveSettings();
        stopParallax();
        syncParallaxControls();
        onParallaxChanged();
        toastr.success('Parallax settings restored to defaults.');
    });

    reducedMotionMedia.addEventListener('change', onParallaxChanged);
    reducedMotionMedia.addEventListener('change', onBreathingChanged);

    // ── Custom settings ──
    $('#fe_custom_html').on('input', function () {
        getSettings().customHtml = String($(this).val());
        saveSettings();
        renderCurrentExpression();
    });

    $('#fe_custom_css').on('input', function () {
        getSettings().customCss = String($(this).val());
        applyCustomCSS();
        saveSettings();
    });
}

// =============================================================
//  Motion Parallax (Fullscreen)
// =============================================================

/** Last status line rendered, so the per-frame update can skip the DOM. */
let lastParallaxStatusKey = '';

/** Push the saved parallax values into the panel controls. */
function syncParallaxControls() {
    const p = getSettings().fullscreen.parallax;
    $('#fe_parallax_enabled').prop('checked', p.enabled);
    $('#fe_parallax_source').val(p.source);
    $('#fe_parallax_intensity').val(p.intensity);
    $('#fe_parallax_max_angle').val(p.maxAngle);
    $('#fe_parallax_max_shift').val(p.maxShift);
    $('#fe_parallax_background_drift').val(p.backgroundDrift);
    $('#fe_parallax_input_range').val(p.inputRange);
    $('#fe_parallax_deadzone').val(p.deadzone);
    $('#fe_parallax_smoothing').val(p.smoothing);
    $('#fe_parallax_glide').val(p.glide);
    $('#fe_parallax_perspective').val(p.perspective);
    $('#fe_parallax_zoom').val(p.zoomCompensation);
    $('#fe_parallax_inertia').val(p.inertia);
    $('#fe_parallax_auto_recenter').prop('checked', p.autoRecenter);
    $('#fe_parallax_recenter_delay').val(p.recenterDelay);
    $('#fe_parallax_recenter_time').val(p.recenterTime);
    $('#fe_parallax_recenter_threshold').val(p.recenterThreshold);
    $('#fe_parallax_invert_x').prop('checked', p.invertX);
    $('#fe_parallax_invert_y').prop('checked', p.invertY);
    $('#fe_parallax_swap_axes').prop('checked', p.swapAxes);
    $('#fe_parallax_ignore_reduced_motion').prop('checked', p.ignoreReducedMotion);
    updateParallaxLabels();
    updateParallaxStatus();
}

function updateParallaxLabels() {
    const p = getSettings().fullscreen.parallax;
    $('#fe_parallax_intensity_value').text(`${p.intensity.toFixed(2)}×`);
    $('#fe_parallax_max_angle_value').text(`${p.maxAngle.toFixed(1)}°`);
    $('#fe_parallax_max_shift_value').text(`${p.maxShift.toFixed(1)}%`);
    $('#fe_parallax_background_drift_value').text(`${p.backgroundDrift.toFixed(2)}×`);
    $('#fe_parallax_input_range_value').text(`${Math.round(p.inputRange)}°`);
    $('#fe_parallax_deadzone_value').text(`${p.deadzone.toFixed(1)}°`);
    $('#fe_parallax_smoothing_value').text(p.smoothing.toFixed(2));
    $('#fe_parallax_glide_value').text(p.glide.toFixed(2));
    $('#fe_parallax_perspective_value').text(`${Math.round(p.perspective)}px`);
    $('#fe_parallax_zoom_value').text(`${p.zoomCompensation.toFixed(3)}×`);
    $('#fe_parallax_inertia_value').text(p.inertia.toFixed(2));
    $('#fe_parallax_recenter_delay_value').text(`${Math.round(p.recenterDelay)}ms`);
    $('#fe_parallax_recenter_time_value').text(`${p.recenterTime.toFixed(1)}s`);
    $('#fe_parallax_recenter_threshold_value').text(`${p.recenterThreshold.toFixed(1)}°`);
}

/** True when the parallax setting is on and nothing blocks it. */
function parallaxAllowed() {
    const s = getSettings();
    const p = s.fullscreen.parallax;
    if (!s.enabled || !isFullscreen(s.displayMode) || !p.enabled) return false;
    if (reducedMotionMedia.matches && !p.ignoreReducedMotion) return false;
    return true;
}

/**
 * The extra scale that keeps the tilted sprite covering the viewport.
 * Held back while the manual editor is open, since the editor measures
 * the untransformed box.
 */
function spriteZoom() {
    if (!parallaxAllowed() || $(`#${ADJUST_FRAME_ID}`).length) return 1;
    return getSettings().fullscreen.parallax.zoomCompensation;
}

function getDisplayTilt({ invertX, invertY, swapAxes }) {
    const tilt = getParallaxTilt();
    if (!tilt) return null;
    const x = tilt.x * (invertX ? -1 : 1);
    const y = tilt.y * (invertY ? -1 : 1);
    return swapAxes ? { x: y, y: x, source: tilt.source } : { x, y, source: tilt.source };
}

/** True when the sampler has something to move. */
function shouldRunParallax() {
    if (motionPaused || !parallaxAllowed()) return false;
    if ($(`#${ADJUST_FRAME_ID}`).length) return false;

    const { backgroundDrift, maxShift, maxAngle, intensity } = getSettings().fullscreen.parallax;
    if (intensity <= 0 || (maxShift <= 0 && maxAngle <= 0)) return false;
    if (backgroundDrift > 0 && maxShift > 0
        && !quickControls?.backgroundHidden && sceneBackground?.hasLayer()) return true;
    if (quickControls?.spriteHidden) return false;

    const holder = $('#floating-expression-holder');
    if (!holder.length || holder.hasClass('fe-hidden')) return false;
    return !!holder.find('img.fe-sprite').not('.fe-sprite-leaving').attr('src');
}

/** Starts or stops the sampler so it matches the current settings. */
function syncParallax() {
    const wanted = shouldRunParallax();
    const running = getParallaxStatus().running;

    if (wanted && !running) {
        startParallax({
            params: () => getSettings().fullscreen.parallax,
            source: getSettings().fullscreen.parallax.source,
            onFrame: onParallaxFrame,
        });
    } else if (!wanted && running) {
        stopParallax();
    }

    applyBackgroundParallax();
    updateParallaxStatus();
}

function applyBackgroundParallax() {
    if (quickControls?.backgroundHidden || !sceneBackground?.hasLayer()) return;
    const p = getSettings().fullscreen.parallax;
    // Match the sprite's edge-zoom multiplier for either input source.
    const drift = p.backgroundDrift * p.maxShift * p.zoomCompensation;
    sceneBackground.setParallax(getDisplayTilt(p), drift, p.intensity);
}

function onParallaxFrame() {
    applySpriteTransform();
    applyBackgroundParallax();
    updateParallaxStatus();
}

function onParallaxChanged() {
    updateParallaxLabels();
    syncParallax();
    applyFullViewportStyles();
}

/**
 * Requests sensor access when the motion source is selected. Called from
 * user gestures only, since browsers require one for the permission prompt.
 * @param {boolean} force Allow an explicit request regardless of the selected input
 * @returns {Promise<string>|null}
 */
function grantMotionAccessIfNeeded(force = false) {
    const p = getSettings().fullscreen.parallax;
    if (!force && (!p.enabled || resolveSource(p.source) !== 'motion')) return null;

    const status = getParallaxStatus();
    if (!status.needsPermission || status.permission === 'granted') return null;

    motionAccessRequest ??= requestMotionAccess().then(result => {
        if (result === 'granted' && motionAccessToast) {
            toastr.clear(motionAccessToast);
            motionAccessToast = null;
        }
        return result;
    }).finally(() => {
        motionAccessRequest = null;
    });
    return motionAccessRequest;
}

/**
 * Asks for sensor access and reports how it went. Shared by the panel
 * button and the notification offered on entering a chat.
 */
async function grantMotionAccessWithFeedback() {
    const result = await grantMotionAccessIfNeeded(true);
    if (result === 'granted') {
        toastr.success('Motion access granted.');
    } else if (result === 'insecure') {
        toastr.warning('Motion sensors need HTTPS or localhost.');
    } else if (result === 'unsupported') {
        toastr.warning('This device does not report motion sensors.');
    } else if (result === 'denied') {
        toastr.error('Motion access was denied. Allow it in the browser site settings, then reload.');
    }
    onParallaxChanged();
}

/** Whether the notification has been offered during this page load. */
let motionAccessPromptOffered = false;
/** The notification itself, while it is on screen. */
let motionAccessToast = null;
let motionAccessCheckPending = false;
let motionAccessRequest = null;

function shouldOfferMotionAccess() {
    const settings = getSettings();
    const p = settings.fullscreen.parallax;
    if (!settings.enabled || !isFullscreen(settings.displayMode) || !p.enabled || resolveSource(p.source) !== 'motion') return false;

    const status = getParallaxStatus();
    return status.secure && status.needsPermission && status.permission === 'unknown';
}

/**
 * Offers a clickable reminder once per page when the browser still needs a
 * user gesture to ask for sensor access.
 */
async function promptForMotionAccess() {
    if (motionAccessPromptOffered || motionAccessCheckPending || !shouldOfferMotionAccess()) return;

    motionAccessCheckPending = true;
    try {
        await checkMotionAccess();
        if (motionAccessRequest) await motionAccessRequest;
    } finally {
        motionAccessCheckPending = false;
    }

    if (getParallaxStatus().permission !== 'unknown') {
        onParallaxChanged();
        return;
    }
    if (!shouldOfferMotionAccess()) return;

    motionAccessPromptOffered = true;
    motionAccessToast = toastr.info(
        'Motion parallax needs access to the motion sensors. Click here to grant it.',
        'Floating Expression',
        {
            timeOut: 15000,
            extendedTimeOut: 15000,
            closeButton: true,
            onclick: () => void grantMotionAccessWithFeedback(),
        },
    );
}

function updateParallaxStatus() {
    const $badge = $('#fe_parallax_badge');
    const $detail = $('#fe_parallax_status');
    if (!$badge.length) return;

    const p = getSettings().fullscreen.parallax;
    const status = getParallaxStatus();
    const wantsMotion = resolveSource(p.source) === 'motion';
    const showGrant = p.enabled && wantsMotion
        && status.needsPermission && status.permission !== 'granted';
    const showRecenter = status.running && status.source === 'motion';

    let badge = 'Off';
    let tone = 'muted';
    let detail = '';
    let warning = false;

    if (p.enabled) {
        const waiting = 'Waiting for a sprite or scene background in Fullscreen.';
        if (p.intensity <= 0 || (p.maxShift <= 0 && p.maxAngle <= 0)) {
            badge = 'No effect';
            tone = 'warn';
            detail = 'Set intensity and at least one of shift or angle above zero.';
            warning = true;
        } else if (status.reducedMotion && !p.ignoreReducedMotion) {
            badge = 'Paused';
            tone = 'warn';
            detail = 'Your system asks for reduced motion.';
            warning = true;
        } else if (!wantsMotion) {
            badge = status.running ? 'Pointer' : 'Waiting';
            tone = status.running ? 'active' : 'waiting';
            detail = status.running ? '' : waiting;
        } else if (!status.supported) {
            badge = 'No sensor';
            tone = 'warn';
            detail = 'This device does not report motion sensors.';
            warning = true;
        } else if (!status.secure) {
            badge = 'HTTPS needed';
            tone = 'warn';
            detail = 'Motion sensors need a secure context (HTTPS or localhost).';
            warning = true;
        } else if (status.permission === 'denied') {
            badge = 'Access denied';
            tone = 'warn';
            detail = 'Allow motion access in the browser site settings, then reload.';
            warning = true;
        } else if (showGrant) {
            badge = 'Needs access';
            tone = 'warn';
            detail = 'Motion access has not been granted for this page yet.';
            warning = true;
        } else if (!status.running) {
            badge = 'Waiting';
            tone = 'waiting';
            detail = waiting;
        } else if (!status.hasSensorData) {
            badge = 'Waiting';
            tone = 'waiting';
            detail = 'Waiting for sensor readings.';
        } else if (status.recentring) {
            badge = 'Recentring';
            tone = 'active';
            detail = 'Easing back to centre.';
        } else {
            badge = 'Active';
            tone = 'active';
        }
    }

    // Runs once per animation frame while the sampler is live, so keep the
    // DOM untouched unless something actually changed.
    const key = `${badge}|${tone}|${detail}|${showGrant}|${showRecenter}`;
    if (key === lastParallaxStatusKey) return;
    lastParallaxStatusKey = key;

    setBadge($badge, badge, tone);
    setStatusDetail($detail, detail, warning, !!detail);
    $('#fe_parallax_grant').toggle(showGrant);
    $('#fe_parallax_recenter').toggle(showRecenter);
    $('#fe_parallax_actions').toggle(showGrant || showRecenter);
}

// =============================================================
//  Breathing (idle motion)
// =============================================================

/** Push the saved breathing values into the panel controls. */
function syncBreathingControls() {
    const b = getSettings().breathing;
    $('#fe_breathing_enabled').prop('checked', b.enabled);
    $('#fe_breathing_rate').val(b.rate);
    $('#fe_breathing_depth').val(b.depth);
    $('#fe_breathing_rise').val(b.rise);
    $('#fe_breathing_variation').val(b.variation);
    $('#fe_breathing_ignore_reduced_motion').prop('checked', b.ignoreReducedMotion);
    updateBreathingLabels();
    updateBreathingStatus();
}

function updateBreathingLabels() {
    const b = getSettings().breathing;
    $('#fe_breathing_rate_value').text(`${b.rate.toFixed(1)} /min`);
    $('#fe_breathing_depth_value').text(`${b.depth.toFixed(1)}%`);
    $('#fe_breathing_rise_value').text(`${b.rise.toFixed(1)}%`);
    $('#fe_breathing_variation_value').text(b.variation.toFixed(2));
}

/** True when the breathing setting is on and nothing blocks it. */
function breathingAllowed() {
    const s = getSettings();
    const b = s.breathing;
    if (!s.enabled || !b.enabled) return false;
    // Custom mode replaces the sprite with the user's own markup.
    if (s.displayMode === 'custom') return false;
    if (reducedMotionMedia.matches && !b.ignoreReducedMotion) return false;
    return b.depth > 0 || b.rise > 0;
}

/** True when the loop has a sprite to move. */
function shouldRunBreathing() {
    if (motionPaused || quickControls?.spriteHidden || !breathingAllowed()) return false;
    // The on-screen editor measures the sprite as it was placed, so leave the
    // breath out of it while the frame is open.
    if ($(`#${ADJUST_FRAME_ID}`).length) return false;

    const holder = $('#floating-expression-holder');
    if (!holder.length || holder.hasClass('fe-hidden')) return false;
    return !!holder.find('img.fe-sprite').not('.fe-sprite-leaving').attr('src');
}

/** Starts or stops the loop so it matches the current settings. */
function syncBreathing() {
    const wanted = shouldRunBreathing();
    const running = isBreathingRunning();

    if (wanted && !running) {
        startBreathing({
            params: () => getSettings().breathing,
            onFrame: applySpriteTransform,
        });
    } else if (!wanted && running) {
        stopBreathing();
    }

    updateBreathingStatus();
}

function onBreathingChanged() {
    updateBreathingLabels();
    syncBreathing();
}

function updateBreathingStatus() {
    const $badge = $('#fe_breathing_badge');
    const $detail = $('#fe_breathing_status');
    if (!$badge.length) return;

    const s = getSettings();
    const b = s.breathing;
    let badge = 'Off';
    let tone = 'muted';
    let detail = '';
    let warning = false;

    if (b.enabled) {
        if (s.displayMode === 'custom') {
            badge = 'Not used';
            tone = 'muted';
            detail = 'Custom HTML mode replaces the sprite.';
        } else if (b.depth <= 0 && b.rise <= 0) {
            badge = 'No effect';
            tone = 'warn';
            detail = 'Set a depth or a rise above zero to see it.';
            warning = true;
        } else if (reducedMotionMedia.matches && !b.ignoreReducedMotion) {
            badge = 'Paused';
            tone = 'warn';
            detail = 'Your system asks for reduced motion.';
            warning = true;
        } else if (!isBreathingRunning()) {
            badge = 'Waiting';
            tone = 'waiting';
            detail = 'Waiting for a sprite on screen.';
        } else {
            badge = 'Active';
            tone = 'active';
        }
    }

    setBadge($badge, badge, tone);
    setStatusDetail($detail, detail, warning, !!detail);
}

/**
 * Re-checks both of the effects that keep moving the sprite. They park and
 * restart on the same occasions: a different sprite, another display mode, or
 * the placement editor opening and closing.
 */
function syncSpriteMotion() {
    syncParallax();
    syncBreathing();
}

// =============================================================
//  Detection
// =============================================================

/**
 * Longest label accepted by the strict pass. Real labels are short
 * ("joy", "smile_sharp"), so anything longer is prose — a sign that
 * the match started inside reasoning text and ran on into the answer.
 */
const MAX_LABEL_LENGTH = 64;

/**
 * Pick the best expression candidate out of all matches.
 *
 * Ranked by, highest priority first:
 *   1. strict match beats permissive — a strict match cannot span
 *      lines or contain markup, so it cannot straddle two tags
 *   2. later in the text wins — reasoning comes first, the real
 *      answer comes last
 *   3. shorter content wins — a cross-spanning match drags body prose
 *      into the label, which never resolves to a sprite
 * @param {{label:string, index:number, length:number, strict:boolean}[]} candidates
 * @returns {string|null}
 */
function pickBestCandidate(candidates) {
    if (!candidates.length) return null;

    return candidates.reduce((best, c) => {
        if (best.strict !== c.strict) return best.strict ? best : c;
        if (best.index !== c.index) return best.index > c.index ? best : c;
        return best.length <= c.length ? best : c;
    }).label;
}

/**
 * Collect every `<tag>…</tag>` match in the text, strict first.
 * @param {string} text
 * @param {string} tagName
 * @returns {{label:string, index:number, length:number, strict:boolean}[]}
 */
function collectHtmlTagCandidates(text, tagName) {
    const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Strict: single-line, tag-free content. Surrounding newlines are
    // still fine because the whitespace sits outside the capture, so
    // `<expression>\nhappy\n</expression>` matches. A lone opening tag
    // mentioned in reasoning ("按照要求生成<expression>标签") cannot match
    // here, because the closing tag in the real answer is on a later line.
    const strict = new RegExp(`<${escapedTag}[^>]*>\\s*([^\\n\\r<>]{1,${MAX_LABEL_LENGTH}}?)\\s*</${escapedTag}>`, 'gi');

    // Permissive: the old dotAll behaviour, kept as a safety net for
    // labels containing markup. Strict candidates always outrank these.
    const permissive = new RegExp(`<${escapedTag}[^>]*>\\s*(.+?)\\s*</${escapedTag}>`, 'gis');

    return [strict, permissive].flatMap((regex, i) =>
        [...text.matchAll(regex)]
            .map(m => ({
                label: (m[1] || '').trim().toLowerCase(),
                index: m.index ?? 0,
                length: (m[1] || '').trim().length,
                strict: i === 0,
            }))
            .filter(c => c.label)
    );
}

/**
 * Detect expression label from message text.
 * @param {string} text  Raw message text (may contain HTML)
 * @returns {string|null} The extracted expression label, or null
 */
function detectExpression(text) {
    if (!text) return null;
    const s = getSettings();

    if (s.detectionMode === 'regex') {
        return detectByRegex(text, s.regexPattern);
    } else {
        return detectByHtmlTag(text, s.htmlTagName);
    }
}

/**
 * @param {string} text
 * @param {string} pattern
 * @returns {string|null}
 */
function detectByRegex(text, pattern) {
    try {
        const regex = new RegExp(pattern, 'gis');
        // Every match is a candidate — reasoning text can mention the
        // label before the real answer emits it.
        const candidates = [...text.matchAll(regex)]
            .map(m => ({
                label: (m[1] || '').trim().toLowerCase(),
                index: m.index ?? 0,
                length: (m[1] || '').trim().length,
                strict: true,
            }))
            .filter(c => c.label);
        return pickBestCandidate(candidates);
    } catch (e) {
        console.warn(`[${EXTENSION_NAME}] Invalid regex pattern:`, pattern, e);
    }
    return null;
}

/**
 * @param {string} text
 * @param {string} tagName
 * @returns {string|null}
 */
function detectByHtmlTag(text, tagName) {
    try {
        return pickBestCandidate(collectHtmlTagCandidates(text, tagName));
    } catch (e) {
        console.warn(`[${EXTENSION_NAME}] HTML tag detection error:`, e);
    }
    return null;
}

// =============================================================
//  Hide Tag — Regex Helper
// =============================================================

/**
 * Build a regex string for hiding expression tags, based on
 * the current detection mode settings. Users can copy this
 * and create a Regex script manually.
 * @returns {string}
 */
function buildHideTagRegex() {
    const s = getSettings();
    if (s.detectionMode === 'regex') {
        return s.regexPattern;
    } else {
        const escaped = s.htmlTagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Same shape as the strict detector: content stays on one line and
        // cannot contain markup. An empty-bodied tag is hidden too.
        return `<${escaped}[^>]*>\\s*[^\\n\\r<>]{0,${MAX_LABEL_LENGTH}}?\\s*<\\/${escaped}>`;
    }
}

// =============================================================
//  Sprite Resolution
// =============================================================

/**
 * Fetch the sprites list for a character folder from the server.
 * @param {string} folderName
 * @returns {Promise<{label: string, path: string}[] | null>} Null means the request failed.
 */
function fetchSpritesList(folderName, { refresh = false } = {}) {
    if (!refresh && spriteCache.has(folderName)) return spriteCache.get(folderName);

    const request = requestSpritesList(folderName).then(sprites => {
        if (!sprites?.length && spriteCache.get(folderName) === request) spriteCache.delete(folderName);
        return sprites;
    });
    spriteCache.set(folderName, request);
    return request;
}

async function requestSpritesList(folderName) {
    try {
        const resp = await fetch(`/api/sprites/get?name=${encodeURIComponent(folderName)}`, {
            headers: getRequestHeaders(),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const sprites = await resp.json();
        if (!Array.isArray(sprites)) throw new Error('Invalid sprite list');
        return sprites.filter(sprite => typeof sprite?.label === 'string' && typeof sprite.path === 'string' && sprite.path);
    } catch (e) {
        console.warn(`[${EXTENSION_NAME}] Could not read sprites for "${folderName}":`, e);
        return null;
    }
}

/**
 * Resolve the sprite folder name, honoring Character Expressions overrides.
 * @param {object|null} message
 * @returns {string|null}
 */
function resolveSpriteFolderName(message = null) {
    const context = getContext();
    const selectedPack = spritePacks?.selectedFolder(context);
    if (selectedPack) return selectedPack;
    if (context.characterId === undefined && !context.groupId) return null;

    let avatarPath = '';
    if (context.groupId && message) {
        avatarPath = message.original_avatar
            || context.characters.find(c => message.force_avatar && message.force_avatar.includes(encodeURIComponent(c.avatar)))?.avatar
            || '';
    } else {
        avatarPath = getCharaFilename() || '';
    }

    const avatarFileName = avatarPath.replace(/\.[^/.]+$/, '');
    if (!avatarFileName) return null;

    const expressionOverride = extension_settings.expressionOverrides?.find(e => e.name === avatarFileName);
    return expressionOverride?.path || avatarFileName;
}

// Keep a choice only until the stream finishes or the preloaded cue is displayed.
let spriteChoices = new WeakMap();

function findSprite(sprites, label, source) {
    if (!sprites?.length) return null;

    const match = sprites.find(s => s.label === label)
        ?? sprites.find(s => s.label.startsWith(label) || label.startsWith(s.label));
    if (!match) return null;
    if (getSettings().spriteSelection !== 'random') return match.path;

    // A prefix can match several expressions. Only vary the first matching label.
    const variants = sprites.filter(s => s.label === match.label);
    if (variants.length === 1) return match.path;
    const previous = spriteChoices.get(source);
    if (variants.includes(previous)) return previous.path;
    const choice = variants[Math.floor(Math.random() * variants.length)];
    if (source) spriteChoices.set(source, choice);
    return choice.path;
}

// =============================================================
//  Rendering
// =============================================================

/** Ensure the floating holder element exists in the DOM */
function ensureHolder() {
    if ($('#floating-expression-holder').length) return;

    const holder = $(`
        <div id="floating-expression-holder" class="fe-hidden">
            <div class="fe-drag-grabber" id="floating-expression-holderheader"></div>
            <img class="fe-sprite" src="" alt="" />
        </div>
    `);

    $('body').append(holder);
    holder.find('img.fe-sprite').on('load', updateAdjustFrame);
    initDrag(holder);
    initClickToggle(holder);
    applyDisplayMode();
    applyDefaultPosition();
}

/** Inject user custom CSS via <style> tag */
function applyCustomCSS() {
    let styleTag = $('#fe-custom-css-tag');
    if (!styleTag.length) {
        styleTag = $('<style id="fe-custom-css-tag"></style>');
        $('head').append(styleTag);
    }
    styleTag.text(getSettings().customCss);
}

/** Apply the correct display mode class + styles */
function applyDisplayMode() {
    const holder = $('#floating-expression-holder');
    if (!holder.length) return;

    const s = getSettings();
    const wasCustom = holder.hasClass('fe-custom');

    // Remove all mode classes
    for (const m of DISPLAY_MODES) {
        holder.removeClass(`fe-${m}`);
    }
    holder.addClass(`fe-${s.displayMode}`);

    // Reset inline styles that were set by previous mode
    holder.css({
        width: '',
        height: '',
        opacity: '',
        zIndex: '',
        background: '',
    });
    holder.find('img.fe-sprite').css('object-fit', '').each((_, img) => setMotionTransform(img, ''));
    if (wasCustom && s.displayMode !== 'custom') {
        $('#fe-custom-css-tag').remove();
        holder.find('.fe-custom-content').remove();
        holder.find('img.fe-sprite').attr({ src: currentImageSrc, alt: currentExpression || '' }).show();
    }

    // Apply mode-specific styles
    switch (s.displayMode) {
        case 'window':
            applyWindowStyles();
            break;
        case 'fullscreen':
            applyFullViewportStyles();
            break;
        case 'custom':
            applyCustomCSS();
            renderCurrentExpression();
            break;
    }
    refreshFullscreen();

    isOpacityToggled = false;

    if (!isFullscreen(s.displayMode)) {
        // Clear dragged state so default position kicks in
        holder.removeAttr('data-dragged');
        holder.removeClass('dragged');
        applyDefaultPosition();
    }

    syncSpriteMotion();
}

/** Apply window mode inline styles from settings */
function applyWindowStyles() {
    const holder = $('#floating-expression-holder');
    if (!holder.length) return;

    const w = getSettings().window;

    // Size
    let width, height;
    if (w.sizePreset === 'custom') {
        width = w.width;
        height = w.height;
    } else {
        const preset = WINDOW_PRESETS[w.sizePreset] || WINDOW_PRESETS.small;
        width = preset.width;
        height = preset.height;
    }

    const opacity = isOpacityToggled ? w.clickOpacity : w.opacity;

    holder.css({
        width: width + 'px',
        height: height + 'px',
        background: w.bgColor || 'rgba(30,30,30,0.6)',
        opacity: opacity,
        zIndex: w.zIndex,
    });

    holder.find('img.fe-sprite').css('object-fit', w.objectFit);
    applySpriteTransform();
}

/** Apply the active sprite appearance in either full-viewport layout. */
function applyFullViewportStyles() {
    const holder = $('#floating-expression-holder.fe-fullscreen');
    if (!holder.length) return;

    const settings = getSettings();
    const { objectFit, opacity } = getSpriteSettings(settings);
    holder.css('opacity', opacity);

    // Manual fit starts from a full-image (contain) base and then applies the
    // user transform on top, so the editor can compute the frame from that box.
    holder.find('img.fe-sprite').css('object-fit', objectFit === 'manual' ? 'contain' : objectFit);
    applySpriteTransform();
}

/**
 * Writes the sprite transform: the manual placement, the live parallax tilt
 * and the idle breath, whichever of them are on.
 *
 * The perspective lives inside the transform list on purpose. SillyTavern
 * puts a transform on <html>, and a transformed ancestor flattens any
 * perspective declared on a parent element.
 */
function applySpriteTransform() {
    const holder = $('#floating-expression-holder');
    if (!holder.length) return;

    const s = getSettings();
    const p = s.fullscreen.parallax;
    const sprite = getSpriteSettings(s);
    const manual = isFullscreen(s.displayMode) && sprite.objectFit === 'manual';
    const placement = manual || usesSeparateSprite(s) ? sprite.transform : DEFAULT_SETTINGS.fullscreen.transform;
    const { x, y, rotation, scale: baseScale } = placement;
    const tilt = isFullscreen(s.displayMode) ? getDisplayTilt(p) : null;
    const breath = getBreathingOffset();
    const parts = [];

    if (tilt?.source === 'motion') {
        // Keep the slide in screen coordinates, outside placement and lean.
        // Include edge zoom explicitly to retain the usual slide distance.
        const slide = p.maxShift * p.zoomCompensation;
        parts.push(`translate3d(${(-tilt.x * slide).toFixed(3)}vmin, ${(-tilt.y * slide).toFixed(3)}vmin, 0)`);
    }

    if (tilt) {
        parts.push(`perspective(${p.perspective}px)`);
    }

    if (manual || x || y || rotation) {
        parts.push(`translate(${x}vw, ${y}vh) rotate(${rotation}deg)`);
    }

    if (breath) {
        // The lift is a percent of the sprite, so it grows with whatever fit
        // is in use. Air taken in raises the body, hence the negative sign.
        parts.push(`translateY(${breath.rise.toFixed(3)}%)`);
    }

    const scale = baseScale * spriteZoom() * (breath ? breath.scale : 1);
    if (manual || Math.abs(scale - 1) > 1e-4) {
        parts.push(`scale(${scale.toFixed(4)})`);
    }

    if (tilt) {
        // The sprite leans with the device while drifting the other way.
        const { x, y } = tilt;
        if (tilt.source === 'pointer') {
            parts.push(`translate3d(${(-x * p.maxShift).toFixed(3)}vw, ${(-y * p.maxShift).toFixed(3)}vh, 0)`);
        }
        parts.push(`rotateX(${(y * p.maxAngle).toFixed(3)}deg) rotateY(${(x * p.maxAngle).toFixed(3)}deg)`);
    }

    const transform = parts.join(' ');
    holder.find('img.fe-sprite').each((_, img) => setMotionTransform(img, transform));
}

/** Set a sensible default position for windowed modes */
function applyDefaultPosition() {
    const holder = $('#floating-expression-holder');
    if (!holder.length || holder.is('.fe-fullscreen')) return;

    // Only set default position if not already dragged
    if (holder.attr('data-dragged') === 'true') return;

    const margin = 20;
    const w = holder.outerWidth() || 150;
    const left = window.innerWidth - w - margin;
    const top = margin;
    holder.css({ left: left + 'px', top: top + 'px' });
}

/**
 * Custom unified drag handler for both mouse and touch.
 * @param {JQuery} $holder
 */
function initDrag($holder) {
    const el = $holder[0];
    if (!el) return;

    let isDragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    function startDrag(clientX, clientY) {
        if ($holder.is('.fe-fullscreen')) return false;

        isDragging = true;
        startX = clientX;
        startY = clientY;
        origLeft = parseInt($holder.css('left')) || 0;
        origTop = parseInt($holder.css('top')) || 0;
        return true;
    }

    function moveDrag(clientX, clientY) {
        if (!isDragging) return;

        const dx = clientX - startX;
        const dy = clientY - startY;

        let newLeft = origLeft + dx;
        let newTop = origTop + dy;

        const w = $holder.outerWidth() || 0;
        const h = $holder.outerHeight() || 0;
        newLeft = Math.max(0, Math.min(newLeft, window.innerWidth - w));
        newTop = Math.max(0, Math.min(newTop, window.innerHeight - h));

        $holder.css({ left: newLeft + 'px', top: newTop + 'px' });
        $holder.attr('data-dragged', 'true');
        $holder.addClass('dragged');
    }

    function endDrag() {
        isDragging = false;
    }

    // Mouse
    el.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        if (startDrag(e.clientX, e.clientY)) {
            e.preventDefault();
        }
    });
    document.addEventListener('mousemove', function (e) {
        if (!isDragging) return;
        e.preventDefault();
        moveDrag(e.clientX, e.clientY);
    });
    document.addEventListener('mouseup', function () { endDrag(); });

    // Touch
    el.addEventListener('touchstart', function (e) {
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        if (startDrag(t.clientX, t.clientY)) e.preventDefault();
    }, { passive: false });
    el.addEventListener('touchmove', function (e) {
        if (!isDragging || e.touches.length !== 1) return;
        const t = e.touches[0];
        moveDrag(t.clientX, t.clientY);
        e.preventDefault();
    }, { passive: false });
    el.addEventListener('touchend', function () { endDrag(); });
}

/**
 * Click-to-toggle opacity handler for window mode.
 * @param {JQuery} $holder
 */
function initClickToggle($holder) {
    let dragMoved = false;
    let startPos = { x: 0, y: 0 };
    const DRAG_THRESHOLD = 5; // px — movement below this is a click

    $holder.on('mousedown touchstart', function (e) {
        const pos = e.touches ? e.touches[0] : e;
        startPos = { x: pos.clientX, y: pos.clientY };
        dragMoved = false;
    });

    $holder.on('mousemove touchmove', function (e) {
        if (dragMoved) return;
        const pos = e.touches ? e.touches[0] : e;
        const dist = Math.abs(pos.clientX - startPos.x) + Math.abs(pos.clientY - startPos.y);
        if (dist > DRAG_THRESHOLD) dragMoved = true;
    });

    $holder.on('mouseup touchend', function () {
        if (dragMoved) return; // was a drag, not a click

        const s = getSettings();
        if (s.displayMode !== 'window' || !s.window.clickToggle) return;

        isOpacityToggled = !isOpacityToggled;
        const opacity = isOpacityToggled ? s.window.clickOpacity : s.window.opacity;
        $holder.css('opacity', opacity);
    });
}

function showHolder() {
    // A sprite lookup started before closing the chat may finish on the welcome screen.
    if (isFullscreen(getSettings().displayMode) && !getContext().chatId) return;
    $('#floating-expression-holder').removeClass('fe-hidden');
    syncSpriteMotion();
}

function hideHolder() {
    $('#floating-expression-holder').addClass('fe-hidden');
    syncSpriteMotion();
}

/**
 * Set the sprite image with crossfade.
 * @param {string} imageSrc
 */
function setSprite(imageSrc) {
    const holder = $('#floating-expression-holder');
    if (!holder.length) return;

    if (currentImageSrc === imageSrc) return;

    if (getSettings().displayMode === 'custom') {
        renderCustomTemplate(imageSrc, currentExpression);
        currentImageSrc = imageSrc;
        return;
    }

    const img = holder.find('img.fe-sprite').not('.fe-sprite-leaving');

    // Crossfade
    const prevSrc = img.attr('src');
    const visible = !motionPaused && !holder.hasClass('fe-hidden');
    // Rapid switches can arrive before a fade ends. Keep only one outgoing
    // image and avoid writing its inline opacity on every animation frame.
    holder.find('.fe-sprite-leaving').each((_, image) => {
        setMotionTransform(image, '');
        image.getAnimations().forEach(animation => animation.cancel());
        image.remove();
    });
    if (visible && prevSrc && prevSrc !== imageSrc) {
        const clone = img.clone();
        clone.addClass('fe-sprite-leaving');
        holder.append(clone);
        // Cloning an image does not copy its animation. Match the incoming
        // sprite immediately, even when both motion loops are at rest.
        applySpriteTransform();
        clone[0].animate({ opacity: [1, 0] }, 250).onfinish = () => {
            setMotionTransform(clone[0], '');
            clone.remove();
        };
    }

    img.attr('src', imageSrc);
    img.attr('alt', currentExpression || '');
    if (visible && getSettings().readingMode) img[0].animate({ opacity: [0, 1] }, 250);
    currentImageSrc = imageSrc;
    // Also the moment the loop gets a sprite to move.
    syncSpriteMotion();
}

/**
 * Render the custom HTML template with variable substitution.
 * @param {string} imageSrc
 * @param {string|null} label
 */
function renderCustomTemplate(imageSrc, label) {
    const holder = $('#floating-expression-holder');
    if (!holder.length) return;

    const template = getSettings().customHtml || '';
    const html = template
        .replace(/\{\{imageSrc\}\}/g, imageSrc)
        .replace(/\{\{label\}\}/g, label || '');

    // Preserve drag grabber, replace custom content
    holder.find('.fe-custom-content').remove();
    holder.find('img.fe-sprite').hide();
    holder.append(`<div class="fe-custom-content">${html}</div>`);

    applyCustomCSS();
}

/** Re-render current expression (used when custom HTML changes) */
function renderCurrentExpression() {
    if (!currentExpression || !currentImageSrc) return;
    if (getSettings().displayMode === 'custom') {
        renderCustomTemplate(currentImageSrc, currentExpression);
    }
}

// =============================================================
//  Full-viewport manual placement editor
// =============================================================

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/** Wrap a rotation into (-180, 180]. */
function normalizeAngle(deg) {
    let a = deg % 360;
    if (a > 180) a -= 360;
    if (a <= -180) a += 360;
    return a;
}

/**
 * The box the sprite occupies before the transform, i.e. the "contain" box of
 * the viewport-sized <img>.
 * @param {HTMLImageElement} img
 * @returns {{width: number, height: number}|null}
 */
function getContainBox(img) {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return null;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (nw / nh > vw / vh) {
        return { width: vw, height: vw * nh / nw };
    }
    return { width: vh * nw / nh, height: vh };
}

/** Center of the transformed sprite, in viewport pixels. */
function getTransformCenter(t) {
    return {
        x: window.innerWidth * (0.5 + t.x / 100),
        y: window.innerHeight * (0.5 + t.y / 100),
    };
}

/** Push the saved transform values into the panel controls. */
function syncTransformControls() {
    const t = getSpriteSettings().transform;
    $('#fe_fs_scale').val(t.scale);
    $('#fe_fs_offset_x').val(t.x);
    $('#fe_fs_offset_y').val(t.y);
    $('#fe_fs_rotation').val(t.rotation);
    updateTransformLabels();
}

function updateTransformLabels() {
    const t = getSpriteSettings().transform;
    $('#fe_fs_scale_value').text(`${t.scale.toFixed(2)}×`);
    $('#fe_fs_offset_x_value').text(`${Number(t.x.toFixed(1))}vw`);
    $('#fe_fs_offset_y_value').text(`${Number(t.y.toFixed(1))}vh`);
    $('#fe_fs_rotation_value').text(`${Number(t.rotation.toFixed(1))}°`);
}

function startAdjusting() {
    if ($(`#${ADJUST_FRAME_ID}`).length) return;
    const settings = getSettings();
    if (!settings.enabled || !isFullscreen(settings.displayMode)
        || getSpriteSettings(settings).objectFit !== 'manual') return;
    if (quickControls?.spriteHidden) {
        toastr.warning('Show the character in Floating Expression quick controls before adjusting it.');
        return;
    }

    const holder = $('#floating-expression-holder:not(.fe-hidden)');
    const img = holder.find('img.fe-sprite').not('.fe-sprite-leaving')[0];
    if (!img || !getContainBox(img)) {
        toastr.warning('No sprite loaded yet. Send a message containing an expression first.');
        return;
    }

    const frame = $(`<div id="${ADJUST_FRAME_ID}"></div>`);
    for (const corner of ADJUST_HANDLES) {
        frame.append(`<span class="fe-adjust-handle" data-handle="${corner}"></span>`);
    }
    frame.append('<span class="fe-adjust-handle fe-adjust-rotate" data-handle="rotate"></span>');
    $('body').append(frame);
    holder.addClass('fe-adjusting');
    bindAdjustFrame(frame);

    // The editor measures the transform the sprite would have without the
    // parallax or the breath, so park both until the session is over.
    syncSpriteMotion();
    applySpriteTransform();

    // Own toolbar, pinned above everything: the settings panel can end up
    // underneath the sprite while adjusting, which would hide its buttons.
    const toolbar = $(`
        <div id="${ADJUST_TOOLBAR_ID}">
            <div class="fe-adjust-action fe-adjust-done"><i class="fa-solid fa-check"></i><span>Done</span></div>
            <div class="fe-adjust-action fe-adjust-reset"><i class="fa-solid fa-rotate-left"></i><span>Reset</span></div>
            <span class="fe-adjust-hint">Esc to finish</span>
        </div>
    `);
    toolbar.find('.fe-adjust-done').on('click', stopAdjusting);
    toolbar.find('.fe-adjust-reset').on('click', resetTransform);
    $('body').append(toolbar);

    updateAdjustFrame();
    hideNavPanels();

    $('#fe_fs_adjust_toggle').addClass('fe-active');
    $('#fe_fs_adjust_toggle span').text('Done');
}

function stopAdjusting() {
    const frame = $(`#${ADJUST_FRAME_ID}`);
    if (!frame.length) return;

    frame.remove();
    $(`#${ADJUST_TOOLBAR_ID}`).remove();
    $('#floating-expression-holder').removeClass('fe-adjusting');
    adjustState = null;
    restoreNavPanels();

    syncSpriteMotion();

    $('#fe_fs_adjust_toggle').removeClass('fe-active');
    $('#fe_fs_adjust_toggle span').text('Adjust on screen');
}

/** Put the transform back to its identity values. */
function resetTransform() {
    Object.assign(getSpriteSettings().transform, DEFAULT_SETTINGS.fullscreen.transform);
    applyFullViewportStyles();
    updateAdjustFrame();
    syncTransformControls();
    saveSettings();
}

/**
 * SillyTavern's nav panels are stacked above the sprite, so an open Extensions
 * panel covers the very thing being aligned. Hide whatever is open for the
 * duration of the session.
 *
 * The panels also get marked as pinned while hidden: SillyTavern autocloses
 * non-pinned drawers on any click that lands outside them, which would let the
 * canvas clicks drop the panel for good instead of restoring it on exit.
 */
function hideNavPanels() {
    hiddenNavPanels = $('.drawer-content.openDrawer').toArray().map(panel => ({
        panel,
        display: panel.style.display,
        pinned: panel.classList.contains('pinnedOpen'),
    }));

    for (const { panel } of hiddenNavPanels) {
        panel.classList.add('pinnedOpen');
        panel.style.display = 'none';
    }
}

function restoreNavPanels() {
    for (const { panel, display, pinned } of hiddenNavPanels) {
        panel.style.display = display;
        if (!pinned) {
            panel.classList.remove('pinnedOpen');
        }
    }
    hiddenNavPanels = [];
}

/**
 * Keep the editor frame in sync with the rendered sprite. The frame bakes the
 * scale into its own size, so its children (the handles) keep a constant
 * on-screen size.
 */
function updateAdjustFrame() {
    const frame = document.getElementById(ADJUST_FRAME_ID);
    if (!frame) return;

    const img = document.querySelector('#floating-expression-holder img.fe-sprite');
    const box = img && getContainBox(img);
    if (!box) {
        stopAdjusting();
        return;
    }

    const t = getSpriteSettings().transform;
    const width = box.width * t.scale;
    const height = box.height * t.scale;

    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    frame.style.left = `${(window.innerWidth - width) / 2}px`;
    frame.style.top = `${(window.innerHeight - height) / 2}px`;
    frame.style.transform = `translate(${t.x}vw, ${t.y}vh) rotate(${t.rotation}deg)`;
}

function bindAdjustFrame(frame) {
    frame.on('pointerdown', function (e) {
        const handle = $(e.target).data('handle');
        const mode = handle === 'rotate' ? 'rotate' : handle ? 'scale' : 'move';

        const t = getSpriteSettings().transform;
        const center = getTransformCenter(t);
        const dist = Math.hypot(e.clientX - center.x, e.clientY - center.y);
        if (mode === 'scale' && dist < 1) return;

        adjustState = {
            mode,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startDist: dist,
            startAngle: Math.atan2(e.clientY - center.y, e.clientX - center.x) * 180 / Math.PI,
            startTransform: { ...t },
            center,
        };

        e.target.setPointerCapture?.(e.pointerId);
        e.preventDefault();
    });

    frame.on('pointermove', function (e) {
        if (!adjustState || e.pointerId !== adjustState.pointerId) return;
        applyAdjustDrag(e);
        e.preventDefault();
    });

    frame.on('pointerup pointercancel', function (e) {
        if (!adjustState || e.pointerId !== adjustState.pointerId) return;
        adjustState = null;
        e.target.releasePointerCapture?.(e.pointerId);
    });
}

/**
 * Translate a pointer position into scale / offset / rotation. Scale and
 * rotation only depend on the distance and angle from the frame center, which
 * the rotation itself does not move.
 */
function applyAdjustDrag(e) {
    const t = getSpriteSettings().transform;
    const start = adjustState.startTransform;

    if (adjustState.mode === 'move') {
        t.x = clamp(start.x + (e.clientX - adjustState.startX) / window.innerWidth * 100,
            TRANSFORM_LIMITS.x.min, TRANSFORM_LIMITS.x.max);
        t.y = clamp(start.y + (e.clientY - adjustState.startY) / window.innerHeight * 100,
            TRANSFORM_LIMITS.y.min, TRANSFORM_LIMITS.y.max);
    } else if (adjustState.mode === 'scale') {
        const dist = Math.hypot(e.clientX - adjustState.center.x, e.clientY - adjustState.center.y);
        t.scale = clamp(start.scale * dist / adjustState.startDist,
            TRANSFORM_LIMITS.scale.min, TRANSFORM_LIMITS.scale.max);
    } else {
        const angle = Math.atan2(e.clientY - adjustState.center.y, e.clientX - adjustState.center.x) * 180 / Math.PI;
        t.rotation = normalizeAngle(start.rotation + angle - adjustState.startAngle);
    }

    applyFullViewportStyles();
    updateAdjustFrame();
    syncTransformControls();
    saveSettings();
}

// =============================================================
//  Message Processing
// =============================================================

/**
 * Core pipeline: detect expression → resolve sprite → render.
 * @param {string} text Message text
 * @param {object|null} message
 * @param {boolean} streaming
 */
async function processMessage(text, message = null, streaming = false) {
    const version = ++spriteRenderVersion;
    const s = getSettings();
    if (!s.enabled) return;

    const fallback = s.fallbackExpression?.trim().toLowerCase();
    let label = detectExpression(text) || fallback;

    if (!label) {
        spriteChoices.delete(message);
        hideHolder();
        currentExpression = null;
        currentImageSrc = '';
        return;
    }

    const folderName = resolveSpriteFolderName(message);
    const sprites = folderName ? await fetchSpritesList(folderName) : null;
    if (version !== spriteRenderVersion || !s.enabled) return;

    let imageSrc = findSprite(sprites, label, message);
    if (!imageSrc && fallback && label !== fallback) {
        imageSrc = findSprite(sprites, fallback, message);
        if (imageSrc) label = s.fallbackExpression;
    }
    if (!streaming) spriteChoices.delete(message);
    if (!imageSrc) {
        currentExpression = null;
        currentImageSrc = '';
        hideHolder();
        return;
    }

    currentExpression = label;
    ensureHolder();
    setSprite(imageSrc);
    showHolder();
}

function stopReading() {
    reader?.stop();
    reader = null;
    readingLoader.clear();
}

async function renderReadingCue(cue, neighbors) {
    const version = ++spriteRenderVersion;
    const sprite = cue && await readingLoader.load(cue);
    if (version !== spriteRenderVersion || !reader) return;
    spriteChoices.delete(cue);
    if (sprite) {
        currentExpression = sprite.label;
        ensureHolder();
        setSprite(sprite.path);
        showHolder();
    } else {
        currentExpression = null;
        currentImageSrc = '';
        hideHolder();
    }
    for (const neighbor of neighbors) void readingLoader.load(neighbor);
}

/** Get the last non-user message or follow the visible paragraph. */
function detectAndRenderFromLastMessage() {
    ++spriteRenderVersion;
    clearTimeout(streamDebounceTimer);
    if (getSettings().enabled && getSettings().readingMode) {
        if (reader) return reader.refresh();
        reader = createReader({
            getContext, getSettings, onCue: renderReadingCue, scenes: sceneBackground, paused: motionPaused,
        });
        reader.start();
        return;
    }
    if (reader) {
        stopReading();
        sceneBackground?.applyHistory();
    }
    const context = getContext();
    const lastMsg = context.chat?.slice().reverse().find(m =>
        !m.is_user && !m.is_system
    );

    if (!lastMsg && !spritePacks?.selectedFolder(context)) {
        hideHolder();
        return;
    }

    void processMessage(lastMsg?.mes || '', lastMsg);
}



// =============================================================
//  Event Handlers
// =============================================================

function onMessageReceived(messageId) {
    if (!getSettings().enabled) return;
    if (reader) return reader.onMessageReceived(messageId);

    const context = getContext();
    const message = context.chat[messageId];

    if (!message || message.is_user || message.is_system) return;

    if (message === context.chat.at(-1)) clearTimeout(streamDebounceTimer);
    processMessage(message.mes || '', message);
}

function onMessageUpdated(messageId) {
    if (reader) return reader.onMessageChanged(messageId);
    onMessageReceived(messageId);
}

function onMessageSwiped(messageId) {
    if (!getSettings().enabled) return;
    if (reader) {
        ++spriteRenderVersion;
        return reader.onMessageChanged(messageId);
    }
    detectAndRenderFromLastMessage();
}

/**
 * Debounced handler for streaming tokens.
 * Reads the latest assistant message and processes it.
 */
function onStreamTokenReceived() {
    if (!getSettings().enabled) return;
    if (reader) return reader.setStreaming(true);

    if (!getSettings().streamDetection) return;

    clearTimeout(streamDebounceTimer);
    streamDebounceTimer = setTimeout(() => {
        const context = getContext();
        if (!context.chat || !context.chat.length) return;

        // During streaming, the last message is the one being generated
        const lastMsg = context.chat[context.chat.length - 1];
        if (!lastMsg || lastMsg.is_user || lastMsg.is_system) return;

        processMessage(lastMsg.mes || '', lastMsg, true);
    }, getSettings().streamDebounceMs);
}

function onChatChanged() {
    stopReading();
    ++spriteRenderVersion;
    clearTimeout(streamDebounceTimer);
    quickControls?.onChatChanged();
    spritePacks?.onChatChanged();
    stopAdjusting();
    spriteCache.clear();
    currentExpression = null;
    currentImageSrc = '';
    isOpacityToggled = false;
    refreshFullscreen();
    hideHolder();

    if (!getSettings().enabled) return;

    detectAndRenderFromLastMessage();
    void promptForMotionAccess();
}

// =============================================================
//  Initialization
// =============================================================

jQuery(async () => {
    // 1. Settings
    initSettings();

    // 2. Load settings HTML
    const settingsHtml = await $.get(`${FOLDER_PATH}/settings.html`);
    $('#extensions_settings2').append(settingsHtml);

    // 3. Populate UI
    loadSettingsUI();
    bindSettingsListeners();

    // 4. Create the quick controls and scene layers
    quickControls = initQuickControls({
        getSettings,
        saveSettings,
        onVisibilityChange() {
            if (quickControls?.spriteHidden) stopAdjusting();
            syncSpriteMotion();
            applySpriteTransform();
        },
    });
    const readingSettings = setupReadingSettings({
        getSettings, setBadge, save: saveSettings, onChange: detectAndRenderFromLastMessage,
    });
    spritePacks = initSpritePacks({
        getContext, getSettings, fetchSpritesList,
        saveSettings() {
            saveSettings();
            readingSettings.sync();
        },
        onSelectionChanged: detectAndRenderFromLastMessage,
        quickSelect: quickControls?.spritePackSelect,
    });
    ensureHolder();
    sceneBackground = initSceneBackground({
        getSettings,
        saveSettings,
        getContext,
        getRequestHeaders,
        onLayerChanged: syncParallax,
        refreshReader: () => reader?.refresh(),
        setPrompt: (value, filter = null) => {
            setExtensionPrompt(`${EXTENSION_NAME}-scene`, value, extension_prompt_types.IN_CHAT, 0, false, undefined, filter);
        },
    });

    // 5. Bind events
    observeMotionVisibility(paused => {
        motionPaused = paused;
        motionTrace?.mark(paused ? 'pause' : 'resume');
        if (reader && paused) ++spriteRenderVersion;
        reader?.setPaused(paused);
        syncSpriteMotion();
    });
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    eventSource.on(event_types.MESSAGE_UPDATED, onMessageUpdated);
    eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    eventSource.on(event_types.MESSAGE_DELETED, () => reader?.onMessageChanged());
    const endReadingStream = () => reader?.setStreaming(false);
    eventSource.on(event_types.GENERATION_STOPPED, endReadingStream);
    eventSource.on(event_types.GENERATION_ENDED, endReadingStream);
    eventSource.on(event_types.CHAT_CHANGED, sceneBackground.onChatChanged);
    eventSource.on(event_types.MESSAGE_RECEIVED, sceneBackground.onMessageReceived);
    eventSource.on(event_types.MESSAGE_UPDATED, sceneBackground.onMessageChanged);
    eventSource.on(event_types.MESSAGE_SWIPED, sceneBackground.onMessageChanged);
    eventSource.on(event_types.MESSAGE_DELETED, sceneBackground.applyHistory);
    eventSource.on(event_types.STREAM_TOKEN_RECEIVED, sceneBackground.onStreamToken);
    eventSource.on(event_types.GENERATION_STOPPED, sceneBackground.onGenerationStopped);
    eventSource.on(event_types.GENERATION_STARTED, sceneBackground.beforeGeneration);
    if (event_types.GENERATION_AFTER_COMMANDS) {
        eventSource.on(event_types.GENERATION_AFTER_COMMANDS, sceneBackground.onGeneration);
    } else {
        eventSource.on(event_types.GENERATION_STARTED, sceneBackground.onGeneration);
    }
    eventSource.on(event_types.CHARACTER_EDITED, () => {
        spriteCache.clear();
        readingLoader.clear();
        detectAndRenderFromLastMessage();
    });

    // 6. Resize handler
    window.addEventListener('resize', () => {
        applyDefaultPosition();
        updateAdjustFrame();
    });

    // 7. Leave the on-screen editor with Escape
    $(document).on('keydown', function (e) {
        if (e.key === 'Escape') {
            stopAdjusting();
        }
    });

    // 8. Process existing chat
    detectAndRenderFromLastMessage();

    // A chat restored on startup may have loaded before the events were bound.
    if (getContext().chat?.length) {
        void promptForMotionAccess();
    }

    console.log(`[${EXTENSION_NAME}] Extension loaded.`);
});
