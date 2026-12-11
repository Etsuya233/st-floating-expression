import { Popper } from '../../../../lib.js';
import { captureChatScroll } from './fullscreen.js';

export function initQuickControls(onVisibilityChange) {
    const wandMenu = document.getElementById('extensionsMenu');
    const wandButton = document.getElementById('extensionsMenuButton');
    const chatRegion = document.querySelector('#sheld > #chat');
    if (!wandMenu || !wandButton || !chatRegion) return null;

    wandMenu.insertAdjacentHTML('afterbegin', `
        <div id="fe-quick-menu-item" class="extension_container" role="listitem" hidden>
            <button id="fe-quick-toggle" type="button" aria-controls="fe-quick-panel" aria-expanded="false">
                <i class="fa-solid fa-layer-group extensionsMenuExtensionButton" aria-hidden="true"></i>
                <span>Floating Expression</span>
            </button>
        </div>
    `);
    document.body.insertAdjacentHTML('beforeend', `
        <div id="fe-quick-panel" class="options-content" role="group" aria-label="Floating Expression quick controls" hidden>
            <label for="fe-quick-sprite-pack">
                <span>Sprite pack</span>
                <select id="fe-quick-sprite-pack" class="text_pole"></select>
            </label>
            <button type="button" aria-pressed="true">
                <i class="fa-solid fa-user" aria-hidden="true"></i>
                <span>Character</span>
                <i class="fa-solid fa-check fe-quick-check" aria-hidden="true"></i>
            </button>
            <button type="button" aria-pressed="true">
                <i class="fa-solid fa-image" aria-hidden="true"></i>
                <span>Scene background</span>
                <i class="fa-solid fa-check fe-quick-check" aria-hidden="true"></i>
            </button>
            <button type="button" aria-controls="chat" aria-pressed="true">
                <i class="fa-solid fa-comments" aria-hidden="true"></i>
                <span>Chat messages</span>
                <i class="fa-solid fa-check fe-quick-check" aria-hidden="true"></i>
            </button>
        </div>
    `);

    const body = document.body;
    const menuItem = document.getElementById('fe-quick-menu-item');
    const trigger = document.getElementById('fe-quick-toggle');
    const panel = document.getElementById('fe-quick-panel');
    const spritePackSelect = document.getElementById('fe-quick-sprite-pack');
    const [character, background, chatMessages] = panel.querySelectorAll('button');
    let popper;
    let restoreScroll;
    let chatWasInert;

    function closePanel() {
        popper?.destroy();
        popper = undefined;
        panel.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', () => {
        if (!panel.hidden) {
            closePanel();
            return;
        }
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        popper = Popper.createPopper(wandButton, panel, {
            placement: 'top-start',
            strategy: 'fixed',
            modifiers: [
                { name: 'offset', options: { offset: [0, 6] } },
                { name: 'preventOverflow', options: { padding: 8 } },
                // On mobile ST can transform an HTML root with zero layout height.
                { name: 'computeStyles', options: { adaptive: false } },
            ],
        });
        spritePackSelect.focus({ preventScroll: true });
    });

    function closeOnOutsideInteraction(event) {
        if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target)) closePanel();
    }

    document.addEventListener('click', closeOnOutsideInteraction);
    document.addEventListener('focusin', closeOnOutsideInteraction);

    function setLayerHidden(button, className, hidden) {
        const changed = body.classList.contains(className) !== hidden;
        body.classList.toggle(className, hidden);
        button.setAttribute('aria-pressed', String(!hidden));
        return changed;
    }

    const spriteHiddenClass = 'fe-quick-hide-character';
    const backgroundHiddenClass = 'fe-quick-hide-background';
    for (const [button, className] of [[character, spriteHiddenClass], [background, backgroundHiddenClass]]) {
        button.addEventListener('click', () => {
            setLayerHidden(button, className, !body.classList.contains(className));
            onVisibilityChange();
        });
    }

    const chatHiddenClass = 'fe-quick-hide-messages';
    function setChatHidden(hidden, { restorePosition = true } = {}) {
        if (chatRegion.classList.contains(chatHiddenClass) === hidden) return;

        chatRegion.classList.toggle(chatHiddenClass, hidden);
        chatMessages.setAttribute('aria-pressed', String(!hidden));
        if (hidden) {
            restoreScroll = captureChatScroll();
            chatWasInert = chatRegion.inert;
            chatRegion.inert = true;
        } else {
            chatRegion.inert = chatWasInert;
            if (restorePosition) restoreScroll?.();
            restoreScroll = undefined;
        }
    }

    chatMessages.addEventListener('click', () => {
        setChatHidden(!chatRegion.classList.contains(chatHiddenClass));
    });

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || panel.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        closePanel();
        wandButton.focus({ preventScroll: true });
    }, { capture: true });

    return {
        spritePackSelect,
        get spriteHidden() { return body.classList.contains(spriteHiddenClass); },
        get backgroundHidden() { return body.classList.contains(backgroundHiddenClass); },
        setAvailable(available, fullscreen) {
            menuItem.hidden = !available;
            if (!available) closePanel();
            for (const button of [character, background, chatMessages]) button.hidden = !fullscreen;
            if (fullscreen) return;
            setChatHidden(false);
            const spriteChanged = setLayerHidden(character, spriteHiddenClass, false);
            const backgroundChanged = setLayerHidden(background, backgroundHiddenClass, false);
            if (spriteChanged || backgroundChanged) onVisibilityChange();
        },
        onChatChanged() {
            closePanel();
            setChatHidden(false, { restorePosition: false });
        },
    };
}
