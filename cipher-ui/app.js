/** Cipher workspace controller. */
document.addEventListener('DOMContentLoaded', () => {
    const $ = selector => document.querySelector(selector);
    const $$ = selector => [...document.querySelectorAll(selector)];
    let textSize = 13;
    try { textSize = Math.max(10, Math.min(21, Number(localStorage.getItem('cipher-text-size')) || 13)); } catch {}
    function setTextSize(size) {
        textSize = Math.max(10, Math.min(21, size));
        document.documentElement.style.fontSize = 16 * textSize / 13 + 'px';
        try { localStorage.setItem('cipher-text-size', textSize); } catch {}
    }
    setTextSize(textSize);
    document.addEventListener('keydown', event => {
        if (!event.ctrlKey || event.altKey || event.metaKey || !['+', '=', '-', '0'].includes(event.key)) return;
        event.preventDefault();
        setTextSize(event.key === '0' ? 13 : textSize + (event.key === '-' ? -1 : 1));
    }, true);
    const state = { status: null, sessions: [], chats: {}, selectedSession: null, answer: null, workspace: null, openFolders: new Set(['.']), openFiles: [], loadingFiles: new Set(), activeFile: null, view: 'home', chartId: null };

    const viewTabs = $('#workspace-tabs');
    const settingsNavigation = $('#settings-navigation');
    const settingsTabList = $('#settings-tabs');
    const sidebarTabButtons = [...viewTabs.querySelectorAll('.sidebar-tab')];
    const appViews = $$('.app-view');
    const desktopHistory = ['home'];
    let desktopHistoryIndex = 0;
    const loadingLine = $('#loading-line');
    const sessionList = $('#session-list');
    const sessionCount = $('#session-count');
    const chatMenu = $('#chat-menu');
    const chatDialog = $('#chat-dialog');
    const chatDialogInput = $('#chat-dialog-input');
    const contextSidebar = $('#context-sidebar');
    const chatPanel = $('#chats-panel');
    const workspaceExplorer = $('#files-panel');
    const workspaceExplorerToggle = $('#workspace-explorer-toggle');
    const contextPanels = {
        home: {panel: chatPanel, label: 'Recent chats'},
        datasets: {panel: $('#datasets-panel'), label: 'Dataset explorer'},
        charts: {panel: $('#chart-library'), label: 'Chart library'},
        workspace: {panel: workspaceExplorer, label: 'Workspace explorer'},
    };
    const sidebarStorageKey = 'cipher-navigation-minimized';
    let sidebarCollapsed = null;
    let compactSidebarOpen = false;
    const homeCanvas = $('.home-canvas');
    const homeIntro = $('.home-intro');
    const homeThread = $('#home-thread');
    const chatHeader = $('#chat-header');
    const chatTitle = $('#chat-title');
    const headerNewChat = $('#header-new-chat');
    const headerChatMenu = $('#header-chat-menu');
    const headerShareChat = $('#header-share-chat');
    const headerRunDetails = $('#header-run-details');
    const runDetails = $('#run-details');
    const runDetailsResponse = $('#run-details-turn');
    const runDetailsAttach = $('#run-details-attach');
    let runDetailsChat = null;
    let showRunDetails = false;
    let runDetailsTurn = null;
    let readingAnswer = null;
    const chatMessages = $('#chat-messages');
    const sessionContext = $('#session-context');
    const sessionContextText = $('#session-context-text');
    const thinkingIndicator = $('#thinking-indicator');
    const thinkingLabel = $('#thinking-label');
    const thinkingElapsed = $('#thinking-elapsed');
    const analysisGrid = $('#analysis-grid');
    const metricStrip = $('#metric-strip');
    const mainPlot = $('#main-plot');
    const plotCaption = $('#plot-caption');
    const answerSummary = $('#answer-summary');
    const answerModel = $('#answer-model');
    const planOutput = $('#plan-output');
    const togglePlan = $('#toggle-plan');
    const takeawaysCard = $('#takeaways-card');
    const promptForm = $('#home-prompt-form');
    const promptInput = $('#home-prompt-input');
    const sendPrompt = promptForm.querySelector('.prompt-send');
    const newChatButton = $('#new-session-button');
    const attachButton = $('#prompt-attach');
    const webButton = $('#prompt-web');
    const promptModelButton = $('#prompt-model-button');
    const promptModelPicker = $('#prompt-model-picker');
    const promptModelList = $('#prompt-model-list');
    const promptEffortToggle = $('#prompt-effort-toggle');
    const promptEffortList = $('#prompt-effort-list');
    const attachmentMenu = $('#attachment-menu');
    let attachmentTrigger = null;
    const attachmentDialog = $('#attachment-dialog');
    const draftAttachments = [];
    const profileButton = $('#profile-button');
    const profileMenu = $('#profile-menu');
    const workspaceWelcome = $('#workspace-welcome');
    const fileUploadInput = $('#file-upload-input');
    const editorTabstrip = $('#editor-tabstrip');
    const editorPanel = $('#editor-panel');
    const sidebarResizer = $('.sidebar-resizer');
    const sidebar = $('#app-sidebar');
    const sidebarTop = sidebar.querySelector('.sidecar-top');
    const sidebarToggle = $('#sidebar-toggle');
    const sidebarToggleLabel = sidebarToggle.querySelector('.sidebar-label');
    let toggleHintShown = false;
    const appShell = $('.app-shell');
    const themeOptions = $$('.theme-option');
    const themeStorageKey = 'cipher-theme';
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const narrowLayout = window.matchMedia('(max-width: 680px)');
    const compactDesktop = window.matchMedia('(max-width: 960px)');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const workspaceSettings = {};
    let settingsAvailable = false;
    function motionReduced() { return reduceMotion.matches || workspaceSettings.motion === 'reduced'; }
    let preferredTheme = 'dark';
    const folderChildren = new Map();
    const loadingFolders = new Set();
    let folderRevision = 0;
    let folderDatasets = null;
    let folderDatasetRequest = null;
    const tagline = $('#home-tagline');
    const taglineCookie = 'cipher_chat_phrases=';
    let greetingName = '';
    tagline.addEventListener('click', () => promptInput.focus());

    function firstName(displayName) {
        // Local accounts initially use the email handle as their display name.
        const handle = displayName.split('@')[0].split(/[\s._+]+/u)[0].replace(/\d+$/, '');
        if (!/^[\p{L}][\p{L}\p{M}’'-]{0,23}$/u.test(handle)) return '';
        return handle.charAt(0).toLocaleUpperCase() + handle.slice(1);
    }

    function homePhrases() {
        const name = greetingName ? ', ' + greetingName : '';
        const hour = new Date().getHours();
        const period = hour < 5 || hour >= 17 ? 'evening' : hour < 12 ? 'morning' : 'afternoon';
        return [
            `Good ${period}${name}.`,
            'What are you curious about today?',
            'What should we compare' + name + '?',
            'Which number caught your eye?',
            'Where should we start' + name + '?',
            'What changed since last month?',
            'Hi' + name + '. What’s on your mind?',
            'Which trend should we chart?',
            'What would you like to explore' + name + '?',
            'What surprised you in the data?',
            'Good to see you' + name + '.',
            'What would you like to explain?',
            'What are we looking for' + name + '?',
            'Which metric matters most today?',
            'What’s your first question' + name + '?',
            'What decision are you working on?',
        ];
    }

    let launchHeadlinePending = true;

    function advanceHomeHeadline() {
        const phrases = homePhrases();
        // Remember only phrase indices across app launches and desktop windows.
        const saved = document.cookie.split('; ').find(cookie => cookie.startsWith(taglineCookie));
        const seen = saved ? saved.slice(taglineCookie.length).split('.').map(Number) : [];
        const indices = phrases.map((_, index) => index);
        let choices = indices.filter(index => !seen.includes(index));
        if (!choices.length) {
            choices = indices.filter(index => index !== seen.at(-1));
            seen.length = 0;
        }
        const next = choices[Math.floor(Math.random() * choices.length)];
        seen.push(next);
        document.cookie = `${taglineCookie}${seen.join('.')}; Max-Age=31536000; Path=/; SameSite=Strict`;
        showHeadline(phrases[next]);
    }

    function revealText(element, duration = 340) {
        if (motionReduced()) return;
        element.getAnimations().filter(animation => animation.id === 'cipher-text-reveal')
            .forEach(animation => animation.cancel());
        const reveal = element.animate([
            { clipPath: 'inset(0 100% 0 0)', opacity: 0.55 },
            { clipPath: 'inset(0)', opacity: 1 },
        ], { duration, easing: 'steps(16, end)' });
        reveal.id = 'cipher-text-reveal';
    }

    function renderReply(element, content, reveal = false, delay = 0) {
        element.classList.remove('reply-revealing');
        element.replaceChildren(content);
        if (!reveal || !element.firstChild || motionReduced()) return;

        const first = element.firstChild;
        requestAnimationFrame(() => {
            if (first.parentNode === element && element.isConnected) animateReplyText(element, delay);
        });
    }

    const pendingReplyText = globalThis.CSS?.highlights && typeof Highlight === 'function' &&
        typeof StaticRange === 'function' ? new Highlight() : null;
    if (pendingReplyText) CSS.highlights.set('cipher-reply-pending', pendingReplyText);

    function animateReplyText(element, delay) {
        const forcedColors = matchMedia('(forced-colors: active)');
        if (!pendingReplyText || motionReduced() || forcedColors.matches || !element.getClientRects().length) return;

        // Rmoon uses an 81 ms glyph refresh, a short stagger, and a 160 ms glow decay.
        const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+=<>/\\';
        const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
        const fade = 160;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const textNodes = [];
        while (walker.nextNode()) {
            const node = walker.currentNode;
            // Tables and code blocks stay readable while the surrounding prose resolves.
            if (!node.parentElement.closest('.markdown-table, pre')) textNodes.push(node);
        }
        // Measure the final text in place so the overlay shares its exact line breaks.
        const bounds = element.getBoundingClientRect();
        const range = document.createRange();
        const overlay = document.createElement('span');
        overlay.className = 'reply-reveal-overlay';
        overlay.setAttribute('aria-hidden', 'true');
        const groups = [];
        let glyphCount = 0;
        let remaining = 2000;
        for (const node of textNodes) {
            if (!remaining) break;
            const style = getComputedStyle(node.parentElement);
            for (const {0: word, index} of node.data.matchAll(/\S+/gu)) {
                if (word.length > remaining) break;
                remaining -= word.length;
                const layer = document.createElement('span');
                layer.style.fontFamily = style.fontFamily;
                layer.style.fontSize = style.fontSize;
                layer.style.fontWeight = style.fontWeight;
                layer.style.fontStyle = style.fontStyle;
                const glyphs = [];
                const segments = segmenter?.segment(word) ?? Array.from(word, segment => ({segment}));
                let offset = index;
                for (const {segment} of segments) {
                    range.setStart(node, offset);
                    offset += segment.length;
                    range.setEnd(node, offset);
                    const rect = range.getClientRects()[0];
                    if (!rect?.width || !rect.height) continue;
                    const glyph = document.createElement('span');
                    glyph.className = 'reply-reveal-glyph';
                    glyph.style.left = `${rect.left - bounds.left}px`;
                    glyph.style.top = `${rect.top - bounds.top}px`;
                    glyph.style.lineHeight = `${rect.height}px`;
                    glyph.style.width = `${rect.width}px`;
                    layer.append(glyph);
                    glyphs.push({glyph, segment, index: glyphCount++, duration: 130 * (.7 + Math.random() * .6), tick: -1});
                }
                if (!glyphs.length) continue;
                const hiddenRange = new StaticRange({
                    startContainer: node, startOffset: index,
                    endContainer: node, endOffset: offset,
                });
                overlay.append(layer);
                groups.push({hiddenRange, layer, glyphs, land: 0, revealed: false});
            }
        }
        if (!glyphCount) return;
        const stagger = Math.min(8, 260 / Math.max(1, glyphCount - 1));
        let end = 0;
        for (const group of groups) {
            pendingReplyText.add(group.hiddenRange);
            for (const entry of group.glyphs) {
                entry.start = delay + entry.index * stagger;
                entry.land = entry.start + entry.duration;
                group.land = Math.max(group.land, entry.land);
            }
            end = Math.max(end, group.land + fade);
        }
        element.classList.add('reply-revealing');
        element.append(overlay);
        const width = element.clientWidth;
        const height = element.clientHeight;
        const start = performance.now();
        function draw(now) {
            const attached = overlay.parentElement === element;
            const elapsed = now - start;
            if (!attached || elapsed >= end || motionReduced() || forcedColors.matches || !element.isConnected ||
                element.clientWidth !== width || element.clientHeight !== height) {
                for (const {hiddenRange} of groups) pendingReplyText.delete(hiddenRange);
                if (attached) {
                    element.classList.remove('reply-revealing');
                    overlay.remove();
                }
                return;
            }
            for (const group of groups) {
                if (!group.revealed && elapsed >= group.land) {
                    group.revealed = true;
                    pendingReplyText.delete(group.hiddenRange);
                    group.layer.classList.add('is-landed');
                }
                if (elapsed >= group.land + fade) continue;
                for (const entry of group.glyphs) {
                    if (elapsed < entry.start) continue;
                    const {glyph, segment} = entry;
                    const age = elapsed - entry.land;
                    if (age >= 0) {
                        if (entry.tick !== Infinity) {
                            entry.tick = Infinity;
                            glyph.textContent = segment;
                            glyph.classList.add('is-settled');
                        }
                        glyph.style.setProperty('--reply-glow', Math.max(0, 1 - age / fade) ** 5);
                    } else {
                        const tick = Math.floor(elapsed / 81);
                        if (entry.tick !== tick) {
                            entry.tick = tick;
                            glyph.textContent = charset[Math.floor(Math.random() * charset.length)];
                        }
                    }
                }
            }
            requestAnimationFrame(draw);
        }
        draw(start);
    }

    function showHeadline(text) {
        tagline.textContent = text;
        revealText(tagline, 420);
    }

    function setLaunchHeadline() {
        if (!launchHeadlinePending || state.view !== 'home' || homeIntro.hidden) return;
        if (document.hidden) {
            document.addEventListener('visibilitychange', setLaunchHeadline, {once: true});
            return;
        }
        launchHeadlinePending = false;
        advanceHomeHeadline();
    }

    function initHoverLabels() {
        const pill = $('#app-hover-label');
        const selector = '.chat-header-button, .session-options, .prompt-attach, .prompt-voice, .view-tools > summary[aria-label]';
        const hoverCapable = matchMedia('(any-hover: hover)');
        const gap = 6;
        const edge = 8;
        let anchor = null;
        let timer;

        function target(element) {
            if (!(element instanceof Element)) return null;
            const control = element.closest(selector);
            if (!control || control.closest('[inert], [aria-hidden="true"]')) return null;
            return control;
        }

        const removal = new MutationObserver(() => {
            if (anchor && !anchor.isConnected) hide();
        });

        function hide() {
            clearTimeout(timer);
            anchor = null;
            removal.disconnect();
            if (pill.matches(':popover-open')) pill.hidePopover();
        }

        function show() {
            if (!anchor?.isConnected || !anchor.getClientRects().length) { hide(); return; }
            const text = anchor.dataset.hoverLabel || anchor.getAttribute('aria-label');
            if (!text) { hide(); return; }
            const layer = anchor.closest('dialog[open], [popover]:popover-open') || document.body;
            if (pill.parentElement !== layer) layer.append(pill);
            pill.textContent = text;
            pill.showPopover();
            const rect = anchor.getBoundingClientRect();
            const bounds = pill.getBoundingClientRect();
            const frameWidth = document.documentElement.clientWidth;
            let left;
            let top = rect.top + (rect.height - bounds.height) / 2;
            if (rect.right + gap + bounds.width <= frameWidth - edge) left = rect.right + gap;
            else if (rect.left - gap - bounds.width >= edge) left = rect.left - gap - bounds.width;
            else {
                left = rect.left + (rect.width - bounds.width) / 2;
                top = rect.top - gap - bounds.height >= edge ? rect.top - gap - bounds.height : rect.bottom + gap;
            }
            pill.style.left = Math.max(edge, Math.min(left, frameWidth - bounds.width - edge)) + 'px';
            pill.style.top = Math.max(edge, Math.min(top, innerHeight - bounds.height - edge)) + 'px';
            removal.observe(document.body, { childList: true, subtree: true });
        }

        function schedule(control, delay) {
            if (control === anchor) return;
            hide();
            if (!control) return;
            anchor = control;
            timer = setTimeout(show, delay);
        }

        document.addEventListener('pointerover', event => {
            if (hoverCapable.matches && event.pointerType !== 'touch' && !event.buttons) schedule(target(event.target), 230);
        });
        document.addEventListener('pointerout', event => {
            if (anchor && target(event.target) === anchor && target(event.relatedTarget) !== anchor) hide();
        });
        document.addEventListener('focusin', event => {
            if (event.target.matches(':focus-visible')) schedule(target(event.target), 0);
            else if (anchor && event.target.closest('dialog[open]') !== anchor.closest('dialog[open]')) hide();
        });
        document.addEventListener('focusout', event => { if (event.target === anchor) hide(); });
        document.addEventListener('toggle', event => {
            if (event.newState === 'closed' && anchor && event.target.contains(anchor)) hide();
        }, true);
        document.addEventListener('pointerdown', hide, true);
        document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, true);
        window.addEventListener('scroll', hide, {capture: true, passive: true});
        window.addEventListener('resize', hide);
    }

    let homeChartWork = Promise.resolve();
    function queueHomeChart(update) {
        homeChartWork = homeChartWork.then(update).catch(() => { /* The chat can close while a chart updates. */ });
    }

    function observeChartSize() {
        let resizeTimer;
        const observer = new ResizeObserver(() => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                const plot = $('.app-view:not([hidden]) .js-plotly-plot');
                if (plot === mainPlot) {
                    queueHomeChart(() => {
                        if (plot.offsetWidth && plot.classList.contains('js-plotly-plot')) return Plotly.Plots.resize(plot);
                    });
                } else if (plot?.offsetWidth) {
                    Plotly.Plots.resize(plot).catch(() => { /* The chart may be hidden before resizing. */ });
                }
            }, 80);
        });
        observer.observe($('.workbench'));
        observer.observe(homeThread);
    }

    // Sidebar resize functionality
    let isResizing = false;
    let startX = 0;
    let startWidth = 0;

    function initSidebarResize() {
        const storedWidth = localStorage.getItem('cipher-sidebar-width');
        if (storedWidth) {
            document.documentElement.style.setProperty('--chat-width', storedWidth + 'px');
        }

        sidebarResizer.addEventListener('mousedown', (e) => {
            isResizing = true;
            startX = e.clientX;
            startWidth = sidebar.offsetWidth;
            sidebarResizer.classList.add('resizing');
            appShell.classList.add('sidebar-resizing');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const delta = e.clientX - startX;
            const newWidth = Math.max(200, Math.min(380, startWidth + delta));
            document.documentElement.style.setProperty('--chat-width', newWidth + 'px');
        });

        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                sidebarResizer.classList.remove('resizing');
                appShell.classList.remove('sidebar-resizing');
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                const currentWidth = sidebar.offsetWidth;
                localStorage.setItem('cipher-sidebar-width', currentWidth);
            }
        });
    }

    function recordToggleHint() {
        const appearance = getComputedStyle(sidebarToggleLabel);
        if (appearance.display !== 'none' && appearance.pointerEvents === 'auto') toggleHintShown = true;
    }

    function dismissToggleHint() {
        if (toggleHintShown) sidebarToggle.dataset.labelDismissed = '';
    }

    function desktopLayout() {
        return document.documentElement.hasAttribute('data-desktop');
    }

    function toggleContextSidebar() {
        if (sidebarToggle.hidden) return;
        const expanded = sidebarToggle.getAttribute('aria-expanded') === 'true';
        if (desktopLayout() && compactDesktop.matches) {
            compactSidebarOpen = !expanded;
        } else {
            sidebarCollapsed = expanded;
            localStorage.setItem(sidebarStorageKey, String(sidebarCollapsed));
        }
        updateContextSidebar();
    }

    const sidebarFrameProperties = ['inset-inline-start', 'left', 'right'];
    let sidebarMotion = 0;
    let sidebarNavigationAnimation;
    let sidebarControlAnimations = [];

    function captureSidebarControls(animate) {
        const positions = animate ? [profileButton, quotaMeter].filter(button => !button.hidden).map(button => {
            const icon = button.firstElementChild;
            return { button, icon, previous: icon.getBoundingClientRect() };
        }) : [];
        sidebarControlAnimations.forEach(animation => animation.cancel());
        sidebarControlAnimations = [];
        return positions;
    }

    function animateSidebarControls(positions) {
        if (!positions.length) return;
        const frameTransition = appShell.getAnimations({ subtree: true }).find(animation =>
            animation.effect?.target === appShell && sidebarFrameProperties.includes(animation.transitionProperty));
        if (!frameTransition) return;

        // A reversed CSS transition can finish sooner than its configured duration.
        const timing = { ...frameTransition.effect.getTiming(), fill: 'backwards' };
        const easing = frameTransition.effect.getKeyframes()[0]?.easing ?? 'linear';
        for (const { button, icon, previous } of positions) {
            const next = icon.getBoundingClientRect();
            if (!previous.width || !next.width) continue;
            const dx = previous.left + previous.width / 2 - next.left - next.width / 2;
            const dy = previous.top + previous.height / 2 - next.top - next.height / 2;
            if (Math.hypot(dx, dy) >= .5) {
                sidebarControlAnimations.push(button.animate([
                    { translate: `${dx}px ${dy}px`, easing },
                    { translate: '0px 0px' },
                ], timing));
            }
            const scale = previous.width / next.width;
            if (Math.abs(scale - 1) >= .01) {
                sidebarControlAnimations.push(icon.animate([
                    { transform: `scale(${scale})`, easing },
                    { transform: 'none' },
                ], timing));
            }
        }

        const animations = sidebarControlAnimations;
        frameTransition.ready.then(() => {
            if (animations !== sidebarControlAnimations || frameTransition.startTime === null) return;
            animations.forEach(animation => { animation.startTime = frameTransition.startTime; });
        }, () => {});
    }

    function suspendSidebarLabels() {
        const revision = ++sidebarMotion;
        const root = document.documentElement;
        root.setAttribute('data-sidebar-in-motion', '');
        root.setAttribute('data-sidebar-await-pointer', '');
        requestAnimationFrame(async () => {
            if (revision !== sidebarMotion) return;
            const transitions = appShell.getAnimations({ subtree: true }).filter(animation =>
                animation.transitionProperty === 'grid-template-columns' || sidebarFrameProperties.includes(animation.transitionProperty));
            await Promise.allSettled([...transitions, ...sidebarControlAnimations].map(animation => animation.finished));
            if (revision === sidebarMotion) root.removeAttribute('data-sidebar-in-motion');
        });
    }

    function updateContextSidebar() {
        const desktop = desktopLayout();
        const stacked = !desktop && narrowLayout.matches;
        const settings = state.view === 'settings';
        const navigationChanged = viewTabs.hidden !== settings;
        const compact = desktop && compactDesktop.matches;
        const collapsed = !settings && (compact ? !compactSidebarOpen : (sidebarCollapsed ?? stacked));
        const overlay = !settings && compact && compactSidebarOpen;
        const context = collapsed ? undefined : contextPanels[state.view];
        const panel = context?.panel;
        const focused = document.activeElement;
        const wasStacked = document.documentElement.hasAttribute('data-sidebar-stacked');
        const sidebarChanged = collapsed !== appShell.classList.contains('sidebar-collapsed') ||
            overlay !== appShell.classList.contains('sidebar-overlay') || stacked !== wasStacked;
        const readyForMotion = sidebarChanged && appShell.classList.contains('motion-ready');
        const controlPositions = readyForMotion
            ? captureSidebarControls(!motionReduced() && !stacked && !wasStacked) : [];
        if (readyForMotion) suspendSidebarLabels();
        if (collapsed && !appShell.classList.contains('sidebar-collapsed')) closeChatMenu();
        const orientation = stacked ? 'horizontal' : 'vertical';
        document.documentElement.toggleAttribute('data-sidebar-stacked', stacked);
        viewTabs.setAttribute('aria-orientation', orientation);
        settingsTabList.setAttribute('aria-orientation', orientation);
        sidebar.setAttribute('aria-label', settings ? 'Settings navigation' : 'Cipher workspace navigation');
        viewTabs.hidden = sidebarToggle.hidden = sidebarTop.hidden = sidebarResizer.hidden = settings;
        settingsNavigation.hidden = !settings;
        if (contextSidebar.contains(focused) && !panel?.contains(focused)) {
            const nextFocus = settings ? settingsTabList.querySelector('[aria-selected="true"]') : sidebarToggle;
            nextFocus.focus({ preventScroll: true });
        }
        for (const {panel: entry} of Object.values(contextPanels)) {
            entry.hidden = entry !== panel || (entry === workspaceExplorer && workspaceExplorerCollapsed);
        }
        workspaceExplorerToggle.hidden = workspaceExplorer !== panel;
        contextSidebar.toggleAttribute('data-tool-sidebar', Boolean(panel && panel !== chatPanel));
        appShell.classList.toggle('sidebar-overlay', overlay);
        appShell.classList.toggle('sidebar-collapsed', collapsed);
        contextSidebar.hidden = !panel || panel.hidden;
        contextSidebar.setAttribute('aria-label', context?.label || 'Recent chats');
        sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
        sidebarToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Minimize sidebar');
        animateSidebarControls(controlPositions);
        if (navigationChanged) {
            sidebarNavigationAnimation?.cancel();
            if (appShell.classList.contains('motion-ready') && !motionReduced()) {
                const navigation = settings ? settingsNavigation : viewTabs;
                const easing = getComputedStyle(appShell).getPropertyValue('--motion-ease').trim();
                sidebarNavigationAnimation = navigation.animate({
                    opacity: [0.15, 1],
                    translate: [settings ? '0 7px' : '0 -7px', '0 0'],
                }, {duration: 240, easing});
            }
        }
    }

    function storedTheme() {
        try { return localStorage.getItem(themeStorageKey) || 'dark'; }
        catch (_) { return 'dark'; }
    }
    function applyTheme(theme) {
        preferredTheme = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
        const resolved = preferredTheme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferredTheme;
        const root = document.documentElement;
        root.dataset.theme = resolved;
        const accents = {blue: ['#245eba', '#9bc9ff'], violet: ['#6649ac', '#c6acff'], mint: ['#16745c', '#a8ebd0']};
        const tones = accents[workspaceSettings.accent];
        if (tones) {
            root.style.setProperty('--accent', tones[resolved === 'dark' ? 1 : 0]);
            root.style.setProperty('--accent-soft', 'color-mix(in srgb, var(--accent) 15%, var(--panel))');
        } else {
            root.style.removeProperty('--accent');
            root.style.removeProperty('--accent-soft');
        }
        $('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
        themeOptions.forEach(option => option.setAttribute('aria-pressed', String(option.dataset.themeOption === preferredTheme)));
        if (state.view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
        if (state.view === 'charts') renderCharts();
    }
    function saveTheme(theme) {
        try { localStorage.setItem(themeStorageKey, theme); } catch (_) { /* Storage may be disabled. */ }
        applyTheme(theme);
    }

    let pendingLoads = 0;
    function showLoading() {
        pendingLoads += 1;
        loadingLine.classList.remove('hidden');
    }
    function hideLoading() {
        pendingLoads = Math.max(0, pendingLoads - 1);
        if (!pendingLoads) loadingLine.classList.add('hidden');
    }

    function addMoonLoader(host) {
        // Rmoon's 49-dot crescent, with the original twinkle ranges.
        const dots = [
            [124,10], [48,48], [48,86], [10,86], [162,48], [162,86], [162,124],
            [200,162], [238,200], [238,238], [238,276], [238,314], [200,352], [162,390],
            [162,10], [86,48], [86,86], [200,48], [200,124], [200,86], [238,162],
            [276,238], [276,276], [276,200], [276,314], [238,352], [200,390], [200,10],
            [124,48], [124,86], [238,48], [238,124], [238,86], [276,124], [314,238],
            [314,276], [276,162], [314,200], [314,314], [276,352], [238,390], [314,124],
            [276,48], [276,86], [314,162], [352,200], [352,238], [314,86], [352,162],
        ];
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.classList.add('moon-loader');
        svg.setAttribute('viewBox', '0 0 362 400');
        svg.setAttribute('aria-hidden', 'true');
        for (const [x, y] of dots) {
            const dot = document.createElementNS(ns, 'circle');
            dot.setAttribute('cx', x);
            dot.setAttribute('cy', y);
            dot.setAttribute('r', 10);
            dot.style.animationDuration = `${700 + Math.random() * 1900}ms`;
            dot.style.animationDelay = `${-Math.random() * 3200}ms`;
            svg.append(dot);
        }
        host.prepend(svg);
    }

    const clampPhosphorProgress = value => Math.max(0, Math.min(1, value));

    function createPhosphorSurface() {
        const canvas = document.createElement('canvas');
        const buffer = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const pixels = buffer.getContext('2d');
        return ctx && pixels ? {canvas, buffer, ctx, pixels, progress: 0, frame: 0} : null;
    }

    function phosphorPixelNoise(column, row) {
        const position = .06711056 * column + .00583715 * row;
        const threshold = 52.9829189 * (position - Math.floor(position));
        return threshold - Math.floor(threshold);
    }

    function paintPhosphor({canvas, buffer, ctx, pixels, progress, x, y}, width, height) {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const pixelWidth = Math.round(width * ratio);
        const pixelHeight = Math.round(height * ratio);
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, pixelWidth, pixelHeight);
        if (!progress || !width || !height) return;

        const columns = Math.max(1, Math.round(width / 2.2));
        const rows = Math.max(1, Math.round(height / 2.2));
        if (buffer.width !== columns) buffer.width = columns;
        if (buffer.height !== rows) buffer.height = rows;
        const image = pixels.createImageData(columns, rows);
        const radius = (1 - (1 - progress) ** 3) * (Math.hypot(
            Math.max(Math.abs(x), Math.abs(width - x)),
            Math.max(Math.abs(y), Math.abs(height - y)),
        ) + 28);
        for (let row = 0; row < rows; row++) {
            for (let column = 0; column < columns; column++) {
                const distance = Math.hypot((column + .5) * width / columns - x, (row + .5) * height / rows - y);
                const threshold = phosphorPixelNoise(column, row);
                if (clampPhosphorProgress((radius - distance) / 28) <= threshold) continue;
                image.data.set([207, 234, 255, 255], (row * columns + column) * 4);
            }
        }
        pixels.putImageData(image, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(buffer, 0, 0, pixelWidth, pixelHeight);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = .4;
        ctx.fillStyle = '#000';
        ctx.beginPath();
        for (let row = 0; row < pixelHeight; row += 3 * ratio) {
            ctx.rect(0, Math.round(row), pixelWidth, Math.max(1, ratio));
        }
        ctx.fill();
    }

    function initTokenCoreTexture() {
        const texture = $('#token-core-texture');
        const icon = texture.ownerSVGElement;
        const size = icon.viewBox.baseVal.width;
        const center = size / 2;
        const surface = createPhosphorSurface();
        if (surface) {
            Object.assign(surface, {progress: 1, x: center, y: center});
            paintPhosphor(surface, size, size);
            texture.setAttribute('href', surface.canvas.toDataURL());
        }

        // Rank the cells once so charge changes never reshuffle the surviving pixels.
        const mask = icon.querySelector('#token-core-pixels');
        const radius = icon.querySelector('#token-core-disc').r.baseVal.value;
        const bands = [[], [], []];
        const step = 2;
        const halfStep = step / 2;
        for (let y = 0; y < size; y += step) {
            for (let x = 0; x < size; x += step) {
                const dx = Math.abs(x + halfStep - center);
                const dy = Math.abs(y + halfStep - center);
                const nearest = Math.hypot(Math.max(0, dx - halfStep), Math.max(0, dy - halfStep));
                if (nearest >= radius) continue;
                const band = Math.min(bands.length - 1, Math.floor(Math.hypot(dx, dy) * bands.length / radius));
                const rank = phosphorPixelNoise(x / step + band * 5, y / step + band * 7);
                bands[band].push({x, y, rank});
            }
        }
        bands.forEach((cells, band) => {
            const pixels = document.createElementNS(icon.namespaceURI, 'g');
            pixels.style.setProperty('--token-core-pixel-count', cells.length);
            pixels.style.setProperty('--token-core-layer-offset', band);
            cells.sort((a, b) => a.rank - b.rank).forEach(({x, y}, order) => {
                const pixel = document.createElementNS(icon.namespaceURI, 'rect');
                pixel.setAttribute('x', x);
                pixel.setAttribute('y', y);
                pixel.setAttribute('width', step);
                pixel.setAttribute('height', step);
                pixel.classList.add('token-core-pixel');
                pixel.style.setProperty('--token-core-pixel-order', order);
                pixels.append(pixel);
            });
            mask.append(pixels);
        });
    }

    function initPhosphorButtons() {
        const selector = '.button.primary, .prompt-send, #flow-run';
        const effects = new WeakMap();
        const forcedColors = window.matchMedia('(forced-colors: active)');

        function setLit(button, lit, pointer) {
            let effect = effects.get(button);
            if (!effect && !lit) return;
            if (lit && !effect?.canvas.isConnected) {
                if (effect) cancelAnimationFrame(effect.frame);
                effect = createPhosphorSurface();
                if (!effect) return;
                const {canvas} = effect;
                canvas.className = 'phosphor-fill';
                canvas.setAttribute('aria-hidden', 'true');
                for (const child of [...button.childNodes]) {
                    if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) continue;
                    const label = document.createElement('span');
                    child.replaceWith(label);
                    label.append(child);
                }
                button.prepend(canvas);
                effects.set(button, effect);
            }
            const rect = button.getBoundingClientRect();
            effect.x = pointer ? pointer.clientX - rect.left : button.clientWidth / 2;
            effect.y = pointer ? pointer.clientY - rect.top : button.clientHeight / 2;
            effect.target = Number(lit);
            button.classList.toggle('phosphor-lit', lit);
            cancelAnimationFrame(effect.frame);
            if (motionReduced()) {
                effect.progress = effect.target;
                paintPhosphor(effect, button.clientWidth, button.clientHeight);
                return;
            }
            let lastFrame = performance.now();
            function tick(now) {
                const elapsed = now - lastFrame;
                lastFrame = now;
                effect.progress = clampPhosphorProgress(effect.progress + (effect.target ? elapsed / 380 : -elapsed / 280));
                paintPhosphor(effect, button.clientWidth, button.clientHeight);
                if (effect.progress !== effect.target && effect.canvas.isConnected) effect.frame = requestAnimationFrame(tick);
            }
            effect.frame = requestAnimationFrame(tick);
        }

        function handle(event) {
            if (forcedColors.matches) return;
            const button = event.target instanceof Element && event.target.closest(selector);
            if (!button || button.matches(':disabled, [aria-disabled="true"]')) return;
            if (event.type === 'focusin' || event.type === 'focusout') {
                if (event.type === 'focusin' && button.matches(':focus-visible')) setLit(button, true);
                if (event.type === 'focusout' && !button.matches(':hover')) setLit(button, false);
                return;
            }
            if (event.target !== button || event.pointerType === 'touch') return;
            if (event.type === 'pointerenter') setLit(button, true, event);
            else if (!button.matches(':focus-visible')) setLit(button, false, event);
        }
        for (const event of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
            document.addEventListener(event, handle, true);
        }
    }

    function initSecondaryKeys() {
        const selector = '#new-session-button, #context-sidebar .context-folder-button';

        function mountKey(key) {
            if (key.parentElement?.classList.contains('secondary-key-wrap')) return;
            const wrapper = document.createElement('span');
            wrapper.className = 'secondary-key-wrap';
            const halo = document.createElement('span');
            halo.className = 'secondary-key-halo';
            halo.setAttribute('aria-hidden', 'true');
            key.classList.add('secondary-key');
            key.before(wrapper);
            wrapper.append(key, halo);
        }

        document.querySelectorAll(selector).forEach(mountKey);
        const observer = new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (!(node instanceof Element) || !node.isConnected ||
                        node.matches('.secondary-key-wrap, .secondary-key-halo')) continue;
                    if (node.matches(selector)) mountKey(node);
                    node.querySelectorAll(selector).forEach(mountKey);
                }
            }
        });
        observer.observe(document.body, {childList: true, subtree: true});

        document.addEventListener('pointermove', event => {
            if (event.pointerType === 'touch') return;
            const key = event.target instanceof Element && event.target.closest('.secondary-key');
            if (!key || key.matches(':disabled, [aria-disabled="true"]')) return;
            const {left, top} = key.getBoundingClientRect();
            const wrapper = key.parentElement;
            wrapper.style.setProperty('--secondary-key-mx', `${event.clientX - left}px`);
            wrapper.style.setProperty('--secondary-key-my', `${event.clientY - top}px`);
        }, {passive: true});
    }
    function esc(value) {
        const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
    }
    function fmt(value) { return value == null ? '-' : typeof value === 'number' ? value.toLocaleString() : String(value); }
    const apiBase = (window.CIPHER_CONFIG?.API_BASE_URL || '').replace(/\/$/, '');
    let conversationId = null;
    let pendingQuestion = '';
    let pendingRetry = null;
    let workInProgress = false;
    let workspaceReady = false;
    let accountMode = false;
    let currentAccount = null;
    const accountSync = 'BroadcastChannel' in window ? new BroadcastChannel('cipher-account') : null;
    let chatMenuContext = null;

    function reloadAccountWindows() {
        accountSync?.postMessage('session-changed');
        window.location.reload();
    }

    accountSync?.addEventListener('message', event => {
        if (accountMode && event.data === 'session-changed') {
            appShell.hidden = true;
            window.location.reload();
        }
    });

    async function api(method, path, body) {
        const options = { method, headers: {}, credentials: 'include' };
        if (body instanceof FormData) options.body = body;
        else if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
        const response = await fetch(apiBase + path, options);
        if (!response.ok) {
            if (response.status === 401 && accountMode && currentAccount) window.location.reload();
            const error = await response.json().catch(() => ({ detail: response.statusText }));
            const detail = Array.isArray(error.detail) ? 'Check the fields and try again.' : error.detail;
            throw new Error(detail || response.statusText);
        }
        return response.json();
    }
    function setStatus(text) {
        const status = $('#status-text');
        status.textContent = text;
    }

    // Keep the meaning of each source color when recoloring older and saved charts.
    const chartColors = {
        '#0072b2': ['#336E67', '#85C3B8'],
        '#e69f00': ['#4B4A4B', '#CCCCCC'],
        '#009e73': ['#777777', '#999999'],
        '#d55e00': ['#161316', '#FFFFFF'],
        '#cc79a7': ['#585858', '#ABABAB'],
        '#56b4e9': ['#0F0E0E', '#737373'],
        '#c9d1d9': ['#CCCCCC', '#4B4A4B'],
        '#f2f6fa': ['#EEEEEE', '#161316'],
    };
    function chartColor(color, themeIndex) {
        if (Array.isArray(color)) return color.map(value => chartColor(value, themeIndex));
        return typeof color === 'string' ? chartColors[color.toLowerCase()]?.[themeIndex] ?? color : color;
    }
    function plotTheme(dark, token) {
        return {
            paper_bgcolor: 'rgba(0,0,0,0)',
            plot_bgcolor: 'rgba(0,0,0,0)',
            font: { family: 'Segoe UI, sans-serif', color: token('--ink'), size: 13 },
            margin: { l: 54, r: 26, t: 32, b: 53 },
            hoverlabel: {
                bgcolor: dark ? token('--charcoal') : token('--canvas'),
                bordercolor: token('--grey'),
                font: { family: 'Segoe UI, sans-serif', color: token('--ink'), size: 12 },
            },
            colorway: Object.values(chartColors).slice(0, 6).map(pair => pair[Number(dark)]),
        };
    }
    function chartFor(answer) {
        const spec = answer?.primary_chart || answer?.figure;
        return spec?.data?.length ? spec : null;
    }
    function plot(spec, target = mainPlot, expanded = false, gallery = false) {
        if (!spec?.data?.length || !window.Plotly) {
            target.textContent = spec ? 'Chart rendering is unavailable.' : 'No chart was returned for this question.';
            return;
        }
        const { data, layout: storedLayout } = structuredClone(spec);
        const dark = document.documentElement.dataset.theme === 'dark';
        const style = getComputedStyle(document.documentElement);
        const token = name => style.getPropertyValue(name).trim();
        const theme = plotTheme(dark, token);
        if (gallery) {
            theme.font.family = 'Public Sans, Segoe UI, sans-serif';
            theme.colorway = dark ? ['#5898d4', '#82c6b7', '#d6ac74', '#a9a9e3', '#d687a1'] :
                ['#3475b6', '#258674', '#a56932', '#6e63aa', '#aa4c6c'];
        }
        const muted = gallery ? token('--muted') : dark ? chartColors['#e69f00'][1] : token('--grey');
        const layout = { ...storedLayout, ...theme, margin: { ...theme.margin, ...storedLayout?.margin }, autosize: true };
        delete layout.width;
        delete layout.height;
        if (layout.title?.font) layout.title.font.color = theme.font.color;
        for (const [key, axis] of Object.entries(layout)) {
            if (!/^[xy]axis\d*$/.test(key)) continue;
            axis.gridcolor = gallery ? (dark ? '#30343a' : '#d0d4d9') : dark ? token('--grey') : chartColors['#c9d1d9'][0];
            axis.linecolor = muted;
            axis.tickfont = { ...axis.tickfont, family: gallery ? theme.font.family : 'Consolas, monospace', color: muted, size: 11 };
            if (axis.title?.font) axis.title.font.color = muted;
            axis.automargin = true;
        }
        for (const trace of data) {
            for (const part of [trace.marker, trace.marker?.line, trace.line, trace.textfont]) {
                if (!gallery && part?.color != null) part.color = chartColor(part.color, Number(dark));
            }
            if (!gallery && Array.isArray(trace.colorscale)) {
                trace.colorscale = trace.colorscale.map(([stop, color]) => [stop, chartColor(color, Number(dark))]);
            }
        }
        const isHomeChart = target === mainPlot;
        const draw = () => Plotly.react(target, data, layout, { responsive: !isHomeChart && !gallery, displayModeBar: expanded, displaylogo: false });
        if (isHomeChart) {
            const answer = state.answer;
            queueHomeChart(() => {
                if (state.answer === answer && target.offsetWidth) return draw();
            });
        } else return draw();
    }

    function positionSidebarHighlight(animate = false) {
        const tabList = state.view === 'settings' ? settingsTabList : viewTabs;
        const highlight = tabList.querySelector('.sidebar-highlight');
        const tab = tabList.querySelector('[aria-selected="true"]');
        if (!tab) {
            highlight.getAnimations().forEach(animation => animation.cancel());
            highlight.hidden = true;
            return;
        }
        const previous = animate && !motionReduced() && !highlight.hidden
            ? highlight.getBoundingClientRect() : null;
        highlight.getAnimations().forEach(animation => animation.cancel());

        const bounds = tabList.getBoundingClientRect();
        const target = tab.getBoundingClientRect();
        const round = appShell.classList.contains('sidebar-collapsed') &&
            !document.documentElement.hasAttribute('data-sidebar-stacked');
        const diameter = Math.min(target.width, target.height);
        const width = round ? diameter : target.width;
        const height = round ? diameter : target.height;
        const left = target.left + (target.width - width) / 2;
        const top = target.top + (target.height - height) / 2;
        highlight.style.left = (left - bounds.left + tabList.scrollLeft) + 'px';
        highlight.style.top = (top - bounds.top + tabList.scrollTop) + 'px';
        highlight.style.width = width + 'px';
        highlight.style.height = height + 'px';
        highlight.hidden = false;
        tabList.setAttribute('data-highlight-ready', '');

        if (!previous || !width || !height) return;
        const dx = previous.left + previous.width / 2 - left - width / 2;
        const dy = previous.top + previous.height / 2 - top - height / 2;
        if (Math.hypot(dx, dy) < .5) return;
        const translate = fraction => `translate(${dx * fraction}px, ${dy * fraction}px)`;
        if (!round) {
            highlight.animate([
                { transform: translate(1) },
                { transform: translate(0) },
            ], { duration: 240, easing: 'cubic-bezier(.2, .75, .25, 1)' });
            return;
        }
        const vertical = Math.abs(dy) >= Math.abs(dx);
        const stretch = (fraction, along, across) =>
            `${translate(fraction)} scale(${vertical ? across : along}, ${vertical ? along : across})`;
        highlight.animate([
            { transform: `${translate(1)} scale(${previous.width / width}, ${previous.height / height})` },
            { offset: .3, transform: stretch(.78, 1.24, .95) },
            { offset: .72, transform: stretch(.16, 1.11, .98) },
            { transform: stretch(0, 1, 1) },
        ], { duration: 330, easing: 'cubic-bezier(.25, .55, .3, 1)' });
    }

    function switchView(view, focus = false, recordHistory = true) {
        const activeTab = sidebarTabButtons.find(button => button.dataset.view === view);
        const panel = view === 'settings' ? $('#settings-view') : view === 'profile' ? $('#profile-view') :
            activeTab && $('#' + activeTab.getAttribute('aria-controls'));
        if (!panel) return;
        const previousView = state.view;
        const changed = view !== previousView;
        if (changed && recordHistory) {
            if (desktopLayout()) {
                desktopHistory[desktopHistoryIndex] = previousView;
                desktopHistory.splice(desktopHistoryIndex + 1);
                desktopHistory.push(view);
                desktopHistoryIndex++;
            } else {
                if (window.history.state?.cipherView !== previousView) {
                    window.history.replaceState({cipherView: previousView}, '');
                }
                window.history.pushState({cipherView: view}, '');
            }
        }
        state.view = view;
        if (view !== 'settings' && settingsSearchPopover.matches(':popover-open')) settingsSearchPopover.hidePopover();
        updateDesktopNavigation();
        closeMenus();
        closeChatMenu();
        if (attachmentMenu.matches(':popover-open')) attachmentMenu.hidePopover();
        closePromptModelPicker();
        sidebarTabButtons.forEach(button => {
            const selected = button === activeTab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected || (!activeTab && button === sidebarTabButtons[0]) ? 0 : -1;
        });
        updateContextSidebar();
        if (changed && view !== 'settings') positionSidebarHighlight(previousView !== 'settings');
        appViews.forEach(section => { section.hidden = section !== panel; });
        $$('.view-tools[open]').forEach(menu => { menu.open = false; });
        if (view === 'datasets') {
            openData();
            refreshFolderDatasets();
        }
        if (view === 'pipelines') loadPipeline();
        if (view === 'studio') loadStudio();
        if (view === 'settings' && changed) {
            activateSettingsTab(activeSettingsTab);
            refreshQuota();
            loadSettingsConnections();
            loadSettingsApiKeys();
        }
        if (view === 'profile' && changed) loadProfileView();
        if (changed && previousView === 'settings' && workspaceReady) refreshPromptModels();
        if (changed && recordHistory && activeTab && workspaceSettings.restore_view) {
            saveWorkspaceSettings({last_view: view}, false);
        }
        if (view === 'workspace' && workspaceReady) {
            if (state.workspace) renderWorkspaceSidebar();
            else loadWorkspace();
        }
        if (view === 'charts') {
            loadChartSources();
            renderCharts();
        }
        if (previousView === 'charts' && changed) {
            for (const menu of $$('.chart-menu[open]')) menu.open = false;
            if (chartControls.full.open) chartControls.full.close();
        }
        if (view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
        if (focus) panel.focus();
    }

    const chartEdits = new Map();
    const chartStudioDetails = new Map();
    const chartSources = {saved: [], studio: []};
    const chartGraph = $('#gallery-plot');
    const chartControls = {
        search: $('#chart-search'), dataset: $('#chart-dataset'), sort: $('#chart-sort'),
        type: $('#chart-type'), rows: $('#chart-data-table'), panel: $('#charts-panel'),
        stage: $('#chart-stage'), fullStage: $('#chart-fullscreen-stage'), full: $('#chart-fullscreen-dialog'),
        library: $('#chart-documents'), exports: $('#chart-export'), open: $('#open-chart-analysis'),
    };
    const chartExportButtons = $$('#chart-export [data-chart-export]');
    const chartTabs = $$('.chart-inspector-tabs [role="tab"]');
    const chartPageSize = 100;
    const chartTypeLabels = {bar: 'Bar', horizontal: 'Horizontal bar', line: 'Line', scatter: 'Scatter',
        pie: 'Pie', heatmap: 'Heatmap', histogram: 'Histogram', box: 'Box plot', other: 'Original'};
    const chartTypePaths = {
        bar: 'M3 20h18M7 17v-5m5 5V8m5 9V4', horizontal: 'M4 4v16m3-13h12M7 12h7m-7 5h11',
        line: 'm3 18 5-6 4 2 7-8', scatter: 'M6 15h.1m4-6h.1m4 5h.1M18 6h.1',
        pie: 'M12 3v9h9A9 9 0 1 1 12 3Zm3 0v6h6a9 9 0 0 0-6-6Z',
        heatmap: 'M4 4h16v16H4zM4 9h16M4 15h16M9 4v16m6-16v16',
        histogram: 'M3 20h18M5 19v-6h4v6m0 0V6h4v13m0 0v-9h4v9m0 0v-4h4v4',
        box: 'M4 12h4m8 0h4M8 8h8v8H8zm4 0v8M4 9v6m16-6v6',
        other: 'M4 4v16h16m-12-5 4-4 3 3 5-6',
    };
    let currentChart;
    let chartRows = [];
    let chartHeaders = [];
    let chartPage = 0;
    let galleryRender = 0;
    let chartLoadingSources;
    let chartReady = false;
    let chartGraphReady = false;

    function downloadFile(href, name) {
        const link = document.createElement('a');
        link.href = href;
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
    }

    function chartKind(traces, plan) {
        if (traces.length > 1 && traces.some(trace => trace.type !== traces[0].type)) return 'other';
        const trace = traces[0] || {};
        if (trace.type === 'scatter' || trace.type === 'scattergl' || !trace.type) {
            return trace.mode?.includes('lines') || (!trace.mode && plan?.grain) ? 'line' : 'scatter';
        }
        if (trace.type === 'bar' && trace.orientation === 'h') return 'horizontal';
        return Object.hasOwn(chartTypeLabels, trace.type) ? trace.type : 'other';
    }

    function chartAxisTitle(title) {
        return (typeof title === 'string' ? title : title?.text) || '';
    }

    function localChartEntry(turn, saved) {
        const result = turn?.result || saved?.baseline || {};
        const spec = chartFor(result) || saved?.chart;
        if (!spec?.data?.length) return null;
        return {
            id: turn?.id || saved.answer_id || 'saved-' + saved.id,
            name: saved?.name || turn?.subject || turn?.question || chartAxisTitle(spec.layout?.title) || saved?.question || 'Untitled chart',
            dataset: result.dataset_name || turn?.run_sources?.dataset_name || result.table_name || saved?.table || '',
            created_at: turn?.time || saved?.created_at,
            spec, result, plan: result.plan || saved?.plan,
            types: spec.data,
            turn: turn?.id, saved: saved?.id,
        };
    }

    function chartCatalog() {
        const savedByAnswer = new Map(chartSources.saved.map(item => [item.answer_id || item.id, item]));
        const library = new Map();
        for (const turn of state.sessions) {
            const entry = localChartEntry(turn, savedByAnswer.get(turn.id));
            if (entry) library.set(entry.id, entry);
        }
        for (const item of savedByAnswer.values()) {
            const entry = localChartEntry(null, item);
            if (entry && !library.has(entry.id)) library.set(entry.id, entry);
        }
        for (const item of chartSources.studio) library.set(item.id, {...item, studio: item.view});
        return [...library.values()];
    }

    function loadChartSources() {
        if (!workspaceReady || chartLoadingSources) return;
        chartLoadingSources = Promise.allSettled([api('GET', '/api/analyses'), api('GET', '/api/studio/charts')])
            .then(([saved, studio]) => {
                if (saved.status === 'fulfilled') chartSources.saved = saved.value.analyses || [];
                if (studio.status === 'fulfilled') chartSources.studio = studio.value.charts || [];
                chartReady = true;
                if (state.view === 'charts') renderCharts();
            }).finally(() => { chartLoadingSources = null; });
    }

    function openChartFromTurn(id) {
        chartControls.search.value = '';
        chartControls.dataset.value = '';
        state.chartId = id;
        switchView('charts', true);
        chartControls.library.querySelector('[aria-pressed="true"]')?.scrollIntoView({block: 'nearest'});
    }

    function renderChartLibrary(entries) {
        const selectedDataset = chartControls.dataset.value;
        const datasets = [...new Set(entries.map(item => item.dataset).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        const values = ['', ...datasets];
        if (values.length !== chartControls.dataset.options.length ||
            values.some((value, index) => chartControls.dataset.options[index]?.value !== value)) {
            chartControls.dataset.replaceChildren(new Option('All datasets', ''), ...datasets.map(dataset => new Option(dataset, dataset)));
            chartControls.dataset.value = datasets.includes(selectedDataset) ? selectedDataset : '';
        }
        const dataset = chartControls.dataset.value;
        const query = chartControls.search.value.trim().toLocaleLowerCase();
        const oldest = chartControls.sort.getAttribute('aria-pressed') === 'true';
        const date = item => Date.parse(item.created_at) || 0;
        const visible = entries.filter(item => (!dataset || item.dataset === dataset) &&
            item.name.toLocaleLowerCase().includes(query))
            .sort((a, b) => (oldest ? date(a) - date(b) : date(b) - date(a)) || a.name.localeCompare(b.name));
        const choice = visible.find(item => item.id === state.chartId) || visible[0];
        $('#chart-count').value = String(visible.length);
        const focused = document.activeElement?.closest('.chart-library-item')?.dataset.chartId;
        const copy = visible.map(item => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'chart-library-item';
            button.dataset.chartId = item.id;
            button.setAttribute('aria-pressed', String(item.id === choice?.id));
            button.title = item.name;
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('aria-hidden', 'true');
            const path = document.createElementNS(svg.namespaceURI, 'path');
            path.setAttribute('d', chartTypePaths[chartKind(item.types, item.plan)]);
            svg.append(path);
            const label = document.createElement('span');
            const name = document.createElement('strong');
            name.textContent = item.name;
            const source = document.createElement('small');
            source.textContent = item.dataset || 'Source unavailable';
            label.append(name, source);
            button.append(svg, label);
            return button;
        });
        chartControls.library.replaceChildren(...copy);
        if (focused) copy.find(button => button.dataset.chartId === focused)?.focus({preventScroll: true});
        const status = $('#chart-library-status');
        status.hidden = visible.length > 0 || !chartReady;
        status.textContent = entries.length ? 'No matching charts' : 'No charts in this workspace';
        return choice;
    }

    function chartFieldLabels(entry) {
        const axes = entry.spec.layout || {};
        const trace = entry.spec.data[0];
        const horizontal = trace.orientation === 'h';
        const category = (entry.plan?.grain ? 'Period' : entry.plan?.by?.[0]) ||
            entry.result?.columns?.[0] || entry.result?.table?.columns?.[0];
        const metric = entry.plan?.metrics?.[0] || entry.result?.columns?.[1] || entry.result?.table?.columns?.[1];
        const label = value => typeof value === 'object' ? value?.alias || value?.column || value?.operation : value;
        return [
            chartAxisTitle(axes.xaxis?.title) || label(horizontal ? metric : category) || 'X',
            chartAxisTitle(axes.yaxis?.title) || label(horizontal ? category : metric) || 'Y',
        ];
    }

    function chartData(entry) {
        const [xLabel, yLabel] = chartFieldLabels(entry);
        const traces = entry.spec.data;
        const rows = [];
        const multiple = traces.length > 1;
        const headers = multiple ? ['Series', xLabel, yLabel] : [xLabel, yLabel];
        for (const [index, trace] of traces.entries()) {
            const add = values => rows.push(multiple ? [trace.name || 'Series ' + (index + 1), ...values] : values);
            if (Array.isArray(trace.z) && trace.z.every(Array.isArray)) {
                if (!headers.includes('Value')) headers.push('Value');
                trace.z.forEach((line, y) => line.forEach((value, x) =>
                    add([trace.x?.[x] ?? x + 1, trace.y?.[y] ?? y + 1, value])));
            } else {
                const x = trace.x || trace.labels || [];
                const y = trace.y || trace.values || [];
                for (let i = 0; i < Math.max(x.length, y.length); i++) {
                    add([x[i] ?? (y.length && !x.length ? i + 1 : null), y[i] ?? null]);
                }
            }
        }
        if (rows.length) return {headers, rows};
        const table = entry.result?.table;
        if (table?.columns?.length) return {headers: table.columns, rows: table.data || []};
        const columns = entry.result?.columns || [];
        return {headers: columns, rows: (entry.result?.records || []).map(row => columns.map(column => row[column]))};
    }

    function renderChartTable() {
        const count = chartRows.length;
        const start = chartPage * chartPageSize;
        const slice = chartRows.slice(start, start + chartPageSize);
        const footer = $('#chart-data-count');
        footer.textContent = count > chartPageSize ? (start + 1) + '–' + (start + slice.length) + ' of ' + fmt(count) + ' rows' :
            fmt(count) + (count === 1 ? ' row' : ' rows');
        $('#chart-pagination').hidden = count <= chartPageSize;
        $('#chart-page-prev').disabled = chartPage === 0;
        $('#chart-page-next').disabled = start + slice.length >= count;
        if (!chartHeaders.length || !count) {
            chartControls.rows.textContent = 'No tabular chart values are available.';
            return;
        }
        const table = document.createElement('table');
        const row = table.createTHead().insertRow();
        for (const value of chartHeaders) {
            const cell = document.createElement('th');
            cell.scope = 'col';
            cell.textContent = value;
            row.append(cell);
        }
        const body = table.createTBody();
        for (const values of slice) {
            const line = body.insertRow();
            for (let index = 0; index < chartHeaders.length; index++) {
                const value = values[index];
                line.insertCell().textContent = value == null ? '—' : String(value);
            }
        }
        chartControls.rows.replaceChildren(table);
        chartControls.rows.scrollTop = 0;
    }

    function chartDetails(entry) {
        const list = $('#chart-details-list');
        const plan = entry.plan || {};
        const available = value => value || 'Unavailable';
        const format = value => Array.isArray(value) ? value.map(format).join(', ') :
            value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
        const fields = entry.result?.actions || [];
        const filters = [
            ...Object.entries(plan.where || {}).map(([label, value]) => label + ' = ' + format(value)),
            ...fields.filter(field => field.op === 'filter').map(field => field.column + ' = ' + format(field.value)),
        ];
        if (plan.date_from) filters.push('From ' + plan.date_from);
        if (plan.date_to) filters.push('Through ' + plan.date_to);
        const generated = entry.created_at && Date.parse(entry.created_at) ? new Date(entry.created_at).toLocaleString() : '';
        const items = [
            ['Source dataset', available(entry.dataset)],
            ['Aggregation', (plan.metrics || []).map(metric => typeof metric === 'string' ? metric : metric.alias || format(metric)).join(', ') ||
                entry.result?.aggregation || (plan.metrics ? 'None' : 'Unavailable')],
            ['Grouped by', [...(plan.by || []), plan.grain].filter(Boolean).join(', ') || 'None recorded'],
            ['Applied filters', filters.join(' · ') || (entry.result?.code && entry.studio === 'sql' ? 'See original SQL query' : 'None recorded')],
            ['Generated', available(generated)],
        ];
        list.replaceChildren(...items.flatMap(([label, value]) => {
            const name = document.createElement('dt');
            const text = document.createElement('dd');
            name.textContent = label;
            text.textContent = value;
            return [name, text];
        }));
    }

    function chartCanConvert(spec) {
        return spec.data.length === 1 && spec.data.every(trace => ['bar', 'scatter', 'scattergl', undefined].includes(trace.type) &&
            Array.isArray(trace.x) && Array.isArray(trace.y) && !trace.xaxis && !trace.yaxis &&
            (trace.orientation === 'h' ? trace.x : trace.y).every(value => value == null || Number.isFinite(value)));
    }

    function chartDisplaySpec(entry, edits) {
        const spec = structuredClone(entry.spec);
        spec.layout ||= {};
        delete spec.layout.title;
        spec.layout.margin = {...spec.layout.margin, t: 12, r: 20};
        const kind = chartKind(spec.data, entry.plan);
        const type = edits.type || kind;
        let labels = chartFieldLabels(entry);
        if (type !== kind && chartCanConvert(spec)) {
            const trace = spec.data[0];
            const fromHorizontal = trace.orientation === 'h';
            const toHorizontal = type === 'horizontal';
            if (fromHorizontal !== toHorizontal) {
                [trace.x, trace.y] = [trace.y, trace.x];
                [spec.layout.xaxis, spec.layout.yaxis] = [spec.layout.yaxis, spec.layout.xaxis];
                labels = [labels[1], labels[0]];
                delete trace.hovertemplate;
            }
            trace.type = type === 'bar' || toHorizontal ? 'bar' : 'scatter';
            if (trace.type === 'bar') {
                trace.orientation = toHorizontal ? 'h' : 'v';
                delete trace.mode;
            } else {
                trace.mode = type === 'line' ? 'lines+markers' : 'markers';
                delete trace.orientation;
            }
        } else if (kind === 'line' && spec.data.length === 1 && !spec.data[0].mode) {
            spec.data[0].mode = 'lines+markers';
        }
        if (['bar', 'horizontal', 'line', 'scatter'].includes(type)) {
            for (const [index, axis] of ['x', 'y'].entries()) {
                const axisLayout = spec.layout[axis + 'axis'] ||= {};
                const name = labels[index];
                const defaultTitle = name === axis.toUpperCase() ? '' : name;
                axisLayout.title = {...(typeof axisLayout.title === 'object' ? axisLayout.title : {}), text: edits[axis] ?? defaultTitle};
            }
            if (entry.plan?.by?.length && !entry.plan.grain) {
                const categories = spec.layout[type === 'horizontal' ? 'yaxis' : 'xaxis'];
                categories.type ||= 'category';
                categories.showgrid ??= false;
            }
        }
        if ('legend' in edits) spec.layout.showlegend = edits.legend;
        spec.layout.uirevision = entry.id + ':' + type;
        spec.data.forEach((trace, index) => {
            if (index in edits) trace.visible = edits[index] ? true : 'legendonly';
        });
        return spec;
    }

    function renderChartProperties(spec, edits) {
        for (const axis of ['x', 'y']) {
            const input = $('#chart-' + axis + '-title');
            input.value = chartAxisTitle(spec.layout[axis + 'axis']?.title);
            input.onchange = () => { edits[axis] = input.value; drawGalleryChart(); };
        }
        const legend = $('#chart-legend');
        legend.checked = spec.layout.showlegend ?? (spec.data.length > 1 || spec.data.some(trace => trace.type === 'pie'));
        legend.onchange = () => { edits.legend = legend.checked; drawGalleryChart(); };
        const series = $('#chart-series');
        series.replaceChildren(...spec.data.map((trace, index) => {
            const label = document.createElement('label');
            const check = document.createElement('input');
            check.type = 'checkbox';
            check.setAttribute('role', 'switch');
            check.checked = trace.visible !== false && trace.visible !== 'legendonly';
            check.onchange = () => { edits[index] = check.checked; drawGalleryChart(); };
            label.append(check, trace.name || 'Series ' + (index + 1));
            return label;
        }));
    }

    function updateChartExports() {
        for (const button of chartExportButtons) {
            button.disabled = button.dataset.chartExport === 'csv' ? !chartRows.length : !chartGraphReady;
        }
    }

    function drawGalleryChart() {
        const entry = currentChart;
        const rendering = ++galleryRender;
        chartGraphReady = false;
        updateChartExports();
        if (!entry) return;
        const kind = chartKind(entry.spec.data, entry.plan);
        const edits = chartEdits.get(entry.id) || {};
        chartEdits.set(entry.id, edits);
        const options = chartCanConvert(entry.spec) ? ['bar', 'horizontal', 'line', 'scatter'] : [kind];
        chartControls.type.replaceChildren(...options.map(type => new Option(chartTypeLabels[type], type)));
        chartControls.type.value = edits.type || kind;
        chartControls.type.disabled = options.length === 1;
        const spec = chartDisplaySpec(entry, edits);
        renderChartProperties(spec, edits);
        Promise.resolve(plot(spec, chartGraph, false, true)).then(() => {
            if (galleryRender !== rendering) return;
            chartGraphReady = Boolean(window.Plotly && chartGraph.data?.length);
            updateChartExports();
        }).catch(error => {
            if (galleryRender === rendering) $('#chart-source').textContent = 'Could not render chart: ' + error.message;
        });
    }

    async function renderCharts() {
        const choice = renderChartLibrary(chartCatalog());
        state.chartId = choice?.id ?? null;
        const panel = chartControls.panel;
        const empty = $('#charts-empty');
        const loading = !chartReady && Boolean(chartLoadingSources);
        const filtered = Boolean(chartControls.search.value.trim() || chartControls.dataset.value);
        const setEmpty = (title, description, ask = false) => {
            currentChart = null;
            chartRows = [];
            galleryRender++;
            chartGraphReady = false;
            chartControls.open.disabled = true;
            panel.hidden = true;
            empty.hidden = false;
            $('#chart-empty-title').textContent = title;
            $('#chart-empty-description').textContent = description;
            $('#chart-empty-action').hidden = !ask;
            $('#chart-crumb-source').hidden = true;
            updateChartExports();
        };
        if (!choice) {
            if (loading) setEmpty('Loading charts…', '');
            else if (filtered) setEmpty('No charts match', 'Try a different search or dataset.');
            else setEmpty('No charts yet', 'Group an analysis by a field to generate a chart.', true);
            return;
        }
        if (choice.studio) {
            let result = chartStudioDetails.get(choice.id);
            if (!result) {
                setEmpty('Loading chart…', '');
                try {
                    const details = await api('GET', '/api/studio/charts/' + encodeURIComponent(choice.id));
                    result = details.result;
                    chartStudioDetails.set(choice.id, result);
                } catch (error) {
                    if (state.chartId === choice.id) setEmpty('Could not open chart', error.message);
                    return;
                }
                if (state.chartId !== choice.id || state.view !== 'charts') return;
            }
            choice.result = result;
            choice.spec = result.chart;
            choice.plan = result.plan;
        }
        if (currentChart?.id !== choice.id) chartPage = 0;
        currentChart = choice;
        panel.hidden = false;
        empty.hidden = true;
        chartControls.open.disabled = false;
        $('#chart-title').textContent = choice.name;
        $('#chart-fullscreen-title').textContent = choice.name;
        const crumb = $('#chart-crumb-source');
        crumb.hidden = !choice.dataset;
        crumb.textContent = choice.dataset;
        const metric = chartFieldLabels(choice)[choice.spec.data[0].orientation === 'h' ? 0 : 1];
        const count = choice.result?.evidence?.matched_rows ?? choice.result?.row_count ?? choice.result?.total;
        $('#chart-source').textContent = [metric === 'Y' || metric === 'X' ? '' : metric, count != null ? fmt(count) + ' records' : '']
            .filter(Boolean).join(' · ');
        $('#chart-data-source').textContent = choice.dataset ? 'Source: ' + choice.dataset : '';
        ({headers: chartHeaders, rows: chartRows} = chartData(choice));
        renderChartTable();
        chartDetails(choice);
        drawGalleryChart();
    }

    chartControls.library.addEventListener('click', event => {
        const button = event.target.closest('[data-chart-id]');
        if (!button) return;
        state.chartId = button.dataset.chartId;
        renderCharts();
    });
    chartControls.search.addEventListener('input', renderCharts);
    chartControls.dataset.addEventListener('change', renderCharts);
    chartControls.sort.addEventListener('click', () => {
        const oldest = chartControls.sort.getAttribute('aria-pressed') !== 'true';
        chartControls.sort.setAttribute('aria-pressed', String(oldest));
        chartControls.sort.title = oldest ? 'Oldest first' : 'Newest first';
        renderCharts();
    });
    chartControls.type.addEventListener('change', () => {
        if (!currentChart) return;
        chartEdits.get(currentChart.id).type = chartControls.type.value;
        drawGalleryChart();
    });
    for (const [id, direction] of [['chart-page-prev', -1], ['chart-page-next', 1]]) {
        $('#' + id).addEventListener('click', () => { chartPage += direction; renderChartTable(); });
    }

    const chartInspectorToggle = $('#chart-inspector-toggle');
    function setChartInspector(open) {
        $('#chart-inspector-content').hidden = !open;
        chartInspectorToggle.setAttribute('aria-expanded', String(open));
        chartInspectorToggle.setAttribute('aria-label', (open ? 'Collapse' : 'Expand') + ' chart information');
        chartInspectorToggle.title = open ? 'Collapse panel' : 'Expand panel';
    }
    function selectChartTab(tab, focus = false) {
        for (const button of chartTabs) {
            button.setAttribute('aria-selected', String(button === tab));
            button.tabIndex = button === tab ? 0 : -1;
            $('#' + button.getAttribute('aria-controls')).hidden = button !== tab;
        }
        setChartInspector(true);
        if (focus) tab.focus();
    }
    chartInspectorToggle.addEventListener('click', () => setChartInspector(chartInspectorToggle.getAttribute('aria-expanded') !== 'true'));
    for (const tab of chartTabs) {
        tab.addEventListener('click', () => selectChartTab(tab));
        tab.addEventListener('keydown', event => {
            if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? chartTabs[0] : event.key === 'End' ? chartTabs.at(-1) :
                chartTabs.find(button => button !== tab);
            selectChartTab(next, true);
        });
    }

    let chartResizeFrame;
    function resizeGalleryChart() {
        cancelAnimationFrame(chartResizeFrame);
        chartResizeFrame = requestAnimationFrame(() => {
            if (chartGraph.clientWidth && chartGraph.clientHeight && chartGraph.data?.length && window.Plotly) {
                Plotly.Plots.resize(chartGraph).catch(() => {});
            }
        });
    }
    const galleryResizeObserver = new ResizeObserver(resizeGalleryChart);
    galleryResizeObserver.observe(chartControls.stage);
    galleryResizeObserver.observe(chartControls.fullStage);
    $('#chart-fullscreen').addEventListener('click', () => {
        chartControls.fullStage.append(chartGraph);
        chartControls.full.showModal();
        resizeGalleryChart();
    });
    chartControls.full.addEventListener('close', () => {
        chartControls.stage.append(chartGraph);
        resizeGalleryChart();
        if (state.view === 'charts') $('#chart-fullscreen').focus({preventScroll: true});
    });

    chartControls.exports.addEventListener('click', async event => {
        const button = event.target.closest('[data-chart-export]');
        if (!button || !currentChart) return;
        const format = button.dataset.chartExport;
        const title = currentChart.name;
        const stem = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 90).trim().replace(/[. ]+$/, '') || 'cipher-chart';
        chartControls.exports.open = false;
        if (format === 'csv') {
            const rows = [chartHeaders, ...chartRows].map(row => row.map(value =>
                typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value) ? "'" + value : value));
            const href = URL.createObjectURL(new Blob([CipherDelimited.csvFormatRows(rows)], {type: 'text/csv;charset=utf-8'}));
            downloadFile(href, stem + '.csv');
            setTimeout(() => URL.revokeObjectURL(href), 30000);
            return;
        }
        const rendering = galleryRender;
        button.disabled = true;
        try {
            const canvas = getComputedStyle(chartGraph).getPropertyValue('--canvas').trim();
            const layout = {...chartGraph.layout, paper_bgcolor: canvas, plot_bgcolor: canvas,
                title: {text: esc(title)}, margin: {...chartGraph.layout.margin, t: 56}};
            const figure = {data: chartGraph.data, layout};
            const href = await Plotly.toImage(figure, {
                format, width: chartGraph.clientWidth, height: chartGraph.clientHeight,
            });
            downloadFile(href, stem + '.' + format);
        } catch (error) {
            showNotice('Could not export chart: ' + error.message);
        } finally {
            if (galleryRender === rendering) updateChartExports();
        }
    });

    document.addEventListener('click', event => {
        for (const menu of $$('.chart-menu[open]')) {
            if (!menu.contains(event.target) || event.target.closest('[data-tool]')) menu.open = false;
        }
    });

    chartControls.open.addEventListener('click', async () => {
        const entry = currentChart;
        if (!entry) return;
        if (entry.turn) {
            selectSession(entry.turn);
        } else if (entry.saved) {
            openAnalysisTool('saved', entry.saved);
        } else if (entry.studio) {
            await loadStudio();
            const dashboard = studioDashboards.get(entry.studio);
            const tab = [...studioChooser.children].find(button => button.dataset.studio === entry.studio);
            if (!dashboard || !tab) {
                showNotice('The original Studio view is unavailable.');
                return;
            }
            switchView('studio');
            selectStudioTab(tab);
            const output = dashboard.panel.querySelector('.results');
            let result = [...output.children].find(article => article.dataset.chartOrigin === entry.id);
            if (!result) result = renderStudioResult(output, entry.question || entry.name, entry.result);
            dashboard.panel.querySelector('.studio-empty').hidden = true;
            result.tabIndex = -1;
            result.focus({preventScroll: true});
            result.scrollIntoView({block: 'start'});
        }
    });

    const chatId = turn => turn.conversation_id || turn.id;

    function titleFromQuestion(question) {
        const request = question.replace(/\s+/g, ' ').trim()
            .replace(/^(?:(?:hi|hey|hello)[,!. ]+)?(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, '');
        const topic = request
            .replace(/^(?:show|tell|give|find|calculate|list|explain|summarize|plot|chart|analyze)\s+(?:me\s+)?(?:about\s+)?(?:the\s+)?/i, '')
            .replace(/^(?:what (?:is|are|was|were)|how much (?:is|was))\s+(?:the\s+)?/i, '')
            .replace(/[?.!]+$/, '').trim();
        const title = topic || request || 'Chat';
        const chars = Array.from(title);
        const short = chars.length > 64 ? chars.slice(0, 61).join('').replace(/\s+\S*$/, '').trimEnd() + '…' : title;
        return short[0].toLocaleUpperCase() + short.slice(1);
    }

    function describeChat(id, turns) {
        const metadata = state.chats[id] || {};
        const title = metadata.title || titleFromQuestion(turns[0].question || turns[0].subject || '');
        return {id, turns, metadata, title};
    }

    function updateChatHeader(turns) {
        const chat = turns.length ? describeChat(chatId(turns[0]), turns) : null;
        chatTitle.textContent = chat?.title || titleFromQuestion(pendingQuestion);
        headerChatMenu.disabled = headerShareChat.disabled = !chat;
    }

    function getActiveChat() {
        const id = conversationId || state.selectedSession;
        const turns = state.sessions.filter(turn => chatId(turn) === id);
        return turns.length ? describeChat(id, turns) : null;
    }

    function setRunDetailsOpen(preferred = showRunDetails) {
        showRunDetails = preferred;
        const open = preferred && !chatHeader.hidden;
        runDetails.hidden = !open;
        headerRunDetails.setAttribute('aria-expanded', String(open));
        thinkingIndicator.setAttribute('aria-expanded', String(open));
        headerRunDetails.dataset.hoverLabel = open ? 'Hide run details' : 'Show run details';
    }

    function renderRunDetails(turns) {
        const chat = turns.length ? chatId(turns[0]) : null;
        if (runDetailsChat !== chat) {
            runDetailsChat = chat;
            runDetailsTurn = null;
        }
        const turn = turns.find(item => item.id === runDetailsTurn) ?? turns.at(-1);
        const empty = $('#run-details-empty');
        empty.hidden = Boolean(turn);
        empty.textContent = pendingQuestion ? 'Details will be available when the answer is ready.' : 'No responses in this chat yet.';
        $('#run-details-content').hidden = !turn;
        if (!turn) return;

        runDetailsResponse.parentElement.hidden = turns.length < 2;
        runDetailsResponse.replaceChildren(...turns.map((item, index) =>
            new Option(`${index + 1}. ${item.subject || item.question || 'Response'}`, item.id)));
        runDetailsResponse.value = turn.id;
        const result = turn.result;
        const source = turn.run_sources || result || turn;
        const changes = $('#run-details-changes');
        const sources = $('#run-details-sources');
        const notes = $('#run-details-notes');
        function add(list, label, description, link) {
            const row = list.appendChild(document.createElement('li'));
            if (link) row.append(link);
            else row.textContent = label;
            if (description) {
                const detail = row.appendChild(document.createElement('small'));
                detail.textContent = description;
            }
            return row;
        }
        function detailButton(label, action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'run-details-link';
            button.textContent = label;
            button.addEventListener('click', action);
            return button;
        }

        changes.replaceChildren();
        if (turn.dataset_selection_changed) {
            add(changes, 'Active dataset changed', source.dataset_name || source.table_name);
        }
        if (chartFor(result)) {
            add(changes, '', 'Available in Charts', detailButton('Chart generated', () => openChartFromTurn(turn.id)));
        }
        for (const analysis of turn.saved_analyses || []) {
            add(changes, '', analysis.name, detailButton('Analysis saved', () => openAnalysisTool('saved')));
        }
        if (changes.children.length) {
            for (const change of changes.children) change.classList.add('run-details-change');
        } else {
            add(changes, 'No workspace changes');
        }

        sources.replaceChildren();
        if (source.table_name || source.dataset_name) {
            add(sources, source.table_name || source.dataset_name, source.snapshot_id ? `Dataset · ${source.snapshot_id}` : 'Dataset');
        }
        for (const path of new Set(source.sources || [])) {
            const name = path.split(/[\\/]/).at(-1);
            add(sources, name || path, 'Dataset file').title = path;
        }
        const attachmentKinds = {dataset: 'Attached dataset', file: 'Attached file', chat: 'Referenced chat'};
        for (const attachment of turn.attachments || []) {
            if (attachment.kind === 'dataset' && (source.sources || []).some(path =>
                path === attachment.name || path.split(/[\\/]/).at(-1) === attachment.name)) continue;
            add(sources, attachment.name, attachmentKinds[attachment.kind]);
        }
        const webSources = chatWebSources(turn);
        for (const item of webSources) {
            const link = document.createElement('a');
            link.href = item.url.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = item.title;
            add(sources, '', item.url.hostname, link);
        }
        if (turn.web && !webSources.length) {
            add(sources, turn.web.error || 'Web search returned no sources.');
        }
        if (!sources.children.length) add(sources, 'No sources recorded for this response.');

        $('#run-details-method').textContent = result?.plan_summary || result?.caption ||
            (result ? 'No method summary recorded.' : 'No completed calculation.');
        notes.replaceChildren();
        if (Number.isInteger(result?.result_rows)) {
            add(notes, `${result.result_rows.toLocaleString()} result rows`).className = 'run-details-result-count';
        }
        for (const note of result?.evidence?.notes || []) add(notes, note);
        const plan = $('#run-details-plan');
        plan.hidden = !result?.plan || !Object.keys(result.plan).length;
        plan.open = false;
        plan.querySelector('pre').textContent = plan.hidden ? '' : JSON.stringify(result.plan, null, 2);
    }

    function chatRow(chat) {
        const row = document.createElement('div');
        row.className = 'session-row';
        row.innerHTML = `<button type="button" class="session-item">
            <span class="session-item-subject"></span></button>
            <button type="button" class="session-options" aria-expanded="false" aria-controls="chat-menu"><span aria-hidden="true">···</span></button>`;
        const button = row.querySelector('.session-item');
        const options = row.querySelector('.session-options');
        const last = chat.turns.at(-1);
        if (chat.id === (conversationId || state.selectedSession)) button.setAttribute('aria-current', 'true');
        button.toggleAttribute('data-unread', Boolean(chat.metadata.unread));
        button.querySelector('.session-item-subject').textContent = chat.title;
        button.setAttribute('aria-label', `${chat.title}${chat.metadata.unread ? ', unread' : ''}`);
        options.dataset.chatId = chat.id;
        options.setAttribute('aria-label', 'Options for ' + chat.title);
        options.dataset.hoverLabel = 'Chat options';
        button.addEventListener('click', () => selectSession(last.id));
        options.addEventListener('click', () => {
            if (chatMenuContext?.trigger === options) closeChatMenu(true);
            else openChatMenu(chat, options);
        });
        row.addEventListener('contextmenu', event => {
            event.preventDefault();
            openChatMenu(chat, options);
        });
        return row;
    }

    function chatGroup(title, chats, collapsible = false) {
        const group = document.createElement(collapsible ? 'details' : 'section');
        const name = document.createElement(collapsible ? 'summary' : 'h3');
        name.className = 'session-group-title';
        name.textContent = title;
        group.className = 'session-group';
        group.append(name, ...chats.map(chatRow));
        return group;
    }

    function renderSessions() {
        closeChatMenu();
        if (state.view === 'charts') renderCharts();
        const filter = $('#session-search').value.trim().toLowerCase();
        const chats = new Map();
        for (const turn of state.sessions) {
            const id = chatId(turn);
            if (!chats.has(id)) chats.set(id, []);
            chats.get(id).push(turn);
        }
        updateChatHeader(chats.get(conversationId || state.selectedSession) || []);
        const visible = [...chats].map(([id, turns]) => describeChat(id, turns))
            .filter(({title, metadata, turns}) => [title, metadata.project, metadata.section,
            ...turns.flatMap(turn => [turn.subject, turn.question, turn.result?.dataset_name])]
            .some(value => (value || '').toLowerCase().includes(filter)));
        visible.sort((a, b) => (b.turns.at(-1).time || '').localeCompare(a.turns.at(-1).time || ''));
        sessionCount.textContent = filter ? visible.length + '/' + chats.size : chats.size;
        if (!visible.length) {
            sessionList.innerHTML = filter ? '<p class="session-list-empty">No matching chats.</p>' :
                '<p class="session-list-empty">Your chats will appear here.</p>';
            return;
        }
        const pinned = [], recent = [], archived = [], sections = new Map();
        for (const chat of visible) {
            const {pinned: isPinned, archived: isArchived, project, section} = chat.metadata;
            const label = [project, section].filter(Boolean).join(' / ');
            if (isArchived) archived.push(chat);
            else if (isPinned) pinned.push(chat);
            else if (!label) recent.push(chat);
            else {
                if (!sections.has(label)) sections.set(label, []);
                sections.get(label).push(chat);
            }
        }
        const groups = [];
        if (pinned.length) groups.push(chatGroup('Pinned', pinned));
        for (const [label, entries] of sections) groups.push(chatGroup(label, entries));
        if (recent.length) groups.push(chatGroup('Recent', recent));
        if (archived.length) {
            const group = chatGroup('Archived', archived, true);
            group.open = Boolean(filter || sessionList.querySelector('details[open]'));
            groups.push(group);
        }
        sessionList.replaceChildren(...groups);
    }

    function closeChatMenu(restoreFocus = false) {
        if (!chatMenuContext) return;
        const {trigger} = chatMenuContext;
        chatMenuContext = null;
        if (chatMenu.matches(':popover-open')) chatMenu.hidePopover();
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({preventScroll: true});
    }

    function openChatMenu(chat, trigger) {
        closeChatMenu();
        chatMenuContext = {chat, trigger};
        trigger.setAttribute('aria-expanded', 'true');
        chatMenu.querySelector('[data-action="pinned"] span').textContent = chat.metadata.pinned ? 'Unpin' : 'Pin';
        chatMenu.querySelector('[data-action="unread"] span').textContent = chat.metadata.unread ? 'Mark as read' : 'Mark as unread';
        chatMenu.querySelector('[data-action="archived"] span').textContent = chat.metadata.archived ? 'Unarchive' : 'Archive';
        chatMenu.showPopover({source: trigger});
        positionChatMenu();
        if (chatMenuContext) chatMenu.querySelector('button').focus({preventScroll: true});
    }

    function positionChatMenu() {
        if (!chatMenuContext || !chatMenu.matches(':popover-open')) return;
        const {trigger} = chatMenuContext;
        const rect = trigger.getBoundingClientRect();
        if (trigger === headerChatMenu) {
            if (!rect.width || rect.bottom <= 0 || rect.top >= window.innerHeight) {
                closeChatMenu();
                return;
            }
            const spaceBelow = window.innerHeight - rect.bottom - 14;
            const above = spaceBelow < 140 && rect.top > spaceBelow;
            chatMenu.style.maxHeight = `${Math.max(0, above ? rect.top - 14 : spaceBelow)}px`;
            chatMenu.style.left = `${Math.max(8, rect.right - chatMenu.offsetWidth)}px`;
            chatMenu.style.top = `${above ? rect.top - 6 - chatMenu.offsetHeight : rect.bottom + 6}px`;
            return;
        }
        chatMenu.style.maxHeight = '';
        const list = sessionList.getBoundingClientRect();
        if (!rect.width || rect.bottom <= Math.max(0, list.top) || rect.top >= Math.min(window.innerHeight, list.bottom)) {
            closeChatMenu();
            return;
        }
        const left = Math.min(rect.right + 5, document.documentElement.clientWidth - chatMenu.offsetWidth - 8);
        const top = Math.min(rect.top, window.innerHeight - chatMenu.offsetHeight - 8);
        chatMenu.style.left = `${Math.max(8, left)}px`;
        chatMenu.style.top = `${Math.max(8, top)}px`;
    }

    function chatPath(id) { return '/api/chats/' + encodeURIComponent(id); }

    async function saveChat(id, changes) {
        state.chats[id] = await api('PATCH', chatPath(id), changes);
        renderSessions();
    }

    function promptChatAction(title, help, value, maxLength = 120) {
        const deleting = value === null;
        $('#chat-dialog-heading').textContent = title;
        $('#chat-dialog-help').textContent = help;
        const confirm = $('#chat-dialog-confirm');
        confirm.textContent = deleting ? 'Permanently delete' : 'Save';
        confirm.classList.toggle('primary', !deleting);
        chatDialogInput.hidden = chatDialogInput.disabled = deleting;
        chatDialogInput.value = value ?? '';
        chatDialogInput.maxLength = maxLength;
        chatDialog.returnValue = '';
        const result = new Promise(resolve => {
            chatDialog.addEventListener('close', () => {
                resolve(chatDialog.returnValue === 'confirm' ? chatDialogInput.value.trim() : null);
            }, {once: true});
        });
        chatDialog.showModal();
        if (deleting) chatDialog.querySelector('[value="cancel"]').focus();
        else {
            chatDialogInput.focus();
            chatDialogInput.select();
        }
        return result;
    }

    function chatTranscript(chat) {
        const parts = chat.turns.map(turn => {
            const text = `## You\n\n${turn.question || turn.subject}\n\n## Cipher\n\n${turn.summary || turn.result?.summary || ''}`;
            const sources = chatWebSources(turn);
            if (!sources.length) return text;
            const context = turn.web.context ? '\n\n### Web context\n\n' + turn.web.context : '';
            return text + context + '\n\n### Sources\n\n' + sources.map((source, index) =>
                `${index + 1}. ${source.title} · <${source.url.href}>`).join('\n');
        });
        return `# ${chat.title}\n\n${parts.join('\n\n---\n\n')}\n`;
    }

    function chatWebSources(turn) {
        const sources = [];
        for (const source of turn.web?.sources || []) {
            try {
                const url = new URL(source.url);
                if (url.protocol === 'https:' && !url.username && !url.password) sources.push({ ...source, url });
            } catch (_) { /* Ignore an invalid source URL. */ }
        }
        return sources;
    }

    function webContext(turn, reveal = false) {
        const reply = document.createElement('section');
        reply.className = 'web-reply';
        const provider = document.createElement('p');
        provider.className = 'web-reply-label';
        const sources = chatWebSources(turn);
        provider.textContent = turn.web.provider ? 'Web context · ' + turn.web.provider : 'Web context';
        reply.append(provider);
        const context = turn.web.context || turn.web.error || (!sources.length && 'No matching sources found.');
        if (context) {
            const summary = document.createElement('div');
            summary.className = 'chat-reply reply-markdown';
            renderReply(summary, buildMarkdown(context), reveal && Boolean(turn.web.context), 35);
            reply.append(summary);
        }
        if (!sources.length) return reply;
        const list = document.createElement('ol');
        list.className = 'web-source-list';
        list.setAttribute('aria-label', 'Search sources');
        for (const source of sources) {
            const item = list.appendChild(document.createElement('li'));
            const link = document.createElement('a');
            link.href = source.url.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = source.title;
            const domain = document.createElement('small');
            domain.textContent = source.url.hostname;
            item.append(link, domain);
            if (source.snippet) {
                const snippet = document.createElement('p');
                snippet.textContent = source.snippet;
                item.append(snippet);
            }
        }
        reply.append(list);
        return reply;
    }

    async function openChatWindow(id) {
        const openNative = window.pywebview?.api?.open_chat_window;
        if (openNative) {
            if (!await openNative(id)) throw new Error('Could not open a new Cipher window.');
            return;
        }
        const url = new URL(window.location.href);
        url.searchParams.set('chat', id);
        window.open(url, '_blank', 'noopener');
    }

    async function runChatAction(chat, action, trigger) {
        if (workInProgress) return;
        workInProgress = true;
        try {
            if (action === 'window') await openChatWindow(chat.id);
            else if (action === 'copy') {
                await navigator.clipboard.writeText(chatTranscript(chat));
                showNotice('Chat transcript copied.');
            } else if (action === 'share') {
                const url = URL.createObjectURL(new Blob([chatTranscript(chat)], {type: 'text/markdown;charset=utf-8'}));
                const link = document.createElement('a');
                link.href = url;
                link.download = `cipher-chat-${chat.id.slice(0, 8)}.md`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            } else if (action === 'branch') {
                const branch = await api('POST', chatPath(chat.id) + '/branch');
                await loadSessions();
                selectSession(branch.turn_id, false);
                homeThread.focus();
                showNotice('Chat branch created.');
                return;
            } else if (action === 'delete') {
                const confirm = await promptChatAction('Permanently delete chat?', `“${chat.title}” and all its turns and chat exports will be deleted.`, null);
                if (confirm === null) return;
                const wasCurrent = chat.id === (conversationId || state.selectedSession);
                await api('DELETE', chatPath(chat.id));
                await loadSessions();
                if (wasCurrent) resetStage();
                showNotice('Chat deleted.');
            } else if (['pinned', 'unread', 'archived'].includes(action)) {
                const enabled = !chat.metadata[action];
                await saveChat(chat.id, {[action]: enabled});
                if (action === 'archived') {
                    if (enabled && chat.id === (conversationId || state.selectedSession)) resetStage();
                    showNotice(enabled ? 'Chat moved to Archived.' : 'Chat unarchived.');
                }
            } else {
                const fields = {
                    title: ['Rename chat', 'Clear the name to restore the automatic title.', chat.title],
                    project: ['Set project', 'Group this chat under a project name in the sidebar.', chat.metadata.project || ''],
                    section: ['Move to section', 'Enter a section name or leave it blank to remove the section.', chat.metadata.section || ''],
                };
                const [title, help, value] = fields[action];
                const updated = await promptChatAction(title, help, value, action === 'title' ? 120 : 60);
                if (updated === null) return;
                await saveChat(chat.id, {[action]: updated});
            }
            const options = sessionList.querySelector(`[data-chat-id="${CSS.escape(chat.id)}"]`);
            if (trigger?.offsetWidth) trigger.focus({preventScroll: true});
            else if (options?.offsetWidth) options.focus({preventScroll: true});
            else (sessionList.querySelector('summary') || $('#session-search')).focus({preventScroll: true});
        } catch (error) {
            showNotice(error.message || 'Could not update this chat.');
        } finally {
            workInProgress = false;
        }
    }

    chatMenu.addEventListener('toggle', () => {
        if (!chatMenu.matches(':popover-open')) closeChatMenu();
    });
    chatMenu.addEventListener('click', event => {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (!action || !chatMenuContext) return;
        const {chat, trigger} = chatMenuContext;
        closeChatMenu(true);
        runChatAction(chat, action, trigger);
    });
    chatMenu.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = [...chatMenu.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus();
    });
    window.addEventListener('scroll', positionChatMenu, {capture: true, passive: true});
    window.addEventListener('resize', positionChatMenu);

    async function deleteSession(id) {
        if (workInProgress || !window.confirm('Delete this question and its result?')) return;
        workInProgress = true;
        showLoading();
        try {
            await api('DELETE', '/api/sessions/' + encodeURIComponent(id));
            const deleted = state.sessions.find(turn => turn.id === id);
            state.sessions = state.sessions.filter(turn => turn.id !== id);
            const remaining = deleted ? state.sessions.filter(turn => chatId(turn) === chatId(deleted)) : [];
            if (deleted && !remaining.length) delete state.chats[chatId(deleted)];
            if (state.selectedSession === id) {
                if (remaining.length) selectSession(remaining.at(-1).id, false);
                else resetStage();
            } else {
                renderChat();
                renderSessions();
            }
        } catch (error) {
            showNotice('Could not delete this question. ' + error.message);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    function clearResultDetails() {
        analysisGrid.classList.add('hidden');
        queueHomeChart(() => {
            if (mainPlot.classList.contains('js-plotly-plot')) Plotly.purge(mainPlot);
            mainPlot.replaceChildren();
        });
        state.answer = null;
    }

    function answerAction(label, icon, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-header-button';
        button.innerHTML = '<svg class="nav-icon" aria-hidden="true"><use/></svg>';
        setAnswerAction(button, label, icon);
        button.addEventListener('click', action);
        return button;
    }

    function setAnswerAction(button, label, icon) {
        button.setAttribute('aria-label', label);
        button.querySelector('use').setAttribute('href', '#' + icon);
    }

    function answerText(turn) {
        return [turn.result?.summary || turn.summary, ...(turn.result?.takeaways || []), turn.web?.context]
            .filter(Boolean).join('\n\n');
    }

    function updateReadAloudButton(id) {
        const button = $(`[data-reading-answer="${CSS.escape(id)}"]`);
        if (!button) return;
        const active = readingAnswer?.id === id;
        setAnswerAction(button, active ? 'Stop reading' : 'Read aloud', active ? 'icon-answer-stop' : 'icon-answer-read');
        button.setAttribute('aria-pressed', String(active));
    }

    function finishReading(utterance) {
        if (readingAnswer?.utterance !== utterance) return;
        const {id} = readingAnswer;
        readingAnswer = null;
        updateReadAloudButton(id);
    }

    function stopReading() {
        if (!readingAnswer) return;
        finishReading(readingAnswer.utterance);
        window.speechSynthesis.cancel();
    }

    function readAnswer(turn) {
        const wasReading = readingAnswer?.id === turn.id;
        stopReading();
        if (wasReading) return;
        const utterance = new SpeechSynthesisUtterance(answerText(turn));
        utterance.lang = document.documentElement.lang || 'en';
        const voices = window.speechSynthesis.getVoices().filter(voice => voice.localService);
        const voice = voices.find(item => item.lang.split('-')[0] === utterance.lang.split('-')[0]) || voices[0];
        if (voice) utterance.voice = voice;
        utterance.onend = () => finishReading(utterance);
        utterance.onerror = () => {
            if (readingAnswer?.utterance !== utterance) return;
            finishReading(utterance);
            showNotice('Could not read this answer aloud. Check the Windows speech settings or try again.');
        };
        readingAnswer = {id: turn.id, utterance};
        updateReadAloudButton(turn.id);
        window.speechSynthesis.speak(utterance);
    }

    function answerActions(turn) {
        const copy = answerAction('Copy answer', 'icon-answer-copy', async () => {
            const sources = chatWebSources(turn).map(source => `${source.title} · ${source.url.href}`);
            try {
                await navigator.clipboard.writeText([answerText(turn), ...sources].filter(Boolean).join('\n\n'));
                showNotice('Answer copied.');
            } catch (_) {
                showNotice('Could not copy the answer to the clipboard.');
            }
        });
        const read = answerAction('Read aloud', 'icon-answer-read', () => readAnswer(turn));
        read.dataset.readingAnswer = turn.id;
        read.disabled = !window.speechSynthesis || !window.SpeechSynthesisUtterance;
        read.setAttribute('aria-pressed', 'false');
        if (readingAnswer?.id === turn.id) {
            setAnswerAction(read, 'Stop reading', 'icon-answer-stop');
            read.setAttribute('aria-pressed', 'true');
        }
        const helpful = answerAction('Good response', 'icon-answer-like', () => rate('positive'));
        const unhelpful = answerAction('Bad response', 'icon-answer-dislike', () => rate('negative'));
        function showRating() {
            helpful.setAttribute('aria-pressed', String(turn.feedback === 'positive'));
            unhelpful.setAttribute('aria-pressed', String(turn.feedback === 'negative'));
        }
        async function rate(value) {
            helpful.disabled = unhelpful.disabled = true;
            try {
                const {rating} = await api('PATCH', '/api/sessions/' + encodeURIComponent(turn.id) + '/feedback',
                    {rating: turn.feedback === value ? null : value});
                turn.feedback = rating;
                const current = state.sessions.find(item => item.id === turn.id);
                if (current) current.feedback = rating;
                showRating();
                showNotice(rating ? 'Feedback saved in this workspace.' : 'Feedback removed.');
            } catch (error) {
                showNotice(error.message);
            } finally {
                helpful.disabled = unhelpful.disabled = false;
            }
        }
        showRating();
        const retry = answerAction('Retry answer', 'icon-answer-retry', () => submitQuestion(turn.question, turn));
        if (turn.question) retry.dataset.retryAnswer = '';
        retry.disabled = workInProgress || quotaExhausted() || !turn.question;
        return [copy, read, helpful, unhelpful, retry];
    }

    function renderChat(scroll = false, revealLatest = false) {
        const current = conversationId || state.selectedSession;
        const turns = current ? state.sessions.filter(turn => chatId(turn) === current) : [];
        const visible = Boolean(turns.length || pendingQuestion || !sessionContext.hidden);
        headerRunDetails.hidden = !turns.length && !pendingQuestion;
        chatHeader.hidden = !visible;
        updateChatHeader(turns);
        renderRunDetails(turns);
        setRunDetailsOpen();
        if (visible !== homeIntro.hidden) {
            homeIntro.hidden = visible;
            homeThread.hidden = !visible;
            homeCanvas.classList.toggle('has-chat', visible);
        }
        clearResultDetails();
        chatMessages.replaceChildren();
        let anchor;
        const questionNode = text => {
            const bubble = document.createElement('p');
            bubble.className = 'chat-question';
            bubble.textContent = text;
            return bubble;
        };
        for (const turn of turns) {
            const row = document.createElement('article');
            row.className = 'chat-turn';
            row.append(questionNode(turn.question || turn.subject || 'Question'));
            if (turn.attachments?.length) row.append(chatAttachmentList(turn.attachments));
            chatMessages.append(row);
            const selected = turn.id === state.selectedSession;
            if (selected) anchor = row;
            if (selected && turn.result) {
                row.append(analysisGrid);
                renderAnswer(turn.result, revealLatest);
            } else {
                const summary = document.createElement('div');
                summary.className = 'chat-reply reply-markdown';
                row.append(summary);
                const text = turn.summary || turn.result?.summary || 'Cipher could not answer this question.';
                renderReply(summary, buildMarkdown(text), selected && revealLatest);
            }
            if (turn.web) row.append(webContext(turn, selected && revealLatest));
            const actions = document.createElement('div');
            actions.className = 'chat-turn-actions';
            actions.append(...answerActions(turn));
            if (!selected && turn.result) {
                const show = document.createElement('button');
                show.type = 'button';
                show.className = 'button';
                show.textContent = 'View result';
                show.addEventListener('click', () => selectSession(turn.id));
                actions.append(show);
            }
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'chat-delete';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', 'Delete question: ' + (turn.subject || turn.question));
            remove.addEventListener('click', () => deleteSession(turn.id));
            actions.append(remove);
            row.append(actions);
        }
        if (pendingQuestion) {
            anchor = questionNode(pendingQuestion);
            chatMessages.append(anchor);
            const attachments = pendingRetry ? pendingRetry.attachments : draftAttachments;
            if (attachments?.length) chatMessages.append(chatAttachmentList(attachments));
        }
        if (scroll && anchor) {
            const topInset = parseFloat(getComputedStyle(homeThread).scrollPaddingBlockStart);
            homeThread.scrollTop = anchor.offsetTop - topInset;
        }
    }

    function resetStage() {
        stopReading();
        showRunDetails = false;
        state.selectedSession = null;
        conversationId = null;
        pendingQuestion = '';
        pendingRetry = null;
        sessionContextText.textContent = '';
        sessionContext.hidden = true;
        renderChat();
        renderSessions();
    }

    let noticeTimer;
    let noticeFade;
    function showNotice(message) {
        if (!message || workspaceSettings.notifications === false) return;
        const notice = $('#workspace-notice');
        clearTimeout(noticeTimer);
        noticeFade?.cancel();
        notice.textContent = message;
        notice.hidden = false;
        noticeTimer = setTimeout(() => {
            if (motionReduced()) {
                notice.hidden = true;
                return;
            }
            noticeFade = notice.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
            noticeFade.onfinish = () => { notice.hidden = true; };
        }, 4500);
    }

    function selectSession(id, navigate = true, revealLatest = false) {
        if (navigate && workInProgress) return;
        const selected = state.sessions.find(turn => turn.id === id);
        if (!selected) return;
        if (chatId(selected) !== (conversationId || state.selectedSession) && !pendingQuestion) {
            showRunDetails = false;
        }
        if (conversationId && chatId(selected) !== conversationId) stopReading();
        state.selectedSession = id;
        conversationId = selected.conversation_id || null;
        pendingQuestion = '';
        pendingRetry = null;
        const returnThinkingFocus = document.activeElement === thinkingIndicator;
        sessionContext.hidden = true;
        if (navigate) switchView('home');
        renderChat(true, revealLatest);
        if (returnThinkingFocus && !headerRunDetails.hidden) headerRunDetails.focus({preventScroll: true});
        renderSessions();
        if (workspaceSettings.restore_chat) saveWorkspaceSettings({last_chat: chatId(selected)}, false);
        if (navigate) {
            homeThread.focus({ preventScroll: true });
            const chat = chatId(selected);
            if (state.chats[chat]?.unread) saveChat(chat, {unread: false}).catch(error => showNotice(error.message));
        }
    }

    function renderAnswer(result, reveal = false) {
        state.answer = result;
        analysisGrid.classList.remove('hidden');
        metricStrip.innerHTML = (result.tiles || []).slice(0, 5).map(tile => `<article class="metric"><span class="metric-label">${esc(tile.label)}</span><strong class="metric-value">${esc(tile.value)}</strong><span class="metric-note">${esc(tile.note || tile.about || '')}</span></article>`).join('');
        if (!metricStrip.children.length) metricStrip.innerHTML = '<article class="metric"><span class="metric-label">RESULT</span><strong class="metric-value">READY</strong></article>';
        renderReply(answerSummary, buildMarkdown(result.summary || 'Cipher completed this analysis.'), reveal);
        answerModel.textContent = `${result.model || 'Cipher engine'} / ${result.snapshot_id || 'current workspace'}`;
        plotCaption.textContent = result.caption || 'Computed from the active dataset';
        $('#view-answer-chart').hidden = !chartFor(result);
        renderEvidence(result);
        planOutput.textContent = JSON.stringify(result.plan || {}, null, 2);
        planOutput.hidden = true; togglePlan.textContent = 'Query plan'; togglePlan.setAttribute('aria-expanded', 'false');
        const takeaways = result.takeaways || [];
        takeawaysCard.replaceChildren();
        if (takeaways.length) {
            const heading = document.createElement('h2');
            heading.textContent = 'What to notice';
            const list = document.createElement('ul');
            for (const [index, text] of takeaways.entries()) {
                const item = list.appendChild(document.createElement('li'));
                item.className = 'reply-markdown';
                renderReply(item, buildMarkdown(text), reveal, 35 * (index + 1));
            }
            takeawaysCard.append(heading, list);
        }
        const chart = chartFor(result);
        $('#plot-wrap').hidden = !chart;
        if (state.view === 'home' && chart) plot(chart);
    }
    function renderEvidence(result) {
        const target = $('#answer-evidence');
        const columns = result.columns || [];
        const rows = result.records || [];
        const link = format => 'api/export/' + format + '?answer_id=' + encodeURIComponent(result.id);
        target.replaceChildren();

        const source = document.createElement('p');
        source.textContent = [result.dataset_name, result.table_name, result.snapshot_id || 'Live import']
            .filter(Boolean).join(' · ');
        target.append(source);

        const summary = document.createElement('p');
        summary.textContent = result.plan_summary || '';
        target.append(summary);
        if (result.evidence?.notes?.length) {
            const details = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = 'How this was calculated';
            const notes = document.createElement('ul');
            result.evidence.notes.forEach(text => {
                const note = document.createElement('li');
                note.textContent = text;
                notes.append(note);
            });
            details.append(label, notes);
            target.append(details);
        }

        if (columns.length) {
            const details = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = 'Result rows (' + rows.length + ' of ' + result.result_rows + ')';
            const table = document.createElement('table');
            const header = table.createTHead().insertRow();
            columns.forEach(column => {
                const cell = document.createElement('th');
                cell.textContent = column;
                header.append(cell);
            });
            const body = table.createTBody();
            rows.forEach(record => {
                const row = body.insertRow();
                columns.forEach(column => { row.insertCell().textContent = record[column] ?? ''; });
            });
            details.append(label, table);
            target.append(details);
        }

        const exports = document.createElement('nav');
        const formats = result.exports || ['csv', 'markdown', 'html'];
        formats.forEach(format => {
            const href = apiBase + '/' + link(format);
            const anchor = document.createElement('a');
            anchor.href = href;
            anchor.textContent = 'Export ' + format.toUpperCase();
            exports.append(anchor);
        });
        if (result.evidence && formats.includes('csv') && formats.includes('json')) {
            const bundle = document.createElement('a');
            bundle.href = apiBase + '/' + link('data-bundle');
            bundle.textContent = 'CSV with calculation details';
            exports.append(bundle);
        }
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.textContent = 'Save analysis';
        pin.addEventListener('click', async () => {
            const name = window.prompt('Name this analysis', result.question);
            if (name === null) return;
            try {
                await api('POST', '/api/analyses', { answer_id: result.id, name });
                await loadSessions();
                renderRunDetails(getActiveChat()?.turns || []);
                showNotice('Analysis saved. Open Saved analyses to refresh it.');
            } catch (error) { showNotice(error.message); }
        });
        exports.append(pin);
        target.append(exports);
    }

    async function loadSessions() {
        const response = await api('GET', '/api/sessions');
        state.sessions = response.sessions || [];
        state.chats = response.chats || {};
        if (state.selectedSession && !state.sessions.some(item => item.id === state.selectedSession)) state.selectedSession = null;
        renderSessions();
    }

    const workspaceTypes = {
        md: ['Markdown', 'text'], txt: ['Plain text', 'text'], docx: ['Word document', 'text'],
        csv: ['CSV', 'table'], tsv: ['TSV', 'table'], xlsx: ['Excel workbook', 'table'], parquet: ['Parquet', 'table'],
        json: ['JSON', 'code'], yaml: ['YAML', 'code'], yml: ['YAML', 'code'], toml: ['TOML', 'code'],
        py: ['Python', 'code'], rs: ['Rust', 'code'], sql: ['SQL', 'code'], log: ['Log', 'code'],
        png: ['PNG image', 'image'], jpg: ['JPEG image', 'image'], jpeg: ['JPEG image', 'image'],
        gif: ['GIF image', 'image'], webp: ['WebP image', 'image'], pdf: ['PDF', 'pdf'],
    };
    const workspaceIcons = {
        folder: '<use href="#icon-workspace"/>',
        table: '<use href="#icon-datasets"/>',
        text: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
        code: '<path d="M9 4H8a2 2 0 0 0-2 2v3a3 3 0 0 1-2 3 3 3 0 0 1 2 3v3a2 2 0 0 0 2 2h1m6-16h1a2 2 0 0 1 2 2v3a3 3 0 0 0 2 3 3 3 0 0 0-2 3v3a2 2 0 0 1-2 2h-1"/>',
        image: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m5 17 5-5 3 3 2-2 4 4"/>',
        pdf: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M8.5 16c1.5-1 2.5-3.5 2.5-5 0 2 2 3 4.5 3-2.5 0-5 1-7 2z"/>',
    };

    function workspaceFileType(file) {
        const suffix = file.name?.match(/\.([^.]+)$/)?.[1];
        const extension = String(file.extension || suffix || '').replace(/^\./, '').toLowerCase();
        if (Object.hasOwn(workspaceTypes, extension)) {
            const [label, kind] = workspaceTypes[extension];
            return {extension, label, kind};
        }
        return {extension, label: 'File', kind: 'other'};
    }

    function workspaceFileIcon(file, extra = '') {
        const kind = file.type === 'directory' ? 'folder' : workspaceFileType(file).kind;
        return `<svg class="nav-icon workspace-file-icon ${extra}" data-icon-kind="${kind}" viewBox="0 0 24 24" aria-hidden="true">${workspaceIcons[kind] || workspaceIcons.text}</svg>`;
    }

    function directoryIsOpen(path) {
        return state.openFolders.has(path);
    }

    function renderWorkspaceTree(nodes, depth = 0) {
        return (nodes || []).map(node => {
            const isDirectory = node.type === 'directory';
            const isOpen = isDirectory && directoryIsOpen(node.path);
            const children = node.children ?? folderChildren.get(node.path);
            if (isOpen && !children) loadFolderDirectory(node.path);
            const depthStyle = `--tree-depth:${depth}`;
            const disclosure = isDirectory
                ? '<svg class="tree-disclosure nav-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>'
                : '';

            const itemState = isDirectory ? `aria-expanded="${isOpen}"` : node.path === state.activeFile ? 'aria-current="true"' : '';
            return `<div class="workspace-tree-node" style="${depthStyle}">
                <button type="button" class="workspace-tree-item ${isDirectory ? 'workspace-tree-folder' : 'workspace-tree-file'}" role="treeitem" ${itemState} data-path="${esc(node.path)}" data-kind="${esc(node.type)}">
                    ${disclosure}${workspaceFileIcon(node, 'tree-icon')}<span class="workspace-tree-label">${esc(node.name)}</span>
                </button>${isOpen ? `<div class="workspace-tree-children" role="group">${children ? renderWorkspaceTree(children, depth + 1) : '<p class="session-list-empty">Loading folder…</p>'}</div>` : ''}
            </div>`;
        }).join('');
    }

    function bindWorkspaceTree(container) {
        container.querySelectorAll('.workspace-tree-item').forEach(button => button.addEventListener('click', async () => {
            const { path, kind } = button.dataset;
            if (kind === 'directory') {
                state.openFolders.has(path) ? state.openFolders.delete(path) : state.openFolders.add(path);
                renderWorkspaceSidebar();
                return;
            }
            await openWorkspaceFile(path);
        }));
    }

    function renderWorkspaceSidebar() {
        if (!state.workspace) return;
        const sidebarTree = $('#workspace-tree-sidebar');
        const focused = sidebarTree.contains(document.activeElement) ? document.activeElement.dataset.path : null;
        sidebarTree.innerHTML = renderWorkspaceTree(state.workspace.tree);
        bindWorkspaceTree(sidebarTree);
        if (focused) sidebarTree.querySelector(`[data-path="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }

    $('#workspace-tree-sidebar').addEventListener('keydown', event => {
        const item = event.target.closest('[role="treeitem"]');
        if (!item || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const items = [...$('#workspace-tree-sidebar').querySelectorAll('[role="treeitem"]')];
        const position = items.indexOf(item);
        if (position < 0) return;
        event.preventDefault();
        if (event.key === 'Home') items[0]?.focus();
        if (event.key === 'End') items.at(-1)?.focus();
        if (event.key === 'ArrowUp') items[position - 1]?.focus();
        if (event.key === 'ArrowDown') items[position + 1]?.focus();
        if (event.key === 'ArrowRight' && item.dataset.kind === 'directory') {
            if (item.getAttribute('aria-expanded') === 'false') item.click();
            else item.parentElement.querySelector('.workspace-tree-children [role="treeitem"]')?.focus();
        }
        if (event.key === 'ArrowLeft') {
            if (item.getAttribute('aria-expanded') === 'true') item.click();
            else item.parentElement.parentElement.closest('.workspace-tree-node')?.firstElementChild.focus();
        }
    });

    async function loadFolderDirectory(path) {
        if (loadingFolders.has(path) || !path.startsWith('folder')) return;
        const revision = folderRevision;
        loadingFolders.add(path);
        try {
            const { children } = await api('GET', '/api/workspace/folder/tree?path=' + encodeURIComponent(path));
            if (revision === folderRevision) folderChildren.set(path, children);
        } catch (error) {
            if (revision !== folderRevision) return;
            folderChildren.set(path, []);
            showNotice(error.message);
        } finally {
            if (revision === folderRevision) {
                loadingFolders.delete(path);
                renderWorkspaceSidebar();
            }
        }
    }

    let cipherMatcher;
    function loadCipherMatcher() {
        return cipherMatcher ??= import('./cipher-match.mjs?v=1').then(module => module.default).catch(error => {
            cipherMatcher = null;
            throw error;
        });
    }

    const workspaceQuickQuery = $('#workspace-quick-query');
    const workspaceQuickResults = $('#workspace-quick-results');
    const workspaceQuickStatus = $('#workspace-quick-status');
    const workspaceTree = $('#workspace-tree-sidebar');
    const workspaceExplorerStorageKey = 'cipher-workspace-explorer';
    let workspaceQuickRequest = 0;
    let workspaceIndexOwner;
    let workspaceIndexData;
    let workspaceExplorerCollapsed = false;

    try {
        const savedExplorer = JSON.parse(localStorage.getItem(workspaceExplorerStorageKey));
        workspaceExplorerCollapsed = savedExplorer?.collapsed === true;
    } catch {}

    function saveWorkspaceExplorerLayout() {
        try {
            localStorage.setItem(workspaceExplorerStorageKey, JSON.stringify({collapsed: workspaceExplorerCollapsed}));
        } catch {}
    }

    function setWorkspaceExplorerCollapsed(collapsed) {
        workspaceExplorerCollapsed = collapsed;
        if (!workspaceExplorerToggle.hidden) {
            workspaceExplorer.hidden = collapsed;
            contextSidebar.hidden = collapsed;
        }
        workspaceExplorerToggle.setAttribute('aria-expanded', String(!collapsed));
        const label = (collapsed ? 'Expand' : 'Collapse') + ' workspace explorer';
        workspaceExplorerToggle.setAttribute('aria-label', label);
        workspaceExplorerToggle.title = label;
    }

    setWorkspaceExplorerCollapsed(workspaceExplorerCollapsed);
    workspaceExplorerToggle.addEventListener('click', () => {
        setWorkspaceExplorerCollapsed(!workspaceExplorerCollapsed);
        saveWorkspaceExplorerLayout();
    });

    function indexedWorkspaceFiles(nodes, files = new Map()) {
        for (const node of nodes) {
            if (node.type === 'directory') indexedWorkspaceFiles(node.children || folderChildren.get(node.path) || [], files);
            else if (typeof node.path === 'string') files.set(node.path, node);
        }
        return files;
    }

    function workspaceIndex() {
        if (!workspaceIndexData || workspaceIndexOwner !== state.workspace) {
            workspaceIndexOwner = state.workspace;
            const tree = state.workspace?.tree || [];
            const metadata = api('GET', '/api/workspace/index').catch(() => api('GET', '/api/workspace/context'));
            const entry = Promise.all([loadCipherMatcher(), metadata]).then(([Match, {files, limited}]) => {
                const known = indexedWorkspaceFiles(tree);
                for (const file of files || []) if (!known.has(file.path)) known.set(file.path, file);
                const index = new Match([...known.values()], {
                    keys: [{name: 'name', weight: 2}, 'path'], ignoreLocation: true, threshold: .42,
                });
                return {index, limited};
            });
            workspaceIndexData = entry;
            entry.catch(() => { if (workspaceIndexData === entry) workspaceIndexData = null; });
        }
        return workspaceIndexData;
    }

    async function findWorkspaceFiles() {
        const request = ++workspaceQuickRequest;
        const query = workspaceQuickQuery.value.trim();
        workspaceQuickResults.replaceChildren();
        workspaceQuickResults.hidden = true;
        workspaceQuickStatus.hidden = !query;
        workspaceTree.hidden = Boolean(query);
        if (!query) return;
        workspaceQuickStatus.textContent = 'Searching indexed files…';
        try {
            const {index, limited} = await workspaceIndex();
            if (request !== workspaceQuickRequest) return;
            const matches = index.search(query, {limit: 24});
            for (const {item: file} of matches) {
                const row = document.createElement('li');
                const button = document.createElement('button');
                button.className = 'workspace-search-result';
                button.type = 'button';
                button.innerHTML = workspaceFileIcon(file);
                const labels = document.createElement('span');
                const name = document.createElement('strong');
                name.textContent = file.name;
                const directory = document.createElement('small');
                directory.textContent = workspaceBreadcrumbs(file).map(part => part.label).join(' / ');
                labels.append(name, directory);
                button.append(labels);
                button.onclick = async () => {
                    await openWorkspaceFile(file.path);
                    editorPanel.focus();
                };
                row.append(button);
                workspaceQuickResults.append(row);
            }
            workspaceQuickResults.hidden = !matches.length;
            workspaceQuickStatus.textContent = !matches.length ? 'No matching files.' : '';
            if (limited) workspaceQuickStatus.textContent += (matches.length ? '' : ' ') + 'File index limit reached.';
            workspaceQuickStatus.hidden = !workspaceQuickStatus.textContent;
        } catch (_) {
            if (request === workspaceQuickRequest) workspaceQuickStatus.textContent = 'File search is unavailable.';
        }
    }

    workspaceQuickQuery.addEventListener('input', findWorkspaceFiles);
    workspaceQuickQuery.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        workspaceQuickResults.querySelector('button')?.click();
    });

    const datasetSearch = $('#dataset-explorer-search');

    function renderDatasetSidebar() {
        const list = $('#dataset-sidebar-list');
        const workspace = state.workspace;
        if (!workspace) return;
        const query = datasetSearch.value.trim().toLocaleLowerCase();
        const active = workspace.folder_source || workspace.active_file;
        const focused = list.contains(document.activeElement) ? document.activeElement.dataset.datasetPath : null;
        let restoreFocus;
        list.replaceChildren();
        function group(title, entries, empty = '') {
            const files = query ? entries.filter(file => [file.name, file.path, file.directory].some(value =>
                value?.toLocaleLowerCase().includes(query))) : entries;
            if (!files.length && (!empty || (query && folderDatasets))) return;
            const section = document.createElement('section');
            section.className = 'dataset-file-group';
            const heading = document.createElement('h3');
            heading.textContent = title;
            section.append(heading);
            for (const file of files) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'session-item dataset-file';
                button.dataset.datasetPath = file.path;
                button.title = file.name;
                if (file.path === active) button.setAttribute('aria-current', 'true');
                if (file.path === focused) restoreFocus = button;
                const name = document.createElement('span');
                name.className = 'session-item-subject';
                name.textContent = file.name;
                button.append(name);
                if (file.directory && file.directory !== '.') {
                    const directory = document.createElement('span');
                    directory.className = 'workspace-tree-label dataset-file-directory';
                    directory.textContent = file.directory;
                    button.append(directory);
                }
                button.addEventListener('click', () => loadWorkspaceDataset(file.path, 'datasets'));
                section.append(button);
            }
            if (!files.length) {
                const status = document.createElement('p');
                status.className = 'session-list-empty';
                status.textContent = empty;
                section.append(status);
            }
            list.append(section);
        }
        if (workspace.working_folder) {
            group(workspace.working_folder, folderDatasets || [], folderDatasets ? 'No supported datasets in this folder.' : 'Finding datasets…');
        }
        const managed = workspace.tree.find(node => node.path === '.');
        for (const entry of managed?.children || []) {
            if (entry.path !== 'documents') group(entry.name, entry.children || []);
        }
        if (!list.childElementCount) {
            const empty = document.createElement('p');
            empty.className = 'session-list-empty';
            empty.textContent = query ? 'No matching datasets.' : 'No datasets in this workspace.';
            list.append(empty);
        }
        restoreFocus?.focus({preventScroll: true});
    }

    datasetSearch.addEventListener('input', renderDatasetSidebar);

    async function refreshFolderDatasets() {
        if (!state.workspace?.working_folder || folderDatasets || folderDatasetRequest !== null) return;
        const revision = folderRevision;
        folderDatasetRequest = revision;
        try {
            const { datasets } = await api('GET', '/api/workspace/folder/datasets');
            if (revision === folderRevision) folderDatasets = datasets;
        } catch (error) {
            if (revision !== folderRevision) return;
            folderDatasets = [];
            showNotice(error.message);
        } finally {
            if (revision === folderRevision) {
                folderDatasetRequest = null;
                renderDatasetSidebar();
            }
        }
    }

function buildWorkspaceMarkdown(text) {
    const article = document.createElement('article');
    article.className = 'editor-markdown';
    article.append(buildMarkdown(text));
    return article;
}

function buildMarkdown(text) {
    const content = document.createDocumentFragment();
    const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
    const fence = /^ {0,3}(```+|~~~+)/;
    const rule = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
    const listItem = /^ {0,3}([-+*]|\d{1,9}[.)])(?:[ \t]+|(?=\*\*|__))(.*)$/;

    function appendInline(element, source) {
        const pattern = /(!?)\[([^\]\n]*)\]\([^\s)]*(?:[ \t]+"[^"\n]*")?\)|(`+)([^\n]+?)\3(?!`)|(\*\*|__|~~)([^\n]+?)\5|(?<!\w)(\*|_)([^\n]+?)\7(?!\w)/g;
        let previous = 0;
        for (const match of source.matchAll(pattern)) {
            element.append(source.slice(previous, match.index));
            if (match[2] !== undefined) {
                element.append(match[2] || match[0]);
            } else {
                const leaf = document.createElement(match[3] ? 'code' : match[5] === '~~' ? 'del' : match[5] ? 'strong' : 'em');
                leaf.textContent = match[4] ?? match[6] ?? match[8];
                element.append(leaf);
            }
            previous = match.index + match[0].length;
        }
        element.append(source.slice(previous));
    }

    function cells(line) {
        return line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
            .split(/(?<!\\)\|/).map(value => value.trim().replaceAll('\\|', '|'));
    }

    function tableHeader(index) {
        if (!lines[index]?.includes('|') || !lines[index + 1]?.includes('|')) return null;
        const headers = cells(lines[index]);
        const separators = cells(lines[index + 1]);
        if (headers.length !== separators.length || !separators.every(cell => /^:?-+:?$/.test(cell))) return null;
        const alignments = separators.map(cell => cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : '');
        return {headers, alignments};
    }

    function writeTable({headers, alignments}, index) {
        const wrapper = document.createElement('div');
        wrapper.className = 'markdown-table';
        const table = wrapper.appendChild(document.createElement('table'));
        const headingRow = table.createTHead().insertRow();
        for (const [index, header] of headers.entries()) {
            const column = document.createElement('th');
            column.scope = 'col';
            column.style.textAlign = alignments[index];
            appendInline(column, header);
            headingRow.append(column);
        }
        const body = table.createTBody();
        for (; lines[index]?.includes('|') && !startsBlock(index); index++) {
            const values = cells(lines[index]);
            const row = body.insertRow();
            for (let column = 0; column < headers.length; column++) {
                const cell = row.insertCell();
                cell.style.textAlign = alignments[column];
                appendInline(cell, values[column] ?? '');
            }
        }
        content.append(wrapper);
        return index;
    }

    function startsBlock(index) {
        const line = lines[index];
        return !line?.trim() || heading.test(line) || fence.test(line) || rule.test(line) ||
            listItem.test(line) || Boolean(tableHeader(index));
    }

    for (let index = 0; index < lines.length;) {
        const line = lines[index];
        const headingMatch = line.match(heading);
        const fenceMatch = line.match(fence);
        const itemMatch = line.match(listItem);
        if (!line.trim()) {
            index++;
        } else if (fenceMatch) {
            const delimiter = fenceMatch[1];
            const closer = new RegExp('^ {0,3}' + delimiter[0] + '{' + delimiter.length + ',}[ \\t]*$');
            const source = [];
            while (++index < lines.length && !closer.test(lines[index])) source.push(lines[index]);
            if (index < lines.length) index++;
            const block = content.appendChild(document.createElement('pre'));
            const code = block.appendChild(document.createElement('code'));
            code.textContent = source.join('\n');
        } else if (headingMatch) {
            const title = document.createElement('h' + headingMatch[1].length);
            appendInline(title, headingMatch[2].replace(/[ \t]+#+[ \t]*$/, '').trim());
            content.append(title);
            index++;
        } else if (rule.test(line)) {
            content.append(document.createElement('hr'));
            index++;
        } else if (itemMatch) {
            const ordered = /^\d/.test(itemMatch[1]);
            const list = document.createElement(ordered ? 'ol' : 'ul');
            if (ordered) list.start = Number.parseInt(itemMatch[1], 10);
            let item = itemMatch;
            while (item && /^\d/.test(item[1]) === ordered && !rule.test(lines[index])) {
                const entry = list.appendChild(document.createElement('li'));
                appendInline(entry, item[2]);
                item = lines[++index]?.match(listItem);
            }
            content.append(list);
        } else {
            const table = tableHeader(index);
            if (table) {
                index = writeTable(table, index + 2);
                continue;
            }
            const paragraph = [line.trim()];
            while (!startsBlock(++index)) paragraph.push(lines[index].trim());
            const block = document.createElement('p');
            appendInline(block, paragraph.join(' '));
            content.append(block);
        }
    }
    return content;
}

    const workspaceExternalTypes = new Set([
        'md', 'txt', 'csv', 'tsv', 'xlsx', 'parquet', 'json', 'yml', 'yaml', 'toml', 'sql', 'log',
        'pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp',
    ]);
    const workspacePreviewScroll = new Map();
    let renderedWorkspacePath;

    function workspaceBreadcrumbs(file) {
        const groups = [
            ['data/sample_datasets', 'Sample datasets'], ['data/raw', 'Uploads'], ['documents', 'Documents'],
        ];
        if (!file.path.startsWith('folder/')) {
            const group = groups.find(([path]) => file.path.startsWith(path + '/'));
            return group ? [{path: '.', label: 'Cipher'}, {path: group[0], label: group[1]}] : [{path: '.', label: 'Cipher'}];
        }
        const parts = file.path.split('/').slice(0, -1);
        return parts.map((part, index) => ({
            path: parts.slice(0, index + 1).join('/'),
            label: index === 0 ? state.workspace?.working_folder || 'Open folder' : part,
        }));
    }

    async function revealWorkspacePath(path, file = false) {
        if (sidebarToggle.getAttribute('aria-expanded') !== 'true') toggleContextSidebar();
        setWorkspaceExplorerCollapsed(false);
        saveWorkspaceExplorerLayout();
        workspaceQuickQuery.value = '';
        findWorkspaceFiles();
        const folders = path.startsWith('folder') ? path.split('/').slice(0, file ? -1 : undefined) : [];
        if (folders.length) {
            for (const [index] of folders.entries()) {
                const folder = folders.slice(0, index + 1).join('/');
                state.openFolders.add(folder);
                if (!folderChildren.has(folder)) await loadFolderDirectory(folder);
            }
        } else {
            state.openFolders.add('.');
            if (path !== '.') {
                const parent = file ? path.slice(0, path.lastIndexOf('/')) : path;
                if (parent) state.openFolders.add(parent);
            }
        }
        renderWorkspaceSidebar();
        const item = workspaceTree.querySelector('[data-path="' + CSS.escape(path) + '"]');
        if (item) {
            item.focus({preventScroll: true});
            item.scrollIntoView({block: 'nearest'});
        } else workspaceQuickQuery.focus();
    }

    function workspaceFileButton(name, action, className = '') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button ' + className;
        button.textContent = name;
        button.addEventListener('click', action);
        return button;
    }

    function workspaceTabularPreview(file, type) {
        const preview = document.createElement('div');
        preview.className = 'editor-tabular';
        const content = file.content || '';
        if (content.startsWith('[File too large to preview') ||
            (type.extension !== 'csv' && type.extension !== 'tsv' && !content.includes('\n'))) {
            preview.textContent = 'Open this dataset in Datasets to preview its rows.';
            return preview;
        }
        // Limit inline rendering to a small sample. The full dataset is available from Datasets.
        const maxCharacters = 260000;
        const sample = content.slice(0, maxCharacters);
        const parse = type.extension === 'tsv' ? CipherDelimited.tsvParseRows : CipherDelimited.csvParseRows;
        const rows = parse(sample);
        if (sample.length < content.length) rows.pop();
        const headers = rows.shift();
        if (!headers?.length) {
            preview.textContent = 'No table data is available for preview.';
            return preview;
        }
        const shownColumns = headers.slice(0, 60);
        const shownRows = rows.slice(0, 100);
        if (shownRows.length < rows.length || shownColumns.length < headers.length ||
            sample.length < content.length || Number(file.lines_count) > shownRows.length + 1) {
            const note = document.createElement('p');
            note.className = 'editor-preview-note';
            note.textContent = 'Previewing the first ' + shownRows.length + ' rows' +
                (shownColumns.length < headers.length ? ' and ' + shownColumns.length + ' columns.' : '.');
            preview.append(note);
        }
        const wrap = document.createElement('div');
        wrap.className = 'editor-tabular-scroll';
        wrap.tabIndex = 0;
        wrap.setAttribute('role', 'region');
        wrap.setAttribute('aria-label', 'Dataset preview');
        const table = document.createElement('table');
        const header = table.createTHead().insertRow();
        for (const name of shownColumns) {
            const cell = document.createElement('th');
            cell.scope = 'col';
            cell.textContent = name;
            header.append(cell);
        }
        const body = table.createTBody();
        for (const values of shownRows) {
            const row = body.insertRow();
            shownColumns.forEach((_, index) => { row.insertCell().textContent = values[index] ?? ''; });
        }
        wrap.append(table);
        preview.append(wrap);
        return preview;
    }

    function workspaceFilePreview(file, type, media) {
        if (type.extension === 'md') return buildWorkspaceMarkdown(file.content || '');
        if (file.is_tabular) return workspaceTabularPreview(file, type);
        if (type.kind === 'image') {
            const image = document.createElement('img');
            image.className = 'editor-image';
            image.alt = file.name;
            image.src = media;
            return image;
        }
        if (type.kind === 'pdf') {
            const frame = document.createElement('iframe');
            frame.className = 'editor-document';
            frame.title = 'PDF preview of ' + file.name;
            frame.src = media;
            return frame;
        }
        const content = document.createElement('pre');
        content.className = 'editor-file-content';
        if (type.extension === 'docx') content.classList.add('editor-word-content');
        if (type.kind === 'other') {
            content.textContent = 'Preview unavailable for this file type.';
        } else if (type.extension === 'json') {
            try { content.textContent = JSON.stringify(JSON.parse(file.content), null, 2); }
            catch (_) { content.textContent = file.content || ''; }
        } else content.textContent = file.content || '';
        return content;
    }

    function attachWorkspaceFile(file) {
        if (!workspaceReady || workInProgress) return;
        const kind = file.is_tabular ? 'dataset' : 'file';
        const added = stageAttachments([{
            key: kind + ':' + file.path, kind, path: file.path, name: file.name,
            size: file.size, revision: folderRevision,
        }]);
        if (added) {
            switchView('home');
            promptInput.focus();
        }
    }

    async function openWorkspaceFileExternally(file, control) {
        control.disabled = true;
        try {
            const {ticket} = await api('POST', '/api/workspace/open-external', {path: file.path});
            if (!await window.pywebview.api.open_workspace_external(ticket)) {
                throw new Error('Windows could not open this file. Check its default app.');
            }
        } catch (error) {
            showNotice(error.message);
        } finally {
            control.disabled = false;
        }
    }

    function buildWorkspaceFileHeader(file, type, media) {
        const header = document.createElement('div');
        header.className = 'editor-file-header';
        const crumbs = document.createElement('nav');
        crumbs.className = 'editor-crumbs';
        crumbs.setAttribute('aria-label', 'File path');
        for (const part of workspaceBreadcrumbs(file)) {
            const button = workspaceFileButton(part.label, () => revealWorkspacePath(part.path), 'editor-crumb');
            button.setAttribute('aria-label', part.label);
            crumbs.append(button);
        }
        const name = document.createElement('span');
        name.setAttribute('aria-current', 'page');
        name.textContent = file.name;
        name.title = file.name;
        crumbs.append(name);
        header.append(crumbs);
        const actions = document.createElement('div');
        actions.className = 'editor-file-actions';
        const attach = workspaceFileButton('Attach to chat', () => attachWorkspaceFile(file), 'primary');
        const attachable = file.is_tabular || ['text', 'code'].includes(type.kind);
        attach.disabled = !attachable;
        if (!attachable) attach.title = 'This preview has no text available for chat.';
        else if (!file.is_tabular && file.size > 10 * 1024 * 1024) {
            attach.disabled = true;
            attach.title = 'Text files attached to chat must be 10 MB or less.';
        }
        actions.append(attach);
        if (workspaceExternalTypes.has(type.extension) && typeof window.pywebview?.api?.open_workspace_external === 'function') {
            actions.append(workspaceFileButton('Open externally', event => openWorkspaceFileExternally(file, event.currentTarget)));
        }
        const menu = document.createElement('details');
        menu.className = 'view-tools workspace-file-tools';
        const summary = document.createElement('summary');
        summary.setAttribute('aria-label', 'File actions');
        summary.textContent = '···';
        const choices = document.createElement('div');
        choices.className = 'tool-popover';
        choices.append(workspaceFileButton('Show in explorer', () => revealWorkspacePath(file.path, true)));
        if (type.kind !== 'other') {
            const download = document.createElement('a');
            download.className = 'button';
            download.href = media;
            download.download = file.name;
            download.textContent = 'Download file';
            choices.append(download);
        }
        if (file.is_tabular) {
            choices.append(workspaceFileButton('Use as active dataset', () => loadWorkspaceDataset(file.path)));
        }
        menu.append(summary, choices);
        actions.append(menu);
        header.append(actions);
        return header;
    }

    function rememberWorkspacePreviewScroll() {
        const preview = editorPanel.querySelector('.editor-preview');
        if (preview && renderedWorkspacePath) {
            workspacePreviewScroll.set(renderedWorkspacePath, [preview.scrollLeft, preview.scrollTop]);
        }
    }

    function renderEditor() {
        rememberWorkspacePreviewScroll();
        const activeFile = state.openFiles.find(file => file.path === state.activeFile);
        editorTabstrip.replaceChildren(...state.openFiles.map((file, index) => {
            const active = file.path === state.activeFile;
            const label = file.name || file.path;
            const tab = document.createElement('div');
            tab.className = active ? 'editor-tab active' : 'editor-tab';
            const open = document.createElement('button');
            open.type = 'button';
            open.className = 'editor-tab-button';
            open.id = 'editor-tab-' + index;
            open.dataset.path = file.path;
            open.title = file.path;
            open.setAttribute('role', 'tab');
            open.setAttribute('aria-selected', String(active));
            open.setAttribute('aria-controls', 'editor-panel');
            open.tabIndex = active ? 0 : -1;
            open.innerHTML = workspaceFileIcon(file);
            const name = document.createElement('span');
            name.textContent = label;
            open.append(name);
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'editor-tab-close';
            close.dataset.path = file.path;
            close.setAttribute('aria-label', 'Close ' + label);
            close.textContent = '×';
            tab.append(open, close);
            return tab;
        }));
        editorTabstrip.hidden = !state.openFiles.length;

        if (!activeFile) {
            renderedWorkspacePath = null;
            editorPanel.removeAttribute('aria-labelledby');
            editorPanel.innerHTML = '<div class="editor-empty-state"><p>Select a file to open it in a tab.</p></div>';
            return;
        }
        const tabIndex = state.openFiles.indexOf(activeFile);
        editorPanel.setAttribute('aria-labelledby', 'editor-tab-' + tabIndex);
        const type = workspaceFileType(activeFile);
        const media = apiBase + '/api/workspace/document-content?path=' + encodeURIComponent(activeFile.path);
        const header = buildWorkspaceFileHeader(activeFile, type, media);
        const preview = document.createElement('div');
        preview.className = 'editor-preview';
        preview.toggleAttribute('data-pdf', type.kind === 'pdf');
        preview.append(workspaceFilePreview(activeFile, type, media));
        const footer = document.createElement('footer');
        footer.className = 'editor-file-meta';
        const metadata = document.createElement('span');
        const utf8 = type.extension !== 'docx' && ['text', 'code'].includes(type.kind);
        metadata.textContent = [type.label, utf8 ? 'UTF-8' : '', activeFile.size_formatted].filter(Boolean).join(' · ');
        const origin = document.createElement('span');
        origin.textContent = 'Local file';
        footer.append(metadata, origin);
        editorPanel.replaceChildren(header, preview, footer);
        renderedWorkspacePath = activeFile.path;
        const scroll = workspacePreviewScroll.get(activeFile.path);
        if (scroll) preview.scrollTo({left: scroll[0], top: scroll[1]});
    }

    function activateWorkspaceFile(path) {
        const keepFocus = editorTabstrip.contains(document.activeElement);
        state.activeFile = path;
        renderWorkspaceSidebar();
        renderEditor();
        if (keepFocus) editorTabstrip.querySelector('[aria-selected="true"]')?.focus();
    }

    function closeWorkspaceFile(path) {
        const closingIndex = state.openFiles.findIndex(file => file.path === path);
        if (closingIndex < 0) return;
        const wasActive = state.activeFile === path;
        state.openFiles.splice(closingIndex, 1);
        if (wasActive) state.activeFile = state.openFiles[Math.min(closingIndex, state.openFiles.length - 1)]?.path || null;
        renderWorkspaceSidebar();
        renderEditor();
        workspacePreviewScroll.delete(path);
        const focus = editorTabstrip.querySelector('[aria-selected="true"]') ||
            (workspaceExplorerToggle.hidden ? editorPanel : workspaceExplorerToggle);
        focus.focus();
    }

    async function openWorkspaceFile(path) {
        const existing = state.openFiles.find(file => file.path === path);
        if (existing) {
            activateWorkspaceFile(path);
            return;
        }
        if (state.loadingFiles.has(path)) return;

        state.loadingFiles.add(path);
        const revision = folderRevision;
        showLoading();
        state.activeFile = path;
        renderWorkspaceSidebar();
        rememberWorkspacePreviewScroll();
        editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Opening file</h2><p>${esc(path)}</p></div>`;
        try {
            const file = await api('GET', `/api/workspace/file?path=${encodeURIComponent(path)}`);
            if (path.startsWith('folder/') && revision !== folderRevision) return;
            if (!state.openFiles.some(openFile => openFile.path === path)) state.openFiles.push(file);
            if (state.activeFile === path) activateWorkspaceFile(path);
            else if (!state.loadingFiles.has(state.activeFile)) renderEditor();
        } catch (error) {
            if (path.startsWith('folder/') && revision !== folderRevision) return;
            if (state.activeFile === path) {
                state.activeFile = state.openFiles.at(-1)?.path || null;
                renderWorkspaceSidebar();
                if (state.activeFile) renderEditor();
                else editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Could not open file</h2><p>${esc(error.message)}</p></div>`;
            }
        } finally {
            if (!path.startsWith('folder/') || revision === folderRevision) state.loadingFiles.delete(path);
            hideLoading();
        }
    }

    async function loadWorkspaceDataset(path, destination = 'home') {
        if (!workspaceReady || workInProgress || !canLeaveSheet()) return;
        workInProgress = true;
        showLoading();
        try {
            await api('POST', '/api/workspace/load', { path });
            dataView.signature = '';
            await refreshStatus();
            await loadWorkspace();
            resetStage();
            if (state.view !== destination) switchView(destination, true);
        } catch (error) {
            window.alert(`Could not load this dataset: ${error.message}`);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    async function refreshStatus() {
        const previousRecovery = state.status?.recovery_message;
        state.status = await api('GET', '/api/status?compact=true');
        if (state.status.recovery_message !== previousRecovery) showNotice(state.status.recovery_message);
        if (state.view === 'datasets') openData();
        if (state.view === 'pipelines') loadPipeline();
    }

    function createPipelineDesigner() {
        const view = $('#pipelines-view');
        const classic = view.querySelector('.page');
        classic.hidden = true;
        const back = document.createElement('button');
        back.className = 'button';
        back.textContent = '← Designer';
        classic.querySelector('header').prepend(back);
        const root = document.createElement('div');
        root.className = 'flow';
        view.prepend(root);
        const paths = {
            source:'M3 5h18v14H3z M3 10h18 M9 10v9',
            fill:'M4 4h16v16H4z M4 12h16 M12 4v16 M6 14h4v4H6z',
            impute:'M4 6h16M4 18h16M9 12h6M12 9v6',
            deduplicate:'M9 9h12v12H9z M15 6V3H3v12h3',
            drop_missing:'M4 6h16M4 18h16M6 12h2m4 0h2m4 0h1',
            rename:'M4 20l5-1L21 7l-5-5L4 14z M13 5l5 5',
            drop:'M5 4h14v16H5z M9 9l6 6m-6 0 6-6',
            concat:'M4 3h16v6H4z M4 15h16v6H4z',
            square:'M3 9l8 11m0-11L3 20m12-14a3 3 0 1 1 6 0l-6 6h6',
            multiply:'M5 5l14 14M5 19 19 5',
            one_hot:'M4 4h4v16H4z M11 4h3v16h-3z M17 4h3v16h-3z',
            scatter:'M3 3v18h18 M8 14h1v1H8z M12 7h1v1h-1z M17 11h1v1h-1z M19 4h1v1h-1z',
            regression:'M3 3v18h18 M7 16 21 4 M9 9h1 M16 14h1',
            correlation:'M4 18l5-9 5 5 6-10M4 21h17',
            score:'M3 17a10 10 0 1 1 18 0 M12 14l5-6M9 19h6',
            clean:'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z M19 2v4m-2-2h4',
            filter:'M3 4h18l-7 9v6l-4 2v-8z',
            sort:'M5 4v16m-3-3 3 3 3-3 M11 5h10m-10 6h7m-7 6h4',
            join:'M15 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0 M21 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0',
            profile:'M4 3v17h17 M9 15v-4m5 4V5m5 10V8',
            sql:'M8 6l-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
            transform:'M3 6h18M3 18h18M8 3v6m8 6v6',
            fit:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
            arrange:'M2 9h6v6H2z M16 3h6v6h-6z M16 15h6v6h-6z M8 12h4V6h4m-4 6v6h4',
            play:'M6 4l13 8-13 8z', undo:'M8 4l-5 5 5 5 M3 9h11a6 6 0 0 1 0 12',
            redo:'M16 4l5 5-5 5 M21 9H10a6 6 0 0 0 0 12'
        };
        const icon = key => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+(paths[key] || paths.transform)+'"/></svg>';
        root.innerHTML = `
            <header><strong>Pipelines</strong>
                <select aria-label="Open saved pipeline" id="flow-open"><option value="">New pipeline</option></select>
                <input id="flow-title" aria-label="Pipeline name" maxlength="100" placeholder="Untitled pipeline">
                <button id="flow-new">+ New</button><button id="flow-classic">Data checks</button>
                <button id="flow-save">Save</button><button id="flow-run">${icon('play')} Run pipeline</button>
            </header>
            <div class="flow-stage" tabindex="0" aria-label="Pipeline canvas" aria-describedby="flow-shortcut-help">
                <span id="flow-shortcut-help" class="sr-only">Arrow keys move a node. Shift moves farther. Enter configures it. Insert adds a step. Delete removes a step. Ctrl+D duplicates a step. Ctrl+Z and Ctrl+Y undo and redo. F fits the canvas.</span>
                <div class="flow-world"></div>
                <div class="flow-drop-preview" aria-hidden="true" hidden></div>
                <svg class="flow-overview" aria-label="Canvas map. Use arrow keys to pan." role="group" tabindex="0" hidden>
                    <g class="flow-overview-nodes"></g><rect class="flow-overview-viewport" vector-effect="non-scaling-stroke"></rect>
                </svg>
                <div class="flow-tools">
                    <button data-cmd="undo" aria-label="Undo">${icon('undo')}</button>
                    <button data-cmd="redo" aria-label="Redo">${icon('redo')}</button>
                    <button data-cmd="out" aria-label="Zoom out">−</button>
                    <button data-cmd="reset" aria-label="Reset zoom">100%</button>
                    <button data-cmd="in" aria-label="Zoom in">+</button>
                    <button data-cmd="fit" aria-label="Fit pipeline">${icon('fit')}</button>
                    <button data-cmd="map" aria-label="Canvas map" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="6" height="5" rx="1"/></svg></button>
                    <button data-cmd="arrange" aria-label="Arrange steps">${icon('arrange')}</button>
                </div>
                <div class="flow-message" role="status"></div>
                <div class="flow-node-menu" popover="auto" role="group" aria-label="Node actions">
                    <button type="button" data-node-action="configure">Configure</button>
                    <button type="button" data-node-action="insert" aria-keyshortcuts="Insert">Add after <kbd>Ins</kbd></button>
                    <button type="button" data-node-action="duplicate" aria-keyshortcuts="Control+D Meta+D">Duplicate <kbd>Ctrl+D</kbd></button>
                    <button type="button" data-node-action="earlier">Move earlier</button>
                    <button type="button" data-node-action="later">Move later</button>
                    <button type="button" data-node-action="preview">Run to here</button>
                    <button type="button" data-node-action="remove" aria-keyshortcuts="Delete">Remove <kbd>Del</kbd></button>
                </div>
            </div>
            <aside aria-label="Pipeline tools">
                <div class="flow-tabs"><button id="flow-library">Tools</button><button id="flow-settings">Configure</button></div>
                <div class="flow-palette"><input type="search" placeholder="Search tools" aria-label="Search tools">
                    <div class="flow-list"></div></div>
                <div class="flow-fields" hidden></div>
            </aside>
            <dialog aria-label="Pipeline output"><button id="flow-close">Close</button><div class="flow-result"></div></dialog>`;
        const find = s => root.querySelector(s);
        const stage = find('.flow-stage'), world = find('.flow-world'), fields = find('.flow-fields');
        const nodeMenu = find('.flow-node-menu'), toolSearch = find('.flow-palette input');
        const toolList = find('.flow-list'), dropPreview = find('.flow-drop-preview');
        const overview = find('.flow-overview'), overviewNodes = find('.flow-overview-nodes');
        const overviewViewport = find('.flow-overview-viewport');
        const title = find('#flow-title'), open = find('#flow-open'), message = find('.flow-message');
        const endpoint = '/api/studio/projects';
        const tools = Object.assign(Object.create(null), {
            clean:['Clean data','Prepare',[], 'Trim spaces and remove empty and duplicate rows.'],
            fill:['Fill blanks','Prepare',['column','value']],
            impute:['Impute values','Prepare',['column','strategy']],
            deduplicate:['Remove duplicates','Prepare',['columns']],
            drop_missing:['Remove missing rows','Prepare',['columns']],
            filter:['Filter by value','Transform',['column','value'],'Keep rows equal to the specified value.'],
            sort:['Sort rows','Transform',['column','descending']],
            rename:['Rename column','Transform',['column','name']],
            drop:['Drop column','Transform',['column']],
            sql:['SQL query','Transform',['query'],'Query the previous step as active_table.'],
            join:['Join tables','Combine',['table','left_key','right_key','kind']],
            concat:['Append rows','Combine',['table'],'Choose a table with matching columns.'],
            square:['Square values','Features',['column','name']],
            multiply:['Multiply columns','Features',['column','other','name']],
            standardize:['Standardize','Features',['column','name']],
            one_hot:['One-hot encode','Features',['column','name']],
            profile:['Data profile','Output',[], 'Inspect counts, missing values and statistics.'],
            scatter:['Scatter plot','Output',['x','y']],
            correlation:['Correlation','Output',['x','y']],
            regression:['Linear regression','Output',['x','y']],
            score:['Score model','Output',['uri'],'Enter a registered model URI.']
        });
        const terminal = op => tools[op]?.[1] === 'Output' || ['aggregate','experiments'].includes(op);
        const glyph = op => icon(Object.hasOwn(paths,op) ? op : terminal(op) ? 'profile' : 'transform');
        const label = op => tools[op]?.[0] || op;
        let tables = [], doc, selected = 0, offset = [0,0], scale = 1, drag, saved = '', busy = false;
        let gridPointer, gridGlowFrame = 0, toolDrag;
        let cards = [], addButtons = [], wires = [], linkPreview;
        const defaultZoom = () => (workspaceSettings.canvas_zoom || 100) / 100;
        const snapPosition = position => workspaceSettings.canvas_snap
            ? position.map(value => Math.round(value / 20) * 20) : position;
        root.inert = true;
        const past = [], future = [];
        const snapshot = () => JSON.stringify(doc);
        function checkpoint() {
            past.push(snapshot());
            if (past.length > 60) past.shift();
            future.length = 0;
        }
        function restore(from,to) {
            if (!from.length) return;
            to.push(snapshot());
            doc = JSON.parse(from.pop());
            selected = Math.min(selected, doc.actions.length);
            title.value = doc.name;
            draw(); inspect();
        }
        function arrange() {
            doc.layout = Array.from({length:doc.actions.length+1}, (_,i)=>[i*244,0]);
        }
        const nodeWidth = 168;
        const nodeHeight = 76;
        const nodeMidY = nodeHeight / 2;
        root.style.setProperty('--flow-node-width', `${nodeWidth}px`);
        root.style.setProperty('--flow-node-height', `${nodeHeight}px`);
        const nodeRects = () => doc.layout.map(([x, y]) => ({ x, y, width: nodeWidth, height: nodeHeight }));

        // Rectangle union and inverse viewport coordinates adapted from xyflow, MIT.
        function unionCanvasRects(a, b) {
            const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
            return {
                x, y,
                width: Math.max(a.x + a.width, b.x + b.width) - x,
                height: Math.max(a.y + a.height, b.y + b.height) - y,
            };
        }
        function worldPoint(x, y) {
            return { x: (x - offset[0]) / scale, y: (y - offset[1]) / scale };
        }
        function setMapRect(element, rect) {
            for (const key of ['x', 'y', 'width', 'height']) element.setAttribute(key, rect[key]);
        }
        function updateCanvasMap() {
            if (overview.hasAttribute('hidden') || !doc || !stage.clientWidth || !stage.clientHeight) return;
            const viewport = { ...worldPoint(0, 0), width: stage.clientWidth / scale, height: stage.clientHeight / scale };
            const bounds = nodeRects().reduce(unionCanvasRects, viewport);
            const padding = Math.max(bounds.width, bounds.height) * .06;
            overview.setAttribute('viewBox', [bounds.x - padding, bounds.y - padding,
                bounds.width + padding * 2, bounds.height + padding * 2].join(' '));
            setMapRect(overviewViewport, viewport);
        }
        function drawCanvasMapNodes() {
            if (overview.hasAttribute('hidden')) return;
            overviewNodes.replaceChildren(...nodeRects().map((rect, index) => {
                const node = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
                setMapRect(node, rect);
                node.setAttribute('rx', '14');
                node.classList.toggle('is-selected', index === selected);
                return node;
            }));
            updateCanvasMap();
        }
        function transform() {
            world.style.transform = 'translate('+offset[0]+'px,'+offset[1]+'px) scale('+scale+')';
            // Crossfade to every other grid line before the current dots get too dense.
            const detail = 22 * scale * 2 ** Math.floor(-Math.log2(scale));
            const coarse = detail * 2;
            const fade = Math.max(0, Math.min(1, (20 - detail) / 7));
            const blend = fade * fade * (3 - 2 * fade);
            const position = spacing => offset.map(value => `${value % spacing - 1.5}px`).join(' ');
            stage.style.backgroundPosition = `${position(detail)}, ${position(coarse)}`;
            stage.style.backgroundSize = `${detail}px ${detail}px, ${coarse}px ${coarse}px`;
            stage.style.setProperty('--flow-grid-fine', `${(1 - blend) * 100}%`);
            stage.style.setProperty('--flow-grid-coarse', `${blend * 100}%`);
            find('[data-cmd=reset]').textContent = Math.round(scale*100)+'%';
            updateCanvasMap();
        }
        function fit() {
            const { x: left, y: top, width, height } = nodeRects().reduce(unionCanvasRects);
            scale = Math.max(.08,Math.min(1,(stage.clientWidth-64)/width,(stage.clientHeight-96)/height));
            offset = [(stage.clientWidth-width*scale)/2-left*scale,(stage.clientHeight-height*scale)/2-top*scale-12];
            transform();
        }
        function zoom(value,x=stage.clientWidth/2,y=stage.clientHeight/2) {
            const next = Math.min(2.5,Math.max(.08,value));
            offset = [x,y].map((v,i)=>v-(v-offset[i])*next/scale);
            scale = next;
            transform();
        }
        function positionNode(index) {
            const [x, y] = doc.layout[index];
            cards[index].style.left = `${x}px`;
            cards[index].style.top = `${y}px`;
            const addButton = addButtons[index];
            if (addButton) {
                addButton.style.left = `${x + nodeWidth}px`;
                addButton.style.top = `${y + nodeMidY}px`;
            }
        }
        function wirePath(right, centerY, targetX, targetY) {
            const bend = Math.max(50, Math.abs(targetX - right) * .45);
            return `M${right} ${centerY} C${right + bend} ${centerY} ${targetX - bend} ${targetY} ${targetX} ${targetY}`;
        }
        function positionWire(index) {
            const wire = wires[index];
            if (!wire) return;
            const [x, y] = doc.layout[index];
            const [nextX, nextY] = doc.layout[index + 1];
            wire.setAttribute('d', wirePath(x + nodeWidth, y + nodeMidY, nextX, nextY + nodeMidY));
        }
        function moveNode(index, position) {
            doc.layout[index] = position;
            positionNode(index);
            positionWire(index - 1);
            positionWire(index);
            drawCanvasMapNodes();
        }
        function updateHistoryControls() {
            find('[data-cmd=undo]').disabled = !past.length;
            find('[data-cmd=redo]').disabled = !future.length;
            find('#flow-save').textContent = snapshot() === saved && doc.id ? 'Saved' : 'Save';
        }
        function draw() {
            const hadCanvasFocus = world.contains(document.activeElement);
            const nodes = [{op: 'source'}, ...doc.actions];
            const markup = nodes.map((action, index) => {
                const name = index ? label(action.op) : 'Dataset';
                const caption = index ? String(index).padStart(2, '0') + ' / ' + (tools[action.op]?.[1] || 'Studio') : 'Input';
                const hint = index ? [action.column, action.other, action.name, action.table, action.x, action.y,
                    action.value, action.uri, action.query, action.columns?.join?.(', ')].filter(value => value != null && value !== '').join(' · ') : doc.table;
                const description = hint || (index ? tools[action.op]?.[2].length ? 'Configure step' : 'All columns' : 'Choose table');
                const canAdd = !terminal(action.op);
                return `<button type="button" class="flow-node" data-index="${index}" ${canAdd ? 'data-addable' : ''} aria-pressed="${selected === index}">
                    <span>${glyph(action.op)}${caption}</span><b>${esc(name)}</b><small>${esc(description)}</small></button>
                    ${canAdd ? `<button type="button" class="flow-add" aria-label="Insert after step ${index}" title="Click to add after ${esc(name)}. Drag to another node to connect." data-after="${index}">+</button>` : ''}`;
            });
            world.innerHTML = `<svg class="flow-wires" aria-hidden="true">${'<path/>'.repeat(nodes.length - 1)}
                <path class="flow-link-preview" hidden/></svg>${markup.join('')}`;
            cards = [...world.querySelectorAll('.flow-node')];
            wires = [...world.querySelectorAll('.flow-wires path:not(.flow-link-preview)')];
            linkPreview = world.querySelector('.flow-link-preview');
            addButtons = [];
            for (const button of world.querySelectorAll('.flow-add')) addButtons[button.dataset.after] = button;
            doc.layout.forEach((_, index) => {
                positionNode(index);
                positionWire(index);
            });
            drawCanvasMapNodes();
            updateHistoryControls();
            if (hadCanvasFocus) cards[selected].focus({preventScroll: true});
        }
        function selectNode(index) {
            if (index === selected) return;
            cards[selected]?.setAttribute('aria-pressed', 'false');
            selected = index;
            cards[index].setAttribute('aria-pressed', 'true');
            drawCanvasMapNodes();
        }
        function openInsertion(index) {
            if (!addButtons[index]) return;
            selectNode(index);
            library(true);
            toolSearch.focus({preventScroll: true});
        }
        function library(show) {
            fields.hidden = show;
            find('.flow-palette').hidden = !show;
            find('#flow-library').setAttribute('aria-pressed',show);
            find('#flow-settings').setAttribute('aria-pressed',!show);
        }
        function palette() {
            const search = toolSearch.value.trim().toLowerCase();
            let html = '', group;
            for (const [op,[name,section]] of Object.entries(tools)) {
                if (!(name+' '+section+' '+op).toLowerCase().includes(search)) continue;
                if (group !== section) html += '<h3>'+(group=section)+'</h3>';
                html += '<button type="button" data-tool-op="'+op+'">'+glyph(op)+name+'<span>+</span></button>';
            }
            toolList.innerHTML = html || 'No matching tools';
        }
        function add(op, position, template) {
            if (!Object.hasOwn(tools,op)) return;
            if (doc.actions.length>=24) return showNotice('A pipeline can contain up to 24 steps.');
            const last = doc.actions.length, output = terminal(doc.actions.at(-1)?.op);
            if (terminal(op) && output) return showNotice('Remove the current output before adding another.');
            checkpoint();
            const index = terminal(op) ? last : Math.min(selected,last-Number(output));
            const [x,y] = doc.layout[index];
            if (!position) for (const p of doc.layout.slice(index+1)) p[0]+=244;
            doc.layout.splice(index+1,0,snapPosition(position || [x+244,y]));
            const action = template ? structuredClone(template) : {op};
            if (!template) {
                for (const key of tools[op][2]) action[key] = {strategy:'mean',descending:false,kind:'inner',columns:[],query:'SELECT * FROM active_table'}[key] ?? '';
            }
            doc.actions.splice(index,0,action);
            selected = index+1;
            draw(); inspect();
            if (!position) fit();
        }
        function inspect() {
            library(false);
            const action = doc.actions[selected-1] || doc;
            const spec = selected ? tools[action.op] : ['Dataset','Input',['table']];
            fields.innerHTML = '<h3>'+esc(spec?.[0] || action.op)+'</h3><p>'+esc(spec?.[3] || '')+'</p><datalist id="flow-cols"></datalist>';
            const list = find('#flow-cols');
            if (selected && doc.table) {
                const params = new URLSearchParams({table_name:doc.table,page:1});
                api('GET','/api/pipeline/profile?'+params).then(profile=>{
                    const names = new Set(profile.columns.map(c=>c.name));
                    for (const prev of doc.actions.slice(0,selected-1)) {
                        if (['drop','rename'].includes(prev.op)) names.delete(prev.column);
                        if (prev.name) names.add(prev.name);
                    }
                    list.replaceChildren(...Array.from(names,n=>new Option(n,n)));
                }).catch(()=>{});
            }
            const choices = {strategy:['mean','median'],kind:['inner','left'],table:tables,descending:['Ascending','Descending']};
            for (const key of spec?.[2] || []) {
                const label = document.createElement('label');
                label.textContent = ({columns:'Columns, comma separated',name:'New column',other:'Second column',uri:'Model URI',descending:'Order',x:'X column',y:'Y column'})[key] || key.replaceAll('_',' ');
                const el = document.createElement(choices[key] ? 'select' : key==='query' ? 'textarea' : 'input');
                el.name = key;
                if (choices[key]) {
                    if (key==='table') el.add(new Option('Select dataset',''));
                    for (const option of choices[key]) el.add(new Option(option,option));
                } else if (['column','other','x','y','left_key'].includes(key)) el.setAttribute('list','flow-cols');
                el.value = key==='descending' ? choices[key][Number(!!action[key])] : action[key] ?? '';
                let editing = false;
                el.onblur = ()=>{editing=false;};
                el.oninput = ()=>{
                    if (!editing || el.tagName==='SELECT') checkpoint();
                    editing=true;
                    action[key] = key==='descending' ? el.selectedIndex===1 : key==='columns' ? el.value.split(',').map(s=>s.trim()).filter(Boolean) : el.value;
                    draw();
                };
                label.append(el); fields.append(label);
            }
            if (!selected) return;
            const controls = document.createElement('div');
            controls.className = 'flow-node-controls';
            controls.innerHTML = `<button type="button" data-node-action="insert">Add after</button>
                <button type="button" data-node-action="duplicate">Duplicate</button>
                <button type="button" data-node-action="earlier">Earlier</button>
                <button type="button" data-node-action="later">Later</button>
                <button type="button" data-node-action="preview">Run to here</button>
                <button type="button" data-node-action="remove">Remove</button>`;
            fields.append(controls);
            updateNodeActions(controls);
        }
        function canReorder(direction) {
            const step = doc.actions[selected - 1];
            const other = doc.actions[selected - 1 + direction];
            return Boolean(step && other && !terminal(step.op) && !terminal(other.op));
        }
        function reorderNode(direction) {
            if (!canReorder(direction)) return;
            const index = selected - 1;
            const target = index + direction;
            checkpoint();
            [doc.actions[index], doc.actions[target]] = [doc.actions[target], doc.actions[index]];
            selected = target + 1;
            draw(); inspect();
        }
        function duplicateNode() {
            const action = doc.actions[selected - 1];
            if (action && !terminal(action.op)) add(action.op, undefined, action);
        }
        function removeNode() {
            if (!selected) return;
            checkpoint();
            doc.actions.splice(selected - 1, 1);
            doc.layout.splice(selected, 1);
            selected -= 1;
            draw(); inspect();
        }
        function updateNodeActions(container) {
            const step = doc.actions[selected - 1];
            const atLimit = doc.actions.length >= 24;
            const unavailable = {
                insert: !addButtons[selected] || atLimit,
                duplicate: !step || terminal(step.op) || atLimit,
                earlier: !canReorder(-1),
                later: !canReorder(1),
                preview: !step,
                remove: !step,
            };
            for (const button of container.querySelectorAll('[data-node-action]')) {
                button.disabled = Boolean(unavailable[button.dataset.nodeAction]);
            }
        }
        const nodeActions = {
            configure: inspect,
            insert: () => openInsertion(selected),
            duplicate: duplicateNode,
            earlier: () => reorderNode(-1),
            later: () => reorderNode(1),
            preview: () => execute(false, selected),
            remove: removeNode,
        };
        function runNodeAction(event) {
            const button = event.target.closest('[data-node-action]');
            if (!button || button.disabled) return;
            if (event.currentTarget === nodeMenu) nodeMenu.hidePopover();
            cards[selected].focus({preventScroll: true});
            nodeActions[button.dataset.nodeAction]();
        }
        function showNodeMenu(index, x, y) {
            if (nodeMenu.matches(':popover-open')) nodeMenu.hidePopover();
            selectNode(index);
            cards[index].focus({preventScroll: true});
            updateNodeActions(nodeMenu);
            nodeMenu.showPopover();
            nodeMenu.style.left = `${Math.max(8, Math.min(x, innerWidth - nodeMenu.offsetWidth - 8))}px`;
            nodeMenu.style.top = `${Math.max(8, Math.min(y, innerHeight - nodeMenu.offsetHeight - 8))}px`;
            nodeMenu.querySelector('button:not(:disabled)').focus({preventScroll: true});
        }
        function start(project,table) {
            const revision = project?.revisions[project.cursor];
            doc = {id:project?.id || '',name:project?.name || '',table:revision?.table || table || '',
                actions:revision?.actions || [],layout:revision?.layout};
            if (!Array.isArray(doc.layout) || doc.layout.length!==doc.actions.length+1 ||
                doc.layout.some(p=>!Array.isArray(p) || p.length!==2 || !p.every(Number.isFinite))) arrange();
            selected = doc.actions.length;
            saved = snapshot();
            past.length = future.length = 0;
            title.value = doc.name;
            open.value = doc.id;
            toolSearch.value = ''; palette();
            message.textContent = 'Drag nodes to move · Drag canvas to pan · Right-click a node for actions';
            library(true); draw(); fit();
            if (defaultZoom() !== 1) zoom(defaultZoom());
        }
        async function refresh() {
            const {projects} = await api('GET',endpoint);
            open.replaceChildren(new Option('New pipeline',''),...projects.map(p=>new Option(p.name,p.id)));
            open.value = doc.id;
        }
        async function guard(fn) {
            if (busy) return;
            busy = root.inert = true;
            try { await fn(); }
            catch(error) { message.textContent = error.message; showNotice(error.message); }
            finally { busy = root.inert = false; }
        }
        function execute(save,count=doc.actions.length) {
            return guard(async()=>{
                if (!tables.includes(doc.table)) { selected=0; draw(); inspect(); throw Error('Choose a source dataset.'); }
                if (!count) throw Error('Add a step from Tools.');
                const actions = doc.actions.slice(0,count);
                for (const [i,a] of actions.entries()) {
                    if (tools[a.op]?.[2].some(k=>k!=='value' && (a[k]==null || String(a[k]).trim()===''))) {
                        selected=i+1; draw(); inspect(); throw Error('Complete step '+selected+' before continuing.');
                    }
                }
                if (save) {
                    doc.name = title.value.trim() || doc.table+' pipeline';
                    title.value = doc.name;
                    const project = await api('POST',endpoint,{...doc,action:'save'});
                    doc.id = project.id;
                    saved = snapshot();
                    draw(); await refresh();
                    message.textContent = 'Saved revision '+(project.cursor+1);
                } else {
                    message.textContent = 'Running pipeline…';
                    const result = await runWorkspaceJob('/api/jobs/studio-project',{action:'run',table:doc.table,actions,name:doc.name});
                    message.textContent = count+' steps completed';
                    const out = find('.flow-result');
                    out.replaceChildren();
                    find('dialog').showModal();
                    renderStudioResult(out,doc.name || 'Pipeline output',{...result,run:null,code:null,steps:null});
                    out.querySelector('.workflow-link')?.remove();
                    out.append(studioTable({columns:['Step','Rows in','Rows out'],data:result.lineage.map(r=>[label(r.operation),r.rows_before,r.rows_after])}));
                }
            });
        }
        function changeProject(id) {
            open.value = doc?.id || '';
            if (doc && snapshot()!==saved && !window.confirm('Discard unsaved pipeline changes?')) return;
            return guard(async () => {
                const project = id ? await api('POST', endpoint, {action: 'open', id}) : null;
                classic.hidden = true;
                root.hidden = false;
                start(project, doc?.table);
            });
        }
        open.onchange = ()=>changeProject(open.value);
        title.oninput = ()=>{doc.name=title.value; draw();};
        title.onchange = ()=>{ if (!doc.name.trim()) title.value = doc.name = ''; };
        find('#flow-new').onclick = ()=>changeProject('');
        find('#flow-save').onclick = ()=>execute(true);
        find('#flow-run').onclick = ()=>execute(false);
        find('#flow-close').onclick = ()=>find('dialog').close();
        find('#flow-classic').onclick = ()=>{ root.hidden=true; classic.hidden=false; };
        back.onclick = ()=>{ classic.hidden=true; root.hidden=false; };
        find('#flow-library').onclick = ()=>library(true);
        find('#flow-settings').onclick = inspect;
        toolSearch.oninput = palette;
        fields.onclick = runNodeAction;
        nodeMenu.onclick = runNodeAction;
        function addTool(op, position) {
            add(op, position);
            cards[selected].focus({preventScroll: true});
        }
        function canvasDrop(x, y) {
            const target = document.elementFromPoint(x, y);
            if (!target || !stage.contains(target) || target.closest('.flow-tools, .flow-overview, .flow-node-menu')) return null;
            return target;
        }
        function dropIndex(target) {
            const node = target.closest('[data-index], [data-after]');
            return node ? Number(node.dataset.index ?? node.dataset.after) : null;
        }
        function highlightDropTarget(gesture, card) {
            if (gesture.hoverCard === card) return;
            gesture.hoverCard?.removeAttribute('data-drop-target');
            card?.setAttribute('data-drop-target', '');
            gesture.hoverCard = card;
        }
        function connectionTarget(source, event) {
            const target = canvasDrop(event.clientX, event.clientY);
            const index = target && dropIndex(target);
            if (!index || index === source) return null;
            const action = doc.actions[index - 1];
            return action && (!terminal(action.op) || index === source + 1) ? index : null;
        }
        function previewConnection(gesture, event) {
            const target = connectionTarget(gesture.index, event);
            highlightDropTarget(gesture, target === null ? null : cards[target]);
            const rect = stage.getBoundingClientRect();
            const point = target === null ? worldPoint(event.clientX - rect.left, event.clientY - rect.top) :
                {x: doc.layout[target][0], y: doc.layout[target][1] + nodeMidY};
            const [x, y] = doc.layout[gesture.index];
            linkPreview.setAttribute('d', wirePath(x + nodeWidth, y + nodeMidY, point.x, point.y));
            linkPreview.removeAttribute('hidden');
        }
        function finishConnection(gesture, event) {
            linkPreview.setAttribute('hidden', '');
            highlightDropTarget(gesture, null);
            if (event.type !== 'pointerup') return;
            const source = gesture.index;
            if (!gesture.moved) {
                openInsertion(source);
                return;
            }
            const target = connectionTarget(source, event);
            if (target === null) {
                cards[source].focus({preventScroll: true});
                return;
            }
            if (target !== source + 1) {
                checkpoint();
                const [action] = doc.actions.splice(target - 1, 1);
                const [position] = doc.layout.splice(target, 1);
                const index = target > source ? source + 1 : source;
                doc.actions.splice(index - 1, 0, action);
                doc.layout.splice(index, 0, position);
                selected = index;
                draw();
            } else {
                selectNode(target);
            }
            if (!fields.hidden) inspect();
            cards[selected].focus({preventScroll: true});
            message.textContent = `Connected to ${label(doc.actions[selected - 1].op)}`;
        }
        toolList.onclick = event => {
            const tool = event.target.closest('[data-tool-op]');
            if (!event.detail && tool) addTool(tool.dataset.toolOp);
        };
        toolList.onpointerdown = event => {
            const tool = event.target.closest('[data-tool-op]');
            if (!tool || event.button !== 0 || toolDrag || drag) return;
            toolDrag = {pointerId: event.pointerId, op: tool.dataset.toolOp, x: event.clientX, y: event.clientY,
                moved: false, hoverCard: null};
            dropPreview.textContent = label(toolDrag.op);
            toolList.setPointerCapture(event.pointerId);
        };
        toolList.onpointermove = event => {
            if (toolDrag?.pointerId !== event.pointerId) return;
            if (!toolDrag.moved && Math.hypot(event.clientX - toolDrag.x, event.clientY - toolDrag.y) < 5) return;
            toolDrag.moved = true;
            const target = canvasDrop(event.clientX, event.clientY);
            const card = target && cards[dropIndex(target)];
            highlightDropTarget(toolDrag, card);
            dropPreview.hidden = !target || Boolean(card);
            if (!dropPreview.hidden) {
                const rect = stage.getBoundingClientRect();
                dropPreview.style.width = `${nodeWidth * scale}px`;
                dropPreview.style.height = `${nodeHeight * scale}px`;
                dropPreview.style.left = `${event.clientX - rect.left}px`;
                dropPreview.style.top = `${event.clientY - rect.top}px`;
            }
        };
        function finishToolDrag(event) {
            if (toolDrag?.pointerId !== event.pointerId) return;
            const {op, moved} = toolDrag;
            highlightDropTarget(toolDrag, null);
            dropPreview.hidden = true;
            toolDrag = null;
            if (event.type !== 'pointerup') return;
            if (!moved) {
                const tool = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-tool-op]');
                if (tool?.dataset.toolOp === op) addTool(op);
                return;
            }
            const target = canvasDrop(event.clientX, event.clientY);
            if (!target) return;
            const index = dropIndex(target);
            if (index !== null) {
                selectNode(index);
                addTool(op);
                return;
            }
            const rect = stage.getBoundingClientRect();
            const point = worldPoint(event.clientX - rect.left, event.clientY - rect.top);
            addTool(op, [point.x - nodeWidth / 2, point.y - nodeMidY]);
        }
        toolList.onpointerup = finishToolDrag;
        toolList.onpointercancel = finishToolDrag;
        toolList.onlostpointercapture = finishToolDrag;
        stage.oncontextmenu = event => {
            const card = event.target.closest('.flow-node');
            if (!card) return;
            event.preventDefault();
            const rect = card.getBoundingClientRect();
            const [x, y] = event.button === 2 ? [event.clientX, event.clientY] : [rect.right, rect.top];
            showNodeMenu(Number(card.dataset.index), x, y);
        };
        nodeMenu.onkeydown = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                nodeMenu.hidePopover();
                cards[selected].focus({preventScroll: true});
                return;
            }
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const buttons = [...nodeMenu.querySelectorAll('button:not(:disabled)')];
            const current = buttons.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
                (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
            buttons[next].focus();
        };
        new ResizeObserver(updateCanvasMap).observe(stage);
        overview.addEventListener('click', event => {
            const matrix = overview.getScreenCTM();
            if (!matrix) return;
            const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
            offset = [stage.clientWidth / 2 - point.x * scale, stage.clientHeight / 2 - point.y * scale];
            transform();
        });
        overview.addEventListener('keydown', event => {
            const shifts = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
            const shift = shifts[event.key];
            if (!shift) return;
            event.preventDefault();
            offset = [offset[0] + shift[0] * stage.clientWidth / 4, offset[1] + shift[1] * stage.clientHeight / 4];
            transform();
        });
        find('.flow-tools').onclick = e=>{
            const button = e.target.closest('button');
            const cmd=button?.dataset.cmd;
            if (cmd==='map') {
                const hidden = overview.toggleAttribute('hidden');
                button.setAttribute('aria-pressed', String(!hidden));
                drawCanvasMapNodes();
            }
            if (cmd==='fit') fit();
            if (cmd==='arrange') { checkpoint(); arrange(); draw(); fit(); }
            if (cmd==='undo') restore(past,future);
            if (cmd==='redo') restore(future,past);
            if (['in','out','reset'].includes(cmd)) zoom(cmd==='reset'?defaultZoom():scale*(cmd==='in'?1.2:1/1.2));
        };
        stage.onwheel = event => {
            if (nodeMenu.contains(event.target)) return;
            event.preventDefault();
            if (drag || toolDrag || nodeMenu.matches(':popover-open')) return;
            const rect = stage.getBoundingClientRect();
            zoom(scale * Math.exp(-event.deltaY * .0015), event.clientX - rect.left, event.clientY - rect.top);
        };
        stage.onpointerdown = event => {
            if (!doc || drag || toolDrag || ![0, 1].includes(event.button) ||
                event.target.closest('.flow-tools, .flow-overview, .flow-node-menu')) return;
            if (event.button === 1) event.preventDefault();
            const node = event.button === 0 ? event.target.closest('.flow-node, .flow-add') : null;
            const index = node ? Number(node.dataset.index ?? node.dataset.after) : null;
            drag = {index, pointerId: event.pointerId, button: event.button, x: event.clientX, y: event.clientY,
                origin: [...(node ? doc.layout[index] : offset)], moved: false, connecting: node?.dataset.after != null};
            stage.setPointerCapture(event.pointerId);
        };
        function updateGridGlow(event) {
            if (event.pointerType !== 'mouse') return;
            gridPointer = event;
            if (gridGlowFrame) return;
            gridGlowFrame = requestAnimationFrame(() => {
                gridGlowFrame = 0;
                const rect = stage.getBoundingClientRect();
                const x = gridPointer.clientX - rect.left;
                const y = gridPointer.clientY - rect.top;
                const inside = x >= 0 && x < rect.width && y >= 0 && y < rect.height;
                if (inside) {
                    stage.style.setProperty('--flow-pointer-x', `${x}px`);
                    stage.style.setProperty('--flow-pointer-y', `${y}px`);
                }
                stage.toggleAttribute('data-grid-glow', inside);
            });
        }
        function clearGridGlow() {
            cancelAnimationFrame(gridGlowFrame);
            gridGlowFrame = 0;
            stage.removeAttribute('data-grid-glow');
        }
        stage.onpointerleave = clearGridGlow;
        stage.onpointermove = event => {
            updateGridGlow(event);
            if (drag?.pointerId !== event.pointerId) return;
            const {x, y, index, origin} = drag;
            const dx = event.clientX - x;
            const dy = event.clientY - y;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            if (drag.connecting) {
                previewConnection(drag, event);
            } else if (index === null) {
                offset = [origin[0] + dx, origin[1] + dy];
                transform();
            } else {
                const position = snapPosition([origin[0] + dx / scale, origin[1] + dy / scale]);
                const [left, top] = doc.layout[index];
                if (position[0] === left && position[1] === top) return;
                if (!drag.moved) {
                    checkpoint();
                    selectNode(index);
                }
                moveNode(index, position);
            }
            drag.moved = true;
            stage.dataset.dragging = '';
        };
        function finishPointer(event) {
            if (drag?.pointerId !== event.pointerId) return;
            const gesture = drag;
            const {index, button, moved} = gesture;
            drag = null;
            delete stage.dataset.dragging;
            if (gesture.connecting) {
                finishConnection(gesture, event);
                return;
            }
            if (moved && index !== null) {
                updateHistoryControls();
                if (!fields.hidden) inspect();
            }
            if (event.type !== 'pointerup' || button !== 0) return;
            if (index !== null) {
                selectNode(index);
                cards[index].focus({preventScroll: true});
                if (!moved) inspect();
            } else if (!moved) {
                stage.focus({preventScroll: true});
                library(true);
            }
        }
        stage.onpointerup = finishPointer;
        stage.onpointercancel = event => { finishPointer(event); clearGridGlow(); };
        stage.onlostpointercapture = finishPointer;
        world.onclick = event => {
            const plus = event.target.closest('[data-after]');
            if (plus) {
                if (!event.detail) openInsertion(Number(plus.dataset.after));
                return;
            }
            const card = event.target.closest('.flow-node');
            if (!event.detail && card) {
                selectNode(Number(card.dataset.index));
                inspect();
            }
        };
        const nodeDirections = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
        stage.onkeydown = event => {
            if (event.key === 'Escape' && drag?.connecting && stage.hasPointerCapture(drag.pointerId)) {
                event.preventDefault();
                stage.releasePointerCapture(drag.pointerId);
                return;
            }
            if (event.defaultPrevented || event.isComposing || event.altKey || drag ||
                event.target.closest('.flow-tools, .flow-overview, .flow-node-menu')) return;
            const key = event.key.toLowerCase();
            const focused = event.target.closest('[data-index], [data-after]');
            const index = focused ? Number(focused.dataset.index ?? focused.dataset.after) : selected;
            if (event.ctrlKey || event.metaKey) {
                if (!['z', 'y', 'd'].includes(key)) return;
                event.preventDefault();
                if (event.repeat) return;
                selectNode(index);
                if (key === 'd') duplicateNode();
                else if (key === 'y' || event.shiftKey) restore(future, past);
                else restore(past, future);
                return;
            }
            const direction = nodeDirections[event.key];
            if (direction) {
                event.preventDefault();
                const updateInspector = index !== selected && !fields.hidden;
                selectNode(index);
                if (updateInspector) inspect();
                const step = workspaceSettings.canvas_snap ? (event.shiftKey ? 60 : 20) : (event.shiftKey ? 10 : 1);
                const position = doc.layout[index].map((value, axis) => value + direction[axis] * step);
                if (!event.repeat) checkpoint();
                moveNode(index, position);
                updateHistoryControls();
            } else if (key === 'delete' || key === 'insert') {
                event.preventDefault();
                if (event.repeat) return;
                selectNode(index);
                if (key === 'delete') removeNode();
                else openInsertion(index);
            } else if (key === 'f') {
                event.preventDefault();
                fit();
            } else if (key === 'contextmenu' || (key === 'f10' && event.shiftKey)) {
                event.preventDefault();
                const rect = cards[index].getBoundingClientRect();
                showNodeMenu(index, rect.right, rect.top);
            }
        };
        palette();
        return {open: changeProject, sync(overview) {
            tables=overview.tables;
            if (!doc) { start(null,overview.table); root.inert=busy; }
            else if (!doc.id && !doc.actions.length && !tables.includes(doc.table)) start(null,overview.table);
            else if (!fields.hidden) inspect();
            refresh().catch(error=>{message.textContent=error.message;});
        }};
    }
    const pipelineDesigner = createPipelineDesigner();
    const pipelineView = { runs: [], revision: 0, profileRevision: 0, page: 1 };
    const stageCanvas = $('.stage-canvas');
    let panOrigin;
    stageCanvas.onpointerdown = event => {
        if (event.button !== 0 || event.target.closest('button')) return;
        stageCanvas.setPointerCapture(event.pointerId);
        panOrigin = {x: event.clientX, left: stageCanvas.scrollLeft};
    };
    stageCanvas.onpointermove = event => {
        if (panOrigin) stageCanvas.scrollLeft = panOrigin.left + panOrigin.x - event.clientX;
    };
    stageCanvas.onlostpointercapture = () => { panOrigin = null; };
    const pipelineStages = {
        clean: 'Clean inputs', validate: 'Validate data', snapshot: 'Save snapshot',
        dictionary: 'Build dictionary', monitor: 'Compare snapshots',
    };
    const sourceLabel = paths => (paths || []).map(path => path.split('/').at(-1)).join(', ');

    const studioDesign = {
        pipelines: {action: 'Run workflow', output: 'Run results',
            prompt: 'Describe the steps you want to run',
            presets: [{title: 'Clean and profile the dataset', actions: [{op: 'clean'}, {op: 'profile'}]},
                'Describe the active dataset using descriptive statistics.']},
        explore: {action: 'Run profile', output: 'Data profile',
            prompt: 'Describe an optional exploration request', presets: ['Profile missing values.']},
        data: {action: 'Run analysis', output: 'Analysis results',
            prompt: 'Describe an analysis or enter automl followed by a target column',
            presets: ['Count the rows and return the count in a table.', 'Summarize the numeric columns in a table.', 'mlflow runs', 'mlflow models']},
        sql: {action: 'Run query', output: 'Query results',
            prompt: 'Write a SELECT query or ask about these tables',
            presets: ['Count the rows in the first table and return the count.', 'Return five rows from the first table.']},
    };
    let studioLoaded = false;
    let studioLoading = false;
    const studioChooser = $('#studio-views');
    const studioDashboards = new Map();
    function studioTable(table, format = value => String(value ?? '—')) {
        const wrap = document.createElement('div');
        wrap.className = 'studio-table-scroll';
        wrap.tabIndex = 0;
        wrap.setAttribute('role', 'region');
        wrap.setAttribute('aria-label', 'Data table');
        wrap.innerHTML = '<table><thead><tr>' + table.columns.map(c => '<th>' + esc(String(c)) + '</th>').join('') +
            '</tr></thead><tbody>' + table.data.map(row => '<tr>' + row.map(v => '<td>' +
                esc(format(v)) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        return wrap;
    }

    function renderStudioResult(output, question, result) {
        if (output.matches('#studio-dashboards .results')) return renderStudioWorkbenchResult(output, question, result);
        const article = document.createElement('article');
        article.className = 'studio-result';
        if (result.chart_id) article.dataset.chartOrigin = result.chart_id;
        const add = (tag, text) => {
            const el = document.createElement(tag);
            el.textContent = text;
            article.append(el);
            return el;
        };
        add('h3', question);
        if (result.steps?.length) {
            const list = add('ol', '');
            list.className = 'studio-trace';
            for (const step of result.steps) {
                const item = document.createElement('li');
                item.textContent = String(step).replaceAll('_', ' ');
                list.append(item);
            }
        }
        if (result.text) add('p', result.text);
        if (result.run?.run_id) {
            const runId = result.run.run_id;
            add('p', 'Run ' + runId);
            const register = add('button', 'Register this run');
            register.type = 'button';
            register.className = 'workflow-link';
            register.onclick = () => {
                const editor = output.closest('.studio-dashboard').querySelector('.studio-prompt textarea');
                editor.value = 'mlflow register ' + runId + ' ';
                editor.focus();
                editor.setSelectionRange(editor.value.length, editor.value.length);
            };
        }
        if (result.metrics && Object.keys(result.metrics).length) {
            add('h4', 'Scoring metrics');
            article.append(studioTable({columns:['Metric','Value'],data:Object.entries(result.metrics)}));
        }
        if (result.code) {
            add('h4', output.closest('#native-studio-sql') ? 'Generated SQL' : 'Transformation code');
            add('pre', result.code);
        }
        if (result.table) {
            add('p', fmt(result.total) + (result.total === 1 ? ' result row' : ' result rows') +
                (result.total > 200 ? ' · first 200 shown' : ''));
            article.append(studioTable(result.table));
            if (output.closest('#studio-view')) {
                const exportRows = document.createElement('button');
                exportRows.type = 'button';
                exportRows.className = 'button';
                exportRows.textContent = 'Download shown rows (CSV)';
                exportRows.onclick = () => {
                    const rows = [result.table.columns, ...result.table.data].map(row => row.map(value =>
                        typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value)
                            ? "'" + value : value));
                    const csv = CipherDelimited.csvFormatRows(rows);
                    const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
                    downloadFile(href, 'cipher-studio-result.csv');
                    setTimeout(() => URL.revokeObjectURL(href), 30000);
                };
                article.append(exportRows);
            }
        }
        for (const encoded of result.images || []) {
            const img = document.createElement('img');
            img.alt = 'Missing-value analysis';
            img.src = 'data:image/png;base64,' + encoded.replace(/^data:image\/png;base64,/, '');
            article.append(img);
        }
        if (result.report) {
            const report = document.createElement('iframe');
            report.setAttribute('sandbox', 'allow-scripts');
            report.title = 'Exploration report';
            report.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">` + result.report;
            article.append(report);
        }
        output.prepend(article);
        if (result.chart) {
            const target = add('div', '');
            target.className = 'plot';
            plot(result.chart, target, true);
        }
        const reuse = document.createElement('button');
        reuse.type = 'button';
        reuse.className = 'workflow-link';
        reuse.textContent = 'Edit request';
        reuse.onclick = () => {
            const editor = output.closest('.studio-dashboard').querySelector('textarea');
            editor.value = question;
            editor.focus();
        };
        article.append(reuse);
        return article;
    }

    function studioProjects(panel, showResult) {
        const details = document.createElement('details');
        details.innerHTML = `<summary>Saved workflows</summary>
            <label>Workflow <select class="saved-workflow"><option value="">New workflow</option></select></label>
            <label>Name <input class="workflow-title" maxlength="100"></label>
            <label>Workflow steps <textarea class="workflow-actions" rows="5" maxlength="32768" spellcheck="false"></textarea></label>
            <div class="studio-shortcuts">
                <button type="button" data-workflow="save">Save revision</button>
                <button type="button" data-workflow="undo">Undo</button>
                <button type="button" data-workflow="redo">Redo</button>
                <button type="button" data-workflow="run">Run revision</button>
            </div>
            <p class="workflow-state" role="status"></p>`;
        panel.querySelector('.studio-options').append(details);
        const select = details.querySelector('.saved-workflow');
        const title = details.querySelector('.workflow-title');
        const steps = details.querySelector('.workflow-actions');
        const status = details.querySelector('.workflow-state');
        const endpoint = '/api/studio/projects';
        let table = '';
        let busy = false;
        async function refresh(id) {
            const {projects} = await api('GET', endpoint);
            select.replaceChildren(new Option('New workflow', ''));
            for (const project of projects) select.add(new Option(project.name, project.id));
            select.value = id ?? '';
        }
        function display(project) {
            const revision = project.revisions[project.cursor];
            title.value = project.name;
            table = revision.table;
            steps.value = JSON.stringify(revision.actions, null, 2);
            status.textContent = `Revision ${project.cursor + 1} of ${project.revisions.length} · ${table}`;
        }
        details.ontoggle = () => {
            if (details.open) refresh(select.value).catch(error => { status.textContent = error.message; });
        };
        select.onchange = async () => {
            if (!select.value) { title.value = steps.value = status.textContent = table = ''; return; }
            try { display(await api('POST', endpoint, {action:'open', id:select.value})); }
            catch (error) { status.textContent = error.message; }
        };
        details.onclick = async event => {
            const action = event.target.closest('[data-workflow]')?.dataset.workflow;
            if (!action || busy) return;
            busy = true;
            try {
                const id = select.value;
                if (action === 'run') {
                    const result = await runWorkspaceJob('/api/jobs/studio-project', {action,id});
                    showResult(title.value, result);
                    status.textContent = 'Workflow completed';
                } else {
                    const body = action === 'save'
                        ? {action,id,table,name:title.value,actions:JSON.parse(steps.value)}
                        : {action,id};
                    const project = await api('POST', endpoint, body);
                    await refresh(project.id);
                    display(project);
                }
            } catch (error) { status.textContent = error.message; }
            finally { busy = false; }
        };
        return result => {
            if (!result.actions || !result.input_table) return;
            select.value = '';
            title.value = '';
            table = result.input_table;
            steps.value = JSON.stringify(result.actions, null, 2);
            status.textContent = 'Name this workflow to save its steps';
        };
    }

    function studioElement(tag, text, className) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function studioButton(text, action, className = '') {
        const button = studioElement('button', text, 'button ' + className);
        button.type = 'button';
        button.addEventListener('click', action);
        return button;
    }

    function studioResultRows(table) {
        return [table.columns, ...table.data].map(row => row.map(value =>
            typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value)
                ? "'" + value : value));
    }

    function exportStudioRows(table) {
        const csv = CipherDelimited.csvFormatRows(studioResultRows(table));
        const href = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
        downloadFile(href, 'cipher-studio-result.csv');
        setTimeout(() => URL.revokeObjectURL(href), 30000);
    }

    function studioResultActions(table, target) {
        target.append(studioButton('Export CSV', () => exportStudioRows(table)));
        target.append(studioButton('Copy', async () => {
            try {
                await navigator.clipboard.writeText(CipherDelimited.tsvFormatRows(studioResultRows(table)));
                showNotice('Result rows copied.');
            } catch (_) { showNotice('Clipboard access is unavailable.'); }
        }));
    }

    function studioDrawPlot(parent, figure) {
        if (!figure?.data?.length) return;
        const target = studioElement('div', null, 'plot studio-plot');
        parent.append(target);
        const spec = structuredClone(figure);
        const colors = ['#5ea8d8', '#8acdc5', '#deac82', '#a0a5e7'];
        for (const [index, trace] of spec.data.entries()) {
            if (trace.type === 'bar' || trace.type === 'scatter') {
                trace.marker ||= {};
                trace.marker.color ??= colors[index % colors.length];
                if (trace.mode?.includes('lines')) {
                    trace.line ||= {};
                    trace.line.color ??= colors[index % colors.length];
                }
            }
        }
        requestAnimationFrame(() => {
            if (target.isConnected && target.offsetWidth) {
                Promise.resolve(plot(spec, target, true)).catch(error => { target.textContent = error.message; });
            }
        });
    }

    function studioClearPanel(element) {
        for (const graph of element.querySelectorAll('.js-plotly-plot')) window.Plotly?.purge(graph);
        element.replaceChildren();
    }

    let studioResultSequence = 0;
    function studioResultTabs(parent, tabs, initial = 0, onSelect) {
        const strip = studioElement('div', null, 'studio-result-tabs');
        const content = studioElement('div', null, 'studio-result-content');
        const id = 'studio-result-' + ++studioResultSequence;
        content.id = id;
        content.setAttribute('role', 'tabpanel');
        content.tabIndex = 0;
        strip.setAttribute('role', 'tablist');
        strip.setAttribute('aria-label', 'Run result views');
        const buttons = tabs.map(([name], index) => {
            const button = studioButton(name, () => select(index));
            button.id = id + '-tab-' + index;
            button.setAttribute('role', 'tab');
            button.setAttribute('aria-controls', id);
            button.addEventListener('keydown', event => {
                const count = tabs.length;
                const next = {ArrowLeft: (index - 1 + count) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1}[event.key];
                if (next == null) return;
                event.preventDefault();
                select(next);
                buttons[next].focus();
            });
            return button;
        });
        function select(index) {
            buttons.forEach((button, i) => {
                button.setAttribute('aria-selected', String(i === index));
                button.tabIndex = i === index ? 0 : -1;
            });
            content.setAttribute('aria-labelledby', buttons[index].id);
            studioClearPanel(content);
            tabs[index][1](content);
            onSelect?.(index);
        }
        strip.append(...buttons);
        parent.append(strip, content);
        select(initial);
    }

    function studioResultTable(parent, table, total) {
        if (!table || !Array.isArray(table.data) || !Array.isArray(table.columns)) return;
        const format = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 7});
        parent.append(studioTable(table, value => typeof value === 'number' ? format.format(value) : String(value ?? '—')));
        if (total > table.data.length) {
            parent.append(studioElement('p', 'Showing ' + fmt(table.data.length) + ' of ' + fmt(total) + ' rows.', 'studio-muted'));
        }
    }

    function studioResultMedia(parent, result) {
        for (const encoded of result.images || []) {
            const image = studioElement('img', null, 'studio-report-image');
            image.alt = 'Analysis result';
            image.src = 'data:image/png;base64,' + encoded.replace(/^data:image\/png;base64,/, '');
            parent.append(image);
        }
        if (result.report) {
            const report = studioElement('iframe', null, 'studio-report-frame');
            report.setAttribute('sandbox', 'allow-scripts');
            report.title = 'Exploration report';
            report.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; font-src data:; form-action &apos;none&apos;">' + result.report;
            parent.append(report);
        }
    }

    function studioResultLog(parent, log) {
        const list = studioElement('ol', null, 'studio-trace');
        for (const message of log || []) list.append(studioElement('li', String(message)));
        if (list.childElementCount) parent.append(list);
        else parent.append(studioElement('p', 'No step log is available.', 'studio-muted'));
    }

    function studioOperation(operation) {
        const text = String(operation || 'Step').replaceAll('_', ' ');
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    function renderStudioPipeline(parent, result) {
        const steps = result.step_details?.length ? result.step_details : (result.steps || []).map((operation, index) => ({
            ...result.lineage?.[index], operation: result.lineage?.[index]?.operation || operation,
        }));
        if (!steps.length) {
            if (result.text) parent.append(studioElement('p', result.text));
            studioDrawPlot(parent, result.chart);
            studioResultTable(parent, result.table, result.total);
            return;
        }
        const stages = studioElement('div', null, 'studio-step-strip');
        stages.setAttribute('role', 'group');
        stages.setAttribute('aria-label', 'Workflow steps');
        const detail = studioElement('div', null, 'studio-step-detail');
        const navigation = studioElement('nav', null, 'studio-step-nav');
        navigation.setAttribute('aria-label', 'Workflow step navigation');
        let selected = 0;
        let activeTab = 0;
        const buttons = steps.map((step, index) => {
            const button = studioButton('', () => select(index), 'studio-step');
            button.append(studioElement('span', String(index + 1), 'studio-step-index'),
                studioElement('span', studioOperation(step.operation)));
            return button;
        });
        const previous = studioButton('‹ Previous step', () => select(selected - 1));
        const next = studioButton('Next step ›', () => select(selected + 1));
        navigation.append(previous, next);
        function select(index) {
            if (!steps[index]) return;
            selected = index;
            const step = steps[index];
            const last = index === steps.length - 1;
            buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
            previous.disabled = index === 0;
            next.disabled = last;
            studioClearPanel(detail);
            detail.append(studioElement('h3', studioOperation(step.operation)),
                studioElement('p', 'Step ' + (index + 1) + ' of ' + steps.length, 'studio-muted'));
            studioResultTabs(detail, [
                ['Changes', target => {
                    if (step.changes) studioResultTable(target, step.changes);
                    else if (step.rows_before != null) {
                        studioResultTable(target, {columns: ['Measure', 'Before', 'After'], data: [
                            ['Rows', step.rows_before, step.rows_after], ['Columns', step.columns_before, step.columns_after],
                        ]});
                    } else target.append(studioElement('p', 'No before-and-after counts were recorded.', 'studio-muted'));
                }],
                ['Output', target => {
                    if (last && result.text) target.append(studioElement('p', result.text));
                    if (last && result.chart) studioDrawPlot(target, result.chart);
                    const table = last && result.table ? result.table : step.output;
                    studioResultTable(target, table, last ? result.total : step.rows_after);
                    if (!table) target.append(studioElement('p', 'No table output was recorded for this step.', 'studio-muted'));
                    else if (step.output_truncated && !last) target.append(studioElement('p', 'Step preview is limited to the first 25 rows and columns.', 'studio-muted'));
                }],
                ['Log', target => studioResultLog(target, step.log || [result.steps?.[index] || studioOperation(step.operation)])],
            ], activeTab, index => { activeTab = index; });
        }
        stages.append(...buttons);
        parent.append(stages, detail, navigation);
        select(0);
    }

    function renderStudioProfile(parent, result) {
        const profile = result.profile;
        if (!profile?.columns?.length) {
            if (result.text) parent.append(studioElement('p', result.text));
            studioDrawPlot(parent, result.chart);
            studioResultMedia(parent, result);
            studioResultTable(parent, result.table, result.total);
            return;
        }
        const number = value => value == null ? '—' : fmt(value);
        parent.append(studioElement('p', [profile.dataset, fmt(profile.rows) + ' rows', fmt(profile.column_count) + ' columns',
            fmt(profile.missing) + ' missing values (' + fmt(profile.missing_pct) + '%)'].filter(Boolean).join(' · '), 'studio-muted'));
        studioResultTabs(parent, [
            ['Overview', target => studioResultTable(target, result.table)],
            ['Columns', target => {
                const selector = studioElement('select');
                selector.setAttribute('aria-label', 'Profiled column');
                selector.replaceChildren(...profile.columns.map((field, index) => new Option(field.name + ' · ' + field.type, String(index))));
                const information = studioElement('p', null, 'studio-muted');
                const tools = studioElement('div', null, 'studio-profile-tools');
                tools.append(selector, information);
                const details = studioElement('div', null, 'studio-profile-details');
                target.append(tools, details);
                function draw() {
                    const field = profile.columns[Number(selector.value)];
                    studioClearPanel(details);
                    information.textContent = 'Min ' + number(field.min) + ' · Max ' + number(field.max) +
                        ' · Mean ' + number(field.mean) + ' · Missing ' + number(field.missing);
                    if (field.chart) {
                        details.append(studioElement('h4', field.name + ' distribution'));
                        studioDrawPlot(details, field.chart);
                    }
                    if (field.values?.length) {
                        details.append(studioElement('h4', 'Value summary'));
                        studioResultTable(details, {columns: [field.name, 'Count', 'Frequency'], data:
                            field.values.map(item => [item.value, item.count, number(item.frequency) + '%'])});
                    }
                }
                selector.addEventListener('change', draw);
                draw();
            }],
            ['Quality', target => studioResultTable(target, {columns: ['Column', 'Missing', 'Missing %', 'Non-missing'],
                data: profile.columns.map(field => [field.name, field.missing, number(field.missing_pct) + '%', field.non_missing])})],
        ], 1);
    }

    function studioAnalystStatistics(parent, result) {
        studioResultTable(parent, result.statistics);
        if (result.metrics && Object.keys(result.metrics).length) {
            studioResultTable(parent, {columns: ['Metric', 'Value'], data: Object.entries(result.metrics).map(([key, value]) =>
                [studioOperation(key), typeof value === 'number' ? fmt(value) : value])});
        }
    }

    function renderStudioWorkbenchResult(output, question, result) {
        const dashboard = output.closest('.studio-dashboard');
        const view = dashboard.id.replace('native-studio-', '');
        studioClearPanel(output);
        const article = studioElement('article', null, 'studio-run-result');
        if (result.chart_id) article.dataset.chartOrigin = result.chart_id;
        output.append(article);
        if (result.history_limited) article.append(studioElement('p', 'Some large outputs were omitted from this saved run.', 'studio-muted'));
        dashboard.querySelector('.studio-empty').hidden = true;
        const resultTitle = dashboard.querySelector('.studio-output-title');
        resultTitle.textContent = view === 'data' && question ? question : studioDesign[view].output;
        const runStatus = dashboard.querySelector('.run-state');
        runStatus.textContent = 'Completed';
        runStatus.dataset.state = 'completed';
        const summary = dashboard.querySelector('.studio-run-summary');
        summary.textContent = [
            result.dataset_name || '',
            view === 'pipelines' && result.steps?.length ? fmt(result.steps.length) + ' steps' : '',
            result.total != null ? fmt(result.total) + (result.total === 1 ? ' row' : ' rows') : '',
            view === 'sql' && result.table?.columns ? fmt(result.table.columns.length) + ' columns' : '',
        ].filter(Boolean).join(' · ');
        const controls = dashboard.querySelector('.studio-result-actions');
        controls.replaceChildren();
        if (result.table) studioResultActions(result.table, controls);
        if (view === 'pipelines') renderStudioPipeline(article, result);
        else if (view === 'explore') renderStudioProfile(article, result);
        else if (view === 'sql') {
            const tabs = [
                ['Data', target => studioResultTable(target, result.table, result.total)],
                ['Execution details', target => {
                    if (result.duration_ms != null) target.append(studioElement('p', 'Execution time · ' + fmt(result.duration_ms) + ' ms', 'studio-muted'));
                    if (result.code) target.append(studioElement('pre', result.code, 'studio-code'));
                    studioResultLog(target, result.steps);
                }],
            ];
            if (result.chart) tabs.push(['Chart', target => studioDrawPlot(target, result.chart)]);
            studioResultTabs(article, tabs);
        } else {
            studioResultTabs(article, [
                ['Findings', target => {
                    if (result.text) target.append(studioElement('p', result.text));
                    studioDrawPlot(target, result.chart);
                    studioResultMedia(target, result);
                    if (result.statistics) studioResultTable(target, result.statistics);
                    else if (!result.chart) studioResultTable(target, result.table, result.total);
                    if (result.run?.run_id) {
                        target.append(studioButton('Register this run', () => {
                            const editor = dashboard.querySelector('.studio-prompt textarea');
                            editor.value = 'mlflow register ' + result.run.run_id + ' ';
                            editor.focus();
                        }));
                    }
                }],
                ['Charts', target => {
                    if (result.chart) studioDrawPlot(target, result.chart);
                    else target.append(studioElement('p', 'This run did not generate a chart.', 'studio-muted'));
                }],
                ['Statistics', target => {
                    studioAnalystStatistics(target, result);
                    studioResultTable(target, result.table, result.total);
                    if (result.code) {
                        const code = studioElement('details');
                        code.append(studioElement('summary', 'Transformation code'), studioElement('pre', result.code, 'studio-code'));
                        target.append(code);
                    }
                }],
            ]);
        }
        return article;
    }

    const studioMethods = {
        regression: 'Linear regression', correlation: 'Correlation', scatter: 'Scatter plot',
    };

    function studioFields(panel, input, checked, update) {
        const list = panel.querySelector('.studio-fields');
        const search = panel.querySelector('.studio-field-search');
        list.replaceChildren(...input.columns.map(name => {
            const label = studioElement('label', null, 'studio-field');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = checked.has(name);
            box.addEventListener('change', () => {
                if (box.checked) checked.add(name);
                else checked.delete(name);
                update();
            });
            label.dataset.name = name.toLocaleLowerCase();
            label.append(box, studioElement('span', name));
            return label;
        }));
        search.oninput = () => {
            const query = search.value.trim().toLocaleLowerCase();
            for (const label of list.children) label.hidden = !label.dataset.name.includes(query);
        };
        search.oninput();
    }

    function studioSchema(panel, input) {
        const schema = panel.querySelector('.studio-schema-list');
        const search = panel.querySelector('.studio-schema-search');
        const editor = panel.querySelector('.studio-prompt textarea');
        const quote = value => '"' + String(value).replaceAll('"', '""') + '"';
        const names = input.schema?.length ? input.schema : (input.tables || []).map(name => ({
            name, columns: name === input.name ? input.columns.map(column => ({name: column})) : [],
        }));
        schema.replaceChildren(...names.map(table => {
            const details = studioElement('details', null, 'studio-schema-table');
            details.dataset.name = table.name.toLocaleLowerCase();
            details.open = table.name === input.name;
            const title = studioElement('summary', table.name);
            const fields = studioElement('div', null, 'studio-schema-fields');
            const use = studioButton('Insert table', () => {
                if (!editor.value.trim()) editor.value = 'SELECT * FROM ' + quote(table.name) + ' LIMIT 20';
                else editor.setRangeText(quote(table.name), editor.selectionStart, editor.selectionEnd, 'end');
                editor.focus();
            }, 'studio-schema-insert');
            for (const column of table.columns) {
                const button = studioButton('', () => {
                    editor.setRangeText(quote(column.name), editor.selectionStart, editor.selectionEnd, 'end');
                    editor.focus();
                }, 'studio-schema-field');
                button.dataset.name = column.name.toLocaleLowerCase();
                button.append(studioElement('span', column.name), studioElement('small', column.type));
                fields.append(button);
            }
            details.append(title, use, fields);
            return details;
        }));
        search.oninput = () => {
            const query = search.value.trim().toLocaleLowerCase();
            for (const table of schema.children) {
                const tableMatch = table.dataset.name.includes(query);
                const columns = [...table.querySelectorAll('.studio-schema-field')];
                for (const column of columns) column.hidden = !tableMatch && !column.dataset.name.includes(query);
                table.hidden = !tableMatch && !columns.some(column => !column.hidden);
                if (query && !table.hidden) table.open = true;
            }
        };
        search.oninput();
    }

    function createStudioDashboard(view, runtime) {
        const design = studioDesign[view.id];
        const panel = document.createElement('section');
        panel.id = 'native-studio-' + view.id;
        panel.className = 'studio-dashboard';
        panel.hidden = true;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', panel.id + '-tab');
        const headings = {pipelines: 'Request', explore: 'Explore', data: 'Analysis request', sql: 'Query'};
        const mode = view.id;
        const prompt = '<div class="studio-prompt"><label>' + (mode === 'sql' ? 'SQL query or instructions' : 'Instructions') +
            '<textarea maxlength="4000" rows="6" placeholder="' + esc(design.prompt) + '" ' +
            (mode === 'sql' ? 'spellcheck="false"' : '') + '></textarea></label></div>';
        const profileRequest = '<input type="search" aria-label="Search columns" class="studio-field-search" placeholder="Search columns">' +
            '<div class="studio-fields" aria-label="Columns"></div><div class="studio-checks">' +
            '<label><input class="profile-selected" type="checkbox" checked> Profile selected columns</label>' +
            '<label><input class="profile-distributions" type="checkbox" checked> Include distributions</label></div>';
        const analysisRequest = '<label>Method<select class="studio-method"><option value="">From instructions</option>' +
            Object.entries(studioMethods).map(([value, name]) => '<option value="' + value + '">' + name + '</option>').join('') +
            '</select></label><div class="studio-method-fields" hidden>' +
            '<label>Predictor <select class="studio-predictor"></select></label>' +
            '<label>Response <select class="studio-response"></select></label></div>';
        const sqlRequest = '<details class="studio-schema" open><summary>Schema browser</summary>' +
            '<input class="studio-schema-search" type="search" aria-label="Search schema" placeholder="Search schema">' +
            '<div class="studio-schema-list"></div></details>';
        panel.innerHTML = `
            <header class="studio-source">
                <div class="studio-source-controls">
                    <svg class="nav-icon" aria-hidden="true"><use href="#icon-datasets"/></svg>
                    <select class="source" aria-label="Studio data source">
                        <option value="sample">Studio sample</option><option value="active">Active dataset</option>
                    </select>
                    <p class="input-info" role="status"></p>
                    <button type="button" class="button preview-trigger" disabled>Preview source</button>
                </div>
                <select class="studio-history" aria-label="Run history"><option value="">Run history</option></select>
            </header>
            <div class="studio-workbench">
                <form class="studio-request">
                    <div class="studio-request-content">
                        <header class="studio-request-header">
                            <h2>${headings[mode]}</h2>
                            ${mode === 'sql' ? '<span class="studio-muted">Read-only SQL</span>' : ''}
                        </header>
                        ${mode === 'explore' ? profileRequest : ''}
                        ${mode === 'sql' ? sqlRequest : ''}
                        ${mode === 'explore' ? '<details class="studio-extra-prompt"><summary>Text request</summary>' + prompt + '</details>' : prompt}
                        ${mode === 'data' ? analysisRequest : ''}
                        <div class="studio-options">
                            <details><summary>Example requests</summary><div class="studio-presets"></div></details>
                        </div>
                        ${mode === 'sql' ? '<label class="studio-inline-check"><input type="checkbox" class="with-chart"> Include a chart</label>' : ''}
                    </div>
                    <div class="studio-actions">
                        <button class="button primary submit" type="submit">
                            ${esc(design.action)}
                            ${mode === 'sql' ? '<kbd aria-hidden="true">Ctrl+Enter</kbd>' : ''}
                        </button>
                    </div>
                </form>
                <section class="studio-output">
                    <header class="studio-output-header">
                        <div><h2 class="studio-output-title">${esc(design.output)}</h2>
                            <div class="studio-output-meta"><span class="run-state" role="status"></span><span class="studio-run-summary"></span></div>
                        </div>
                        <div class="studio-result-actions"></div>
                    </header>
                    <p class="studio-empty">Run a request to see results here.</p>
                    <div class="results"></div>
                </section>
            </div>
            <footer class="studio-footer"><span class="studio-footer-source"></span><span>${mode === 'sql' ? 'Read-only SQL' : 'Local workspace'}</span></footer>
            <dialog class="pipeline-dialog data-dialog studio-preview-dialog" aria-label="Source preview">
                <form method="dialog"><button type="submit">Close</button></form>
                <h2>Source preview</h2><div class="preview-content"></div>
            </dialog>
            <dialog class="pipeline-dialog studio-model-dialog" aria-label="Studio model settings">
                <form method="dialog"><button type="submit">Done</button></form>
                <h2>Model settings</h2>
                <div class="studio-model">
                    <label>Provider <select class="provider"><option value="">Workspace default</option>
                        <option>Ollama</option><option>OpenAI</option><option>Anthropic</option><option>NVIDIA</option>
                    </select></label>
                    <label class="model-label" hidden>Model <input class="model" maxlength="128" value="" autocomplete="off"></label>
                    <label class="key-label" hidden><span class="key-provider">API key</span><input type="password" class="key" placeholder="Use saved key from Integrations" autocomplete="off"></label>
                    <button type="button" class="button studio-integrations">Manage API keys</button>
                </div>
            </dialog>`;
        $('#studio-dashboards').append(panel);
        const find = selector => panel.querySelector(selector);
        const request = find('.studio-request');
        const editor = find('.studio-prompt textarea');
        const source = find('.source');
        const inputInfo = find('.input-info');
        const submit = find('.submit');
        const history = find('.studio-history');
        const status = find('.run-state');
        let input;
        let revision = 0;
        let historyRevision = 0;
        let openedHistory = 0;
        let busy = false;
        let recipe;
        let profileSignature;
        let checked = new Set();
        const method = find('.studio-method');
        if (state.status?.table_name && mode !== 'pipelines') source.value = 'active';

        function updateButton() {
            const x = find('.studio-predictor');
            const y = find('.studio-response');
            const invalidMethod = method?.value && (!x.value || !y.value || x.value === y.value);
            const profileEmpty = mode === 'explore' && !editor.value.trim() && find('.profile-selected').checked && !checked.size;
            submit.disabled = Boolean(!runtime.ready || busy || !input || invalidMethod || profileEmpty);
        }

        function setStatus(text, state) {
            status.textContent = text;
            status.dataset.state = state || '';
        }

        async function loadHistory() {
            const requestId = ++historyRevision;
            try {
                const {runs} = await api('GET', '/api/studio/runs?view=' + encodeURIComponent(mode));
                if (requestId !== historyRevision) return;
                history.replaceChildren(new Option('Run history', ''), ...runs.map(run => {
                    const label = run.question.trim().replace(/\s+/g, ' ');
                    return new Option(label.slice(0, 88) + ' · ' + new Date(run.created_at).toLocaleString(), run.id);
                }));
                history.value = '';
            } catch (_) {
                if (requestId === historyRevision) history.value = '';
            }
        }

        function showResult(title, result) {
            const provenance = result.dataset_name || input?.dataset_name || input?.name;
            renderStudioResult(find('.results'), title, {...result, dataset_name: provenance});
            loadHistory();
        }

        history.onchange = async () => {
            if (!history.value || busy) return;
            const id = history.value;
            history.value = '';
            const current = ++openedHistory;
            try {
                const run = await api('GET', '/api/studio/runs/' + encodeURIComponent(id));
                if (current !== openedHistory || busy) return;
                renderStudioResult(find('.results'), run.question, {
                    ...run.result, dataset_name: run.result.dataset_name || run.source,
                });
            } catch (error) { if (current === openedHistory) showNotice(error.message); }
        };

        async function preview() {
            const current = ++revision;
            input = null;
            updateButton();
            find('.preview-trigger').disabled = true;
            inputInfo.textContent = 'Loading source…';
            source.options[1].textContent = state.status?.dataset_name || state.status?.table_name || 'Active dataset';
            try {
                const result = await api('GET', '/api/studio/input?view=' + mode + '&use_active=' + (source.value === 'active'));
                if (revision !== current) return;
                input = result;
                const name = input.dataset_name || input.name;
                inputInfo.textContent = name + ' · ' + fmt(input.rows) + ' rows · ' + fmt(input.columns.length) + ' columns';
                find('.studio-footer-source').textContent = name;
                if (mode === 'explore') {
                    const signature = JSON.stringify([source.value, name, input.columns]);
                    if (profileSignature !== signature) {
                        checked = new Set(input.columns.slice(0, 1));
                        profileSignature = signature;
                    }
                    studioFields(panel, input, checked, updateButton);
                    find('.profile-selected').onchange();
                } else if (mode === 'data') {
                    const numeric = (input.fields || []).filter(field => /number|numeric|decimal|integer|float|double/i.test(field.type));
                    for (const [index, field] of ['.studio-predictor', '.studio-response'].entries()) {
                        const select = find(field);
                        const currentValue = select.value;
                        select.replaceChildren(...numeric.map(column => new Option(column.name)));
                        select.value = numeric.some(column => column.name === currentValue) ? currentValue : numeric[index]?.name || '';
                    }
                } else if (mode === 'sql') studioSchema(panel, input);
                find('.preview-trigger').disabled = false;
            } catch (error) { if (revision === current) inputInfo.textContent = error.message; }
            updateButton();
        }

        source.onchange = preview;
        find('.preview-trigger').onclick = () => {
            if (!input) return;
            find('.preview-content').replaceChildren(studioTable(input.preview));
            find('.studio-preview-dialog').showModal();
        };
        if (mode === 'explore') find('.profile-selected').onchange = () => {
            const checkedOnly = find('.profile-selected').checked;
            for (const box of find('.studio-fields').querySelectorAll('input')) box.disabled = !checkedOnly;
            updateButton();
        };
        if (method) {
            method.onchange = () => {
                find('.studio-method-fields').hidden = !method.value;
                editor.closest('label').firstChild.textContent = method.value ? 'Run name (optional)' : 'Instructions';
                editor.placeholder = method.value ? studioMethods[method.value] : design.prompt;
                updateButton();
            };
            find('.studio-predictor').onchange = find('.studio-response').onchange = updateButton;
        }
        editor.addEventListener('input', updateButton);

        let stageWorkflow;
        if (mode === 'pipelines') {
            stageWorkflow = studioProjects(panel, showResult);
            const legacy = studioElement('details');
            legacy.innerHTML = '<summary>Import legacy project data</summary>' +
                '<label>Manifest in the open folder <input class="legacy-manifest" placeholder="project/manifest.json"></label>' +
                '<button class="button" type="button">Import manifest</button><p role="status"></p>';
            find('.studio-options').append(legacy);
            const button = legacy.querySelector('button');
            const legacyStatus = legacy.querySelector('[role="status"]');
            button.onclick = async () => {
                const path = legacy.querySelector('input').value.trim().replaceAll('\\', '/').replace(/^folder\//, '');
                if (!path) { legacyStatus.textContent = 'Enter the manifest path.'; return; }
                button.disabled = true;
                try {
                    const result = await runWorkspaceJob('/api/jobs/studio-legacy', {path: 'folder/' + path});
                    showResult('Legacy project import', result);
                    source.value = 'active';
                    await preview();
                    legacyStatus.textContent = result.text;
                } catch (error) { legacyStatus.textContent = error.message; }
                finally { button.disabled = false; }
            };
            const builder = studioElement('div', null, 'studio-shortcuts');
            builder.setAttribute('role', 'group');
            builder.setAttribute('aria-label', 'Append workflow instructions');
            for (const [label, instruction] of Object.entries({
                Profile: 'Profile the active dataset.', Clean: 'Clean missing and duplicate values.',
                Transform: 'Transform the data and summarize the changes.', Chart: 'Visualize the result.',
            })) {
                builder.append(studioButton('+ ' + label, () => {
                    editor.value = [editor.value.trimEnd(), instruction].filter(Boolean).join('\n');
                    editor.focus();
                }));
            }
            find('.studio-prompt').after(builder);
            find('.studio-actions').append(studioButton('Open pipeline canvas', () => switchView('pipelines', true), 'studio-canvas-link'));
        }
        for (const example of design.presets) {
            const title = typeof example === 'string' ? example : example.title;
            const button = studioButton(title, () => {
                if (mode === 'explore') find('.studio-extra-prompt').open = true;
                if (method && method.value) { method.value = ''; method.onchange(); }
                editor.value = title;
                recipe = typeof example === 'string' ? null : example;
                updateButton();
                editor.focus();
            });
            find('.studio-presets').append(button);
        }

        const provider = find('.provider');
        const model = find('.model');
        const key = find('.key');
        provider.onchange = () => {
            const name = provider.value;
            find('.model-label').hidden = !name;
            find('.key-label').hidden = !name || name === 'Ollama';
            find('.key-provider').textContent = name + ' API key';
            key.value = '';
            model.value = {Ollama: 'qwen3:4b', OpenAI: 'gpt-4o-mini', Anthropic: 'claude-sonnet-5',
                NVIDIA: 'nvidia/nemotron-3-ultra-550b-a55b'}[name] || '';
        };
        const settings = find('.studio-model-dialog');
        find('.studio-integrations').onclick = () => {
            settings.close();
            switchView('settings', true);
            activateSettingsTab('integrations', true);
        };

        request.onsubmit = async event => {
            event.preventDefault();
            if (submit.disabled) return;
            const instructions = editor.value.trim();
            const payload = {view: mode, question: instructions, use_active: source.value === 'active'};
            if (provider.value) {
                if (!model.value.trim()) { settings.showModal(); model.focus(); return; }
                payload.provider = provider.value;
                payload.model = model.value.trim();
                if (provider.value !== 'Ollama' && key.value.trim()) payload.key = key.value.trim();
            }
            if (mode === 'sql') payload.charts = find('.with-chart').checked;
            if (mode === 'explore' && !instructions) {
                payload.profile = {columns: find('.profile-selected').checked ? [...checked] : [],
                    distributions: find('.profile-distributions').checked};
                payload.question = 'Profile ' + (input.dataset_name || input.name);
            } else if (method?.value) {
                const x = find('.studio-predictor').value;
                const y = find('.studio-response').value;
                payload.actions = [{op: method.value, x, y}];
                payload.question = instructions ? 'Analysis: ' + instructions : studioMethods[method.value] + ' · ' + x + ' and ' + y;
            } else if (recipe && recipe.title === instructions) {
                payload.actions = recipe.actions;
            } else if (!instructions) {
                editor.focus();
                setStatus(mode === 'sql' ? 'Enter a query or request.' : 'Enter your instructions.', 'error');
                return;
            }
            const title = method?.value && instructions ? instructions : payload.question;
            openedHistory++;
            busy = true;
            source.disabled = history.disabled = true;
            updateButton();
            setStatus('Running…', 'running');
            try {
                const result = await runWorkspaceJob('/api/jobs/studio', payload);
                showResult(title, result);
                if (payload.use_active) stageWorkflow?.(result);
            } catch (error) { setStatus(error.message, 'error'); }
            finally {
                busy = false;
                source.disabled = history.disabled = false;
                updateButton();
                refreshQuota();
            }
        };
        if (mode === 'sql') editor.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                request.requestSubmit();
            }
        });

        studioDashboards.set(mode, {panel, preview, loadHistory, settings});
    }

    function showStudioDashboard() {
        const tab = studioChooser.querySelector('[aria-selected="true"]');
        if (!tab) return;
        const {panel, preview, loadHistory} = studioDashboards.get(tab.dataset.studio);
        $('#studio-model-settings').disabled = false;
        preview();
        loadHistory();
        for (const chart of panel.querySelectorAll('.js-plotly-plot')) {
            Plotly.Plots.resize(chart).catch(() => { /* A dashboard may be hidden while resizing. */ });
        }
    }

    function selectStudioTab(tab) {
        if (tab.getAttribute('aria-selected') === 'true') return;
        for (const button of studioChooser.children) {
            const selected = button === tab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
            studioDashboards.get(button.dataset.studio).panel.hidden = !selected;
        }
        showStudioDashboard();
    }

    $('#studio-model-settings').addEventListener('click', () => {
        const tab = studioChooser.querySelector('[aria-selected="true"]');
        if (tab) studioDashboards.get(tab.dataset.studio)?.settings.showModal();
    });

    studioChooser.addEventListener('click', event => {
        const tab = event.target.closest('[role="tab"]');
        if (tab) selectStudioTab(tab);
    });
    studioChooser.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...studioChooser.children];
        const current = tabs.indexOf(event.target);
        if (current === -1) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
            (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        selectStudioTab(tabs[next]);
        tabs[next].focus();
    });

    async function loadStudio() {
        if (!workspaceReady || studioLoading) return;
        if (studioLoaded) {
            showStudioDashboard();
            return;
        }
        studioLoading = true;
        const status = $('#studio-status');
        status.textContent = 'Loading Studio…';
        try {
            const runtime = await api('GET', '/api/studio');
            for (const view of runtime.views) {
                if (!studioDesign[view.id]) continue;
                createStudioDashboard(view, runtime);
                const {panel} = studioDashboards.get(view.id);
                const tab = document.createElement('button');
                tab.type = 'button';
                tab.id = panel.id + '-tab';
                tab.dataset.studio = view.id;
                tab.textContent = view.name;
                tab.setAttribute('role', 'tab');
                tab.setAttribute('aria-controls', panel.id);
                studioChooser.append(tab);
            }
            const firstTab = studioChooser.firstElementChild;
            studioChooser.hidden = !firstTab;
            status.textContent = !firstTab ? 'No Studio tools are available.' : runtime.ready ? '' : runtime.available ?
                'Install the local agents with Install-Studio.ps1 to run a workflow.' : 'Agent runs require the local Cipher desktop workspace.';
            studioLoaded = true;
            if (firstTab) selectStudioTab(firstTab);
        } catch (error) { status.textContent = error.message; }
        finally { studioLoading = false; }
    }

    function pipelineList(target, values) {
        target.replaceChildren(...values.map(value => {
            const item = document.createElement('li');
            item.textContent = value;
            return item;
        }));
    }

    function showPipelineRun() {
        const id = $('#pipeline-run-select').value;
        const run = pipelineView.runs.find(item => item.id === id);
        const stageStatus = new Map((run?.stages || []).map(stage => [stage.name, stage.ok]));
        const counts = run?.validation_counts;
        if (counts?.failed || [...stageStatus.values()].includes(false)) $('#pipeline-history-drawer').open = true;
        $('#pipeline-run-summary').textContent = counts?.passed !== undefined
            ? [
                fmt(counts.passed) + ' passed',
                counts.warned ? fmt(counts.warned) + (counts.warned === 1 ? ' warning' : ' warnings') : '',
                counts.failed ? fmt(counts.failed) + ' failed' : '',
            ].filter(Boolean).join(' · ')
            : run?.verdict || '';
        const join = run?.join;
        const sources = $('#pipeline-run-sources');
        const filenames = sourceLabel(join?.sources || run?.sources);
        sources.textContent = filenames ? 'Run inputs · ' + filenames : '';
        const description = {
            clean: (run?.changes || []).map(change => change.table + ' · ' + change.rows_before + ' → ' + change.rows_after + ' rows').join(' / '),
            validate: $('#pipeline-run-summary').textContent,
            snapshot: run?.snapshot_id,
            dictionary: run?.snapshot_id && 'Column dictionary for snapshot ' + run.snapshot_id,
            monitor: (run?.changes || []).map(change => change.table + ' · ' + change.status).join(' / '),
        };
        const detail = $('#stage-detail');
        detail.textContent = '';
        $('#stage-actions').hidden = true;
        const stages = Object.entries(pipelineStages).map(([name, label]) => {
            const item = document.createElement('li');
            const ok = stageStatus.get(name);
            item.dataset.state = ok === undefined ? 'pending' : ok ? 'complete' : 'failed';
            const marker = document.createElement('span');
            marker.className = 'pipeline-stage-marker';
            marker.setAttribute('aria-hidden', 'true');
            const status = document.createElement('span');
            status.className = 'pipeline-stage-status';
            status.textContent = ok === undefined ? (run ? 'Not run' : 'Awaiting run') : ok ? 'Complete' : 'Failed';
            const action = document.createElement('button');
            action.type = 'button';
            action.append(marker, label, status);
            action.setAttribute('aria-pressed', 'false');
            action.onclick = () => {
                for (const button of $$('#pipeline-stages button')) button.setAttribute('aria-pressed', String(button === action));
                detail.textContent = label + ' · ' + (description[name] || status.textContent);
                $('#stage-actions').hidden = false;
                const execute = $('#run-through-stage');
                execute.disabled = $('#pipeline-run').disabled;
                execute.textContent = 'Run through “' + label + '”';
                execute.onclick = () => runPipeline(name);
                $('#preview-cleaning').hidden = name !== 'clean';
            };
            item.append(action);
            return item;
        });
        $('#pipeline-stages').replaceChildren(...stages);
        pipelineList($('#pipeline-changes'), (run?.changes || [])
            .filter(change => change.status !== 'unchanged')
            .map(change => [
                change.table, change.status,
                change.rows_before === change.rows_after ? '' : fmt(change.rows_before) + ' → ' + fmt(change.rows_after) + ' rows',
                change.columns_added.length ? 'Added: ' + change.columns_added.join(', ') : '',
                change.columns_removed.length ? 'Removed: ' + change.columns_removed.join(', ') : '',
            ].filter(Boolean).join(' · ')));
        $('#pipeline-open-snapshot').hidden = !run?.snapshot_available;
    }

    async function loadPipeline() {
        if (!workspaceReady) return;
        const request = ++pipelineView.revision;
        const status = $('#pipeline-workbench-status');
        status.textContent = 'Loading pipeline…';
        try {
            const overview = await api('GET', '/api/pipeline/workbench');
            if (request !== pipelineView.revision) return;
            pipelineDesigner.sync(overview);
            const dataset = $('#pipeline-dataset');
            dataset.textContent = overview.table ? 'Active table · ' + overview.table : '';
            $('#pipeline-run').disabled = !overview.sources.length;
            pipelineList($('#pipeline-inputs'), overview.sources.map(path => sourceLabel([path])));
            const join = overview.join;
            $('#pipeline-join').textContent = join
                ? `${join.kind === 'left' ? 'Left' : 'Inner'} join on ${join.left}.${join.left_key} and ${join.right}.${join.right_key} · ${fmt(join.rows)} rows`
                    + (join.sources.length ? ' · ' + sourceLabel(join.sources) : '')
                : overview.sources.length ? '' : 'Import a dataset to start a pipeline.';
            const runs = $('#pipeline-run-select');
            const chosenRun = runs.value;
            pipelineView.runs = overview.runs;
            optionsFor(runs, overview.runs.map(run => [
                run.id, (run.created_at ? new Date(run.created_at).toLocaleString() : 'Previous run')
                    + (run.id === overview.runs[0].id ? ' · Latest' : ''),
            ]), overview.runs.length ? undefined : 'No runs yet');
            if (overview.runs.some(run => run.id === chosenRun)) runs.value = chosenRun;
            runs.disabled = !overview.runs.length;
            showPipelineRun();
            const profile = $('#pipeline-profile-table');
            const selected = overview.tables.includes(profile.value) ? profile.value : overview.table;
            optionsFor(profile, overview.tables.map(table => [table, table]), overview.tables.length ? undefined : 'No tables');
            profile.value = selected || '';
            profile.disabled = !overview.tables.length;
            pipelineView.page = 1;
            status.textContent = '';
            loadPipelineProfile();
        } catch (error) {
            if (request === pipelineView.revision) status.textContent = error.message;
        }
    }

    async function loadPipelineProfile() {
        const request = ++pipelineView.profileRevision;
        const table = $('#pipeline-profile-table').value;
        const status = $('#pipeline-profile-status');
        const target = $('#pipeline-profile-data');
        const previous = $('#pipeline-profile-prev');
        const next = $('#pipeline-profile-next');
        previous.disabled = next.disabled = true;
        if (!table) previous.parentElement.hidden = true;
        target.replaceChildren();
        status.textContent = table ? 'Inspecting column values…' : 'Choose a dataset to inspect its columns.';
        if (!table) return;
        const query = new URLSearchParams({ table_name: table, page: pipelineView.page });
        try {
            const profile = await api('GET', '/api/pipeline/profile?' + query);
            if (request !== pipelineView.profileRevision) return;
            pipelineView.page = profile.page;
            previous.parentElement.hidden = profile.pages <= 1;
            previous.disabled = profile.page <= 1;
            next.disabled = profile.page >= profile.pages;
            status.textContent = (profile.inspected_rows === profile.row_count
                ? fmt(profile.row_count) + ' rows inspected'
                : fmt(profile.inspected_rows) + ' of ' + fmt(profile.row_count) + ' rows inspected · Preview')
                + ' · Column page ' + profile.page + ' of ' + profile.pages;
            drawTable(target, ['Column', 'Type', 'Missing', 'Distinct', 'Min', 'Mean', 'Max'], profile.columns.map(col => ({
                Column: col.name, Type: col.type,
                Missing: col.missing_pct == null ? null : fmt(col.missing) + ' (' + fmt(col.missing_pct) + '%)',
                Distinct: col.distinct, Min: col.min, Mean: col.mean, Max: col.max,
            })));
        } catch (error) {
            if (request === pipelineView.profileRevision) status.textContent = error.message;
        }
    }

    $('#pipeline-run-select').addEventListener('change', showPipelineRun);
    $('#pipeline-profile-table').addEventListener('change', () => {
        pipelineView.page = 1;
        loadPipelineProfile();
    });
    $('#pipeline-profile-prev').addEventListener('click', () => { pipelineView.page--; loadPipelineProfile(); });
    $('#pipeline-profile-next').addEventListener('click', () => { pipelineView.page++; loadPipelineProfile(); });
    $('#pipeline-open-snapshot').addEventListener('click', async () => {
        if (workInProgress || activeJob) return;
        const run = pipelineView.runs.find(item => item.id === $('#pipeline-run-select').value);
        if (!run?.snapshot_available) return;
        workInProgress = true;
        try {
            await api('POST', '/api/snapshots/' + encodeURIComponent(run.snapshot_id) + '/open');
            resetStage();
            await refreshStatus();
            await loadWorkspace();
        } catch (error) { $('#pipeline-workbench-status').textContent = error.message; }
        finally { workInProgress = false; }
    });

    const dataView = {
        revision: 0, source: null, table: '', columns: [], rows: [], visible: [], selected: null, totalRows: null,
        anchor: null, layout: null, layoutKey: '', rowOffsets: null, filters: new Map(),
        edits: new Map(), undo: [], redo: [], dirty: false, loading: false, complete: false, sort: null, search: '',
    };
    const sheet = $('#data-results');
    const sheetValue = $('#data-value');
    const density = $('#sheet-density');
    try { density.value = localStorage.getItem('cipher-sheet-density') || '26'; } catch {}
    let sheetRowHeight = Number(density.value) || 26;
    density.onchange = () => {
        sheetRowHeight = Number(density.value);
        try { localStorage.setItem('cipher-sheet-density', density.value); } catch {}
        applySheetLayout();
    };
    const sheetWidthLimits = [56, 720];
    const sheetHeightLimits = [24, 240];
    const sheetZoomLevels = [75, 90, 100, 110, 125, 150];
    const sheetNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
    const sheetPercent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

    function clampSheetSize(value, [min, max]) {
        return Math.round(Math.min(max, Math.max(min, value)));
    }

    function readSheetLayout(key) {
        const defaults = { widths: {}, heights: {}, formats: {}, zoom: 100, gridlines: true, freeze: true, wrap: false };
        try {
            const saved = JSON.parse(localStorage.getItem(key));
            if (saved) {
                const zoom = sheetZoomLevels.includes(saved.zoom) ? saved.zoom : 100;
                return { ...defaults, ...saved, zoom };
            }
        } catch (_) { /* Storage may be disabled. */ }
        return defaults;
    }

    function saveSheetLayout() {
        try { localStorage.setItem(dataView.layoutKey, JSON.stringify(dataView.layout)); }
        catch (_) { /* Keep the layout for the open sheet. */ }
    }

    function sheetColumnWidth(col) {
        return dataView.layout.widths[col] ?? Math.max(72, Math.min(236, dataView.columns[col].length * 7 + 37));
    }

    function sheetRowSize(row) {
        return dataView.layout.heights[row] ?? sheetRowHeight;
    }

    function scaleSheetSize(size) {
        return Math.round(size * dataView.layout.zoom / 100);
    }

    function rebuildSheetOffsets() {
        if (!Object.keys(dataView.layout.heights).length) {
            dataView.rowOffsets = null;
            return;
        }
        const offsets = [0];
        let top = 0;
        for (const row of dataView.visible) {
            top += scaleSheetSize(sheetRowSize(row));
            offsets.push(top);
        }
        dataView.rowOffsets = offsets;
    }

    function sheetRowOffset(index) {
        return dataView.rowOffsets?.[index] ?? index * scaleSheetSize(sheetRowHeight);
    }

    function sheetIndexAt(offset) {
        if (!dataView.rowOffsets) return Math.floor(offset / scaleSheetSize(sheetRowHeight));
        let low = 0, high = dataView.visible.length;
        while (low < high) {
            const mid = Math.floor((low + high + 1) / 2);
            if (sheetRowOffset(mid) <= offset) low = mid;
            else high = mid - 1;
        }
        return low;
    }

    function sheetRange() {
        const { selected, anchor, visible } = dataView;
        if (!selected) return null;
        const first = visible.indexOf((anchor || selected).row);
        const last = visible.indexOf(selected.row);
        return {
            top: Math.min(first, last), bottom: Math.max(first, last),
            left: Math.min(anchor?.col ?? selected.col, selected.col), right: Math.max(anchor?.col ?? selected.col, selected.col),
        };
    }

    function sheetRangeCells(range = sheetRange()) {
        const cells = [];
        if (range) for (let index = range.top; index <= range.bottom; index++) {
            for (let col = range.left; col <= range.right; col++) cells.push({ row: dataView.visible[index], col });
        }
        return cells;
    }

    function sheetCellKey(row, col) { return row * dataView.columns.length + col; }

    function sheetCellFormat(row, col) { return dataView.layout.formats[sheetCellKey(row, col)] || {}; }

    function formattedSheetValue(value, format) {
        if (!format || value == null || typeof value === 'boolean' || !String(value).trim()) return value ?? '';
        const number = Number(value);
        if (!Number.isFinite(number)) return value;
        return (format === 'percent' ? sheetPercent : sheetNumber).format(number);
    }

    function sheetResizeHandle(axis, index, name) {
        const handle = document.createElement('span');
        handle.className = 'sheet-resize';
        handle.dataset.resize = axis;
        handle.dataset.index = index;
        handle.tabIndex = 0;
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-label', 'Resize ' + name);
        handle.setAttribute('aria-orientation', axis === 'column' ? 'vertical' : 'horizontal');
        const column = axis === 'column';
        const [min, max] = column ? sheetWidthLimits : sheetHeightLimits;
        handle.setAttribute('aria-valuemin', min);
        handle.setAttribute('aria-valuemax', max);
        handle.setAttribute('aria-valuenow', column ? sheetColumnWidth(index) : sheetRowSize(index));
        return handle;
    }

    function drawTable(target, columns, rows) {
        const table = document.createElement('table');
        const heading = table.createTHead().insertRow();
        for (const column of columns) {
            const cell = document.createElement('th');
            cell.scope = 'col';
            cell.textContent = column;
            heading.append(cell);
        }
        const body = table.createTBody();
        for (const record of rows) {
            const row = body.insertRow();
            for (const column of columns) row.insertCell().textContent = fmt(record[column]);
        }
        target.replaceChildren(table);
    }

    function columnLetter(index) {
        let label = '';
        for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
            label = String.fromCharCode(65 + (n - 1) % 26) + label;
        return label;
    }

    function sheetCell(row, col) {
        return dataView.edits.get(row * dataView.columns.length + col) ?? dataView.rows[row][dataView.columns[col]];
    }

    function renderSheetRows() {
        const body = sheet.querySelector('tbody');
        if (!body) return;
        const { columns, visible, selected } = dataView;
        const range = sheetRange();
        const start = Math.max(0, sheetIndexAt(sheet.scrollTop) - 6);
        const end = Math.min(visible.length, sheetIndexAt(sheet.scrollTop + sheet.clientHeight) + 8);
        const rows = document.createDocumentFragment();
        function spacer(height) {
            if (height <= 0) return;
            const row = rows.appendChild(document.createElement('tr'));
            row.className = 'sheet-spacer';
            row.setAttribute('aria-hidden', 'true');
            const cell = row.insertCell();
            cell.colSpan = columns.length + 1;
            cell.style.height = height + 'px';
        }
        spacer(sheetRowOffset(Math.min(start, visible.length)));
        let activeId = '';
        for (let i = start; i < end; i++) {
            const index = visible[i];
            const row = rows.appendChild(document.createElement('tr'));
            const height = scaleSheetSize(sheetRowSize(index)) + 'px';
            row.style.setProperty('--sheet-cell-height', height);
            row.setAttribute('role', 'row');
            row.setAttribute('aria-rowindex', i + 2);
            const heading = row.appendChild(document.createElement('th'));
            heading.scope = 'row';
            heading.setAttribute('role', 'rowheader');
            heading.textContent = index + 1;
            heading.append(sheetResizeHandle('row', index, 'row ' + (index + 1)));
            columns.forEach((_, col) => {
                const cell = row.insertCell();
                cell.setAttribute('role', 'gridcell');
                const value = sheetCell(index, col);
                cell.dataset.row = index;
                cell.dataset.col = col;
                const format = sheetCellFormat(index, col);
                const text = cell.appendChild(document.createElement('div'));
                text.className = 'sheet-cell-text';
                text.textContent = formattedSheetValue(value, format.number);
                if (format.bold) cell.style.fontWeight = '700';
                if (format.italic) cell.style.fontStyle = 'italic';
                if (format.align) cell.style.textAlign = format.align;
                cell.id = 'sheet-cell-' + index + '-' + col;
                if (dataView.edits.has(sheetCellKey(index, col))) cell.dataset.edited = '';
                if (range && i >= range.top && i <= range.bottom && col >= range.left && col <= range.right)
                    cell.setAttribute('aria-selected', 'true');
                if (selected?.row === index && selected.col === col) {
                    activeId = cell.id;
                    cell.dataset.active = '';
                }
            });
        }
        spacer(sheetRowOffset(visible.length) - sheetRowOffset(end));
        body.replaceChildren(rows);
        if (activeId) sheet.setAttribute('aria-activedescendant', activeId);
        else sheet.removeAttribute('aria-activedescendant');
        sheet.setAttribute('aria-rowcount', visible.length + 1);
    }

    function buildSheet() {
        const table = document.createElement('table');
        table.className = 'sheet-table';
        table.setAttribute('role', 'presentation');
        const group = table.appendChild(document.createElement('colgroup'));
        group.appendChild(document.createElement('col'));
        const head = table.createTHead();
        head.setAttribute('role', 'rowgroup');
        const heading = head.insertRow();
        heading.setAttribute('role', 'row');
        heading.setAttribute('aria-rowindex', '1');
        const label = heading.appendChild(document.createElement('th'));
        label.className = 'sheet-corner';
        label.scope = 'col';
        label.setAttribute('role', 'columnheader');
        label.textContent = '#';
        for (const [index, column] of dataView.columns.entries()) {
            group.appendChild(document.createElement('col'));
            const cell = heading.appendChild(document.createElement('th'));
            cell.scope = 'col';
            cell.setAttribute('role', 'columnheader');
            if (dataView.sort?.col === index)
                cell.setAttribute('aria-sort', dataView.sort.direction === 1 ? 'ascending' : 'descending');
            const button = cell.appendChild(document.createElement('button'));
            button.type = 'button';
            button.dataset.sort = index;
            button.disabled = !dataView.complete;
            button.title = column + ' · Column ' + columnLetter(index);
            const kind = document.createElement('span');
            kind.className = 'sheet-column-kind';
            kind.setAttribute('aria-hidden', 'true');
            kind.hidden = true;
            const name = document.createElement('span');
            name.className = 'sheet-column-name';
            name.textContent = column;
            button.append(kind, name);
            const menu = document.createElement('button');
            menu.className = 'column-options';
            menu.toggleAttribute('data-filtered', dataView.filters.has(index));
            menu.disabled = !dataView.complete;
            menu.setAttribute('aria-label', 'Options for ' + column);
            menu.onclick = () => {
                const dialog = $('#column-tools');
                dialog.dataset.col = index;
                $('#column-title').textContent = column;
                const field = dataView.dictionary?.find(item => item.table === dataView.table && item.name === column);
                $('#column-type').textContent = field ? [field.dtype, field.role].filter(Boolean).join(' · ') : '';
                $('#column-filter').value = dataView.filters.get(index) || '';
                $('#column-sort').value = '';
                $('#column-format').value = '';
                dialog.showModal();
            };
            cell.append(menu);
            cell.append(sheetResizeHandle('column', index, 'column ' + columnLetter(index)));
        }
        table.createTBody().setAttribute('role', 'rowgroup');
        sheet.setAttribute('aria-colcount', dataView.columns.length + 1);
        sheet.replaceChildren(table);
        updateSheetColumnKinds();
        applySheetLayout();
    }

    function updateSheetColumnKinds() {
        const types = new Map((dataView.dictionary || []).filter(field => field.table === dataView.table)
            .map(field => [field.name, field.dtype || '']));
        sheet.querySelectorAll('.sheet-column-kind').forEach((marker, column) => {
            const type = types.get(dataView.columns[column]) || '';
            marker.textContent = /int|float|double|number|decimal|numeric/i.test(type) ? '#' :
                /str|char|text|categor|object/i.test(type) ? 'A' : '';
            marker.hidden = !marker.textContent;
        });
    }

    function applySheetLayout() {
        const { layout, columns } = dataView;
        sheet.style.setProperty('--sheet-scale', layout.zoom / 100);
        sheet.toggleAttribute('data-unfrozen', !layout.freeze);
        sheet.toggleAttribute('data-hide-grid', !layout.gridlines);
        sheet.toggleAttribute('data-wrap', layout.wrap);
        $('#data-zoom').value = layout.zoom;
        $('#data-freeze').checked = layout.freeze;
        $('#data-gridlines').checked = layout.gridlines;
        $('#data-wrap').checked = layout.wrap;
        const table = sheet.querySelector('.sheet-table');
        if (!table) return;
        const sizes = [scaleSheetSize(44), ...columns.map((_, index) => scaleSheetSize(sheetColumnWidth(index)))];
        table.querySelectorAll('col').forEach((col, index) => { col.style.width = sizes[index] + 'px'; });
        table.querySelectorAll('[data-resize="column"]').forEach((handle, index) => {
            handle.setAttribute('aria-valuenow', sheetColumnWidth(index));
        });
        table.style.width = sizes.reduce((a, b) => a + b, 0) + 'px';
        rebuildSheetOffsets();
        renderSheetRows();
    }

    function syncSheetFormatControls() {
        const { selected } = dataView;
        const range = sheetRange();
        const format = selected ? sheetCellFormat(selected.row, selected.col) : {};
        $('#data-bold').setAttribute('aria-pressed', Boolean(format.bold));
        $('#data-italic').setAttribute('aria-pressed', Boolean(format.italic));
        $('#data-align').value = format.align || '';
        $('#data-number').value = format.number || '';
        $('#data-width').value = selected ? sheetColumnWidth(selected.col) : '';
        $('#data-height').value = selected ? sheetRowSize(selected.row) : '';
        for (const control of $$('#data-bold, #data-italic, #data-align, #data-number, #data-clear-format, #data-width, #data-height, #data-size'))
            control.disabled = !selected;
        $('#data-fill').disabled = !range || range.top === range.bottom;
        $('#data-paste-cells').disabled = !range || !dataView.complete;
    }

    function updateDatasetValidation() {
        const status = state.status;
        const active = Boolean(dataView.table && dataView.table === status?.table_name);
        const analyze = $('#analyze-table');
        analyze.disabled = !dataView.table || active;
        analyze.toggleAttribute('data-analysis-active', active);
        analyze.textContent = active ? 'Active for analysis' : 'Analyze this table';
        const validation = (status?.validation_status || 'unvalidated').replaceAll('_', ' ');
        setStatus(active ? validation.charAt(0).toUpperCase() + validation.slice(1) :
            dataView.table ? 'Validation unavailable for this table' : '');
        const completeness = $('#dataset-completeness');
        completeness.hidden = !active || status.quality_score == null;
        completeness.textContent = completeness.hidden ? '' : fmt(status.quality_score) + '% complete';
    }

    function updateSheetStatus() {
        const { rows, columns, totalRows, visible, edits, complete, loading } = dataView;
        const dimensions = totalRows == null ? '' :
            fmt(totalRows) + (totalRows === 1 ? ' row' : ' rows') + ' · ' +
            fmt(columns.length) + (columns.length === 1 ? ' column' : ' columns');
        $('#dataset-header-dimensions').textContent = dimensions;
        const filtered = Boolean(dataView.search || dataView.filters.size);
        $('#data-search-form').toggleAttribute('data-filter-active', filtered);
        $('#data-state').textContent = [
            dimensions,
            loading ? 'Loading ' + fmt(rows.length) + ' rows' : filtered ? fmt(visible.length) + ' shown' : '',
            edits.size ? fmt(edits.size) + (dataView.dirty ? ' edited · CSV draft' : ' edited · CSV saved') : '',
        ].filter(Boolean).join(' · ');
        $('#data-undo').disabled = !dataView.undo.length;
        $('#data-redo').disabled = !dataView.redo.length;
        for (const control of $$('#data-search, #data-find, #data-save')) control.disabled = !complete;
    }

    function syncSheetValue() {
        const cell = dataView.selected;
        const first = dataView.anchor || cell;
        const address = ({row, col}) => columnLetter(col) + (row + 1);
        sheetValue.disabled = !cell;
        sheetValue.value = cell ? sheetCell(cell.row, cell.col) ?? '' : '';
        $('#data-address').value = cell ? (address(first) === address(cell) ? address(cell) : address(first) + ':' + address(cell)) : '';
        syncSheetFormatControls();
        const range = sheetRange();
        $('#selection-info').textContent = range && (range.top !== range.bottom || range.left !== range.right) ?
            (range.bottom - range.top + 1) + ' rows × ' + (range.right - range.left + 1) + ' columns selected' : '';
    }

    function updateSheetOrder() {
        const { rows, search, sort, columns } = dataView;
        const filters = [...dataView.filters];
        const indices = rows.map((_, index) => index).filter(row =>
            (!search || columns.some((_, col) => String(sheetCell(row, col) ?? '').toLowerCase().includes(search))) &&
            filters.every(([col, term]) => String(sheetCell(row, col) ?? '').toLowerCase().includes(term))
        );
        if (sort) {
            const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
            indices.sort((a, b) => {
                const left = sheetCell(a, sort.col), right = sheetCell(b, sort.col);
                if (left == null || right == null) return Number(left == null) - Number(right == null);
                const order = typeof left === 'number' && typeof right === 'number'
                    ? left - right : collator.compare(String(left), String(right));
                return sort.direction * order;
            });
        }
        dataView.visible = indices;
        if (dataView.selected && !indices.includes(dataView.selected.row)) dataView.selected = null;
        if (dataView.anchor && !indices.includes(dataView.anchor.row)) dataView.anchor = dataView.selected;
        rebuildSheetOffsets();
        syncSheetValue();
        renderSheetRows();
        updateSheetStatus();
    }

    async function fetchTable() {
        const request = ++dataView.revision;
        const tableName = $('#data-table-select').value;
        const layoutKey = 'cipher-sheet:' + JSON.stringify([state.status?.source_paths, state.status?.snapshot_id, tableName]);
        Object.assign(dataView, {
            table: tableName, columns: [], rows: [], totalRows: null, visible: [], edits: new Map(), undo: [], redo: [],
            selected: null, anchor: null, layoutKey, layout: readSheetLayout(layoutKey), rowOffsets: null,
            sort: null, search: '', filters: new Map(), dirty: false, loading: !!tableName, complete: false,
        });
        updateDatasetValidation();
        $('#data-search').value = '';
        sheet.replaceChildren();
        sheet.removeAttribute('aria-activedescendant');
        sheet.setAttribute('aria-rowcount', '0');
        sheet.setAttribute('aria-colcount', '0');
        syncSheetValue();
        updateSheetStatus();
        if (!tableName) return;
        const params = new URLSearchParams({ table_name: tableName, page_size: workspaceSettings.preview_rows || 500 });
        try {
            let page = 1;
            let totalPages;
            do {
                params.set('page', page);
                const result = await api('GET', '/api/table/data?' + params);
                if (request !== dataView.revision) return;
                totalPages = result.total_pages;
                if (page === 1) {
                    dataView.columns = result.columns;
                    dataView.totalRows = result.total_rows;
                    buildSheet();
                }
                const offset = dataView.rows.length;
                dataView.rows.push(...result.rows);
                dataView.visible.push(...result.rows.map((_, i) => offset + i));
                rebuildSheetOffsets();
                renderSheetRows();
                updateSheetStatus();
            } while (++page <= totalPages);
            dataView.complete = true;
            dataView.loading = false;
            sheet.querySelectorAll('[data-sort], .column-options').forEach(button => { button.disabled = false; });
            if (!dataView.selected && dataView.visible.length && dataView.columns.length) selectSheetCell(dataView.visible[0], 0);
            else syncSheetValue();
            updateSheetStatus();
        } catch (error) {
            if (request !== dataView.revision) return;
            dataView.loading = false;
            $('#data-state').textContent = 'Could not load the full sheet. ' + error.message;
        }
    }

    function setSheetCell(row, col, value) {
        const key = sheetCellKey(row, col);
        if (String(dataView.rows[row][dataView.columns[col]] ?? '') === String(value ?? '')) dataView.edits.delete(key);
        else dataView.edits.set(key, value);
        dataView.dirty = dataView.edits.size > 0;
    }

    function editSheetCell(value) {
        const { selected } = dataView;
        if (!selected) return;
        editSheetCells([{ ...selected, after: value }]);
    }

    function editSheetCells(cells) {
        const changes = cells.map(cell => ({ ...cell, before: sheetCell(cell.row, cell.col) }))
            .filter(({ before, after }) => String(before ?? '') !== String(after ?? ''));
        recordSheetChange('value', changes);
    }

    function formatSheetCells(patch, cells = sheetRangeCells()) {
        const changes = cells.map(({ row, col }) => {
            const before = sheetCellFormat(row, col);
            return { row, col, before, after: patch ? { ...before, ...patch } : {} };
        });
        recordSheetChange('format', changes);
    }

    function recordSheetChange(kind, changes) {
        if (!changes.length) return;
        const entry = { kind, changes };
        dataView.undo.push(entry);
        dataView.redo.length = 0;
        applySheetChange(entry, 'after');
    }

    function applySheetChange({ kind, changes }, field) {
        if (kind === 'value') {
            for (const change of changes) setSheetCell(change.row, change.col, change[field]);
            updateSheetOrder();
        } else {
            const formats = dataView.layout.formats;
            for (const change of changes) {
                const key = sheetCellKey(change.row, change.col);
                const format = change[field];
                if (Object.values(format).some(Boolean)) formats[key] = format;
                else delete formats[key];
            }
            saveSheetLayout();
            syncSheetFormatControls();
            renderSheetRows();
            updateSheetStatus();
        }
    }

    function stepSheetHistory(from, to, field) {
        const change = from.pop();
        if (!change) return;
        to.push(change);
        applySheetChange(change, field);
    }

    function selectSheetCell(row, col, reveal = false, extend = false) {
        if (!extend || !dataView.anchor) dataView.anchor = { row, col };
        dataView.selected = { row, col };
        syncSheetValue();
        if (reveal) {
            const index = dataView.visible.indexOf(row);
            const y = sheetRowOffset(index);
            const bottom = sheetRowOffset(index + 1) + sheet.querySelector('thead').offsetHeight;
            if (y < sheet.scrollTop) sheet.scrollTop = y;
            else if (bottom > sheet.scrollTop + sheet.clientHeight) sheet.scrollTop = bottom - sheet.clientHeight;
        }
        const cell = document.getElementById('sheet-cell-' + row + '-' + col);
        if (cell) {
            const range = sheetRange();
            for (const tr of sheet.querySelectorAll('tbody tr[aria-rowindex]')) {
                const index = Number(tr.getAttribute('aria-rowindex')) - 2;
                for (const td of tr.querySelectorAll('td[data-col]')) {
                    const column = Number(td.dataset.col);
                    const within = index >= range.top && index <= range.bottom && column >= range.left && column <= range.right;
                    if (within) td.setAttribute('aria-selected', 'true');
                    else td.removeAttribute('aria-selected');
                    td.toggleAttribute('data-active', td === cell);
                }
            }
            sheet.setAttribute('aria-activedescendant', cell.id);
        } else {
            renderSheetRows();
        }
        if (reveal) {
            const target = document.getElementById('sheet-cell-' + row + '-' + col);
            if (target) {
                const bounds = target.getBoundingClientRect(), view = sheet.getBoundingClientRect();
                const gutter = sheet.querySelector('.sheet-corner').offsetWidth;
                if (bounds.left < view.left + gutter) sheet.scrollLeft -= view.left + gutter - bounds.left;
                else if (bounds.right > view.left + sheet.clientWidth) sheet.scrollLeft += bounds.right - view.left - sheet.clientWidth;
            }
        }
    }

    function canLeaveSheet() {
        return !dataView.dirty || window.confirm('Leave this sheet with edits that have not been saved to CSV?');
    }

    function resizeSheet(axis, index, value) {
        const column = axis === 'column';
        const sizes = column ? dataView.layout.widths : dataView.layout.heights;
        if (value == null) delete sizes[index];
        else sizes[index] = clampSheetSize(value, column ? sheetWidthLimits : sheetHeightLimits);
        applySheetLayout();
        syncSheetFormatControls();
        saveSheetLayout();
    }

    function fitSheetColumn(index, header) {
        const ctx = document.createElement('canvas').getContext('2d');
        const button = header.querySelector('button');
        const labelWidth = button.scrollWidth / (dataView.layout.zoom / 100);
        if (!ctx) return labelWidth + 30;
        ctx.font = '700 13px ' + getComputedStyle(sheet).fontFamily;
        let width = labelWidth + 30;
        for (let row = 0; row < dataView.rows.length; row++) {
            const value = formattedSheetValue(sheetCell(row, index), sheetCellFormat(row, index).number);
            for (const line of String(value).split('\n')) width = Math.max(width, ctx.measureText(line).width + 22);
            if (width >= sheetWidthLimits[1]) break;
        }
        return width;
    }

    function copySheetSelection() {
        const range = sheetRange();
        const lines = [];
        for (let row = range.top; row <= range.bottom; row++) {
            const values = [];
            for (let col = range.left; col <= range.right; col++) {
                values.push(String(sheetCell(dataView.visible[row], col) ?? ''));
            }
            lines.push(CipherDelimited.tsvFormatRow(values));
        }
        return lines.join('\r\n');
    }

    function pasteSheetSelection(text) {
        const { visible, columns } = dataView;
        const { top, left } = sheetRange();
        const rows = text ? CipherDelimited.tsvParseRows(text) : [['']];
        if (top + rows.length > visible.length || rows.some(row => left + row.length > columns.length)) {
            showNotice('The pasted range extends past the sheet. Select a cell with more room.');
            return;
        }
        editSheetCells(rows.flatMap((row, i) => row.map((after, j) => ({ row: visible[top + i], col: left + j, after }))));
    }

    async function openData() {
        if (!workspaceReady || dataView.source === state.status) return;
        const source = state.status;
        dataView.source = source;
        const options = $('#data-table-select');
        const fields = $('#data-dictionary');
        dataView.dictionary = [];
        fields.replaceChildren();
        options.replaceChildren();
        (state.status.profile?.tables || [state.status.table_name]).filter(Boolean).forEach(table => {
            const label = table === source.table_name ? source.dataset_name || table : table;
            options.add(new Option(label, table));
        });
        const signature = status => JSON.stringify([status?.source_paths, status?.snapshot_id, status?.table_name, status?.profile?.tables]);
        const keepSheet = signature(source) === dataView.signature && [...options.options].some(option => option.value === dataView.table);
        options.value = keepSheet ? dataView.table : state.status.table_name || '';
        dataView.signature = signature(source);
        if (!keepSheet) fetchTable();
        else updateDatasetValidation();
        const relationships = $('#dataset-relationship-list');
        relationships.replaceChildren();
        (state.status.candidate_joins || []).slice(0, 8).forEach(candidate => {
            const row = document.createElement('li');
            row.textContent = candidate.label + ' · ' + candidate.reason;
            relationships.append(row);
        });
        $('#dataset-relationships').hidden = !relationships.children.length;
        const notes = $('#dataset-import-note-list');
        notes.replaceChildren();
        (state.status.profile?.import_warnings || []).forEach(message => {
            const row = document.createElement('li');
            row.textContent = message;
            notes.append(row);
        });
        $('#dataset-import-notes').hidden = !notes.children.length;
        try {
            const dictionary = await api('GET', '/api/pipeline/dictionary');
            if (dataView.source !== source) return;
            dataView.dictionary = dictionary.fields || [];
            updateSheetColumnKinds();
            drawTable(fields, ['table', 'column', 'type', 'role', '% missing'], (dictionary.fields || []).map(field => ({
                table: field.table, column: field.name, type: field.dtype, role: field.role, '% missing': field.missing_pct,
            })));
        } catch (error) {
            if (dataView.source === source) fields.textContent = error.message;
        }
    }

    async function openSnapshots() {
        if (!workspaceReady || workInProgress) return;
        const dialog = $('#snapshots-dialog');
        const status = $('#snapshots-state');
        const list = $('#snapshots-list');
        list.replaceChildren();
        status.textContent = 'Loading snapshots…';
        dialog.showModal();
        try {
            const { snapshots } = await api('GET', '/api/snapshots');
            status.textContent = snapshots.length ? '' : 'Run the cleaning pipeline to save a snapshot.';
            snapshots.forEach(snapshot => {
                const row = document.createElement('article');
                row.className = 'snapshot-row';
                const detail = document.createElement('p');
                const names = snapshot.sources.map(path => path.split('/').at(-1)).join(', ');
                detail.textContent = [names || snapshot.id, snapshot.created_at.replace('T', ' '),
                    fmt(snapshot.rows) + ' rows', snapshot.validation_status].join(' · ');
                const action = document.createElement('button');
                action.type = 'button';
                action.textContent = snapshot.active ? 'Active' : 'Open snapshot';
                action.disabled = snapshot.active;
                action.addEventListener('click', async () => {
                    if (workInProgress) return;
                    workInProgress = true;
                    action.disabled = true;
                    try {
                        await api('POST', '/api/snapshots/' + encodeURIComponent(snapshot.id) + '/open');
                        await refreshStatus();
                        await loadWorkspace();
                        resetStage();
                        dialog.close();
                    } catch (error) {
                        status.textContent = error.message;
                        action.disabled = false;
                    } finally { workInProgress = false; }
                });
                row.append(detail, action);
                list.append(row);
            });
        } catch (error) { status.textContent = error.message; }
    }

    function closeMenus() {
        profileMenu.inert = true;
        profileMenu.hidden = true;
        profileButton.setAttribute('aria-expanded', 'false');
    }

    function openProfileMenu() {
        profileMenu.hidden = false;
        profileMenu.inert = false;
        profileButton.setAttribute('aria-expanded', 'true');
        profileMenu.querySelector('button').focus({preventScroll: true});
    }

    const quotaMeter = $('#token-meter');
    const settingsQuotaStatus = $('#settings-quota-status');
    const usagePanel = $('#token-usage-panel');

    function positionUsagePanel() {
        const button = quotaMeter.getBoundingClientRect();
        const width = Math.min(278, innerWidth - 24);
        usagePanel.style.left = Math.min(innerWidth - width - 12, Math.max(12, button.right - width)) + 'px';
        usagePanel.style.bottom = Math.max(12, innerHeight - button.top + 8) + 'px';
    }
    usagePanel.addEventListener('beforetoggle', event => {
        if (event.newState === 'open') { positionUsagePanel(); refreshQuota(); }
    });
    window.addEventListener('resize', () => {
        if (usagePanel.matches(':popover-open')) positionUsagePanel();
    });
    $('#usage-manage').addEventListener('click', () => {
        usagePanel.hidePopover();
        switchView('settings', true);
        activateSettingsTab('ai-usage', true);
    });
    let quotaSnapshot, quotaTimer;
    let quotaReceivedAt = 0;
    let quotaRequest = 0;

    function quotaExhausted() {
        return quotaSnapshot?.exhausted === true;
    }

    function allowQuestion() {
        if (!quotaExhausted()) return true;
        showNotice('Token allowance exhausted. Check Token Core for the reset time.');
        return false;
    }

    function syncQuotaControls() {
        const disabled = workInProgress || quotaExhausted();
        sendPrompt.disabled = disabled;
        $$('[data-retry-answer]').forEach(button => { button.disabled = disabled; });
    }

    function updateQuotaLabel() {
        clearTimeout(quotaTimer);
        const {used, limit, reset_at, server_now} = quotaSnapshot;
        const percent = Math.max(0, 100 * (limit - used) / limit);
        const remaining = (percent > 0 && percent < 1 ? '<1' : Math.floor(percent)) + '% left';
        let reset = 'Starts with the first tokens used.';
        let recharge = '—';
        if (reset_at !== null) {
            const left = reset_at - server_now - (performance.now() - quotaReceivedAt);
            const minutes = Math.max(0, Math.ceil(left / 60000));
            const countdown = minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm';
            reset = minutes ? 'Resets in ' + countdown : 'Resetting…';
            const seconds = Math.max(0, Math.ceil(left / 1000));
            recharge = seconds ? Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm ' + seconds % 60 + 's' : 'Resetting…';
            const interval = state.view === 'profile' && !document.hidden ? 1000 : 60000;
            quotaTimer = left <= interval
                ? setTimeout(refreshQuota, Math.max(100, left))
                : setTimeout(updateQuotaLabel, left % interval || interval);
        }
        $('#quota-label').textContent = reset_at === null ? remaining : remaining + ' · ' + reset;
        $('#usage-panel-remaining').textContent = remaining;
        $('#usage-panel-reset').textContent = reset;
        $('#settings-window-status').textContent = reset;
        $('#profile-usage-remaining').textContent = remaining;
        $('#profile-usage-countdown').textContent = recharge;
    }

    function renderQuota(quota) {
        const {used, limit, reset_at, window_ms} = quota;
        const wasExhausted = quotaSnapshot?.exhausted;
        quotaSnapshot = quota;
        quotaReceivedAt = performance.now();
        quotaMeter.hidden = false;
        const charge = Math.max(0, (limit - used) / limit);
        for (const element of [quotaMeter, $('#settings-core-preview'), $('#profile-core-preview')]) {
            element.style.setProperty('--token-core-remaining', charge);
        }
        $('#profile-usage-consumed').textContent = fmt(used);
        $('#profile-usage-allowance').textContent = fmt(limit);
        $('#profile-usage-window').textContent = reset_at === null ? 'Starts with first use' : 'Started ' + profileTime(reset_at - window_ms);
        $('#profile-usage-reset').textContent = profileTime(reset_at);
        $('#settings-tokens-limit').textContent = limit.toLocaleString();
        $('#usage-panel-progress').value = Math.min(100, 100 * used / limit);
        updateQuotaLabel();
        syncQuotaControls();
        $('#settings-tokens-used').textContent = used.toLocaleString();
        $('#settings-tokens-left').textContent = Math.max(0, limit - used).toLocaleString();
        const progress = $('#settings-quota-progress');
        progress.value = Math.min(100, 100 * used / limit);
        progress.setAttribute('aria-valuetext', used.toLocaleString() + ' of ' + limit.toLocaleString() + ' tokens used');
        settingsQuotaStatus.textContent = quota.exhausted ? 'Allowance exhausted. Check Token Core for the reset time.' : '';
        if (quota.exhausted && wasExhausted === false) {
            showNotice('Token allowance exhausted. Check Token Core for the reset time.');
        }
    }

    async function refreshQuota() {
        if (!workspaceReady) return;
        const request = ++quotaRequest;
        try {
            const quota = await api('GET', '/api/token-quota');
            if (request === quotaRequest) renderQuota(quota);
        } catch {
            if (request !== quotaRequest) return;
            settingsQuotaStatus.textContent = 'Token usage is temporarily unavailable.';
            clearTimeout(quotaTimer);
            quotaTimer = setTimeout(refreshQuota, quotaExhausted() ? 5000 : 60000);
        }
    }
    window.addEventListener('focus', refreshQuota);

    const modelSelect = $('#settings-model');
    const modelStatus = $('#settings-model-status');
    const modelSave = $('#settings-save-model');
    const modelRefresh = $('#settings-refresh-models');
    const analystOption = $('#settings-analyst-option');
    const analystField = $('#settings-analyst');
    let savedChatModel = null;
    let savedAnalyst = false;

    function updateModelSaveState() {
        modelSave.disabled = savedChatModel === null ||
            (modelSelect.value === savedChatModel && analystField.checked === savedAnalyst);
    }

    async function refreshSettingsModels() {
        if (!workspaceReady || modelRefresh.disabled) return;
        modelRefresh.disabled = modelSelect.disabled = modelSave.disabled = analystField.disabled = true;
        modelStatus.textContent = 'Checking for installed models…';
        try {
            const {selected, models, connected, analyst} = await api('GET', '/api/chat-models');
            savedChatModel = selected || '';
            analystOption.hidden = typeof analyst !== 'boolean';
            analystField.checked = savedAnalyst = analyst === true;
            modelSelect.replaceChildren(new Option('Runtime default', ''));
            for (const name of models) modelSelect.add(new Option(name, name));
            if (selected && !models.includes(selected)) modelSelect.add(new Option(selected + ' (saved)', selected));
            modelSelect.value = savedChatModel;
            modelStatus.textContent = !connected ? 'Start Ollama, then refresh to see installed models.' :
                models.length ? 'Model choices are saved for this workspace.' : 'No local models are installed in Ollama.';
        } catch (error) {
            modelStatus.textContent = error.message;
        } finally {
            modelRefresh.disabled = false;
            modelSelect.disabled = savedChatModel === null;
            analystField.disabled = analystOption.hidden;
            updateModelSaveState();
        }
    }

    modelRefresh.addEventListener('click', refreshSettingsModels);
    modelSelect.addEventListener('change', updateModelSaveState);
    analystField.addEventListener('change', updateModelSaveState);
    $('#settings-model-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (modelSave.disabled) return;
        modelRefresh.disabled = modelSelect.disabled = modelSave.disabled = analystField.disabled = true;
        try {
            const options = { model: modelSelect.value || null };
            if (!analystOption.hidden) options.analyst = analystField.checked;
            const {selected, analyst} = await api('PUT', '/api/chat-models', options);
            savedChatModel = selected || '';
            savedAnalyst = analyst === true;
            modelStatus.textContent = 'Chat model settings saved.';
        } catch (error) {
            modelStatus.textContent = error.message;
        } finally {
            modelRefresh.disabled = modelSelect.disabled = false;
            analystField.disabled = analystOption.hidden;
            updateModelSaveState();
        }
    });

    const settingsView = $('#settings-view');
    const settingsSearch = $('#settings-search');
    const settingsSearchPopover = $('#settings-search-popover');
    const settingsSearchStatus = $('#settings-search-status');
    const settingsTabs = $$('[data-settings-tab]');
    const settingsPanels = $$('[data-settings-panel]');
    const settingsSaveStatus = $('#settings-save-status');
    const settingsResults = $('#settings-search-results');
    let activeSettingsTab = 'general';
    let settingsInfoRequest;
    let settingsConnectionsRequest;
    let settingsApiKeysRequest;
    let settingsApiKeysLoaded = false;
    let settingsConnectionsLoaded = false;
    let settingsSaveQueue = Promise.resolve();

    function applyWorkspaceSettings(changes) {
        const prior = {...workspaceSettings};
        Object.assign(workspaceSettings, changes);
        const root = document.documentElement;
        root.dataset.cipherDensity = workspaceSettings.density || 'comfortable';
        root.toggleAttribute('data-cipher-reduced-motion', workspaceSettings.motion === 'reduced');
        root.toggleAttribute('data-cipher-no-grid', workspaceSettings.canvas_grid === false);
        root.style.setProperty('--cipher-editor-size', (workspaceSettings.editor_size || 13) + 'px');
        if (prior.interface_size !== workspaceSettings.interface_size) {
            setTextSize({small: 11, default: 13, large: 16}[workspaceSettings.interface_size] || 13);
        }
        if (prior.sidebar !== workspaceSettings.sidebar) {
            const remembered = localStorage.getItem(sidebarStorageKey);
            sidebarCollapsed = workspaceSettings.sidebar === 'expanded' ? false :
                workspaceSettings.sidebar === 'collapsed' ? true : remembered === null ? null : remembered === 'true';
            updateContextSidebar();
            positionSidebarHighlight();
        }
        if (prior.allow_web !== workspaceSettings.allow_web || prior.web_default !== workspaceSettings.web_default) {
            setWebSearch(workspaceSettings.web_default === true);
            webButton.disabled = workspaceSettings.allow_web === false || workInProgress;
        }
        if (prior.theme !== workspaceSettings.theme || prior.accent !== workspaceSettings.accent) {
            saveTheme(workspaceSettings.theme || storedTheme());
        }
        for (const control of settingsView.querySelectorAll('[data-setting]')) {
            const value = workspaceSettings[control.dataset.setting];
            control.disabled = value === undefined;
            if (value === undefined) continue;
            if (control.type === 'checkbox') control.checked = value;
            else control.value = value;
        }
    }

    function setSettingsSaveStatus(message, error = false) {
        settingsSaveStatus.textContent = message;
        settingsSaveStatus.classList.toggle('sr-only', !error);
        settingsSaveStatus.toggleAttribute('data-error', error);
    }

    function writeWorkspaceSettings(method, path, values, feedback = true) {
        if (!settingsAvailable) return Promise.resolve();
        if (feedback) setSettingsSaveStatus('Saving…');
        const run = settingsSaveQueue.then(async () => {
            try {
                const saved = await api(method, path, values);
                applyWorkspaceSettings(saved);
                if (method === 'POST' && values.tab === 'ai-usage') {
                    await api('PUT', '/api/chat-models', {model: null, analyst: false});
                    await refreshSettingsModels();
                }
                if (feedback) setSettingsSaveStatus('Saved');
            } catch (error) {
                if (feedback) {
                    applyWorkspaceSettings({});
                    setSettingsSaveStatus(error.message, true);
                }
            }
        });
        settingsSaveQueue = run;
        return run;
    }

    function saveWorkspaceSettings(values, feedback = true) {
        return writeWorkspaceSettings('PUT', '/api/settings/preferences', values, feedback);
    }

    function activateSettingsTab(key, focus = false) {
        const selected = settingsTabs.find(tab => tab.dataset.settingsTab === key);
        const panel = settingsPanels.find(item => item.dataset.settingsPanel === key);
        if (!selected || !panel) return;
        const changed = key !== activeSettingsTab;
        activeSettingsTab = key;
        settingsTabs.forEach(tab => {
            tab.setAttribute('aria-selected', String(tab === selected));
            tab.tabIndex = tab === selected ? 0 : -1;
        });
        settingsPanels.forEach(item => { item.hidden = item !== panel; });
        if (focus) selected.focus({preventScroll: true});
        selected.scrollIntoView({block: 'nearest', inline: 'nearest'});
        positionSidebarHighlight(changed);
        if (key === 'integrations') {
            loadSettingsConnections();
            loadSettingsApiKeys();
        }
        if (['workspace', 'about'].includes(key)) loadSettingsInfo();
        if (key === 'account-privacy') renderSettingsAccount();
        if (key === 'ai-usage') {
            refreshSettingsModels();
            refreshQuota();
        }
    }

    for (const tab of settingsTabs) {
        tab.addEventListener('click', () => activateSettingsTab(tab.dataset.settingsTab));
        tab.addEventListener('keydown', event => {
            const index = settingsTabs.indexOf(tab);
            const offset = {'ArrowDown': 1, 'ArrowRight': 1, 'ArrowUp': -1, 'ArrowLeft': -1}[event.key];
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 :
                offset ? (index + offset + settingsTabs.length) % settingsTabs.length : null;
            if (next === null) return;
            event.preventDefault();
            activateSettingsTab(settingsTabs[next].dataset.settingsTab, true);
        });
    }

    function clearSettingsSearch() {
        settingsResults.replaceChildren();
        settingsResults.hidden = settingsSearchStatus.hidden = true;
    }

    settingsSearch.addEventListener('input', () => {
        clearSettingsSearch();
        const query = settingsSearch.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
        if (!query.length) return;
        const results = [];
        for (const panel of settingsPanels) {
            const key = panel.dataset.settingsPanel;
            const category = settingsTabs.find(tab => tab.dataset.settingsTab === key)?.textContent.trim() || '';
            for (const row of panel.querySelectorAll('.settings-row')) {
                const label = row.querySelector('label, .setting-label, .settings-label, h3, strong')?.textContent.trim();
                const group = row.closest('.settings-group')?.querySelector('h3')?.textContent || '';
                const full = [category, group, row.textContent].join(' ').toLowerCase();
                if (label && query.every(word => full.includes(word))) {
                    const score = query.filter(word => label.toLowerCase().includes(word)).length;
                    results.push({key, label, category, row, score});
                }
            }
        }
        settingsSearchStatus.textContent = results.length ? results.length + (results.length === 1 ? ' setting found' : ' settings found') : 'No matching settings.';
        settingsSearchStatus.hidden = false;
        results.sort((a, b) => b.score - a.score);
        for (const {key, label, category, row} of results.slice(0, 12)) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label + ' · ' + category;
            button.addEventListener('click', () => {
                settingsSearchPopover.hidePopover();
                activateSettingsTab(key);
                row.tabIndex = -1;
                row.focus({preventScroll: true});
                row.scrollIntoView({block: 'nearest'});
            });
            settingsResults.append(button);
        }
        settingsResults.hidden = !results.length;
    });
    settingsSearchPopover.addEventListener('toggle', event => {
        if (event.newState !== 'closed') return;
        settingsSearch.value = '';
        clearSettingsSearch();
    });
    settingsSearchPopover.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        settingsSearchPopover.hidePopover();
        $('#settings-search-button').focus({preventScroll: true});
    });
    settingsSearch.addEventListener('keydown', event => {
        if (event.isComposing || !['ArrowDown', 'Enter'].includes(event.key) || settingsResults.hidden) return;
        event.preventDefault();
        settingsResults.querySelector('button').focus();
    });

    settingsView.addEventListener('change', event => {
        const control = event.target.closest('[data-setting]');
        if (!control || !control.reportValidity()) return;
        const value = control.type === 'checkbox' ? control.checked :
            control.type === 'number' ? control.valueAsNumber : control.value;
        saveWorkspaceSettings({[control.dataset.setting]: value});
    });
    settingsView.addEventListener('click', event => {
        const button = event.target.closest('[data-settings-reset]');
        if (!button || !settingsAvailable) return;
        if (!window.confirm('Restore the defaults for this Settings tab?')) return;
        writeWorkspaceSettings('POST', '/api/settings/preferences/reset', {tab: button.dataset.settingsReset});
    });

    function settingsDetails(container, fields) {
        const detail = document.createElement('dl');
        detail.className = 'settings-details';
        for (const [label, value] of fields) {
            if (value === null || value === undefined || value === '') continue;
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = label;
            description.textContent = value;
            detail.append(term, description);
        }
        container.replaceChildren(detail);
    }

    function loadSettingsInfo() {
        if (!workspaceReady || settingsInfoRequest) return;
        const workspace = $('#settings-workspace-details');
        const about = $('#settings-about-details');
        settingsInfoRequest = api('GET', '/api/settings/info').then(info => {
            const size = Number.isFinite(info.storage_bytes)
                ? (info.storage_bytes / 1048576).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' MiB'
                : 'Unavailable';
            settingsDetails(workspace, [
                ['Workspace', info.workspace_path],
                ['Open working folder', info.working_folder],
                ['Application data', info.app_data_path],
                ['Local workspace storage', size],
            ]);
            settingsDetails(about, [
                ['Version', info.version], ['Build', info.build], ['Platform', info.platform],
                ['Architecture', info.architecture], ['Runtime', info.runtime], ['WebView2', info.webview_version],
            ]);
            $('#settings-licenses').textContent = info.license_available ? '' : 'The licence folder is unavailable in this installation.';
        }).catch(error => {
            workspace.textContent = about.textContent = error.message;
        }).finally(() => { settingsInfoRequest = null; });
    }

    function renderSettingsAccount() {
        settingsDetails($('#settings-account-details'), [
            ['Workspace mode', accountMode ? 'Signed-in workspace' : 'Local workspace'],
            ['Account', currentAccount?.name || currentAccount?.email],
            ['Storage', 'Workspace files and chat history are stored on this device.'],
        ]);
        $('#settings-sign-out').hidden = !accountMode;
        $('#settings-sign-out').closest('.settings-row').hidden = !accountMode;
    }

    function renderSettingsApiKey(provider, available) {
        const row = $('#settings-api-key-template').content.firstElementChild.cloneNode(true);
        const label = row.querySelector('label');
        const input = row.querySelector('input');
        const source = row.querySelector('.settings-api-key-source');
        const save = row.querySelector('[type="submit"]');
        const remove = row.querySelector('[type="button"]');
        const status = row.querySelector('[role="status"]');
        const endpoint = '/api/settings/api-keys/' + encodeURIComponent(provider.id);
        const fieldId = 'settings-api-key-' + provider.id;
        input.id = label.htmlFor = fieldId;
        source.id = fieldId + '-source';
        input.setAttribute('aria-describedby', source.id);
        label.textContent = provider.label + ' API key';
        input.disabled = save.disabled = !available;

        function showKey(state) {
            source.textContent = {
                saved: 'Saved in Windows Credential Manager',
                environment: 'Provided by environment variable',
                none: 'No key configured',
            }[state.source];
            input.placeholder = state.stored ? 'Enter replacement key' : 'Enter API key';
            save.textContent = state.stored ? 'Replace key' : 'Save key';
            remove.hidden = !state.stored;
        }

        async function changeKey(method) {
            const saving = method === 'PUT';
            const key = input.value.trim();
            if (saving && !key) {
                status.textContent = 'Enter an API key.';
                input.focus();
                return;
            }
            input.disabled = save.disabled = remove.disabled = true;
            status.textContent = saving ? 'Saving…' : 'Removing…';
            try {
                const result = await api(method, endpoint, saving ? {key} : undefined);
                input.value = '';
                showKey(result);
                status.textContent = saving ? 'API key saved.' : 'Saved API key removed.';
            } catch (error) {
                status.textContent = error.message;
            } finally {
                input.disabled = save.disabled = remove.disabled = false;
            }
        }

        showKey(provider);
        row.addEventListener('submit', event => {
            event.preventDefault();
            changeKey('PUT');
        });
        remove.addEventListener('click', () => changeKey('DELETE'));
        return row;
    }

    function loadSettingsApiKeys() {
        if (!workspaceReady || settingsApiKeysRequest || settingsApiKeysLoaded) return;
        const status = $('#settings-api-keys-status');
        status.textContent = 'Loading API keys…';
        settingsApiKeysRequest = api('GET', '/api/settings/api-keys').then(({available, providers}) => {
            $('#settings-api-keys').replaceChildren(...providers.map(provider => renderSettingsApiKey(provider, available)));
            status.textContent = available ? '' : 'Saving API keys requires the Windows desktop app.';
            settingsApiKeysLoaded = true;
        }).catch(error => { status.textContent = error.message; })
            .finally(() => { settingsApiKeysRequest = null; });
    }

    function loadSettingsConnections() {
        if (!workspaceReady || settingsConnectionsRequest || settingsConnectionsLoaded) return;
        const container = $('#settings-connections');
        settingsConnectionsRequest = api('GET', '/api/settings/connections').then(({services}) => {
            container.replaceChildren(...services.map(service => {
                const form = document.createElement('form');
                form.className = 'settings-connection settings-row';
                const name = document.createElement('label');
                const config = document.createElement('div');
                const address = document.createElement('input');
                const status = document.createElement('p');
                const authentication = document.createElement('p');
                const controls = document.createElement('div');
                const test = document.createElement('button');
                const save = document.createElement('button');
                const endpoint = '/api/settings/connections/' + encodeURIComponent(service.id);
                name.textContent = service.label;
                name.htmlFor = address.id = 'settings-connection-' + service.id;
                address.type = service.configurable ? 'url' : 'text';
                address.value = service.url || '';
                address.readOnly = !service.configurable;
                address.placeholder = service.configurable ? 'Service URL' : 'Managed by Cipher';
                authentication.textContent = service.authentication || '';
                status.setAttribute('role', 'status');
                controls.className = 'button-row';
                test.className = save.className = 'button';
                test.type = 'button';
                test.textContent = 'Test connection';
                save.type = 'submit';
                save.textContent = 'Save';
                save.hidden = !service.configurable;
                function showConnection(result) {
                    const labels = {connected: 'Connected', disconnected: 'Disconnected', unavailable: 'Unavailable'};
                    status.textContent = (labels[result.status] || 'Connection not tested') + (result.detail ? ' · ' + result.detail : '');
                    status.dataset.connectionState = result.status || '';
                }
                async function changeConnection(saveChanges) {
                    if (service.configurable && !address.reportValidity()) return;
                    save.disabled = test.disabled = address.disabled = true;
                    status.textContent = saveChanges ? 'Saving…' : 'Testing connection…';
                    try {
                        const result = await api(saveChanges ? 'PUT' : 'POST', endpoint + (saveChanges ? '' : '/test'),
                            service.configurable ? {url: address.value.trim()} : {});
                        if (saveChanges) address.value = result.url || '';
                        showConnection(result);
                    } catch (error) { status.textContent = error.message; }
                    finally { save.disabled = test.disabled = address.disabled = false; }
                }
                showConnection(service);
                form.addEventListener('submit', event => {
                    event.preventDefault();
                    if (service.configurable) changeConnection(true);
                });
                test.addEventListener('click', () => changeConnection(false));
                controls.append(test, save);
                config.append(address, authentication, status, controls);
                form.append(name, config);
                return form;
            }));
            settingsConnectionsLoaded = true;
        }).catch(error => { container.textContent = error.message; })
            .finally(() => { settingsConnectionsRequest = null; });
    }

    function mountTokenCorePreviews() {
        for (const slot of [$('#settings-core-preview'), $('#profile-core-preview')]) {
            const core = quotaMeter.querySelector('svg').cloneNode(true);
            core.querySelector('defs').remove();
            slot.replaceChildren(core);
        }
    }

    function initSettingsActions() {
        for (const selector of ['#settings-backup', '#settings-export-user']) {
            const action = $(selector);
            if (!action) continue;
            const download = apiBase + '/api/workspace/backup';
            if (action.matches('a')) action.href = download;
            else action.addEventListener('click', () => downloadFile(download, 'cipher-workspace.zip'));
        }
        $('#settings-sign-out').addEventListener('click', () => $('#profile-log-out').click());
        for (const [selector, method] of [
            ['#settings-open-app-data', 'open_app_data_folder'],
            ['#settings-open-licenses', 'open_licenses_folder'],
        ]) {
            const button = $(selector);
            if (!button) continue;
            const setAvailability = () => { button.hidden = typeof window.pywebview?.api?.[method] !== 'function'; };
            setAvailability();
            window.addEventListener('pywebviewready', setAvailability);
            button.addEventListener('click', async () => {
                try {
                    if (!await window.pywebview.api[method]()) throw new Error('Cipher could not open the folder.');
                } catch (error) { setSettingsSaveStatus(error.message, true); }
            });
        }
    }


    const profileMetricKeys = {
        datasets: 'datasets',
        pipelines: 'saved_pipelines',
        conversations: 'conversations',
        analyses: 'saved_analyses',
        training_runs: 'model_training_runs',
        registered_models: 'registered_models',
    };
    const profileActivityKinds = {
        dataset: 'Dataset',
        pipeline: 'Saved pipeline',
        conversation: 'Conversation',
        analysis: 'Saved analysis',
        training_run: 'Model training run',
        registered_model: 'Registered model',
    };
    const profileDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
    const profileEditButton = $('#profile-page-edit');
    let profileIdentity = {display_name: '', has_avatar: false};
    let profileIdentityRequest = 0;
    let profileActivityRequest = 0;
    let profileSession = null;

    function profileTime(value) {
        const date = new Date(value);
        return value != null && Number.isFinite(date.valueOf()) ? profileDate.format(date) : '—';
    }

    function renderProfileIdentity(identity) {
        profileIdentity = identity;
        const name = typeof identity.display_name === 'string' ? identity.display_name.trim() : '';
        const accountName = currentAccount?.name || currentAccount?.email || '';
        greetingName = firstName(name || accountName);
        const label = name || accountName || 'Local Workspace';
        const initials = label.split('@', 1)[0].split(/[\s._-]+/u)
            .map(part => part.toLocaleUpperCase().match(/[\p{L}\p{N}]\p{M}*/u)?.[0]).filter(Boolean);
        const monogram = (initials.length > 1 ? initials[0] + initials.at(-1) : initials[0]) || 'LW';
        $('#profile-page-name').textContent = label;
        const accountType = $('#profile-page-account-type');
        accountType.hidden = accountType.textContent === label;
        $('#profile-menu-name').textContent = label;
        $('#sidebar-account-name').textContent = label;
        const avatarUrl = identity.has_avatar ? apiBase + '/api/profile/avatar?v=' + encodeURIComponent(identity.avatar_version || '') : '';
        for (const [image, fallback] of [
            [$('#profile-sidebar-avatar'), $('#profile-sidebar-initials')],
            [$('#profile-page-avatar'), $('#profile-page-initials')],
        ]) {
            fallback.textContent = monogram;
            if (avatarUrl && image.getAttribute('src') === avatarUrl) continue;
            image.hidden = true;
            fallback.hidden = false;
            if (avatarUrl) image.src = avatarUrl;
            else image.removeAttribute('src');
        }
    }

    function renderProfileSession(session) {
        profileSession = session;
        const signedIn = session?.enabled === true && Boolean(session.account);
        const email = $('#profile-page-email');
        email.textContent = signedIn ? session.account.email || '' : '';
        email.hidden = !email.textContent;
        const accountType = $('#profile-page-account-type');
        accountType.textContent = signedIn ? 'Local Account' : 'Local Workspace';
        accountType.hidden = accountType.textContent === $('#profile-page-name').textContent;
        $('#profile-page-session-status').textContent = signedIn ? 'Signed in' : 'Local workspace session';
        $('#profile-page-account-actions').hidden = !signedIn;
        const canManage = signedIn && session.method === 'password' && typeof session.remembered === 'boolean';
        $('#profile-page-change-password').hidden = !canManage;
        $('#profile-page-forget').hidden = !canManage || !session.remembered;
        $('#profile-page-remembered-status').parentElement.hidden = !canManage;
        $('#profile-page-remembered-status').textContent = session?.remembered
            ? (session.remembered_until ? 'Until ' + profileTime(session.remembered_until) : 'Remembered on this device')
            : 'Session only';
    }

    async function refreshProfileIdentity() {
        const request = ++profileIdentityRequest;
        try {
            const identity = await api('GET', '/api/profile');
            if (request !== profileIdentityRequest) return;
            renderProfileIdentity(identity);
            profileEditButton.disabled = false;
        } catch {
            if (request === profileIdentityRequest && state.view === 'profile') {
                profileEditButton.disabled = true;
                $('#profile-page-account-status').textContent = 'Profile editing is temporarily unavailable.';
            }
        }
    }

    function openProfileResource(event) {
        const details = event.details || {};
        const isRun = event.kind === 'training_run';
        const fields = isRun
            ? [['Run ID', event.id], ['Model', details.model], ['Recorded', profileTime(event.time)]]
            : [['Registered name', event.id], ['Version', details.version], ['Stage', details.stage],
                ['Run ID', details.run_id], ['Registered', profileTime(event.time)]];
        $('#profile-resource-name').textContent = event.label;
        $('#profile-resource-kind').textContent = profileActivityKinds[event.kind];
        $('#profile-resource-details').replaceChildren(...fields.filter(([, value]) => value != null && value !== '').map(([label, value]) => {
            const row = document.createElement('div');
            const term = document.createElement('dt');
            const data = document.createElement('dd');
            term.textContent = label;
            data.textContent = value;
            row.append(term, data);
            return row;
        }));
        $('#profile-resource-dialog').showModal();
    }

    async function openProfileActivity(event) {
        switch (event.kind) {
            case 'dataset':
                await loadWorkspaceDataset(event.id, 'datasets');
                break;
            case 'pipeline':
                switchView('pipelines', true);
                await pipelineDesigner.open(event.id);
                break;
            case 'conversation':
                if (!state.sessions.some(turn => turn.id === event.id)) await loadSessions();
                if (!state.sessions.some(turn => turn.id === event.id)) throw new Error('This conversation is no longer available.');
                selectSession(event.id);
                break;
            case 'analysis':
                await openAnalysisTool('saved', event.id);
                break;
            case 'registered_model':
            case 'training_run':
                openProfileResource(event);
                break;
        }
    }

    async function refreshProfileActivity() {
        const request = ++profileActivityRequest;
        const list = $('#profile-page-activity');
        const status = $('#profile-activity-status');
        status.textContent = 'Loading workspace activity…';
        try {
            const {counts, recent} = await api('GET', '/api/profile/activity');
            if (request !== profileActivityRequest) return;
            $$('[data-profile-metric]').forEach(metric => {
                const count = counts[profileMetricKeys[metric.dataset.profileMetric]];
                metric.textContent = Number.isFinite(count) ? fmt(count) : '—';
            });
            const events = recent.filter(event => Object.hasOwn(profileActivityKinds, event.kind));
            list.replaceChildren(...events.map(event => {
                const item = document.createElement('li');
                const action = document.createElement('button');
                const title = document.createElement('span');
                const time = document.createElement('time');
                action.type = 'button';
                title.textContent = event.label;
                time.dateTime = event.time;
                time.textContent = profileTime(event.time);
                action.setAttribute('aria-label', profileActivityKinds[event.kind] + ' ' + event.label + ', ' + time.textContent);
                action.append(title, time);
                action.addEventListener('click', async () => {
                    action.disabled = true;
                    try { await openProfileActivity(event); }
                    catch (error) { showNotice(error.message); }
                    finally { action.disabled = false; }
                });
                item.append(action);
                return item;
            }));
            status.textContent = events.length ? '' : 'No recent workspace activity.';
        } catch (error) {
            if (request === profileActivityRequest) status.textContent = error.message;
        }
    }

    function loadProfileView() {
        if (!workspaceReady) return;
        refreshProfileIdentity();
        refreshProfileActivity();
        if (quotaSnapshot) updateQuotaLabel();
        refreshQuota();
        if (accountMode) {
            api('GET', '/api/auth/session').then(renderProfileSession).catch(error => {
                if (state.view === 'profile') $('#profile-page-account-status').textContent = error.message;
            });
        }
    }

    async function encodeProfileAvatar(file) {
        if (file.size > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
            throw new Error('Choose a PNG, JPEG or WebP image up to 10 MB.');
        }
        const bitmap = await createImageBitmap(file).catch(() => {
            throw new Error('Cipher could not read this image.');
        });
        try {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            const side = Math.min(bitmap.width, bitmap.height);
            canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
                side, side, 0, 0, canvas.width, canvas.height);
            const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            if (!png) throw new Error('Cipher could not prepare this image.');
            return png;
        } finally { bitmap.close(); }
    }

    function initProfileActions() {
        $('#profile-page-account-settings').addEventListener('click', () => {
            switchView('settings', true);
            activateSettingsTab('account-privacy', true);
        });
        $('#profile-page-sign-out').addEventListener('click', () => $('#profile-log-out').click());
        for (const [image, fallback] of [
            [$('#profile-sidebar-avatar'), $('#profile-sidebar-initials')],
            [$('#profile-page-avatar'), $('#profile-page-initials')],
        ]) {
            image.addEventListener('load', () => {
                if (!image.getAttribute('src')) return;
                image.hidden = false;
                fallback.hidden = true;
            });
            image.addEventListener('error', () => {
                image.hidden = true;
                fallback.hidden = false;
            });
        }

        const editDialog = $('#profile-edit-dialog');
        const editForm = $('#profile-edit-form');
        const name = $('#profile-edit-name');
        const avatar = $('#profile-edit-avatar');
        const remove = $('#profile-edit-remove-avatar');
        const editStatus = $('#profile-edit-status');
        const save = $('#profile-edit-save');
        let removeAvatar = false;
        profileEditButton.disabled = true;
        profileEditButton.addEventListener('click', () => {
            editForm.reset();
            name.value = profileIdentity.display_name || '';
            removeAvatar = false;
            remove.disabled = !profileIdentity.has_avatar;
            editStatus.textContent = '';
            editDialog.showModal();
        });
        remove.addEventListener('click', () => {
            avatar.value = '';
            removeAvatar = true;
            remove.disabled = true;
            editStatus.textContent = 'The image will be removed when you save.';
        });
        avatar.addEventListener('change', () => {
            removeAvatar = false;
            remove.disabled = !profileIdentity.has_avatar;
            editStatus.textContent = '';
        });
        editForm.addEventListener('submit', async event => {
            event.preventDefault();
            if (save.disabled) return;
            const file = avatar.files[0];
            const displayName = name.value;
            save.disabled = name.disabled = avatar.disabled = remove.disabled = true;
            editStatus.textContent = 'Saving…';
            try {
                let body = {display_name: displayName, remove_avatar: removeAvatar};
                if (file) {
                    body = new FormData();
                    body.append('display_name', displayName);
                    body.append('avatar', await encodeProfileAvatar(file), 'avatar.png');
                }
                ++profileIdentityRequest;
                const identity = await api('PUT', '/api/profile', body);
                renderProfileIdentity(identity);
                editDialog.close();
                showNotice('Profile saved.');
            } catch (error) { editStatus.textContent = error.message; }
            finally {
                save.disabled = name.disabled = avatar.disabled = false;
                remove.disabled = removeAvatar || !profileIdentity.has_avatar;
            }
        });

        const passwordDialog = $('#profile-password-dialog');
        const passwordForm = $('#profile-password-form');
        const passwordStatus = $('#profile-password-status');
        const passwordSave = $('#profile-password-save');
        const accountStatus = $('#profile-page-account-status');
        $('#profile-page-change-password').addEventListener('click', () => {
            passwordForm.reset();
            passwordStatus.textContent = '';
            passwordDialog.showModal();
        });
        passwordDialog.addEventListener('close', () => passwordForm.reset());
        passwordForm.addEventListener('submit', async event => {
            event.preventDefault();
            if (passwordSave.disabled) return;
            const currentPassword = $('#profile-password-current').value;
            const newPassword = $('#profile-password-new').value;
            if (newPassword !== $('#profile-password-confirm').value) {
                passwordStatus.textContent = 'The new passwords do not match.';
                return;
            }
            passwordSave.disabled = true;
            passwordStatus.textContent = 'Updating password…';
            try {
                const session = await api('POST', '/api/auth/change-password',
                    {current_password: currentPassword, new_password: newPassword});
                renderProfileSession(session);
                passwordDialog.close();
                accountStatus.textContent = 'Password updated. Remembered sign-ins were cleared.';
            } catch (error) { passwordStatus.textContent = error.message; }
            finally { passwordSave.disabled = false; }
        });

        const forget = $('#profile-page-forget');
        forget.addEventListener('click', async () => {
            if (forget.disabled || !profileSession?.remembered) return;
            forget.disabled = true;
            try {
                renderProfileSession(await api('POST', '/api/auth/forget-session', {}));
                accountStatus.textContent = 'Remembered sign-in cleared. You are still signed in.';
                $('#profile-page-change-password').focus({preventScroll: true});
            } catch (error) { accountStatus.textContent = error.message; }
            finally { forget.disabled = false; }
        });
    }

    let activeJob = null;

    async function runWorkspaceJob(endpoint, body) {
        if (activeJob) throw new Error('Wait for the current job.');
        const panel = $('#background-job');
        const cancel = $('#cancel-background-job');
        const status = $('#background-job-text');
        activeJob = { id: null };
        showLoading();
        panel.hidden = false;
        cancel.disabled = true;
        status.textContent = 'Submitting…';
        try {
            let job = await api('POST', endpoint, body);
            activeJob.id = job.id;
            while (job.status === 'running') {
                status.textContent = job.stage;
                cancel.disabled = !job.can_cancel;
                await new Promise(resolve => window.setTimeout(resolve, 300));
                job = await api('GET', '/api/jobs/' + job.id);
            }
            if (job.status !== 'completed') throw new Error(job.detail || job.stage);
            return job.result;
        } finally {
            activeJob = null;
            panel.hidden = true;
            hideLoading();
        }
    }

    $('#cancel-background-job').addEventListener('click', async event => {
        if (!activeJob?.id) return;
        event.target.disabled = true;
        try { await api('DELETE', '/api/jobs/' + activeJob.id); }
        catch (error) { showNotice(error.message); }
    });

    $('#preview-cleaning').onclick = () => $('#review-import-input').click();
    async function runPipeline(stage) {
        if (!workspaceReady || workInProgress || activeJob) return;
        closeMenus();
        const dialog = $('#pipeline-dialog');
        const summary = $('#pipeline-outcome');
        const checks = $('#pipeline-checks');
        try {
            const options = typeof stage === 'string' ? {stop_after: stage} : {};
            for (const kind of ['cleaning', 'validation']) {
                const file = $(`#pipeline-${kind}-rules`).files[0];
                if (file) {
                    if (file.size > 256 * 1024) throw new Error('YAML rules must be 256 KiB or smaller.');
                    options[`${kind}_yaml`] = await file.text();
                }
            }
            const result = await runWorkspaceJob('/api/jobs/pipeline', options);
            if (result.version_id) resetStage();
            $('#pipeline-run-select').value = '';
            await refreshStatus();
            summary.textContent = [result.verdict, (result.sources || []).join(', '),
                result.active_snapshot_id ? 'Active snapshot ' + result.active_snapshot_id : 'Live import']
                .filter(Boolean).join(' · ');
            checks.replaceChildren();
            (result.validation?.results || []).forEach(rule => {
                const row = document.createElement('li');
                row.textContent = [rule.table, rule.status, rule.detail,
                    rule.violations ? fmt(rule.violations) + ' flagged' : ''].filter(Boolean).join(' · ');
                checks.append(row);
            });
            (result.changes || []).filter(change => change.status !== 'unchanged').forEach(change => {
                const row = document.createElement('li');
                row.textContent = [change.table, change.status,
                    change.rows_before === change.rows_after ? '' : fmt(change.rows_before) + ' → ' + fmt(change.rows_after) + ' rows',
                    change.columns_added.length ? 'Added: ' + change.columns_added.join(', ') : '',
                    change.columns_removed.length ? 'Removed: ' + change.columns_removed.join(', ') : '']
                    .filter(Boolean).join(' · ');
                checks.append(row);
            });
            dialog.showModal();
        } catch (error) {
            summary.textContent = error.message;
            checks.replaceChildren();
            dialog.showModal();
        }
    }
    async function clearSessions() {
        if (!workspaceReady || workInProgress || !window.confirm('Clear all chats and their exports in this workspace?')) return;
        closeMenus(); showLoading();
        try { await api('POST', '/api/reset', {}); state.sessions = []; state.chats = {}; resetStage(); showNotice('Chats cleared.'); }
        catch (error) { window.alert(`Could not clear chats: ${error.message}`); }
        finally { hideLoading(); }
    }
    async function loadWorkspace() {
        showLoading();
        try {
            const workspace = await api('GET', '/api/workspace/tree');
            if (workspace.working_folder && !state.workspace?.working_folder) state.openFolders.add('folder');
            state.workspace = workspace;
            renderWorkspaceSidebar();
            renderDatasetSidebar();
            if (state.view === 'datasets') refreshFolderDatasets();
            if (state.view === 'workspace' && workspaceQuickQuery.value.trim()) findWorkspaceFiles();
        } catch (error) {
            $('#workspace-tree-sidebar').innerHTML = `<p class="session-list-empty">${esc(error.message)}</p>`;
            $('#dataset-sidebar-list').textContent = error.message;
        } finally {
            hideLoading();
        }
    }

    function invalidateFolderView() {
        folderRevision += 1;
        folderChildren.clear();
        loadingFolders.clear();
        folderDatasets = null;
        folderDatasetRequest = null;
        for (const path of state.loadingFiles) {
            if (path.startsWith('folder/')) state.loadingFiles.delete(path);
        }
    }

    const folderButtons = $$('[data-choose-folder]');
    function enableFolderPicker() {
        const available = typeof window.pywebview?.api?.choose_workspace_folder === 'function';
        folderButtons.forEach(button => { button.hidden = !available; });
    }
    window.addEventListener('pywebviewready', enableFolderPicker);
    enableFolderPicker();

    async function chooseWorkspaceFolder() {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        folderButtons.forEach(control => { control.disabled = true; });
        try {
            const ticket = await window.pywebview.api.choose_workspace_folder();
            if (!ticket) return;
            await api('POST', '/api/workspace/folder', { ticket });
            invalidateFolderView();
            state.openFolders = new Set([...state.openFolders].filter(path => !path.startsWith('folder/')));
            state.openFolders.add('folder');
            state.openFiles = state.openFiles.filter(file => !file.path.startsWith('folder/'));
            if (state.activeFile?.startsWith('folder/')) state.activeFile = state.openFiles.at(-1)?.path || null;
            renderEditor();
            await loadWorkspace();
            return true;
        } catch (error) {
            showNotice(error.message || String(error));
        } finally {
            workInProgress = false;
            folderButtons.forEach(control => { control.disabled = false; });
        }
    }
    folderButtons.forEach(button => button.addEventListener('click', chooseWorkspaceFolder));
    $$('[data-refresh-context]').forEach(button => button.addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        invalidateFolderView();
        await loadWorkspace();
    }));

    function chatAttachmentList(attachments, removable = false) {
        const list = document.createElement('div');
        list.className = removable ? 'prompt-attachments' : 'chat-attachments';
        const icons = { chat: 'icon-new-chat', dataset: 'icon-datasets', file: 'icon-attach' };
        for (const item of attachments) {
            const chip = document.createElement('div');
            chip.className = 'attachment-chip';
            chip.innerHTML = `<svg class="nav-icon" aria-hidden="true"><use href="#${icons[item.kind] || icons.file}"/></svg><span></span>`;
            chip.querySelector('span').textContent = item.name;
            if (removable) {
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.setAttribute('aria-label', 'Remove ' + item.name);
                remove.textContent = '×';
                remove.disabled = attachButton.disabled;
                remove.addEventListener('click', () => {
                    draftAttachments.splice(draftAttachments.indexOf(item), 1);
                    renderDraftAttachments();
                    if (draftAttachments.length) $('#prompt-attachments button').focus();
                    else attachButton.focus();
                });
                chip.append(remove);
            }
            list.append(chip);
        }
        return list;
    }

    function renderDraftAttachments() {
        const region = $('#prompt-attachments');
        region.replaceChildren(...chatAttachmentList(draftAttachments, true).children);
        region.hidden = !draftAttachments.length;
    }

    const promptModels = new Map();
    const promptModelKey = model => model && JSON.stringify([model.provider, model.model]);
    let selectedPromptModel = '';
    let selectedPromptEffort;
    let promptModelsRevision = 0;
    let promptEffortRevision = 0;

    function promptEffortLabel(level) {
        const labels = {low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max'};
        if (level === true) return 'On';
        return level === undefined ? 'Default' : (labels[level] || level);
    }

    function closePromptModelPicker() {
        if (promptModelPicker.matches(':popover-open')) promptModelPicker.hidePopover();
    }

    function promptPickerChoice(label, selected, choose) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'prompt-picker-row prompt-picker-choice';
        button.textContent = label;
        button.setAttribute('aria-pressed', String(selected));
        button.addEventListener('click', () => {
            closePromptModelPicker();
            choose();
            promptModelButton.focus({ preventScroll: true });
        });
        return button;
    }

    function renderPromptEfforts(efforts, previous) {
        const levels = efforts.filter(level => level !== false && !(typeof level === 'string' && /^(none|off)$/i.test(level)));
        selectedPromptEffort = levels.includes(previous) ? previous : undefined;
        const label = promptEffortLabel(selectedPromptEffort);
        $('#prompt-model-effort').textContent = label;
        $('#prompt-effort-current').textContent = label;
        promptEffortToggle.disabled = levels.length === 0;
        if (promptEffortToggle.disabled && promptEffortList.matches(':popover-open')) promptEffortList.hidePopover();
        promptEffortList.replaceChildren(...[undefined, ...levels].map(level =>
            promptPickerChoice(promptEffortLabel(level), selectedPromptEffort === level, () => renderPromptEfforts(levels, level))));
    }

    async function refreshPromptEfforts(previous) {
        const revision = ++promptEffortRevision;
        const model = promptModels.get(selectedPromptModel);
        $('#prompt-model-name').textContent = model?.label || 'Choose model';
        promptModelButton.title = model?.model || '';
        renderPromptEfforts(model?.efforts || [], previous);
        if (model?.provider !== 'Ollama') return;
        try {
            const {efforts} = await api('GET', '/api/chat-options/effort?model=' + encodeURIComponent(model.model));
            if (revision === promptEffortRevision) renderPromptEfforts(efforts, previous);
        } catch (_) { /* Keep the default when Ollama cannot report the model's capabilities. */ }
    }

    function renderPromptModels() {
        const groups = new Map();
        for (const [value, model] of promptModels) {
            if (!groups.has(model.provider)) {
                const group = document.createElement('section');
                const heading = document.createElement('h3');
                group.className = 'prompt-model-group';
                heading.textContent = model.provider;
                group.append(heading);
                groups.set(model.provider, group);
            }
            groups.get(model.provider).append(promptPickerChoice(model.label, value === selectedPromptModel, () => {
                if (selectedPromptModel === value) return;
                selectedPromptModel = value;
                renderPromptModels();
                refreshPromptEfforts();
            }));
        }
        promptModelList.replaceChildren(...groups.values());
    }

    async function refreshPromptModels() {
        const revision = ++promptModelsRevision;
        try {
            const result = await api('GET', '/api/chat-options');
            if (revision !== promptModelsRevision) return;
            const previousModel = promptModelKey(promptModels.get(selectedPromptModel));
            const previousEffort = selectedPromptEffort;
            const defaultKey = promptModelKey(result.default);
            promptModels.clear();
            if (result.default) promptModels.set('', result.default);
            for (const model of result.models) {
                const key = promptModelKey(model);
                if (key !== defaultKey) promptModels.set(key, model);
            }
            if (!promptModels.has(selectedPromptModel)) selectedPromptModel = '';
            renderPromptModels();
            promptModelButton.disabled = workInProgress || promptModels.size === 0;
            const sameModel = previousModel === promptModelKey(promptModels.get(selectedPromptModel));
            refreshPromptEfforts(sameModel ? previousEffort : undefined);
        } catch (_) { /* Existing settings remain in effect if the model list is unavailable. */ }
    }

    function focusPromptChoice(list) {
        const choice = list.querySelector('button[aria-pressed="true"]') || list.querySelector('button');
        choice?.focus({ preventScroll: true });
    }

    promptEffortList.addEventListener('toggle', event => {
        const open = event.newState === 'open';
        promptEffortToggle.setAttribute('aria-expanded', String(open));
        if (open) focusPromptChoice(promptEffortList);
    });
    promptModelPicker.addEventListener('toggle', event => {
        const open = event.newState === 'open';
        promptModelButton.setAttribute('aria-expanded', String(open));
        if (open) focusPromptChoice(promptModelList);
    });

    function webSearchEnabled() { return webButton.getAttribute('aria-pressed') === 'true'; }

    function setWebSearch(enabled) {
        webButton.setAttribute('aria-pressed', String(enabled && workspaceSettings.allow_web !== false));
    }

    function stageAttachments(items) {
        const known = new Set(draftAttachments.map(item => item.key));
        const added = items.filter(item => {
            if (known.has(item.key)) return false;
            known.add(item.key);
            return true;
        });
        const all = [...draftAttachments, ...added];
        const error = $('#attachment-error');
        const reject = message => {
            if (attachmentDialog.open) {
                error.textContent = message;
                error.hidden = false;
            } else showNotice(message);
            return false;
        };
        if (all.length > 10 || all.filter(item => item.kind === 'chat').length > 5) {
            return reject('Attach up to 10 items, including up to 5 chats.');
        }
        const datasets = all.filter(item => item.kind === 'dataset');
        if (datasets.length > 1 && datasets.some(item => item.path?.startsWith('folder/'))) {
            return reject('Attach one working-folder dataset at a time.');
        }
        if (datasets.reduce((size, item) => size + (item.file?.size || item.size || 0), 0) > 50 * 1024 * 1024) {
            return reject('Attached datasets must total 50 MB or less.');
        }
        draftAttachments.push(...added);
        renderDraftAttachments();
        return true;
    }

    const attachmentChoices = $('#attachment-choices');
    const attachmentFilter = $('#attachment-filter');
    const attachmentConfirm = $('#attachment-confirm');
    let pickerItems = [];

    function openAttachmentPicker(title, description, items) {
        const staged = new Set(draftAttachments.map(item => item.key));
        pickerItems = items;
        $('#attachment-dialog-title').textContent = title;
        $('#attachment-dialog-description').textContent = description;
        attachmentFilter.value = '';
        attachmentFilter.hidden = items.length === 0;
        $('#attachment-error').hidden = true;
        attachmentConfirm.disabled = true;
        attachmentChoices.replaceChildren();
        if (!items.length) attachmentChoices.textContent = 'Nothing available to attach.';
        for (const [index, item] of items.entries()) {
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.value = index;
            box.disabled = staged.has(item.key);
            box.checked = box.disabled;
            label.append(box, document.createTextNode(item.path || item.name));
            attachmentChoices.append(label);
        }
        attachmentDialog.showModal();
        (items.length ? attachmentFilter : $('#attachment-cancel')).focus();
    }

    function attachmentFiles(files, fromFolder) {
        const items = [];
        for (const file of files) {
            const path = fromFolder ? file.webkitRelativePath || file.name : file.name;
            if (fromFolder && path.split('/').some(part => part.startsWith('.'))) continue;
            const dataset = /\.(csv|tsv|xlsx|parquet)$/i.test(file.name);
            if (!dataset && !/\.(txt|md|json|ya?ml|toml|py|sql|log)$/i.test(file.name)) continue;
            items.push({
                key: JSON.stringify([path, file.size, file.lastModified]), kind: dataset ? 'dataset' : 'file',
                name: path, file,
            });
        }
        if (fromFolder) {
            openAttachmentPicker('Attach from folder', 'Choose the supported files you want to include.', items);
        } else {
            if (items.length < files.length) showNotice('Choose a CSV, TSV, XLSX, or plain-text file.');
            if (items.length && stageAttachments(items)) promptInput.focus({ preventScroll: true });
        }
    }

    function findReferenceChats() {
        const chats = new Map();
        const current = conversationId || state.selectedSession;
        for (const turn of state.sessions) {
            const id = chatId(turn);
            if (id === current) continue;
            if (!chats.has(id)) chats.set(id, []);
            chats.get(id).push(turn);
        }
        return [...chats].reverse().map(([id, turns]) => ({
            key: 'chat:' + id, kind: 'chat', id, name: describeChat(id, turns).title,
        }));
    }

    async function workspaceChoices() {
        const revision = folderRevision;
        const {files} = await api('GET', '/api/workspace/context');
        if (revision !== folderRevision) throw new Error('The working folder changed. Choose the file again.');
        return files.map(item => ({...item, key: item.kind + ':' + item.path, revision}));
    }

    async function attachNamedDataset(question) {
        if (draftAttachments.some(item => item.kind === 'dataset')) return;
        const mention = question.match(/(?:\bdataset\s+|\b(?:in|from)\s+@?|@)["']?([\w.-]+)["']?[?.!]*$/i);
        if (!mention) return;
        const target = mention[1].replace(/[.]+$/, '').toLowerCase();
        const explicit = /^(?:dataset\s|@)/i.test(mention[0]) || /_|\.(csv|tsv|xlsx|parquet)$/i.test(target);
        if (!explicit) return;
        const matches = (await workspaceChoices()).filter(item => {
            const name = item.name.toLowerCase();
            return item.kind === 'dataset' && (name === target || name.replace(/\.[^.]+$/, '') === target);
        });
        const selected = matches.length > 1
            ? matches.filter(item => state.status?.source_paths?.includes(item.path))
            : matches;
        if (selected.length !== 1) {
            throw new Error('Choose the dataset from + → Workspace datasets so I can identify the right file.');
        }
        if (!stageAttachments(selected)) throw new Error('Could not attach the dataset.');
    }

    function changesAttachmentDataset() {
        const datasets = draftAttachments.filter(item => item.kind === 'dataset');
        const active = state.status?.source_paths || [];
        return datasets.length > 0 &&
            (active.length !== datasets.length || datasets.some(item => !active.includes(item.path)));
    }

    async function preparePromptAttachments() {
        const datasets = draftAttachments.filter(item => item.kind === 'dataset');
        const files = draftAttachments.filter(item => item.kind === 'file');
        if (draftAttachments.some(item => item.path?.startsWith('folder/') && item.revision !== folderRevision)) {
            throw new Error('The working folder changed. Remove the old attachment and select the file again.');
        }
        const referenceFiles = await Promise.all(files.map(async item => {
            let text;
            if (item.file) text = await item.file.slice(0, 12000).text();
            else {
                const preview = await api('GET', '/api/workspace/file?path=' + encodeURIComponent(item.path));
                if (preview.size > 10 * 1024 * 1024) throw new Error(item.name + ' is too large to preview.');
                text = preview.content;
            }
            return {name: Array.from(item.name).slice(-240).join(''), text: Array.from(text).slice(0, 3000).join('')};
        }));
        const datasetChanged = changesAttachmentDataset();
        if (datasetChanged) {
            const body = new FormData();
            const existing = datasets.filter(item => item.path);
            const local = datasets.filter(item => item.file);
            for (const item of existing) body.append('existing', item.path);
            for (const item of local) body.append('files', item.file);
            if (datasets.length === 1 && existing.length) {
                await api('POST', '/api/workspace/load', {path: existing[0].path});
            } else {
                await runWorkspaceJob('/api/jobs/import', body);
            }
            conversationId = null;
            dataView.signature = '';
            await refreshStatus();
            for (const [index, item] of local.entries()) {
                item.path = state.status.source_paths[existing.length + index];
                item.key = 'dataset:' + item.path;
                delete item.file;
            }
            await loadWorkspace();
            renderChat(true);
        }
        return {
            reference_chats: draftAttachments.filter(item => item.kind === 'chat').map(item => item.id),
            reference_files: referenceFiles, dataset_names: datasets.map(item => item.name),
            dataset_selection_changed: datasetChanged,
        };
    }

    const thinkingLabels = [
        'Analyzing', 'Assessing', 'Calculating', 'Checking', 'Clarifying', 'Combining',
        'Comparing', 'Connecting', 'Considering', 'Cross-checking', 'Deciphering',
        'Deliberating', 'Distilling', 'Evaluating', 'Examining', 'Exploring', 'Finding patterns',
        'Formulating', 'Interpreting', 'Investigating', 'Making connections', 'Matching',
        'Narrowing down', 'Organizing', 'Piecing it together', 'Pondering', 'Processing',
        'Reasoning', 'Reconciling', 'Refining', 'Reviewing', 'Scanning', 'Sorting',
        'Summarizing', 'Synthesizing', 'Thinking it through', 'Tracing', 'Triangulating',
        'Untangling', 'Weighing the details',
    ];
    const unusedThinkingLabels = [];
    let previousThinkingLabel;

    function nextThinkingLabel() {
        if (!unusedThinkingLabels.length) unusedThinkingLabels.push(...thinkingLabels);
        const draw = () => unusedThinkingLabels.splice(Math.floor(Math.random() * unusedThinkingLabels.length), 1)[0];
        let label = draw();
        if (label === previousThinkingLabel) {
            label = draw();
            unusedThinkingLabels.push(previousThinkingLabel);
        }
        previousThinkingLabel = label;
        return label;
    }

    async function submitQuestion(question, retry = null) {
        const value = question.trim();
        if (!value || !workspaceReady || workInProgress || !allowQuestion()) return;
        if (!retry && !conversationId && !state.selectedSession) showRunDetails = true;
        const search = workspaceSettings.allow_web !== false && (retry ? Boolean(retry.web) : webSearchEnabled());
        const model = selectedPromptModel ? promptModels.get(selectedPromptModel) : undefined;
        const effort = selectedPromptEffort;
        stopReading();
        workInProgress = true;
        sendPrompt.disabled = newChatButton.disabled = headerNewChat.disabled = true;
        attachButton.disabled = runDetailsAttach.disabled = webButton.disabled = true;
        closePromptModelPicker();
        promptModelButton.disabled = true;
        if (attachmentMenu.matches(':popover-open')) attachmentMenu.hidePopover();
        renderDraftAttachments();
        state.selectedSession = null;
        pendingQuestion = value;
        pendingRetry = retry;
        const startedAt = performance.now();
        let labelSlot = -1;
        const updateThinking = () => {
            const seconds = Math.floor((performance.now() - startedAt) / 1000);
            const slot = Math.floor(seconds / 2);
            if (slot !== labelSlot) {
                thinkingLabel.textContent = nextThinkingLabel();
                labelSlot = slot;
            }
            thinkingElapsed.textContent = seconds < 60 ? `${seconds}s` :
                `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
        };
        updateThinking();
        const thinkingTimer = setInterval(updateThinking, 1000);
        sessionContextText.textContent = retry ? 'Cipher is retrying the answer.' : 'Cipher is thinking.';
        sessionContext.hidden = false;
        thinkingIndicator.hidden = false;
        sessionContext.dataset.loading = '';
        try {
            renderChat(true);
            let result;
            if (retry) {
                result = await api('POST', '/api/sessions/' + encodeURIComponent(retry.id) + '/retry');
            } else {
                await attachNamedDataset(value);
                if (changesAttachmentDataset() && (activeJob || !canLeaveSheet())) {
                    throw new Error('Finish the current dataset changes before switching files.');
                }
                const options = await preparePromptAttachments();
                if (!conversationId) await api('POST', '/api/sessions/new');
                result = await api('POST', '/api/ask', {
                    question: value, conversation_id: conversationId, ...options, web_search: search, chat: true,
                    provider: model?.provider, model: model?.model, thinking_effort: effort,
                });
                draftAttachments.length = 0;
            }
            await loadSessions();
            const latest = state.sessions.find(turn => turn.id === result.id);
            if (!latest) throw new Error('Reload Home to recover the saved answer.');
            if (result.ok && latest.result) latest.result = result;
            runDetailsTurn = null;
            selectSession(latest.id, false, true);
        } catch (error) {
            if (retry) {
                selectSession(retry.id, false);
                showNotice(error.message);
            } else {
                if (!promptInput.value) promptInput.value = value;
                sessionContextText.textContent = error.message;
                renderChat(true);
            }
        } finally {
            clearInterval(thinkingTimer);
            const thinkingWasFocused = document.activeElement === thinkingIndicator;
            thinkingIndicator.hidden = true;
            delete sessionContext.dataset.loading;
            if (thinkingWasFocused && !headerRunDetails.hidden) headerRunDetails.focus({preventScroll: true});
            await refreshQuota();
            workInProgress = false;
            syncQuotaControls();
            newChatButton.disabled = headerNewChat.disabled = false;
            webButton.disabled = workspaceSettings.allow_web === false;
            attachButton.disabled = runDetailsAttach.disabled = false;
            promptModelButton.disabled = promptModels.size === 0;
            renderDraftAttachments();
        }
    }

    themeOptions.forEach(option => option.addEventListener('click', async () => {
        const theme = option.dataset.themeOption;
        saveTheme(theme);
        if (!workspaceReady) return;
        if (settingsAvailable) { await saveWorkspaceSettings({theme}); return; }
        try { await api('PUT', '/api/preferences', { theme }); }
        catch (error) { showNotice(error.message); }
    }));
    $('#session-search').addEventListener('input', renderSessions);
    $('#snapshots-button').addEventListener('click', openSnapshots);
    $('#validate-data-button').addEventListener('click', runPipeline);
    $('#pipeline-run').addEventListener('click', runPipeline);
    const renderSheetOnResize = new ResizeObserver(renderSheetRows);
    renderSheetOnResize.observe(sheet);
    sheet.addEventListener('scroll', renderSheetRows, { passive: true });
    let sheetResize = null;
    let rangePointer = null;
    sheet.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        const handle = event.target.closest('[data-resize]');
        if (handle) {
            event.preventDefault();
            const bounds = handle.parentElement.getBoundingClientRect();
            const frame = sheet.getBoundingClientRect();
            const axis = handle.dataset.resize;
            const index = Number(handle.dataset.index);
            const column = axis === 'column';
            const guide = document.createElement('span');
            guide.className = 'sheet-guide';
            guide.style.cssText = column
                ? `left:${bounds.right}px;top:${frame.top}px;width:1px;height:${sheet.clientHeight}px`
                : `left:${frame.left}px;top:${bounds.bottom}px;width:${sheet.clientWidth}px;height:1px`;
            document.body.append(guide);
            sheetResize = {
                axis, index, guide, pointer: event.pointerId, column,
                origin: column ? event.clientX : event.clientY,
                edge: column ? bounds.right : bounds.bottom,
                size: column ? sheetColumnWidth(index) : sheetRowSize(index),
                value: null,
            };
            handle.setPointerCapture(event.pointerId);
            return;
        }
        const cell = event.target.closest('td[data-row]');
        if (!cell || event.pointerType === 'touch') return;
        event.preventDefault();
        if (document.activeElement === sheetValue) editSheetCell(sheetValue.value);
        const row = Number(cell.dataset.row);
        if (dataView.visible.includes(row)) {
            selectSheetCell(row, Number(cell.dataset.col), false, event.shiftKey);
            rangePointer = event.pointerId;
            sheet.setAttribute('data-selecting', '');
        }
        sheet.focus({ preventScroll: true });
    });
    window.addEventListener('pointermove', event => {
        if (sheetResize?.pointer === event.pointerId) {
            const { column, origin, size, edge, guide } = sheetResize;
            const delta = (column ? event.clientX : event.clientY) - origin;
            const zoom = dataView.layout.zoom / 100;
            sheetResize.value = clampSheetSize(size + delta / zoom, column ? sheetWidthLimits : sheetHeightLimits);
            guide.style[column ? 'left' : 'top'] = edge + (sheetResize.value - size) * zoom + 'px';
        } else if (rangePointer === event.pointerId) {
            const cell = event.target.closest?.('td[data-row]');
            if (!cell || !sheet.contains(cell)) return;
            const row = Number(cell.dataset.row), col = Number(cell.dataset.col);
            if (dataView.selected?.row !== row || dataView.selected.col !== col) selectSheetCell(row, col, false, true);
        }
    });
    function finishSheetPointer(event) {
        if (sheetResize?.pointer === event.pointerId) {
            const { axis, index, value, guide } = sheetResize;
            sheetResize = null;
            guide.remove();
            if (event.type === 'pointerup' && value != null) resizeSheet(axis, index, value);
        }
        if (rangePointer === event.pointerId) {
            rangePointer = null;
            sheet.removeAttribute('data-selecting');
        }
    }
    window.addEventListener('pointerup', finishSheetPointer);
    window.addEventListener('pointercancel', finishSheetPointer);
    $('#column-cancel').onclick = () => $('#column-tools').close();
    $('#column-form').onsubmit = event => {
        event.preventDefault();
        const dialog = $('#column-tools');
        const col = Number(dialog.dataset.col);
        const term = $('#column-filter').value.trim().toLowerCase();
        if (term) dataView.filters.set(col, term);
        else dataView.filters.delete(col);
        const direction = Number($('#column-sort').value);
        if (direction) dataView.sort = {col, direction};
        const number = $('#column-format').value;
        if (number) formatSheetCells({number}, dataView.rows.map((_, row) => ({row, col})));
        dialog.close();
        sheet.scrollTop = 0;
        updateSheetOrder();
        buildSheet();
    };
    sheet.addEventListener('click', event => {
        const cell = event.target.closest('td[data-row]');
        const sort = event.target.closest('[data-sort]');
        if (cell) {
            sheet.focus({ preventScroll: true });
            if (event.pointerType === 'touch' || !dataView.selected)
                selectSheetCell(Number(cell.dataset.row), Number(cell.dataset.col));
        } else if (sort) {
            const col = Number(sort.dataset.sort);
            dataView.sort = { col, direction: dataView.sort?.col === col ? -dataView.sort.direction : 1 };
            sheet.scrollTop = 0;
            for (const header of sheet.querySelectorAll('th[aria-sort]')) header.removeAttribute('aria-sort');
            sort.closest('th').setAttribute('aria-sort', dataView.sort.direction === 1 ? 'ascending' : 'descending');
            updateSheetOrder();
        }
    });
    sheet.addEventListener('dblclick', event => {
        const handle = event.target.closest('[data-resize]');
        if (handle) {
            const index = Number(handle.dataset.index);
            resizeSheet(handle.dataset.resize, index, handle.dataset.resize === 'column' ? fitSheetColumn(index, handle.parentElement) : null);
            return;
        }
        if (!event.target.closest('td[data-row]')) return;
        sheetValue.focus();
        sheetValue.select();
    });
    sheet.addEventListener('keydown', event => {
        const handle = event.target.closest('[data-resize]');
        if (handle && event.key.startsWith('Arrow')) {
            const axis = handle.dataset.resize;
            const column = axis === 'column';
            const directions = column ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
            if (!directions.includes(event.key)) return;
            event.preventDefault();
            const index = Number(handle.dataset.index);
            const current = column ? sheetColumnWidth(index) : sheetRowSize(index);
            resizeSheet(axis, index, current + (event.key === directions[0] ? -8 : 8));
            sheet.querySelector(`[data-resize="${axis}"][data-index="${index}"]`)?.focus({preventScroll: true});
            return;
        }
        if (event.target !== sheet || !dataView.visible.length) return;
        const { selected, visible, columns } = dataView;
        if (event.ctrlKey && ['z', 'y'].includes(event.key.toLowerCase())) {
            event.preventDefault();
            if (event.key.toLowerCase() === 'y' || event.shiftKey) $('#data-redo').click();
            else $('#data-undo').click();
            return;
        }
        const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
        if (Object.hasOwn(moves, event.key)) {
            event.preventDefault();
            const [dy, dx] = moves[event.key];
            const row = selected ? visible.indexOf(selected.row) + dy : 0;
            const col = selected ? selected.col + dx : 0;
            selectSheetCell(visible[Math.max(0, Math.min(row, visible.length - 1))],
                Math.max(0, Math.min(col, columns.length - 1)), true, event.shiftKey);
        } else if (event.ctrlKey && event.key.toLowerCase() === 'd' && !$('#data-fill').disabled) {
            event.preventDefault();
            $('#data-fill').click();
        } else if (selected && ['F2', 'Enter', 'Delete'].includes(event.key)) {
            event.preventDefault();
            if (event.key === 'Delete') editSheetCells(sheetRangeCells().map(cell => ({ ...cell, after: '' })));
            else { sheetValue.focus(); sheetValue.select(); }
        } else if (selected && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
            event.preventDefault();
            sheetValue.focus();
            sheetValue.value = event.key;
        }
    });
    sheet.addEventListener('copy', event => {
        if (event.target !== sheet || !dataView.selected) return;
        event.clipboardData.setData('text/plain', copySheetSelection());
        event.preventDefault();
    });
    sheet.addEventListener('paste', event => {
        if (event.target !== sheet || !dataView.selected) return;
        if (event.clipboardData.types.includes('text/plain')) pasteSheetSelection(event.clipboardData.getData('text/plain'));
        event.preventDefault();
    });
    sheetValue.addEventListener('change', () => editSheetCell(sheetValue.value));
    sheetValue.addEventListener('keydown', event => {
        if (event.key === 'Tab' && dataView.selected) {
            const { row, col } = dataView.selected;
            const index = dataView.visible.indexOf(row);
            const next = index * dataView.columns.length + col + (event.shiftKey ? -1 : 1);
            if (next < 0 || next >= dataView.visible.length * dataView.columns.length) return;
            event.preventDefault();
            const nextRow = dataView.visible[Math.floor(next / dataView.columns.length)];
            editSheetCell(sheetValue.value);
            if (dataView.visible.includes(nextRow))
                selectSheetCell(nextRow, next % dataView.columns.length, true);
            sheet.focus({ preventScroll: true });
        } else if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault();
            if (event.key === 'Enter') editSheetCell(sheetValue.value);
            else syncSheetValue();
            sheet.focus({ preventScroll: true });
        }
    });
    $('#data-undo').addEventListener('click', () => stepSheetHistory(dataView.undo, dataView.redo, 'before'));
    $('#data-redo').addEventListener('click', () => stepSheetHistory(dataView.redo, dataView.undo, 'after'));
    $('#data-fill').addEventListener('click', () => {
        const range = sheetRange();
        const first = dataView.visible[range.top];
        const cells = sheetRangeCells({ ...range, top: range.top + 1 });
        editSheetCells(cells.map(cell => ({ ...cell, after: sheetCell(first, cell.col) ?? '' })));
    });
    for (const prop of ['bold', 'italic']) {
        $('#data-' + prop).addEventListener('click', event => {
            formatSheetCells({ [prop]: event.currentTarget.getAttribute('aria-pressed') !== 'true' });
        });
    }
    for (const prop of ['align', 'number']) {
        $('#data-' + prop).addEventListener('change', event => formatSheetCells({ [prop]: event.target.value }));
    }
    $('#data-clear-format').addEventListener('click', () => formatSheetCells(null));
    $('#data-size').addEventListener('click', () => {
        const range = sheetRange();
        if (!range) return;
        const width = $('#data-width').valueAsNumber, height = $('#data-height').valueAsNumber;
        const { widths, heights } = dataView.layout;
        if (Number.isFinite(width)) for (let col = range.left; col <= range.right; col++)
            widths[col] = clampSheetSize(width, sheetWidthLimits);
        if (Number.isFinite(height)) for (let i = range.top; i <= range.bottom; i++)
            heights[dataView.visible[i]] = clampSheetSize(height, sheetHeightLimits);
        applySheetLayout();
        syncSheetFormatControls();
        saveSheetLayout();
    });
    for (const input of $$('#data-width, #data-height')) input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        $('#data-size').click();
    });
    for (const prop of ['zoom', 'gridlines', 'freeze', 'wrap']) {
        $('#data-' + prop).addEventListener('change', event => {
            if (!dataView.layout) return;
            dataView.layout[prop] = prop === 'zoom' ? Number(event.target.value) : event.target.checked;
            applySheetLayout();
            saveSheetLayout();
        });
    }
    $('#data-reset-size').addEventListener('click', () => {
        if (!dataView.layout) return;
        dataView.layout.widths = {};
        dataView.layout.heights = {};
        applySheetLayout();
        syncSheetFormatControls();
        saveSheetLayout();
    });
    $('#data-paste-cells').addEventListener('click', async () => {
        const range = sheetRange();
        if (!dataView.complete || !range) return;
        const table = dataView.table;
        const visible = dataView.visible;
        try {
            const text = await navigator.clipboard.readText();
            const next = sheetRange();
            if (table === dataView.table && visible === dataView.visible && state.view === 'datasets' &&
                dataView.complete && next?.top === range.top && next.left === range.left) pasteSheetSelection(text);
        } catch (_) {
            showNotice('Select a cell and use your paste shortcut.');
        }
    });
    $('#data-save').addEventListener('click', () => {
        if (!dataView.complete) return;
        const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
        const records = [dataView.columns.map(quote).join(',') + '\r\n'];
        const order = dataView.sort && !dataView.search ? dataView.visible : dataView.rows.keys();
        for (const row of order)
            records.push(dataView.columns.map((_, col) => quote(sheetCell(row, col))).join(',') + '\r\n');
        const href = URL.createObjectURL(new Blob(records, { type: 'text/csv;charset=utf-8' }));
        downloadFile(href, dataView.table + (dataView.edits.size ? '-edited' : '') + '.csv');
        dataView.dirty = false;
        updateSheetStatus();
        setTimeout(() => URL.revokeObjectURL(href), 30000);
        showNotice('CSV copy downloaded.');
    });
    $('#data-search-form').addEventListener('submit', event => {
        event.preventDefault();
        if (!dataView.complete) return;
        dataView.search = $('#data-search').value.trim().toLowerCase();
        sheet.scrollTop = 0;
        updateSheetOrder();
    });
    $('#data-search').addEventListener('input', event => {
        if (event.target.value || !dataView.search || !dataView.complete) return;
        dataView.search = '';
        sheet.scrollTop = 0;
        updateSheetOrder();
    });
    $('#data-table-select').addEventListener('change', event => {
        if (canLeaveSheet()) fetchTable();
        else event.target.value = dataView.table;
    });
    window.addEventListener('beforeunload', event => {
        if (!dataView.dirty) return;
        event.preventDefault();
        event.returnValue = true;
    });
    $('#analyze-table').addEventListener('click', async () => {
        if (!workspaceReady || workInProgress || !canLeaveSheet()) return;
        const button = $('#analyze-table');
        const name = $('#data-table-select').value;
        workInProgress = true;
        button.disabled = true;
        try {
            await api('PUT', '/api/table/active', { table_name: name });
            await refreshStatus();
            await loadWorkspace();
            switchView('home');
            resetStage();
            showNotice('Analyzing table: ' + name);
            promptInput.focus();
        } catch (error) {
            $('#data-state').textContent = error.message;
            button.disabled = false;
        } finally { workInProgress = false; }
    });
    systemTheme.addEventListener('change', () => { if (preferredTheme === 'system') applyTheme('system'); });
    applyTheme(storedTheme());

    sidebarTabButtons.forEach(button => {
        button.addEventListener('click', () => switchView(button.dataset.view));
    });
    for (const label of $$('.sidecar .sidebar-label')) {
        const button = label.parentElement;
        if (button === sidebarToggle) continue;
        const resetDismissal = () => button.removeAttribute('data-label-dismissed');
        button.addEventListener('pointerleave', resetDismissal);
        button.addEventListener('blur', resetDismissal);
    }
    sidebarToggle.addEventListener('pointerenter', recordToggleHint);
    sidebarToggle.addEventListener('focus', recordToggleHint);
    sidebarToggle.addEventListener('pointerleave', dismissToggleHint);
    sidebarToggle.addEventListener('blur', dismissToggleHint);
    $$('[data-open-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.openView, true)));
    $$('[data-import]').forEach(button => button.addEventListener('click', () => fileUploadInput.click()));
    narrowLayout.addEventListener('change', updateContextSidebar);
    compactDesktop.addEventListener('change', () => {
        compactSidebarOpen = false;
        updateContextSidebar();
    });
    reduceMotion.addEventListener('change', () => positionSidebarHighlight());
    viewTabs.addEventListener('keydown', event => {
        const directions = viewTabs.getAttribute('aria-orientation') === 'horizontal'
            ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
        if (![...directions, 'Home', 'End'].includes(event.key)) return;
        const current = sidebarTabButtons.indexOf(event.target);
        if (current < 0) return;
        event.preventDefault();
        const count = sidebarTabButtons.length;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 :
            (current + (event.key === directions[0] ? -1 : 1) + count) % count;
        sidebarTabButtons[next].focus();
        switchView(sidebarTabButtons[next].dataset.view);
    });
    sidebarToggle.addEventListener('click', toggleContextSidebar);
    document.addEventListener('pointermove', event => {
        const root = document.documentElement;
        if (event.pointerType !== 'mouse') return;
        if (!root.hasAttribute('data-sidebar-mouse')) root.setAttribute('data-sidebar-mouse', '');
        if (!root.hasAttribute('data-sidebar-in-motion')) root.removeAttribute('data-sidebar-await-pointer');
    }, {passive: true});
    document.addEventListener('pointerdown', event => {
        if (event.pointerType !== 'mouse') document.documentElement.removeAttribute('data-sidebar-mouse');
    }, {passive: true});
    function dismissCompactSidebar() {
        if (!appShell.classList.contains('sidebar-overlay')) return;
        compactSidebarOpen = false;
        updateContextSidebar();
    }
    const workbench = $('.workbench');
    workbench.addEventListener('pointerdown', dismissCompactSidebar);
    workbench.addEventListener('focusin', dismissCompactSidebar);
    $('#view-answer-chart').addEventListener('click', () => openChartFromTurn(state.answer?.id));
    editorTabstrip.addEventListener('click', event => {
        const button = event.target.closest('button[data-path]');
        if (!button) return;
        if (button.classList.contains('editor-tab-close')) closeWorkspaceFile(button.dataset.path);
        else activateWorkspaceFile(button.dataset.path);
    });
    editorTabstrip.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete'].includes(event.key)) return;
        const tabs = [...editorTabstrip.querySelectorAll('.editor-tab-button')];
        const currentIndex = tabs.indexOf(document.activeElement);
        if (currentIndex < 0 || !tabs.length) return;
        event.preventDefault();
        if (event.key === 'Delete') {
            closeWorkspaceFile(tabs[currentIndex].dataset.path);
            return;
        }
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        activateWorkspaceFile(tabs[nextIndex].dataset.path);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || $('dialog[open]')) return;
        if (promptModelPicker.matches(':popover-open')) return;
        if (CSS.supports('selector(select:open)') && $('select:open')) return;
        if (chatMenu.matches(':popover-open')) {
            event.preventDefault();
            closeChatMenu(true);
            return;
        }
        const tools = $('.view-tools[open]');
        if (tools) {
            tools.open = false;
            tools.querySelector('summary').focus();
            return;
        }
        if (!profileMenu.hidden) {
            event.preventDefault();
            closeMenus();
            profileButton.focus({ preventScroll: true });
            return;
        }
        if (state.view === 'home' && !runDetails.hidden && runDetails.contains(event.target)) {
            if (attachmentMenu.matches(':popover-open')) return;
            event.preventDefault();
            setRunDetailsOpen(false);
            headerRunDetails.focus({ preventScroll: true });
            return;
        }
        const label = $(':is(.sidecar, .desktop-history) :hover > .sidebar-label') ??
            $(':is(.sidecar, .desktop-history) :focus-visible > .sidebar-label');
        if (label && getComputedStyle(label).pointerEvents === 'auto') {
            label.parentElement.dataset.labelDismissed = '';
            return;
        }
        if (appShell.classList.contains('sidebar-overlay')) {
            dismissCompactSidebar();
            sidebarToggle.focus({ preventScroll: true });
            return;
        }
        if (state.view !== 'workspace' || !state.activeFile) return;
        const treeItem = $(`.workspace-tree-item[data-path="${CSS.escape(state.activeFile)}"]`);
        if (treeItem) treeItem.focus();
    });
    async function startNewChat() {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        try {
            await api('POST', '/api/sessions/new');
            switchView('home');
            resetStage();
            launchHeadlinePending = false;
            advanceHomeHeadline();
            draftAttachments.length = 0;
            setWebSearch(workspaceSettings.web_default === true);
            if (workspaceSettings.restore_chat) saveWorkspaceSettings({last_chat: null}, false);
            renderDraftAttachments();
            promptInput.value = '';
            promptInput.focus();
        } catch (error) {
            showNotice(error.message);
        } finally { workInProgress = false; }
    }
    newChatButton.addEventListener('click', startNewChat);
    headerNewChat.addEventListener('click', startNewChat);
    headerChatMenu.addEventListener('click', () => {
        if (chatMenuContext?.trigger === headerChatMenu) {
            closeChatMenu(true);
            return;
        }
        const chat = getActiveChat();
        if (chat) openChatMenu(chat, headerChatMenu);
    });
    headerShareChat.addEventListener('click', () => {
        const chat = getActiveChat();
        if (chat) runChatAction(chat, 'share', headerShareChat);
    });
    headerRunDetails.addEventListener('click', () => setRunDetailsOpen(runDetails.hidden));
    thinkingIndicator.addEventListener('click', () => setRunDetailsOpen(runDetails.hidden));
    $('#close-run-details').addEventListener('click', () => {
        setRunDetailsOpen(false);
        headerRunDetails.focus({ preventScroll: true });
    });
    runDetailsResponse.addEventListener('change', () => {
        runDetailsTurn = runDetailsResponse.value;
        renderRunDetails(getActiveChat()?.turns || []);
    });
    webButton.addEventListener('click', () => {
        setWebSearch(!webSearchEnabled());
        promptInput.focus({ preventScroll: true });
    });
    function toggleAttachmentMenu(trigger) {
        if (!workspaceReady || workInProgress) return;
        if (attachmentMenu.matches(':popover-open')) {
            attachmentMenu.hidePopover();
            return;
        }
        attachmentTrigger = trigger;
        attachmentMenu.showPopover({ source: trigger });
        const anchor = trigger.getBoundingClientRect();
        const width = attachmentMenu.offsetWidth;
        const height = attachmentMenu.offsetHeight;
        attachmentMenu.style.left = Math.max(8, Math.min(anchor.left, document.documentElement.clientWidth - width - 8)) + 'px';
        const above = anchor.top - height - 8;
        const top = above >= 8 ? above : anchor.bottom + 8;
        attachmentMenu.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
        attachmentMenu.querySelector('button').focus({ preventScroll: true });
    }
    attachButton.addEventListener('click', () => toggleAttachmentMenu(attachButton));
    runDetailsAttach.addEventListener('click', () => toggleAttachmentMenu(runDetailsAttach));
    attachmentMenu.addEventListener('toggle', () => {
        const open = attachmentMenu.matches(':popover-open');
        for (const trigger of [attachButton, runDetailsAttach]) {
            trigger.setAttribute('aria-expanded', String(open && attachmentTrigger === trigger));
        }
    });
    attachmentMenu.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = [...attachmentMenu.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus({ preventScroll: true });
    });
    attachmentMenu.addEventListener('click', async event => {
        const action = event.target.closest('[data-attachment-action]')?.dataset.attachmentAction;
        if (!action) return;
        attachmentMenu.hidePopover();
        attachmentTrigger?.focus({ preventScroll: true });
        if (action === 'files' || action === 'folder') {
            $('#attachment-' + action).click();
        } else if (action === 'chats') {
            openAttachmentPicker('Attach chat context', 'Use recent turns from another chat as context for this message.', findReferenceChats());
        } else {
            try {
                const files = await workspaceChoices();
                if (state.view !== 'home' || attachmentDialog.open || workInProgress) return;
                if (action === 'datasets') {
                    openAttachmentPicker('Workspace datasets', 'Choose a dataset or end your question with @ followed by its name.',
                        files.filter(item => item.kind === 'dataset'));
                } else {
                    openAttachmentPicker('Workspace files', 'Attach datasets or text excerpts. Chat uses up to 3,000 characters per document and 12,000 across all references.', files);
                }
            } catch (error) {
                showNotice(error.message);
            }
        }
    });
    for (const source of ['files', 'folder']) {
        $('#attachment-' + source).addEventListener('change', event => {
            const input = event.currentTarget;
            if (input.files.length) attachmentFiles(input.files, source === 'folder');
            input.value = '';
        });
    }
    attachmentFilter.addEventListener('input', () => {
        const term = attachmentFilter.value.toLowerCase().trim();
        [...attachmentChoices.children].forEach((row, index) => {
            row.hidden = !(pickerItems[index].path || pickerItems[index].name).toLowerCase().includes(term);
        });
    });
    attachmentChoices.addEventListener('change', () => {
        attachmentConfirm.disabled = !attachmentChoices.querySelector('input:checked:not(:disabled)');
    });
    $('#attachment-cancel').addEventListener('click', () => attachmentDialog.close());
    $('#attachment-dialog-form').addEventListener('submit', event => {
        event.preventDefault();
        const choices = attachmentChoices.querySelectorAll('input:checked:not(:disabled)');
        if (!choices.length || !stageAttachments([...choices].map(box => pickerItems[box.value]))) return;
        attachmentDialog.close();
        promptInput.focus({ preventScroll: true });
    });
    attachmentDialog.addEventListener('close', () => {
        pickerItems = [];
        attachmentChoices.replaceChildren();
    });
    profileButton.addEventListener('click', () => {
        if (!profileMenu.hidden) {
            closeMenus();
            profileButton.focus({ preventScroll: true });
            return;
        }
        openProfileMenu();
    });
    document.addEventListener('click', event => {
        if (!event.target.closest('#profile-menu, #profile-button')) closeMenus();
    });
    const workspaceWelcomeKey = 'cipher-workspace-welcome';
    $('#profile-log-out').addEventListener('click', async () => {
        closeMenus();
        if (accountMode) {
            if (!canLeaveSheet()) return;
            try {
                await api('POST', '/api/auth/logout', {});
                dataView.dirty = false;
                reloadAccountWindows();
            } catch (error) { showNotice(error.message); }
            return;
        }
        try { sessionStorage.setItem(workspaceWelcomeKey, 'true'); }
        catch (_) { /* The welcome screen still works for this page. */ }
        workspaceWelcome.showModal();
    });
    workspaceWelcome.addEventListener('cancel', event => event.preventDefault());
    $('#reopen-workspace').addEventListener('click', () => {
        try { sessionStorage.removeItem(workspaceWelcomeKey); }
        catch (_) { /* The welcome screen still works for this page. */ }
        workspaceWelcome.close();
        profileButton.focus({ preventScroll: true });
    });
    $('#run-pipeline-button').addEventListener('click', runPipeline);
    $('#reset-button').addEventListener('click', clearSessions);
    const voiceButton = promptForm.querySelector('.prompt-voice');
    const voiceStatus = promptForm.querySelector('.voice-status');
    const dictationHelp = navigator.userAgent.includes('Windows')
        ? 'Click in the prompt and press Windows + H for voice typing.'
        : 'Use your keyboard’s dictation feature to enter text.';
    let recognition = null;
    function finishDictation(message = '') {
        recognition = null;
        voiceButton.setAttribute('aria-pressed', 'false');
        voiceButton.setAttribute('aria-label', 'Start voice input');
        voiceButton.dataset.hoverLabel = 'Start voice input';
        voiceStatus.textContent = message;
    }
    voiceButton.addEventListener('click', () => {
        promptInput.focus({ preventScroll: true });
        if (recognition) {
            recognition.stop();
            return;
        }
        const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Speech) {
            finishDictation(dictationHelp);
            return;
        }
        const session = new Speech();
        recognition = session;
        session.lang = navigator.language;
        session.onresult = event => {
            if (recognition !== session) return;
            const words = event.results[event.resultIndex][0].transcript.trim();
            if (!words) return;
            const start = promptInput.selectionStart;
            const end = promptInput.selectionEnd;
            const prefix = /\S$/.test(promptInput.value.slice(0, start)) ? ' ' : '';
            const suffix = /^\S/.test(promptInput.value.slice(end)) ? ' ' : '';
            const room = promptInput.maxLength - promptInput.value.length + end - start;
            promptInput.setRangeText((prefix + words + suffix).slice(0, room), start, end, 'end');
            promptInput.dispatchEvent(new Event('input', { bubbles: true }));
        };
        session.onerror = event => {
            if (recognition !== session) return;
            finishDictation(event.error === 'no-speech' ? 'No speech heard. Try again.' : dictationHelp);
        };
        session.onend = () => { if (recognition === session) finishDictation(); };
        try {
            session.start();
            voiceButton.setAttribute('aria-pressed', 'true');
            voiceButton.setAttribute('aria-label', 'Stop voice input');
            voiceButton.dataset.hoverLabel = 'Stop voice input';
            voiceStatus.textContent = 'Listening…';
        } catch {
            finishDictation(dictationHelp);
        }
    });
    function cancelDictation() {
        const session = recognition;
        finishDictation();
        session?.abort();
    }
    promptForm.addEventListener('submit', cancelDictation);
    document.addEventListener('click', event => {
        if (recognition && !promptForm.contains(event.target)) cancelDictation();
    }, true);
    promptInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        promptForm.requestSubmit();
    });
    promptForm.addEventListener('submit', event => {
        event.preventDefault();
        if (!workspaceReady || workInProgress || !promptInput.value.trim() || !allowQuestion()) return;
        const question = promptInput.value;
        promptInput.value = '';
        promptInput.focus({ preventScroll: true });
        submitQuestion(question);
    });
    togglePlan.addEventListener('click', () => { const visible = planOutput.hidden; planOutput.hidden = !visible; togglePlan.textContent = visible ? 'Hide plan' : 'Query plan'; togglePlan.setAttribute('aria-expanded', String(visible)); });
    function withImportDefaults(files, options) {
        const result = {...options};
        for (const file of files) {
            if (!/\.csv$/i.test(file.name)) continue;
            result[file.name] = {delimiter: workspaceSettings.csv_delimiter || ',', ...options[file.name]};
        }
        return result;
    }

    async function importFiles(selected, options = {}) {
        const files = [...selected];
        if (!workspaceReady || workInProgress || !files.length || activeJob) return;
        if (files.length > 10 || files.reduce((bytes, file) => bytes + file.size, 0) > 50 * 1024 * 1024 ||
            files.some(file => !/\.(csv|tsv|xlsx|parquet)$/i.test(file.name))) {
            showNotice('Choose up to 10 CSV, TSV, or XLSX files totaling 50 MB or less.');
            return;
        }
        if (!canLeaveSheet()) return;
        const body = new FormData();
        files.forEach(file => body.append('files', file));
        body.append('options', JSON.stringify(withImportDefaults(files, options)));
        try {
            const result = await runWorkspaceJob('/api/jobs/import', body);
            dataView.signature = '';
            await refreshStatus();
            resetStage();
            state.workspace = null;
            await loadWorkspace();
            const warning = result.profile?.import_warnings?.some(note => note.includes('kept as text'));
            showNotice(warning ? 'Import complete. See Datasets → Import notes for columns kept as text.' : 'Import complete.');
        } catch (error) {
            showNotice('Import failed: ' + error.message);
        }
    }
    fileUploadInput.addEventListener('change', async event => {
        try { await importFiles(event.target.files); }
        finally { fileUploadInput.value = ''; }
    });
    document.addEventListener('dragover', event => {
        if ([...event.dataTransfer.types].includes('Files')) event.preventDefault();
    });
    document.addEventListener('drop', event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        importFiles(event.dataTransfer.files);
    });

    const toolsDialog = $('#analysis-tools-dialog');
    const toolsStatus = $('#analysis-tools-status');
    const optionsFor = (select, entries, emptyLabel) => {
        select.replaceChildren();
        if (emptyLabel !== undefined) select.add(new Option(emptyLabel, ''));
        entries.forEach(([value, label]) => select.add(new Option(label, value)));
    };

    async function renderSavedAnalyses(activeId) {
        const target = $('#saved-analyses-list');
        const { analyses } = await api('GET', '/api/analyses');
        target.replaceChildren();
        if (!analyses.length) target.textContent = 'Save an answer to compare it with a newer snapshot.';
        for (const item of analyses) {
            const row = document.createElement('article');
            row.className = 'snapshot-row';
            const title = document.createElement('p');
            title.textContent = item.name + ' · ' + item.table;
            const refresh = document.createElement('button');
            refresh.textContent = 'Refresh and compare';
            refresh.addEventListener('click', async () => {
                const table = state.status?.table_name;
                if (!table || (table !== item.table && !window.confirm('Compare ' + item.table + ' against ' + table + '?'))) return;
                refresh.disabled = true;
                try {
                    const result = await api('POST', '/api/analyses/' + item.id + '/refresh', { table_name: table });
                    if (!result.ok) throw new Error(result.refusal);
                    const comparison = $('#analysis-comparison-label');
                    comparison.replaceChildren();
                    for (const [caption, snapshot] of [['Baseline', result.baseline_snapshot], ['Current', result.current_snapshot]]) {
                        if (!snapshot) {
                            comparison.append(document.createTextNode(caption + ': live import  '));
                            continue;
                        }
                        const open = document.createElement('button');
                        open.textContent = caption + ': ' + snapshot;
                        open.addEventListener('click', async () => {
                            try {
                                await api('POST', '/api/snapshots/' + encodeURIComponent(snapshot) + '/open');
                                await refreshStatus();
                                await loadWorkspace();
                                resetStage();
                                toolsDialog.close();
                            } catch (error) { toolsStatus.textContent = error.message; }
                        });
                        comparison.append(open);
                    }
                    drawTable($('#analysis-comparison'), ['group', 'metric', 'baseline', 'current', 'change'],
                        result.changes.map(row => ({ ...row, group: Object.values(row.group).join(' / ') || 'Total' })));
                    await loadSessions();
                    showNotice('Refreshed answer added to sessions.');
                } catch (error) { toolsStatus.textContent = error.message; }
                finally { refresh.disabled = false; }
            });
            const remove = document.createElement('button');
            remove.textContent = 'Remove';
            remove.addEventListener('click', async () => {
                if (!window.confirm('Remove this saved analysis?')) return;
                try {
                    await api('DELETE', '/api/analyses/' + item.id);
                    const turn = state.sessions.find(entry => entry.id === item.answer_id);
                    if (turn) turn.saved_analyses = (turn.saved_analyses || []).filter(entry => entry.id !== item.id);
                    renderRunDetails(getActiveChat()?.turns || []);
                    await renderSavedAnalyses();
                } catch (error) { toolsStatus.textContent = error.message; }
            });
            row.append(title, refresh);
            if (item.chart && window.Plotly) {
                const chart = document.createElement('button');
                chart.textContent = 'View saved chart';
                chart.addEventListener('click', () => {
                    const target = $('#saved-analysis-chart');
                    target.hidden = false;
                    plot(item.chart, target);
                });
                row.append(chart);
            }
            row.append(remove);
            target.append(row);
            if (item.id === activeId) {
                row.tabIndex = -1;
                row.focus({preventScroll: true});
                row.scrollIntoView({block: 'nearest'});
            }
        }
        if (activeId && !analyses.some(item => item.id === activeId)) toolsStatus.textContent = 'This analysis is no longer available.';
    }

    let joinFields = [];
    let checkedJoin = null;

    function updateJoinKeys(side) {
        const table = $('#join-' + side).value;
        optionsFor($('#join-' + side + '-key'), joinFields.filter(field => field.table === table)
            .map(field => [field.name, field.name]), 'Select a key');
    }

    async function openAnalysisTool(tool, activeId) {
        if (!workspaceReady) return;
        const toolPanel = $(`[data-tool-panel="${tool}"]`);
        $('#analysis-tools-heading').textContent = toolPanel.dataset.label;
        $$('[data-tool-panel]').forEach(panel => {
            panel.hidden = panel !== toolPanel;
        });
        toolsStatus.textContent = '';
        toolsDialog.showModal();
        try {
            if (tool === 'saved') {
                await renderSavedAnalyses(activeId);
                return;
            }
            if (tool === 'builder') {
                const catalog = await api('GET', '/api/analysis/catalog');
                optionsFor($('#builder-metric'), Object.entries(catalog.metrics), 'Select a metric');
                optionsFor($('#builder-group'), Object.entries(catalog.dimensions), 'No grouping');
                optionsFor($('#builder-filter'), Object.entries(catalog.dimensions), 'No filter');
                return;
            }
            const dictionary = await api('GET', '/api/pipeline/dictionary');
            joinFields = dictionary.fields || [];
            const tables = (state.status.profile?.tables || []).map(table => [table, table]);
            for (const side of ['left', 'right']) {
                optionsFor($('#join-' + side), tables, 'Select a table');
                updateJoinKeys(side);
            }
            checkedJoin = null;
            $('#join-apply').disabled = true;
            $('#join-preview').textContent = tables.length < 2 ? 'Import two tables to preview a join.' : '';
        } catch (error) { toolsStatus.textContent = error.message; }
    }
    $$('[data-tool]').forEach(button => button.addEventListener('click', () => openAnalysisTool(button.dataset.tool)));

    $('#analysis-builder').addEventListener('submit', async event => {
        event.preventDefault();
        if (!allowQuestion()) return;
        const metric = $('#builder-metric');
        const by = $('#builder-group').value;
        const filter = $('#builder-filter').value;
        const value = $('#builder-value').value;
        if (filter && !value.trim()) { toolsStatus.textContent = 'Enter a value for the filter.'; return; }
        const plan = { metrics: [metric.value] };
        if (by) plan.by = [by];
        if (filter) plan.where = { [filter]: [value] };
        if ($('#builder-from').value) plan.date_from = $('#builder-from').value;
        if ($('#builder-to').value) plan.date_to = $('#builder-to').value;
        if ($('#builder-limit').value) plan.limit = Number($('#builder-limit').value);
        try {
            const answer = await api('POST', '/api/ask', { question: metric.selectedOptions[0].textContent, plan });
            if (!answer.ok) throw new Error(answer.refusal);
            await loadSessions();
            toolsDialog.close();
            selectSession(answer.id);
        } catch (error) { toolsStatus.textContent = error.message; }
        finally { refreshQuota(); }
    });

    $('#join-builder').addEventListener('change', event => {
        if (event.target.id === 'join-left') updateJoinKeys('left');
        if (event.target.id === 'join-right') updateJoinKeys('right');
        checkedJoin = null;
        $('#join-apply').disabled = true;
        $('#join-preview').textContent = '';
    });
    $('#join-builder').addEventListener('submit', async event => {
        event.preventDefault();
        const request = { left: $('#join-left').value, right: $('#join-right').value,
                          left_key: $('#join-left-key').value, right_key: $('#join-right-key').value,
                          kind: $('#join-kind').value };
        try {
            const stats = await api('POST', '/api/joins/preview', request);
            checkedJoin = request;
            $('#join-apply').disabled = !stats.output_rows || stats.output_rows > 250000;
            $('#join-preview').textContent = fmt(stats.output_rows) + ' output rows · '
                + fmt(stats.unmatched_left) + ' unmatched left rows · ' + fmt(stats.unmatched_right) + ' unmatched right rows · '
                + stats.duplicate_left_keys + ' duplicate left keys · ' + stats.duplicate_right_keys + ' duplicate right keys'
                + (stats.left_rows_repeated ? ' · Left rows repeat, so totals could increase.' : '');
        } catch (error) { $('#join-preview').textContent = error.message; }
    });
    $('#join-apply').addEventListener('click', async () => {
        if (!checkedJoin || !window.confirm('Create a new dataset from this join?')) return;
        try {
            await api('POST', '/api/joins/apply', checkedJoin);
            await refreshStatus();
            await loadWorkspace();
            resetStage();
            toolsDialog.close();
        } catch (error) { $('#join-preview').textContent = error.message; }
    });

    async function showStorage() {
        const target = $('#workspace-storage-list');
        try {
            const report = await api('GET', '/api/workspace/storage');
            target.replaceChildren();
            const label = document.createElement('p');
            label.textContent = fmt(report.bytes) + ' bytes in workspace storage';
            target.append(label);
            for (const item of report.items) {
                const row = document.createElement('article');
                row.className = 'snapshot-row';
                const name = document.createElement('p');
                name.textContent = [item.group, item.name, fmt(item.bytes) + ' bytes',
                    item.active ? 'Active' : '', ...item.dependencies].filter(Boolean).join(' · ');
                const remove = document.createElement('button');
                remove.textContent = 'Delete';
                remove.disabled = item.active || Boolean(item.dependencies.length);
                remove.addEventListener('click', async () => {
                    if (!window.confirm('Permanently delete ' + item.name + '?')) return;
                    try {
                        await api('DELETE', '/api/workspace/storage/' + item.group + '/' + encodeURIComponent(item.name));
                        const prefix = {documents: 'documents/', uploads: 'data/raw/'}[item.group];
                        if (prefix) closeWorkspaceFile(prefix + item.name);
                        await showStorage();
                        await loadWorkspace();
                        await loadSessions();
                        if (state.selectedSession) selectSession(state.selectedSession, false);
                    } catch (error) { showNotice(error.message); }
                });
                row.append(name, remove);
                target.append(row);
            }
        } catch (error) { showNotice(error.message); }
    }
    $('#list-storage').addEventListener('click', () => {
        const dialog = $('#workspace-storage-dialog');
        if (!dialog.open) dialog.showModal();
        showStorage();
    });
    document.addEventListener('click', event => {
        for (const menu of $$('.view-tools[open]')) {
            if (!menu.contains(event.target) || event.target.closest('.tool-popover :is(button,a)')) menu.open = false;
        }
    });
    const workspaceDocumentInput = $('#workspace-document-input');
    $('#add-workspace-document').addEventListener('click', () => workspaceDocumentInput.click());
    workspaceDocumentInput.addEventListener('change', async () => {
        if (!workspaceDocumentInput.files.length) return;
        const body = new FormData();
        for (const file of workspaceDocumentInput.files) body.append('files', file);
        workspaceDocumentInput.value = '';
        try {
            const {paths} = await api('POST', '/api/workspace/documents', body);
            state.openFolders.add('documents');
            await loadWorkspace();
            for (const path of paths) await openWorkspaceFile(path);
        } catch (error) { showNotice(error.message); }
    });
    $('#workspace-backup-link').href = apiBase + '/api/workspace/backup';
    $('#restore-backup-trigger').addEventListener('click', () => $('#restore-backup-input').click());
    $('#restore-backup-input').addEventListener('change', async event => {
        const file = event.target.files[0];
        event.target.value = '';
        if (!file || !window.confirm('Replace this workspace with the selected backup?')) return;
        const body = new FormData();
        body.append('backup', file);
        try {
            await api('POST', '/api/workspace/restore', body);
            window.location.reload();
        } catch (error) { showNotice(error.message); }
    });

    let reviewFiles = [];
    const reviewOptions = Object.create(null);
    const reviewDialog = $('#import-review-dialog');
    const reviewStatus = $('#import-review-status');
    function reviewChoice() {
        const file = reviewFiles[Number($('#review-file').value)];
        return reviewOptions[file.name] ||= { column_types: {} };
    }

    async function loadReview() {
        const file = reviewFiles[Number($('#review-file').value)];
        if (!file) return;
        const body = new FormData();
        body.append('file', file);
        body.append('options', JSON.stringify(reviewOptions));
        reviewStatus.textContent = 'Reading file…';
        try {
            const result = await api('POST', '/api/import/preview', body);
            const current = reviewChoice();
            optionsFor($('#review-sheet'), result.sheets.map(sheet => [sheet, sheet]));
            $('#review-sheet-label').hidden = !result.sheets.length;
            if (result.sheets.length) $('#review-sheet').value = current.sheet_name || result.sheets[0];
            const column = $('#review-column').value;
            optionsFor($('#review-column'), result.columns.map(name => [name, name]), 'Select a column');
            if (result.columns.includes(column)) $('#review-column').value = column;
            $('#review-type').value = current.column_types[$('#review-column').value] || '';
            drawTable($('#import-before'), Object.keys(result.before[0] || {}), result.before);
            drawTable($('#import-after'), result.columns, result.after);
            reviewStatus.textContent = fmt(result.rows) + ' rows · ' + (result.warnings.join(' · ') || 'No cleaning warnings');
        } catch (error) { reviewStatus.textContent = error.message; }
    }
    $('#review-import-trigger').addEventListener('click', () => $('#review-import-input').click());
    $('#review-import-input').addEventListener('change', event => {
        reviewFiles = [...event.target.files];
        event.target.value = '';
        if (!reviewFiles.length) return;
        for (const key of Object.keys(reviewOptions)) delete reviewOptions[key];
        optionsFor($('#review-file'), reviewFiles.map((file, index) => [String(index), file.name]));
        reviewDialog.showModal();
        loadReview();
    });
    $('#review-file').addEventListener('change', loadReview);
    $('#review-sheet').addEventListener('change', () => {
        const current = reviewChoice();
        current.sheet_name = $('#review-sheet').value;
        current.column_types = {};
        loadReview();
    });
    $('#review-column').addEventListener('change', () => {
        $('#review-type').value = reviewChoice().column_types[$('#review-column').value] || '';
    });
    $('#import-preview-form').addEventListener('submit', event => {
        event.preventDefault();
        const current = reviewChoice();
        const column = $('#review-column').value;
        const datatype = $('#review-type').value;
        if (column && datatype) current.column_types[column] = datatype;
        else delete current.column_types[column];
        loadReview();
    });
    $('#apply-reviewed-import').addEventListener('click', () => {
        reviewDialog.close();
        importFiles(reviewFiles, reviewOptions);
    });

    function updateDesktopNavigation() {
        $('[data-desktop-command="back"]').disabled = desktopHistoryIndex === 0;
        $('[data-desktop-command="forward"]').disabled = desktopHistoryIndex === desktopHistory.length - 1;
        $('[data-desktop-command="home"]').hidden = state.view !== 'settings';
    }

    function initDesktopBar() {
        const native = window.pywebview?.api?.desktop_window;
        const bar = $('#desktop-bar');
        if (typeof native !== 'function' || !bar.hidden) return;
        const triggers = $$('#desktop-menubar > button');
        const maximizeButton = $('[data-desktop-command="maximize"]');
        const helpDialog = $('#desktop-help-dialog');
        let openTrigger = null, openMenu = null;
        let editTarget = null, editRange = null;
        let movingMenuFocus = false;

        function updateMaximize(maximized) {
            if (typeof maximized !== 'boolean') return;
            bar.toggleAttribute('data-maximized', maximized);
            maximizeButton.setAttribute('aria-label', maximized ? 'Restore window' : 'Maximize');
        }

        async function nativeCommand(command) {
            if (command === 'close' && !canLeaveSheet()) return;
            try {
                const result = await native(command);
                if (command === 'maximize' || command === 'state') updateMaximize(result);
            } catch (error) { showNotice(error.message || String(error)); }
        }

        function captureEditContext(target = document.activeElement) {
            editTarget = target;
            const selection = window.getSelection();
            editRange = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
        }

        function canEdit(command) {
            if (editTarget === sheet) {
                if (command === 'undo' || command === 'redo') return !$('#data-' + command).disabled;
                return Boolean(dataView.selected) && ['copy', 'paste', 'delete'].includes(command);
            }
            const inField = editTarget?.matches('textarea, input:is(:not([type]), [type="text"], [type="search"], [type="password"], [type="url"], [type="email"])');
            const writable = (inField && !editTarget.readOnly && !editTarget.disabled) || editTarget?.isContentEditable;
            const selected = editTarget?.isContentEditable ? Boolean(editRange) :
                Boolean(inField && editTarget.selectionEnd > editTarget.selectionStart);
            if (command === 'copy') return selected || Boolean(editRange);
            if (command === 'cut' || command === 'delete') return writable && selected;
            return Boolean(writable || (command === 'selectAll' && inField));
        }

        async function edit(command) {
            editTarget?.focus({preventScroll: true});
            if (editTarget === sheet) {
                if (command === 'undo' || command === 'redo') $('#data-' + command).click();
                else if (command === 'copy') await navigator.clipboard.writeText(copySheetSelection());
                else if (command === 'delete') editSheetCells(sheetRangeCells().map(cell => ({...cell, after: ''})));
                else if (command === 'paste') {
                    const text = await navigator.clipboard.readText();
                    if (text && document.activeElement === sheet && dataView.selected) pasteSheetSelection(text);
                }
                return;
            }
            if (editRange?.commonAncestorContainer.isConnected) {
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(editRange);
            }
            if (command === 'paste') {
                const target = editTarget;
                const text = await navigator.clipboard.readText();
                if (text && document.activeElement === target) document.execCommand('insertText', false, text);
            } else document.execCommand(command);
        }

        const commands = {
            'larger-type': {label: 'Increase text size', hint: 'Ctrl++', run: () => setTextSize(textSize + 1)},
            'smaller-type': {label: 'Decrease text size', hint: 'Ctrl+-', run: () => setTextSize(textSize - 1)},
            'reset-type': {label: 'Default text size', hint: 'Ctrl+0', run: () => setTextSize(13)},
            'new-window': {label: 'New window', shortcut: 'Ctrl+Shift+N', run: () => nativeCommand('new')},
            'new-chat': {label: 'New chat', shortcut: 'Ctrl+N', run: startNewChat, enabled: () => workspaceReady && !workInProgress},
            'open-folder': {label: 'Open folder…', shortcut: 'Ctrl+O', enabled: () => workspaceReady && !workInProgress,
                run: async () => { if (await chooseWorkspaceFolder()) switchView('workspace', true); }},
            'import': {label: 'Import dataset…', run: () => fileUploadInput.click(),
                enabled: () => workspaceReady && !workInProgress && !activeJob},
            'snapshots': {label: 'Saved snapshots…', run: openSnapshots, enabled: () => workspaceReady},
            'close': {label: 'Close window', shortcut: 'Ctrl+W', run: () => nativeCommand('close')},
            'settings': {label: 'Settings…', shortcut: 'Ctrl+,', enabled: () => !appShell.hidden,
                run: () => switchView('settings', true)},
            'shortcuts': {label: 'Keyboard shortcuts', shortcut: 'Ctrl+/', run: () => showHelp('shortcuts')},
            'about': {label: 'About Cipher', run: () => showHelp('about')},
        };
        const editItems = {undo: ['Undo', 'Ctrl+Z'], redo: ['Redo', 'Ctrl+Y'], cut: ['Cut', 'Ctrl+X'],
            copy: ['Copy', 'Ctrl+C'], paste: ['Paste', 'Ctrl+V'], delete: ['Delete', 'Delete'], selectAll: ['Select all', 'Ctrl+A']};
        for (const [id, [label, hint]] of Object.entries(editItems)) {
            commands[id] = {label, hint, enabled: () => canEdit(id), run: () => edit(id)};
        }
        const views = sidebarTabButtons.map(tab => tab.dataset.view);
        for (const tab of sidebarTabButtons) {
            const view = tab.dataset.view;
            commands[view] = {label: tab.getAttribute('aria-label') || tab.querySelector('.sidebar-label').textContent,
                enabled: () => !appShell.hidden, run: () => switchView(view, true)};
        }

        const menuGroups = [
            [['new-window', 'new-chat'], ['open-folder', 'import', 'snapshots'], ['close']],
            [['undo', 'redo'], ['cut', 'copy', 'paste', 'delete', 'selectAll'], ['settings']],
            [views, ['larger-type', 'smaller-type', 'reset-type']],
            [['shortcuts', 'about']],
        ];
        const historyShortcuts = {'Ctrl+[': -1, 'Ctrl+]': 1};
        const shortcuts = new Map(Object.entries(commands).filter(([, command]) => command.shortcut)
            .map(([id, {shortcut}]) => [shortcut, id]));

        function showHelp(topic) {
            $('#desktop-help-heading').textContent = topic === 'about' ? 'About Cipher' : 'Keyboard shortcuts';
            const content = $('#desktop-help-content');
            if (topic === 'about') {
                const description = document.createElement('p');
                description.textContent = 'Cipher is a local workspace for exploring datasets, running pipelines, and analyzing data with Studio.';
                content.replaceChildren(description);
            } else {
                const list = document.createElement('dl');
                const entries = [['Open menu bar', 'F10'], ['Previous view', 'Ctrl+['], ['Next view', 'Ctrl+]'],
                    ...[...shortcuts].map(([key, id]) => [commands[id].label.replace(/…$/, ''), key])];
                for (const [label, key] of entries) {
                    const term = document.createElement('dt');
                    const value = document.createElement('dd');
                    term.textContent = label;
                    value.textContent = key;
                    list.append(term, value);
                }
                content.replaceChildren(list);
            }
            helpDialog.showModal();
        }

        function moveHistory(delta) {
            const next = desktopHistoryIndex + delta;
            if (next < 0 || next >= desktopHistory.length) return;
            desktopHistoryIndex = next;
            switchView(desktopHistory[next], true, false);
        }

        function focusTrigger(trigger) {
            triggers.forEach(button => { button.tabIndex = button === trigger ? 0 : -1; });
            movingMenuFocus = true;
            trigger.focus({preventScroll: true});
            movingMenuFocus = false;
        }

        function closeDesktopMenu(restoreFocus = false) {
            if (!openMenu) return;
            const trigger = openTrigger;
            openMenu.hidePopover();
            trigger.setAttribute('aria-expanded', 'false');
            openMenu = openTrigger = null;
            if (restoreFocus) focusTrigger(trigger);
        }

        function showDesktopMenu(trigger, last = false) {
            closeDesktopMenu();
            closeMenus();
            closeChatMenu();
            openTrigger = trigger;
            openMenu = document.getElementById(trigger.getAttribute('aria-controls'));
            for (const item of openMenu.querySelectorAll('button')) {
                const id = item.dataset.menuCommand;
                item.setAttribute('aria-disabled', String(commands[id].enabled?.() === false));
                if (item.getAttribute('role') === 'menuitemradio') item.setAttribute('aria-checked', String(id === state.view));
            }
            trigger.setAttribute('aria-expanded', 'true');
            triggers.forEach(button => { button.tabIndex = button === trigger ? 0 : -1; });
            const bounds = trigger.getBoundingClientRect();
            openMenu.style.top = bar.getBoundingClientRect().bottom + 3 + 'px';
            openMenu.style.left = '6px';
            openMenu.showPopover();
            openMenu.style.left = Math.max(6, Math.min(bounds.left, innerWidth - openMenu.offsetWidth - 6)) + 'px';
            const items = openMenu.querySelectorAll('button');
            items[last ? items.length - 1 : 0].focus({preventScroll: true});
        }

        async function runCommand(id) {
            if (commands[id].enabled?.() === false) return;
            try { await commands[id].run(); }
            catch (error) { showNotice(error.message || String(error)); }
        }

        for (const [index, trigger] of triggers.entries()) {
            const menu = document.getElementById(trigger.getAttribute('aria-controls'));
            for (const [groupIndex, ids] of menuGroups[index].entries()) {
                if (groupIndex) {
                    const divider = document.createElement('div');
                    divider.setAttribute('role', 'separator');
                    menu.append(divider);
                }
                for (const id of ids) {
                    const {label, shortcut, hint} = commands[id];
                    const item = document.createElement('button');
                    item.type = 'button';
                    item.tabIndex = -1;
                    item.dataset.menuCommand = id;
                    item.setAttribute('role', views.includes(id) ? 'menuitemradio' : 'menuitem');
                    item.textContent = label;
                    if (shortcut || hint) {
                        const key = document.createElement('kbd');
                        key.textContent = shortcut || hint;
                        key.setAttribute('aria-hidden', 'true');
                        item.setAttribute('aria-keyshortcuts', key.textContent.replace('Ctrl', 'Control'));
                        item.append(key);
                    }
                    menu.append(item);
                }
            }
            trigger.addEventListener('pointerdown', () => { if (!openMenu) captureEditContext(); });
            trigger.addEventListener('click', () => {
                if (openTrigger === trigger) closeDesktopMenu(true);
                else showDesktopMenu(trigger);
            });
            menu.addEventListener('click', event => {
                const item = event.target.closest('[data-menu-command]');
                if (!item || item.getAttribute('aria-disabled') === 'true') return;
                event.stopPropagation();
                closeDesktopMenu(true);
                runCommand(item.dataset.menuCommand);
            });
        }

        document.addEventListener('pointerdown', event => {
            if (openMenu && !openMenu.contains(event.target) && !event.target.closest('#desktop-menubar')) closeDesktopMenu();
        });
        window.addEventListener('resize', () => closeDesktopMenu(true));
        document.addEventListener('keydown', event => {
            if (event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
            const trigger = event.target.closest?.('#desktop-menubar > button');
            if (event.key === 'F10' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
                event.preventDefault();
                if (openMenu) closeDesktopMenu(true);
                else {
                    if (!trigger) captureEditContext();
                    showDesktopMenu(trigger || triggers[0]);
                }
                return;
            }
            if (openMenu && (event.key === 'Escape' || event.key === 'Tab')) {
                closeDesktopMenu(true);
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                }
                return;
            }
            if ((openMenu || trigger) && !event.ctrlKey && !event.altKey && !event.metaKey) {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    const index = triggers.indexOf(openTrigger || trigger);
                    const next = triggers[(index + (event.key === 'ArrowLeft' ? -1 : 1) + triggers.length) % triggers.length];
                    if (openMenu) showDesktopMenu(next);
                    else focusTrigger(next);
                } else if (trigger && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                    event.preventDefault();
                    showDesktopMenu(trigger, event.key === 'ArrowUp');
                } else if (openMenu && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    const items = [...openMenu.querySelectorAll('button')];
                    const current = items.indexOf(document.activeElement);
                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
                        (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
                    items[next].focus({preventScroll: true});
                }
                return;
            }
            if (!event.ctrlKey || event.altKey || event.metaKey) return;
            const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
            const shortcut = (event.shiftKey ? 'Ctrl+Shift+' : 'Ctrl+') + key;
            if (shortcuts.has(shortcut)) {
                event.preventDefault();
                closeDesktopMenu();
                if (!event.repeat) runCommand(shortcuts.get(shortcut));
            } else if (Object.hasOwn(historyShortcuts, shortcut)) {
                event.preventDefault();
                closeDesktopMenu();
                if (!event.repeat) moveHistory(historyShortcuts[shortcut]);
            }
        }, true);

        bar.addEventListener('focusin', event => {
            if (!event.target.matches('#desktop-menubar > button') || movingMenuFocus ||
                openMenu || bar.contains(event.relatedTarget)) return;
            if (editTarget !== event.relatedTarget) captureEditContext(event.relatedTarget);
        });
        bar.addEventListener('click', event => {
            const command = event.target.closest('[data-desktop-command]')?.dataset.desktopCommand;
            if (command === 'back' || command === 'forward') moveHistory(command === 'back' ? -1 : 1);
            else if (command === 'home') switchView('home', true);
            else if (command) nativeCommand(command);
        });
        const dragArea = $('#desktop-drag-area');
        let dragOrigin = null;
        dragArea.addEventListener('pointerdown', event => {
            if (event.button === 0) dragOrigin = {x: event.screenX, y: event.screenY};
        });
        window.addEventListener('pointermove', event => {
            if (!dragOrigin || !(event.buttons & 1)) return;
            if (Math.hypot(event.screenX - dragOrigin.x, event.screenY - dragOrigin.y) < 4) return;
            dragOrigin = null;
            nativeCommand('move');
        });
        window.addEventListener('pointerup', () => { dragOrigin = null; });
        window.addEventListener('pointercancel', () => { dragOrigin = null; });
        window.addEventListener('blur', () => { dragOrigin = null; });
        dragArea.addEventListener('dblclick', () => nativeCommand('maximize'));
        window.addEventListener('cipherwindowstate', event => updateMaximize(event.detail));
        bar.querySelector('.desktop-history').prepend(sidebarToggle);
        document.documentElement.setAttribute('data-desktop', '');
        updateContextSidebar();
        bar.hidden = false;
        nativeCommand('state');
    }

    window.addEventListener('popstate', event => {
        if (!desktopLayout() && event.state?.cipherView) switchView(event.state.cipherView, true, false);
    });
    window.addEventListener('pywebviewready', initDesktopBar);
    initDesktopBar();

    const signInScreen = $('#account-sign-in');
    const connectionsDialog = $('#account-connections');
    const emailForm = $('#account-email-form');
    const authEmail = $('#account-email');
    const authPassword = $('#account-password');
    const resetConfirm = $('#account-reset-confirm');
    const authCode = $('#account-code');
    const emailSubmit = $('#account-email-submit');
    const providerNames = {email: 'Email', google: 'Google', apple: 'Apple'};
    let socialAttempt = null;
    let emailMode = 'signin';
    let passwordOnly = false;

    function authMessage(context, message) {
        context.querySelector('.account-status').textContent = message;
    }

    function setAuthBusy(context, busy) {
        context.querySelectorAll('[data-auth-provider], #account-email-submit, #account-resend-email, #account-change-email, [data-email-mode], #account-set-password button, [data-disconnect]')
            .forEach(button => { button.disabled = busy || button.dataset.lastMethod === 'true'; });
    }

    function setEmailStep(verify) {
        const reset = emailMode === 'recovery' && verify;
        const needsPassword = emailMode === 'signin' || (emailMode === 'signup' && !verify) || reset;
        authEmail.readOnly = verify;
        authCode.hidden = authCode.disabled = !verify;
        $('#account-code-label').hidden = $('#account-email-actions').hidden = !verify;
        authPassword.hidden = authPassword.disabled = !needsPassword;
        authPassword.autocomplete = emailMode === 'signin' ? 'current-password' : 'new-password';
        authPassword.minLength = emailMode === 'signin' ? 0 : 8;
        authPassword.maxLength = emailMode === 'signin' ? 256 : 72;
        const label = $('#account-password-label');
        label.hidden = !needsPassword;
        label.textContent = reset ? 'New password' : 'Password';
        resetConfirm.hidden = resetConfirm.disabled = !reset;
        $('#account-reset-confirm-label').hidden = !reset;
        $('#account-sign-in-heading').textContent = {
            signin: 'Sign in to Cipher', signup: 'Create a Cipher account',
            otp: 'Sign in with a code', recovery: 'Reset your password',
        }[emailMode];
        emailSubmit.textContent = verify ? (reset ? 'Reset password' : 'Verify code and sign in') :
            {signin: 'Sign in', signup: 'Create account', otp: 'Send sign-in code', recovery: 'Send reset code'}[emailMode];
        for (const button of $$('[data-email-mode]')) {
            const mode = button.dataset.emailMode;
            button.hidden = mode === emailMode || (passwordOnly && ['otp', 'recovery'].includes(mode))
                || (emailMode === 'signup' && verify && mode !== 'signin');
        }
        if (!verify) authCode.value = '';
        if (!needsPassword) authPassword.value = '';
        if (!reset) resetConfirm.value = '';
    }

    async function waitForAuthFlow(id, isPending) {
        while (isPending()) {
            await new Promise(resolve => setTimeout(resolve, 1400));
            if (!isPending()) return null;
            const result = await api('POST', '/api/auth/oauth/' + id + '/complete', {});
            if (!result.pending) return isPending() ? result : null;
        }
        return null;
    }

    async function requestEmailCode(resend = false) {
        const payload = {email: authEmail.value.trim()};
        const path = {signup: resend ? '/signup/resend' : '/signup', otp: '/email', recovery: '/recovery'}[emailMode];
        if (emailMode === 'signup' && !resend) payload.password = authPassword.value;
        await api('POST', '/api/auth' + path, payload);
        setEmailStep(true);
        authMessage(signInScreen, emailMode === 'signup'
            ? 'Enter the verification code sent to your email.'
            : 'If the email is registered, you’ll receive a code. Enter it here.');
        authCode.focus();
    }

    async function emailAction(action) {
        if (emailSubmit.disabled) return;
        setAuthBusy(signInScreen, true);
        try { await action(); }
        catch (error) { authMessage(signInScreen, error.message); }
        finally { setAuthBusy(signInScreen, false); }
    }

    emailForm.addEventListener('submit', event => {
        event.preventDefault();
        emailAction(async () => {
            const payload = {email: authEmail.value.trim()};
            if (passwordOnly) payload.remember = $('#account-remember').checked;
            if (emailMode === 'signin') {
                await api('POST', '/api/auth/password', {...payload, password: authPassword.value});
                reloadAccountWindows();
            } else if (passwordOnly && emailMode === 'signup') {
                const workspace_claim = await window.pywebview?.api?.claim_existing_workspace(payload.email.toLowerCase()) || '';
                await api('POST', '/api/auth/signup', {...payload, password: authPassword.value, workspace_claim});
                reloadAccountWindows();
            } else if (authCode.disabled) {
                await requestEmailCode();
            } else {
                payload.code = authCode.value.trim();
                if (emailMode === 'recovery') {
                    if (authPassword.value !== resetConfirm.value) throw new Error('Passwords do not match.');
                    await api('POST', '/api/auth/recovery/verify', {...payload, password: authPassword.value});
                    emailMode = 'signin';
                    setEmailStep(false);
                    authPassword.value = '';
                    authMessage(signInScreen, 'Password reset. Sign in with your new password.');
                    authPassword.focus();
                } else {
                    await api('POST', '/api/auth/email/verify', payload);
                    reloadAccountWindows();
                }
            }
        });
    });
    for (const button of $$('[data-email-mode]')) {
        button.onclick = () => {
            emailMode = button.dataset.emailMode;
            authPassword.value = '';
            setEmailStep(false);
            authMessage(signInScreen, '');
            (emailMode === 'signin' && authEmail.value ? authPassword : authEmail).focus();
        };
    }
    $('#account-resend-email').onclick = () => emailAction(() => requestEmailCode(true));
    $('#account-change-email').onclick = () => {
        setEmailStep(false);
        authMessage(signInScreen, '');
        authEmail.focus();
    };

    function renderConnections(account) {
        currentAccount = account;
        $('#account-connections-email').textContent = account.email;
        const list = $('#account-identities');
        list.replaceChildren(...account.identities.map(identity => {
            const row = document.createElement('li');
            const label = document.createElement('div');
            const name = document.createElement('strong');
            name.textContent = providerNames[identity.provider];
            label.append(name);
            if (identity.email && identity.email !== account.email) {
                const email = document.createElement('small');
                email.textContent = identity.email;
                label.append(email);
            }
            row.append(label);
            if (identity.provider !== 'email') {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'workflow-link';
                button.dataset.disconnect = identity.id;
                button.dataset.lastMethod = String(account.identities.length < 2);
                button.disabled = account.identities.length < 2;
                button.textContent = 'Disconnect';
                button.setAttribute('aria-label', 'Disconnect ' + name.textContent);
                row.append(button);
            }
            return row;
        }));
        for (const button of connectionsDialog.querySelectorAll('[data-auth-provider]')) {
            button.hidden = account.identities.some(identity => identity.provider === button.dataset.authProvider);
        }
    }

    const passwordForm = $('#account-set-password');
    connectionsDialog.addEventListener('close', () => {
        passwordForm.reset();
        $('#account-password-settings').open = false;
    });
    passwordForm.addEventListener('submit', async event => {
        event.preventDefault();
        const password = $('#account-new-password').value;
        if (password !== $('#account-confirm-password').value) {
            authMessage(connectionsDialog, 'Passwords do not match.');
            return;
        }
        setAuthBusy(connectionsDialog, true);
        try {
            await api('PUT', '/api/auth/password', {password});
            passwordForm.reset();
            $('#account-password-settings').open = false;
            authMessage(connectionsDialog, 'Password saved. You can use it the next time you sign in.');
        } catch (error) {
            authMessage(connectionsDialog, error.message);
        } finally {
            setAuthBusy(connectionsDialog, false);
        }
    });

    function stopSocial(attempt, message = '') {
        if (socialAttempt !== attempt) return;
        socialAttempt = null;
        attempt.context.querySelector('.account-browser-actions').hidden = true;
        authMessage(attempt.context, message);
        setAuthBusy(attempt.context, false);
    }

    async function beginSocial(context, provider) {
        if (socialAttempt) return;
        const connect = context === connectionsDialog;
        const attempt = {context, id: null};
        socialAttempt = attempt;
        setAuthBusy(context, true);
        authMessage(context, 'Preparing secure sign-in…');
        try {
            const flow = await api('POST', '/api/auth/oauth', {provider, connect});
            attempt.id = flow.id;
            if (socialAttempt !== attempt) {
                await api('DELETE', '/api/auth/oauth/' + flow.id);
                return;
            }
            const actions = context.querySelector('.account-browser-actions');
            const link = actions.querySelector('a');
            link.href = flow.url;
            link.textContent = 'Open ' + providerNames[provider] + ' in browser';
            actions.hidden = false;
            link.focus();
            authMessage(context, 'Complete sign-in in your browser, then return to Cipher.');
            const openBrowser = window.pywebview?.api?.open_account_browser;
            if (openBrowser) await openBrowser(flow.id).catch(() => false);
            const result = await waitForAuthFlow(flow.id, () => socialAttempt === attempt);
            if (!result) return;
            if (connect) {
                renderConnections(result.account);
                stopSocial(attempt, providerNames[provider] + ' connected.');
            } else reloadAccountWindows();
        } catch (error) { stopSocial(attempt, error.message); }
    }

    function cancelSocial(context) {
        if (socialAttempt?.context !== context) return;
        const attempt = socialAttempt;
        stopSocial(attempt, 'Sign-in cancelled.');
        if (attempt.id) api('DELETE', '/api/auth/oauth/' + attempt.id).catch(() => {});
    }

    for (const context of [signInScreen, connectionsDialog]) {
        context.querySelectorAll('[data-auth-provider]').forEach(button => {
            button.addEventListener('click', () => beginSocial(context, button.dataset.authProvider));
        });
        context.querySelector('.account-browser-actions button').addEventListener('click', () => cancelSocial(context));
    }

    $('#profile-connections').addEventListener('click', async () => {
        closeMenus();
        renderConnections(currentAccount);
        setAuthBusy(connectionsDialog, true);
        authMessage(connectionsDialog, 'Loading connections…');
        connectionsDialog.showModal();
        try {
            const {account} = await api('GET', '/api/auth/connections');
            renderConnections(account);
            authMessage(connectionsDialog, account.identities.length === 1 ? 'Keep at least one sign-in method connected.' : '');
        } catch (error) { authMessage(connectionsDialog, error.message); }
        finally { setAuthBusy(connectionsDialog, false); }
    });
    connectionsDialog.addEventListener('close', () => {
        cancelSocial(connectionsDialog);
        profileButton.focus({preventScroll: true});
    });
    $('#account-identities').addEventListener('click', async event => {
        const button = event.target.closest('[data-disconnect]');
        if (!button || button.disabled || !window.confirm(button.getAttribute('aria-label') + ' from Cipher?')) return;
        setAuthBusy(connectionsDialog, true);
        try {
            const {account} = await api('DELETE', '/api/auth/connections/' + encodeURIComponent(button.dataset.disconnect));
            renderConnections(account);
            authMessage(connectionsDialog, 'Account disconnected.');
        } catch (error) { authMessage(connectionsDialog, error.message); }
        finally { setAuthBusy(connectionsDialog, false); }
    });

    $('#account-retry').addEventListener('click', () => window.location.reload());
    async function prepareAccount() {
        try {
            const session = await api('GET', '/api/auth/session');
            const {enabled, account, method} = session;
            accountMode = enabled;
            currentAccount = account;
            passwordOnly = method === 'password';
            renderProfileSession(session);
            $('#account-remember').parentElement.hidden = !passwordOnly;
            signInScreen.querySelector('.account-provider-actions').hidden = passwordOnly;
            setEmailStep(false);
        } catch (error) {
            appShell.hidden = true;
            signInScreen.hidden = false;
            $('#account-retry').hidden = false;
            setAuthBusy(signInScreen, true);
            authMessage(signInScreen, error.message);
            return false;
        }
        if (!accountMode) {
            try {
                if (sessionStorage.getItem(workspaceWelcomeKey)) workspaceWelcome.showModal();
            } catch (_) { /* Storage may be disabled. */ }
            return true;
        }
        if (currentAccount) {
            $('#profile-connections').hidden = passwordOnly;
            return true;
        }
        appShell.hidden = true;
        signInScreen.hidden = false;
        authEmail.focus();
        return false;
    }

    (async function boot() {
        showLoading();
        const startupVeil = $('#startup-veil');
        [startupVeil, $('#background-job-status')].forEach(addMoonLoader);
        initPhosphorButtons();
        initTokenCoreTexture();
        mountTokenCorePreviews();
        initSettingsActions();
        initProfileActions();
        initSecondaryKeys();
        initSidebarResize();
        initHoverLabels();
        observeChartSize();
        new ResizeObserver(([entry]) => {
            const {blockSize} = entry.borderBoxSize[0];
            if (blockSize) homeCanvas.style.setProperty('--composer-height', `${blockSize}px`);
        }).observe(promptForm, {box: 'border-box'});
        const savedSidebar = localStorage.getItem(sidebarStorageKey) ??
            localStorage.getItem('cipher-chats-minimized') ?? localStorage.getItem('cipher-sidebar-minimized');
        if (savedSidebar !== null) sidebarCollapsed = savedSidebar === 'true';
        updateContextSidebar();
        positionSidebarHighlight();
        const highlightObserver = new ResizeObserver(() => positionSidebarHighlight());
        for (const element of [viewTabs, settingsTabList, ...sidebarTabButtons, ...settingsTabs]) {
            highlightObserver.observe(element);
        }
        requestAnimationFrame(() => appShell.classList.add('motion-ready'));
        const showVeil = setTimeout(() => { startupVeil.hidden = false; }, 150);
        try {
            if (!await prepareAccount()) return;
            await refreshStatus();
            workspaceReady = true;
            refreshQuota();
            if (state.view === 'settings') refreshSettingsModels();
            if (state.view === 'datasets') openData();
            if (state.view === 'pipelines') loadPipeline();
            if (state.view === 'studio') loadStudio();
            const [preferences, savedSettings] = await Promise.all([
                api('GET', '/api/preferences'), api('GET', '/api/settings/preferences').catch(() => null),
                loadSessions(), loadWorkspace(),
            ]);
            settingsAvailable = savedSettings !== null;
            applyWorkspaceSettings(savedSettings || {theme: preferences.theme});
            refreshPromptModels();
            if (!settingsAvailable) setSettingsSaveStatus('Desktop preferences are unavailable in this session.', true);
            renderProfileIdentity({display_name: preferences.display_name, has_avatar: false});
            if (state.view === 'profile') loadProfileView();
            else refreshProfileIdentity();
            const requestedChat = new URLSearchParams(window.location.search).get('chat');
            const startupView = workspaceSettings.restore_view ? workspaceSettings.last_view : workspaceSettings.startup_view;
            if (!requestedChat && state.view === 'home' && startupView) switchView(startupView, false, false);
            const restore = requestedChat || (state.view === 'home' && workspaceSettings.restore_chat ? workspaceSettings.last_chat : null);
            if (!restore) return;
            const latest = [...state.sessions].reverse().find(turn => chatId(turn) === restore);
            if (latest) {
                selectSession(latest.id, false);
                if (state.chats[restore]?.unread) {
                    saveChat(restore, {unread: false}).catch(error => showNotice(error.message));
                }
            } else if (requestedChat) showNotice('This chat is no longer available.');
        }
        catch (error) {
            setStatus('Offline');
            showNotice(`Cipher could not reach the local API: ${error.message}`);
        }
        finally {
            hideLoading();
            setLaunchHeadline();
            clearTimeout(showVeil);
            if (!startupVeil.hidden) {
                startupVeil.classList.add('is-leaving');
                setTimeout(() => { startupVeil.hidden = true; }, motionReduced() ? 0 : 220);
            }
        }
    }());
});
