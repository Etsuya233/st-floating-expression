// Only registered folders can be selected by generated names.
export function readingFolder(name, settings) {
    const key = name.trim().toLowerCase();
    const person = settings.readingPeople.find(({ aliases }) =>
        aliases.split(/[,，]/).some(alias => alias.trim().toLowerCase() === key));
    if (person) return settings.spritePacks.find(folder => folder === person.folder);
    return settings.spritePacks.find(folder => folder.toLowerCase() === key);
}

export function createReadingLoader({ getSettings, resolveSpriteFolderName, fetchSpritesList, findSprite }) {
    // Keep just the current image and its two neighbors decoded on mobile.
    const images = new Map();
    let generation = 0;

    async function load(cue) {
        let { name, label, message } = cue;
        const version = generation;
        const settings = getSettings();
        const folder = name ? readingFolder(name, settings) : resolveSpriteFolderName(message);
        if (!folder) return null;
        const sprites = await fetchSpritesList(folder);
        if (generation !== version || !sprites?.length) return null;
        label = label.trim().toLowerCase();
        let path = findSprite(sprites, label, cue);
        if (!path && settings.fallbackExpression) {
            label = settings.fallbackExpression.trim().toLowerCase();
            path = findSprite(sprites, label, cue);
        }
        if (!path) return null;

        let ready = images.get(path);
        if (!ready) {
            const image = new Image();
            image.src = path;
            ready = image.decode().then(() => image, () => null);
        }
        images.delete(path);
        images.set(path, ready);
        if (images.size > 3) images.delete(images.keys().next().value);
        if (!await ready) {
            if (images.get(path) === ready) images.delete(path);
            return null;
        }
        return generation === version ? { path, label } : null;
    }

    return {
        load,
        clear() {
            generation++;
            images.clear();
        },
    };
}
