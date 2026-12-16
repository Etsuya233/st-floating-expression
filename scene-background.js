import { setMotionTransform } from './motion-rendering.js';

const FILENAME_PLACEHOLDER = '{{filename}}';
const DEFAULT_PATTERN = '\\[scene[：:]\\s*([^\\]\\r\\n]+?)\\s*\\]';
const DEFAULT_EXAMPLE = `[scene：${FILENAME_PLACEHOLDER}]`;

export const DEFAULT_SCENE_RULE = {
    mode: 'regex',
    pattern: DEFAULT_PATTERN,
    tag: 'scene',
    example: '',
};

export function formatSceneExample(example, filename) {
    return example.replaceAll(FILENAME_PLACEHOLDER, () => filename);
}

export function compileSceneRule(rule, knownFilenames = []) {
    const errors = {};
    if (rule.mode === 'html_tag') {
        const tag = rule.tag.trim();
        if (!/^[a-z][a-z\d-]*$/i.test(tag)) {
            errors.tag = 'Enter an HTML tag name, such as scene.';
            return { regex: null, example: '', errors };
        }
        return {
            regex: new RegExp(`<${tag}\\b(?:\\s+[^>]*)?>([^<>]*?)<\\/${tag}\\s*>`, 'gi'),
            example: `<${tag}>${FILENAME_PLACEHOLDER}</${tag}>`,
            errors,
        };
    }

    const pattern = rule.pattern.trim();
    const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(pattern);
    const source = literal?.[1] ?? pattern;
    const flags = literal?.[2] ?? '';
    let regex;
    try {
        regex = new RegExp(source, flags);
    } catch {
        errors.pattern = 'Enter a valid JavaScript regular expression.';
        return { regex: null, example: '', errors };
    }

    // The empty alternative always matches and lets JS report every capture,
    // including named groups and groups inside branches that did not match.
    if (new RegExp(`(?:${regex.source})|`, regex.flags).exec('').length < 2) {
        errors.pattern = 'Capture the full filename in the first group.';
        return { regex: null, example: '', errors };
    }
    // Search the full message for tags even when a pasted literal is sticky.
    regex = new RegExp(regex.source, regex.flags.replace(/g|y/g, '') + 'g');

    const example = pattern === DEFAULT_PATTERN ? DEFAULT_EXAMPLE : rule.example.trim();
    const samples = [
        ...knownFilenames,
        '走廊 2.png', '走廊.png', '走廊.webp', 'Hallway.png', 'hallway.webp',
        'hallway.jpg', 'room.jpeg', 'Hallway', 'hallway', 'room_01.png', '01.png',
    ];
    const validationFilename = samples.find(sample => extractSceneTags(formatSceneExample(example, sample), regex).at(-1) === sample);
    if (!example.includes(FILENAME_PLACEHOLDER)) {
        errors.example = `Include ${FILENAME_PLACEHOLDER} in the output example.`;
    } else if (!validationFilename) {
        errors.example = 'The rule must extract the full filename from this example.';
    }
    return { regex, example, errors, validationFilename };
}

export function extractSceneTags(text, regex) {
    return Array.from(text.matchAll(regex), match => match[1]?.trim()).filter(Boolean);
}

export function matchSceneFilename(value, filenames) {
    if (filenames.includes(value)) return { status: 'match', filename: value };

    const candidates = filenames.filter(filename => {
        const extensionStart = filename.lastIndexOf('.');
        return extensionStart > 0 && filename.slice(0, extensionStart) === value;
    });
    if (candidates.length === 1) return { status: 'match', filename: candidates[0] };
    return { status: candidates.length > 1 ? 'ambiguous' : 'missing' };
}

export function findMessageScene(text, regex, filenames) {
    let scene = null;
    for (const match of text.matchAll(regex)) {
        const value = match[1]?.trim();
        if (value) scene = matchSceneFilename(value, filenames).filename ?? scene;
    }
    return scene;
}

export function findHistoryScene(chat, regex, filenames, readText = message => message.mes) {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message.is_user || message.is_system) continue;
        // ST keeps the selected candidate's raw, editable text in `mes`.
        const scene = findMessageScene(readText(message) ?? '', regex, filenames);
        if (scene) return scene;
    }
    return null;
}

