const METADATA_KEY = 'st-floating-expression-sprite-pack';
const FOLLOW_CHARACTER = 'Follow chat character';

function isFolderName(name) {
    // SillyTavern accepts a subfolder path too. Packs here are direct children of characters/.
    return typeof name === 'string' && !!name && name !== '.' && name !== '..'
        && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !name.endsWith('.');
}

export function initSpritePacks({ getContext, getSettings, saveSettings, fetchSpritesList, onSelectionChanged, quickSelect }) {
    const select = document.getElementById('fe_sprite_pack_select');
    const form = document.getElementById('fe_sprite_pack_form');
    const input = document.getElementById('fe_sprite_pack_folder');
    const addButton = form.querySelector('button');
    const thumbnails = document.getElementById('fe_sprite_pack_thumbnails');
    const gallery = document.getElementById('fe_sprite_pack_gallery');
    const status = document.getElementById('fe_sprite_pack_status');
    const selectors = quickSelect ? [select, quickSelect] : [select];
    let selectionVersion = 0;

    function folders() {
        return getSettings().spritePacks;
    }

    function selectedFolder(context = getContext()) {
        const folder = context.chatMetadata?.[METADATA_KEY];
        return context.chatId && folders().includes(folder) ? folder : '';
    }

    function showStatus(message = '', error = false) {
        status.textContent = message;
        status.classList.toggle('fe-warn', error);
    }

    function renderGallery() {
        const packs = folders();
        thumbnails.hidden = !packs.length;
        if (!thumbnails.open) return;

        const selected = selectedFolder();
        const canSelect = !select.disabled;
        const buttons = Array.from(gallery.children);
        if (buttons.length !== packs.length || buttons.some((button, index) => button.value !== packs[index])) {
            gallery.replaceChildren(...packs.map(createThumbnail));
        }
        for (const button of gallery.children) {
            button.disabled = !canSelect;
            button.setAttribute('aria-pressed', String(button.value === selected));
        }
    }

    function createThumbnail(folder) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fe-thumbnail';
        button.value = folder;
        const cover = document.createElement('div');
        cover.className = 'fe-sprite-pack-cover';
        const label = document.createElement('span');
        label.textContent = folder;
        button.append(cover, label);

        void fetchSpritesList(folder).then(sprites => {
            const sprite = sprites?.find(entry => entry.label === 'neutral') ?? sprites?.[0];
            if (!sprite || !button.isConnected) return;
            const image = new Image();
            image.loading = 'lazy';
            image.alt = '';
            image.addEventListener('error', () => image.remove(), { once: true });
            image.src = sprite.path;
            cover.append(image);
        });
        return button;
    }

    function render(pendingFolder = null) {
        const context = getContext();
        const canSelect = !!(context.chatId && context.chatMetadata);
        const selected = selectedFolder(context);
        for (const control of selectors) {
            control.replaceChildren(new Option(FOLLOW_CHARACTER, ''), ...folders().map(name => new Option(name, name)));
            control.value = pendingFolder ?? selected;
            control.disabled = !canSelect;
        }
        addButton.textContent = canSelect ? 'Add and use' : 'Add pack';
        renderGallery();
    }

    async function choose(folder, { register = false, fromQuick = false } = {}) {
        const version = ++selectionVersion;
        const context = getContext();
        const metadata = context.chatId ? context.chatMetadata : null;
        const previous = selectedFolder(context);
        showStatus();

        function fail(message) {
            showStatus(message, true);
            render();
            if (fromQuick) toastr.warning(message);
            return false;
        }

        if (register && !isFolderName(folder)) return fail('Enter a folder name inside characters/.');
        if (!register && (!metadata || (folder && !folders().includes(folder)) || folder === previous)) {
            render();
            return false;
        }

        if (folder) {
            showStatus(`Checking ${folder}…`);
            render(folders().includes(folder) ? folder : null);
            const sprites = await fetchSpritesList(folder, { refresh: register });
            const current = getContext();
            if (version !== selectionVersion || current.chatId !== context.chatId
                || (metadata && current.chatMetadata !== metadata)) return false;
            if (!sprites) return fail(`Could not read ${folder}. Try again.`);
            if (!sprites.length) return fail(`No sprite images found in characters/${folder}/.`);
        }

        if (register && !folders().includes(folder)) {
            getSettings().spritePacks = [...folders(), folder];
            saveSettings();
        }
        if (metadata && previous !== folder) {
            if (folder) metadata[METADATA_KEY] = folder;
            else delete metadata[METADATA_KEY];
            void context.saveMetadata();
            onSelectionChanged();
        }
        showStatus(register ? `${metadata ? 'Selected' : 'Available'} · ${folder}` : '');
        render();
        return true;
    }

    for (const control of selectors) {
        control.addEventListener('change', () => void choose(control.value, { fromQuick: control === quickSelect }));
    }
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const value = input.value;
        const added = await choose(value.trim(), { register: true });
        if (added && input.value === value) input.value = '';
    });
    thumbnails.addEventListener('toggle', renderGallery);
    gallery.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (button) void choose(button.value);
    });
    render();

    return {
        selectedFolder,
        onChatChanged() {
            ++selectionVersion;
            showStatus();
            render();
        },
        refreshGallery() {
            gallery.replaceChildren();
            renderGallery();
        },
    };
}
