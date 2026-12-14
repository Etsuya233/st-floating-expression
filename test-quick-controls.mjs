import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Exercise the controls without the host's Popper or fullscreen modules.
const source = readFileSync(new URL('./quick-controls.js', import.meta.url), 'utf8');
const load = new Function('document', 'captureChatScroll',
    source.slice(source.indexOf('export function')).replace('export function', 'return function'));

function element() {
    const classes = new Set();
    return {
        inert: false,
        classList: {
            contains: name => classes.has(name),
            toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
        },
        insertAdjacentHTML() {},
        addEventListener(event, handler) { this[event] = handler; },
        setAttribute(key, value) { this[key] = value; },
    };
}

function openPage(quickControls) {
    const buttons = [element(), element(), element()];
    const chat = element();
    const panel = { ...element(), querySelectorAll: () => buttons };
    const document = {
        body: element(),
        getElementById: id => id === 'fe-quick-panel' ? panel : element(),
        querySelector: () => chat,
        addEventListener() {},
    };
    const saves = [];
    const restored = [];
    let chatId = 1;
    const init = load(document, () => {
        const id = chatId;
        return () => restored.push(id);
    });
    const controls = init({
        getSettings: () => ({ quickControls }),
        saveSettings: () => saves.push({ ...quickControls }),
        onVisibilityChange() {},
    });
    controls.setAvailable(true, true);
    return {
        buttons, chat, controls, saves, restored,
        switchChat() {
            chatId++;
            controls.onChatChanged();
            controls.setAvailable(true, true);
        },
    };
}

test('clicks persist independently and leaving fullscreen only clears live effects', () => {
    const page = openPage({ character: true, background: true, chatMessages: true });
    for (const button of page.buttons) button.click();
    assert.deepEqual(page.saves, [
        { character: false, background: true, chatMessages: true },
        { character: false, background: false, chatMessages: true },
        { character: false, background: false, chatMessages: false },
    ]);

    const { controls, buttons, chat, saves } = openPage(page.saves.at(-1));
    for (const [available, active] of [[true, true], [true, false], [false, false], [true, true]]) {
        controls.setAvailable(available, active);
        assert.ok(buttons.every(button => button.hidden === !active));
        assert.equal(controls.spriteHidden, active);
        assert.equal(controls.backgroundHidden, active);
        assert.equal(chat.inert, active);
        assert.equal(chat.classList.contains('fe-quick-hide-messages'), active);
        for (const button of buttons) assert.equal(button['aria-pressed'], String(!active));
    }
    assert.equal(saves.length, 0);
});

test('showing messages restores only the current chat scroll position', () => {
    const page = openPage({ character: true, background: true, chatMessages: false });
    page.switchChat();
    assert.equal(page.chat.inert, true);
    assert.deepEqual(page.restored, []);
    page.buttons[2].click();
    assert.equal(page.chat.inert, false);
    assert.deepEqual(page.restored, [2]);
    assert.equal(page.saves.at(-1).chatMessages, true);
});