export function parseSceneCatalog(folderData, imageData) {
    if (!Array.isArray(folderData?.folders) || !folderData.imageFolderMap
        || typeof folderData.imageFolderMap !== 'object' || Array.isArray(folderData.imageFolderMap)
        || !Array.isArray(imageData?.images)) {
        throw new Error('Invalid background catalog');
    }
    const folders = folderData.folders
        .filter(folder => typeof folder?.id === 'string' && typeof folder.name === 'string')
        .map(({ id, name }) => ({ id, name, filenames: [] }));
    const foldersById = new Map(folders.map(folder => [folder.id, folder]));
    for (const image of imageData.images) {
        const filename = image?.filename;
        if (typeof filename !== 'string' || image.isAnimated || /[/\\]/.test(filename)
            || !/\.(?:apng|avif|bmp|gif|heic|heif|ico|jpe?g|jxl|png|svg|webp)$/i.test(filename)) continue;
        if (!Object.hasOwn(folderData.imageFolderMap, filename)) continue;
        const memberships = folderData.imageFolderMap[filename];
        if (!Array.isArray(memberships)) continue;
        for (const id of new Set(memberships)) {
            const folder = foldersById.get(id);
            if (folder && !folder.filenames.includes(filename)) folder.filenames.push(filename);
        }
    }
    return folders;
}

const METADATA_KEY = 'st-floating-expression-scene-folder';
const MAX_PARALLAX_DRIFT = 48; // Percent of the scene viewport, per axis.
const MISSING_CATALOG = {
    404: 'unsupported',
    405: 'unsupported',
    501: 'unsupported',
};

async function readCatalog(getRequestHeaders) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const post = route => fetch(`/api/backgrounds/${route}`, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: '{}',
        signal: controller.signal,
    });
    try {
        const folderResponse = await post('folders');
        if (!folderResponse.ok) {
            return { status: MISSING_CATALOG[folderResponse.status] ?? 'failed', folders: [] };
        }
        const folderData = await folderResponse.json();
        const imageResponse = await post('all');
        if (!imageResponse.ok) return { status: 'failed', folders: [] };
        return { status: 'ready', folders: parseSceneCatalog(folderData, await imageResponse.json()) };
    } catch (error) {
        console.warn('[Floating Expression] Could not read background folders.', error);
        return { status: 'failed', folders: [] };
    } finally {
        clearTimeout(timeout);
    }
}

