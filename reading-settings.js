const HIDE_READING_TAGS = /<expression\s*>[^<>]+<\/expression\s*>/gi.toString();

export function setupReadingSettings({ getSettings, setBadge, save, onChange }) {
    const mode = document.getElementById('fe_reading_mode');
    const options = document.getElementById('fe_reading_options');
    const granularity = document.getElementById('fe_reading_granularity');
    const playback = document.getElementById('fe_reading_playback');
    const interval = document.getElementById('fe_reading_interval');
    const loop = document.getElementById('fe_reading_loop');
    const line = document.getElementById('fe_reading_line');
    const percent = document.getElementById('fe_reading_percent');
    const people = document.getElementById('fe_reading_people');
    const title = document.getElementById('fe_reading_names_title');
    const template = document.getElementById('fe_reading_row');
    const add = document.getElementById('fe_reading_add');
    const hint = document.getElementById('fe_reading_hint');

    function syncMode() {
        options.hidden = !mode.checked;
        playback.hidden = granularity.value !== 'message';
        setBadge($('#fe_reading_badge'), mode.checked ? 'On' : 'Off', mode.checked ? 'active' : 'muted');
    }

    function updateCount() {
        const count = people.childElementCount;
        title.textContent = count ? `Character names (${count})` : 'Character names';
    }

    function changed() {
        save();
        onChange();
    }

    function appendRow(person) {
        const row = template.content.firstElementChild.cloneNode(true);
        const names = row.querySelector('input');
        const pack = row.querySelector('select');
        names.value = person.aliases;
        for (const folder of getSettings().spritePacks) pack.add(new Option(folder, folder));
        pack.value = person.folder;
        names.addEventListener('input', () => {
            person.aliases = names.value;
            changed();
        });
        pack.addEventListener('change', () => {
            person.folder = pack.value;
            changed();
        });
        row.querySelector('button').addEventListener('click', () => {
            const settings = getSettings();
            settings.readingPeople = settings.readingPeople.filter(item => item !== person);
            row.remove();
            updateCount();
            changed();
        });
        people.append(row);
        return names;
    }

    function sync() {
        const settings = getSettings();
        mode.checked = settings.readingMode;
        granularity.value = settings.readingGranularity;
        interval.value = settings.readingInterval;
        loop.checked = settings.readingLoop;
        syncMode();
        line.value = settings.readingLine;
        percent.value = line.value + '%';
        add.disabled = !settings.spritePacks.length;
        hint.textContent = add.disabled ? 'Add a sprite pack above to map a character.' : '';
        people.replaceChildren();
        settings.readingPeople.forEach(appendRow);
        updateCount();
    }

    mode.addEventListener('change', () => {
        getSettings().readingMode = mode.checked;
        syncMode();
        changed();
    });
    granularity.addEventListener('change', () => {
        getSettings().readingGranularity = granularity.value;
        syncMode();
        changed();
    });
    interval.addEventListener('change', () => {
        const settings = getSettings();
        const seconds = interval.valueAsNumber;
        if (Number.isFinite(seconds)) settings.readingInterval = Math.max(0.5, seconds);
        interval.value = settings.readingInterval;
        changed();
    });
    loop.addEventListener('change', () => {
        getSettings().readingLoop = loop.checked;
        changed();
    });
    line.addEventListener('input', () => {
        getSettings().readingLine = line.valueAsNumber;
        percent.value = line.value + '%';
        changed();
    });
    add.addEventListener('click', () => {
        const settings = getSettings();
        const person = { aliases: '', folder: settings.spritePacks[0] };
        settings.readingPeople.push(person);
        appendRow(person).focus();
        updateCount();
        save();
    });
    document.getElementById('fe_reading_copy').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(HIDE_READING_TAGS);
            toastr.success('Reading tag regex copied.');
        } catch {
            window.prompt('Copy this regex:', HIDE_READING_TAGS);
        }
    });
    sync();
    return { sync };
}