export function initSceneBackground({ getSettings, saveSettings, getContext, getRequestHeaders, setPrompt, onLayerChanged, refreshReader }) {
    const controls = id => $(`#fe_scene_${id}`);
    const $panel = $('#fe_settings_panel');
    const drawer = $panel.closest('.inline-drawer')[0];
    const extensionsDrawer = document.getElementById('rm_extensions_block');
    let catalog = { status: 'idle', folders: [] };
    let catalogRequest = null;
    let catalogRetryTimer;
    let selectedTab = 'expression';
    let preview = null;
    let layer = null;
    let shownFilename = null;
    let pendingFilename = null;
    let failedFilename = null;
    let imageVersion = 0;
    let promptVersion = 0;
    let generationType = null;
    let draftMessage = null;
    let continuationText = '';
    let stoppedDrafts = new WeakMap();
    const savedRule = getSettings().sceneBackground.rule;
    let activeRule = compileSceneRule(savedRule, savedRule.validationFilename ? [savedRule.validationFilename] : []);
    if (Object.keys(activeRule.errors).length) activeRule = compileSceneRule(DEFAULT_SCENE_RULE);

    const hasChat = () => !!getContext().chatId;
    const boundId = () => getContext().chatMetadata?.[METADATA_KEY] ?? '';
    const boundFolder = () => catalog.folders.find(folder => folder.id === boundId());
    const filenames = () => boundFolder()?.filenames ?? [];
    const fullscreen = () => getSettings().displayMode === 'fullscreen';
    const canRender = () => fullscreen() && hasChat() && getSettings().enabled
        && getSettings().sceneBackground.enabled;
    const canUseFolder = () => canRender() && filenames().length > 0;
    const canOpenScene = () => selectedTab === 'scene' && $panel.is(':visible');

    function promptFilenames() {
        return filenames().filter(filename =>
            extractSceneTags(formatSceneExample(activeRule.example, filename), activeRule.regex).at(-1) === filename,
        );
    }

    function showLoadError(filename) {
        failedFilename = filename;
        controls('load_error').text(filename ? `Could not load “${filename}”.` : '');
    }

    function removeLayer() {
        const previousLayer = layer;
        previousLayer?.parentElement?.remove();
        layer = null;
        shownFilename = pendingFilename = null;
        imageVersion++;
        showLoadError(null);
        if (previousLayer) onLayerChanged();
    }

    function setParallax(tilt, drift, intensity) {
        if (!layer) return;
        if (!tilt || drift <= 0 || intensity <= 0) {
            setMotionTransform(layer, '');
            return;
        }

        // Reserve space for spring overshoot without changing the crop during motion.
        const limit = Math.min(MAX_PARALLAX_DRIFT, drift * intensity * 1.25);
        // Clamp against the layer's own size, including when dvh differs from vh.
        const xUnit = tilt.source === 'motion' ? 'vmin' : 'vw';
        const yUnit = tilt.source === 'motion' ? 'vmin' : 'vh';
        const x = `clamp(${-limit}%, ${-tilt.x * drift}${xUnit}, ${limit}%)`;
        const y = `clamp(${-limit}%, ${-tilt.y * drift}${yUnit}, ${limit}%)`;
        // A centred scale supplies half the extra width and height on each side.
        const scale = 1 + (2 * limit + 0.4) / 100;
        setMotionTransform(layer, `translate3d(${x}, ${y}, 0) scale(${scale})`);
    }

    function showFilename(filename) {
        if (!filename) {
            removeLayer();
            return;
        }
        if (filename === pendingFilename) return;
        const version = ++imageVersion;
        pendingFilename = null;
        if (filename === shownFilename) {
            showLoadError(null);
            return;
        }
        if (filename === failedFilename) return;
        pendingFilename = filename;
        showLoadError(null);
        const image = new Image();
        image.className = 'fe-scene-image';
        image.alt = '';
        image.src = `backgrounds/${encodeURIComponent(filename)}`;
        void image.decode().then(() => {
            if (version !== imageVersion) return;
            pendingFilename = null;
            if (!layer) {
                const viewport = document.createElement('div');
                viewport.className = 'fe-scene-layer';
                viewport.setAttribute('aria-hidden', 'true');
                layer = document.createElement('div');
                layer.className = 'fe-scene-motion';
                viewport.append(layer);
                const hostBackground = document.getElementById('bg1');
                if (hostBackground) hostBackground.after(viewport);
                else document.body.prepend(viewport);
                onLayerChanged();
            }
            const previousImages = Array.from(layer.children);
            layer.append(image);
            // Give the browser a chance to resolve the initial opacity before fading in.
            image.getBoundingClientRect();
            image.classList.add('fe-scene-image-visible');
            // Also clean up when transitions are disabled or interrupted.
            setTimeout(() => {
                for (const previousImage of previousImages) previousImage.remove();
            }, 300);
            shownFilename = filename;
        }, () => {
            if (version !== imageVersion) return;
            pendingFilename = null;
            showLoadError(filename);
        });
    }

    function sceneText(message) {
        if (message === draftMessage) return continuationText;
        return stoppedDrafts.get(message) ?? message.mes ?? '';
    }

    function readingRules() {
        if (!canUseFolder()) return null;
        return { regex: activeRule.regex, filenames: filenames(), sceneText };
    }

    function showReadingScene(filename) {
        if (getSettings().readingMode && canUseFolder() && !preview) showFilename(filename);
    }

    function applyHistory() {
        if (!canUseFolder()) {
            removeLayer();
            if (getSettings().readingMode) refreshReader();
        } else if (preview) {
            showFilename(preview);
        } else if (getSettings().readingMode) {
            // The reader owns the position, even when the catalog arrives late.
            refreshReader();
        } else {
            showFilename(findHistoryScene(getContext().chat, activeRule.regex, filenames(), sceneText));
        }
    }

    async function refreshCatalog(allowRetry = true) {
        if (catalogRequest) return catalogRequest;
        if (!hasChat()) return;
        clearTimeout(catalogRetryTimer);
        const request = readCatalog(getRequestHeaders);
        catalogRequest = request;
        renderAssets();
        const result = await request;
        if (catalogRequest !== request) return;
        catalogRequest = null;
        catalog = result;
        if (preview && !filenames().includes(preview)) preview = null;
        if (shownFilename && !filenames().includes(shownFilename)) removeLayer();
        if (!canUseFolder()) setPrompt('');
        applyHistory();
        renderAssets();
        if (allowRetry && catalog.status === 'failed' && canRender() && boundId()) {
            catalogRetryTimer = setTimeout(() => {
                if (canRender() && boundId()) void refreshCatalog(false);
            }, 1000);
        }
    }

    function restoreMessageScene() {
        if (canRender() && boundId() && ['idle', 'failed'].includes(catalog.status)) {
            void refreshCatalog();
            return;
        }
        applyHistory();
    }

    function renderAssets() {
        const $folder = controls('folder');
        const $gallery = controls('gallery');
        const folder = boundFolder();
        const id = boundId();
        $folder.empty().append(new Option('Select a folder', ''));
        for (const entry of catalog.folders) $folder.append(new Option(entry.name, entry.id));
        if (id && !folder) $folder.append(new Option('Unavailable folder', id));
        $folder.val(id).prop('disabled', !hasChat() || catalog.status !== 'ready');
        controls('unbind').prop('disabled', !hasChat() || !id);
        controls('exit_preview').prop('hidden', !preview);
        controls('fullscreen_hint').prop('hidden', fullscreen());

        let status = '';
        if (!hasChat()) status = 'Open a chat to select a background folder.';
        else if (catalogRequest && catalog.status === 'idle') status = 'Loading background folders…';
        else if (catalog.status === 'unsupported') status = 'This SillyTavern version does not support background folders.';
        else if (catalog.status === 'failed') status = 'Could not read background folders. Reopen this page to retry.';
        else if (id && !folder && catalog.status === 'ready') status = 'The linked folder was deleted. Select another folder.';
        else if (folder) status = folder.filenames.length
            ? `${folder.name} · ${folder.filenames.length} available`
            : `${folder.name} · No available static images`;
        else if (catalog.status === 'ready') status = catalog.folders.length
            ? 'Select a global background folder for this chat.'
            : 'Create a folder in SillyTavern’s global background gallery.';
        const supportedNames = promptFilenames();
        controls('copy_names').prop('disabled', !supportedNames.length);
        if (folder?.filenames.length && !supportedNames.length) {
            status += ' The saved rule’s output example cannot reproduce any filename in this folder. Update the rule to enable scene instructions.';
        }
        controls('folder_status').text(status);

        const files = filenames();
        const thumbnails = controls('thumbnails').prop('hidden', !files.length)[0];
        if (thumbnails.open) renderThumbnails($gallery, files);
        else if (!files.length) $gallery.empty();
        validateDraft();
    }

    function renderThumbnails($gallery, files) {
        if ($gallery.children().length !== files.length || Array.from($gallery.children()).some(
            (button, index) => button.dataset.filename !== files[index],
        )) {
            $gallery.empty();
            for (const filename of files) {
                const image = new Image();
                image.loading = 'lazy';
                image.alt = '';
                image.addEventListener('error', () => {
                    image.src = `backgrounds/${encodeURIComponent(filename)}`;
                }, { once: true });
                image.src = `/thumbnail?type=bg&file=${encodeURIComponent(filename)}`;
                const label = document.createElement('span');
                label.textContent = filename;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'fe-thumbnail';
                button.dataset.filename = filename;
                button.append(image, label);
                $gallery.append(button);
            }
        }
        $gallery.children().each(function () {
            this.disabled = !canRender();
            this.setAttribute('aria-pressed', String(this.dataset.filename === preview));
        });
    }

    function endPreview() {
        if (!preview) return;
        preview = null;
        applyHistory();
        renderAssets();
    }

    function onChatChanged() {
        clearTimeout(catalogRetryTimer);
        promptVersion++;
        setPrompt('');
        catalogRequest = null;
        catalog = { status: 'idle', folders: [] };
        preview = null;
        draftMessage = null;
        stoppedDrafts = new WeakMap();
        continuationText = '';
        removeLayer();
        renderAssets();
        if (canOpenScene() || (canRender() && boundId())) void refreshCatalog();
    }

    function onSettingsChanged() {
        if (!canRender()) {
            preview = null;
            removeLayer();
            setPrompt('');
        }
        applyHistory();
        renderAssets();
        if (canRender() && boundId() && catalog.status === 'idle') void refreshCatalog();
    }

    function selectFolder(id) {
        const context = getContext();
        if (!context.chatId || !context.chatMetadata || id === boundId()) return;
        if (id && !catalog.folders.some(folder => folder.id === id)) return;
        setPrompt('');
        if (id) context.chatMetadata[METADATA_KEY] = id;
        else delete context.chatMetadata[METADATA_KEY];
        void context.saveMetadata();
        preview = null;
        removeLayer();
        applyHistory();
        renderAssets();
    }

    function beforeGeneration() {
        promptVersion++;
        setPrompt('');
    }

    async function onGeneration(type, _options, dryRun) {
        if (!dryRun) {
            generationType = type;
            draftMessage = null;
            continuationText = type === 'continue' ? getContext().chat.at(-1)?.mes ?? '' : '';
        }
        if (!canRender() || !boundId() || type === 'impersonate' || type === 'quiet') return;
        const version = promptVersion;
        const folderId = boundId();
        await refreshCatalog();
        if (version !== promptVersion || folderId !== boundId() || !canUseFolder()) return;
        const files = promptFilenames();
        if (!files.length) return;
        const example = formatSceneExample(activeRule.example, files[0]);
        const names = files.map(filename => JSON.stringify(filename)).join(', ');
        setPrompt(`Available scene backgrounds: ${names}. When establishing the initial location or changing to a new location, end the reply with one scene tag containing a full filename from this list, including its extension. Example: ${example}. Omit the tag while the scene stays the same.`,
            () => version === promptVersion && folderId === boundId() && canUseFolder());
    }

    function onStreamToken() {
        if (generationType !== 'impersonate' && generationType !== 'quiet') {
            const { chat, streamingProcessor } = getContext();
            const message = chat[streamingProcessor?.messageId] ?? chat.at(-1);
            if (message && !message.is_user && !message.is_system) draftMessage ??= message;
        }
    }

    function onGenerationStopped() {
        if (draftMessage) stoppedDrafts.set(draftMessage, continuationText);
        draftMessage = null;
        beforeGeneration();
        applyHistory();
    }

    function onMessageReceived(messageId) {
        const { chat, streamingProcessor } = getContext();
        const message = chat[messageId];
        if (!message || message.is_user || message.is_system) return;
        if (streamingProcessor?.messageId === Number(messageId) && streamingProcessor.abortController?.signal.aborted) {
            stoppedDrafts.set(message, continuationText);
        } else {
            stoppedDrafts.delete(message);
        }
        if (message === draftMessage) draftMessage = null;
        restoreMessageScene();
    }

    function onMessageChanged(messageId) {
        stoppedDrafts.delete(getContext().chat[messageId]);
        restoreMessageScene();
    }

    function validateDraft() {
        const rule = {
            mode: controls('mode').val(),
            pattern: controls('regex').val() ?? '',
            tag: controls('tag').val() ?? '',
            example: controls('example').val() ?? '',
        };
        const html = rule.mode === 'html_tag';
        const autoExample = html || rule.pattern.trim() === DEFAULT_PATTERN;
        controls('regex_settings').prop('hidden', html);
        controls('html_settings').prop('hidden', !html);
        const $example = controls('example');
        // Keep a custom template available when toggling the editor mode.
        if (!$example.prop('readOnly') && autoExample) $example.data('custom-example', rule.example);
        if ($example.prop('readOnly') && !autoExample) {
            rule.example = $example.data('custom-example') ?? '';
            $example.val(rule.example);
        }
        const input = controls('test_input').val();
        const { regex } = compileSceneRule(rule);
        const testValues = input && regex ? extractSceneTags(input, regex) : [];
        const compiled = compileSceneRule(rule, [...filenames(), ...testValues]);
        $example.prop('readOnly', autoExample);
        if (autoExample) $example.val(formatSceneExample(compiled.example, filenames()[0] ?? '走廊.png'));
        for (const [field, error] of [['regex', 'pattern'], ['tag', 'tag'], ['example', 'example']]) {
            controls(field).attr('aria-invalid', String(!!compiled.errors[error]));
            controls(`${field}_error`).text(compiled.errors[error] ?? '');
        }

        let result = '';
        if (Object.keys(compiled.errors).length) result = 'The rule is invalid.';
        else if (input) {
            const tags = extractSceneTags(input, compiled.regex);
            result = tags.length ? tags.map(tag => {
                const match = matchSceneFilename(tag, filenames());
                if (match.status === 'match') return `${tag} → ${match.filename}`;
                if (match.status === 'ambiguous') return `${tag} → Ambiguous filename. Include the extension.`;
                return `${tag} → File not found in the selected folder.`;
            }).join('\n') : 'No scene tag found.';
        }
        controls('test_result').text(result);
        return { rule, compiled };
    }

    function openTab(tab) {
        selectedTab = tab;
        for (const name of ['expression', 'scene']) {
            const selected = name === tab;
            $(`#fe_${name}_tab`).attr({ 'aria-selected': String(selected), tabindex: selected ? 0 : -1 });
            $(`#fe_${name}_panel`).prop('hidden', !selected);
        }
        if (tab === 'scene') void refreshCatalog();
        else endPreview();
    }

    const saved = getSettings().sceneBackground.rule;
    controls('enabled').prop('checked', getSettings().sceneBackground.enabled).on('change', function () {
        getSettings().sceneBackground.enabled = this.checked;
        saveSettings();
        onSettingsChanged();
    });
    controls('mode').val(saved.mode);
    controls('regex').val(saved.pattern);
    controls('tag').val(saved.tag);
    controls('example').val(saved.example).data('custom-example', saved.example);
    controls('mode').add(controls('regex')).add(controls('tag')).add(controls('example'))
        .add(controls('test_input')).on('input change', validateDraft);
    controls('test').on('click', validateDraft);
    controls('save_rule').on('click', () => {
        const { rule, compiled } = validateDraft();
        if (Object.keys(compiled.errors).length) return;
        rule.example = controls('example').prop('readOnly')
            ? controls('example').data('custom-example') ?? ''
            : rule.example;
        rule.validationFilename = compiled.validationFilename ?? '';
        getSettings().sceneBackground.rule = rule;
        activeRule = compiled;
        saveSettings();
        setPrompt('');
        applyHistory();
        renderAssets();
        toastr.success('Scene rule saved.');
    });
    controls('copy_regex').on('click', async () => {
        const { compiled } = validateDraft();
        if (Object.keys(compiled.errors).length) return;
        const pattern = compiled.regex.toString();
        try {
            await navigator.clipboard.writeText(pattern);
            toastr.success('Scene tag regex copied.');
        } catch {
            window.prompt('Copy this regex:', pattern);
        }
    });
    controls('fullscreen').on('click', () => {
        $('input[name="fe_display_mode"][value="fullscreen"]').prop('checked', true).trigger('change');
    });
    controls('folder').on('change', function () { selectFolder(this.value); });
    controls('copy_names').on('click', async function () {
        const names = promptFilenames().join(',');
        if (!names) return;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(names);
                toastr.success('Background names copied.');
                return;
            } catch {
                // A browser may expose the API but deny clipboard permission.
            }
        }
        // Plain HTTP on a LAN does not expose navigator.clipboard.
        const field = document.createElement('textarea');
        field.value = names;
        field.readOnly = true;
        field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
        document.body.append(field);
        let copied = false;
        try {
            field.focus({ preventScroll: true });
            field.select();
            copied = document.execCommand('copy');
        } catch {
            // Browsers that disable both APIs still allow manual copying.
        } finally {
            field.remove();
            this.focus({ preventScroll: true });
        }
        if (copied) toastr.success('Background names copied.');
        else window.prompt('Copy the background names:', names);
    });
    controls('unbind').on('click', () => selectFolder(''));
    controls('exit_preview').on('click', endPreview);
    controls('thumbnails').on('toggle', function () {
        if (this.open) renderThumbnails(controls('gallery'), filenames());
    });
    controls('gallery').on('click', '.fe-thumbnail', function () {
        if (!canUseFolder() || !filenames().includes(this.dataset.filename)) return;
        preview = this.dataset.filename;
        showLoadError(null);
        applyHistory();
        renderAssets();
    });

    $('#fe_expression_tab, #fe_scene_tab').on('click', function () {
        openTab(this.id === 'fe_scene_tab' ? 'scene' : 'expression');
    }).on('keydown', function (event) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' || (event.key !== 'End' && selectedTab === 'scene')
            ? 'expression' : 'scene';
        openTab(next);
        document.getElementById(`fe_${next}_tab`)?.focus();
    });

    if (drawer) {
        $(drawer).on('inline-drawer-toggle', event => {
            if (event.target !== drawer) return;
            const opening = $(drawer).children('.inline-drawer-header').find('.inline-drawer-icon').hasClass('up');
            if (opening && selectedTab === 'scene') void refreshCatalog();
            if (!opening) endPreview();
        });
    }
    if (extensionsDrawer) {
        const observer = new MutationObserver(() => {
            if (extensionsDrawer.classList.contains('closedDrawer')) endPreview();
            else if (canOpenScene()) void refreshCatalog();
        });
        observer.observe(extensionsDrawer, { attributes: true, attributeFilter: ['class'] });
    }
    $(document).on('keydown', event => {
        if (event.key === 'Escape') endPreview();
    });
    onChatChanged();

    return {
        onChatChanged, onSettingsChanged, beforeGeneration, onGeneration, onStreamToken,
        onGenerationStopped, onMessageReceived, onMessageChanged, applyHistory,
        readingRules, showReadingScene, hasLayer: () => layer !== null, setParallax,
    };
}
