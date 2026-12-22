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

    const viewTabs = $('.sidebar-tabs');
    const sidebarTabButtons = $$('.sidebar-tab');
    const sidebarHighlight = $('.sidebar-highlight');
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
    const datasetsPanel = $('#datasets-panel');
    const filesPanel = $('#files-panel');
    const contextPanels = {
        home: chatPanel,
        datasets: datasetsPanel,
        workspace: filesPanel,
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
    const attachmentMenu = $('#attachment-menu');
    let attachmentTrigger = null;
    const attachmentDialog = $('#attachment-dialog');
    const draftAttachments = [];
    const profileButton = $('#profile-button');
    const profileMenu = $('#profile-menu');
    const profilePages = [...profileMenu.querySelectorAll('[data-profile-page]')];
    const profileNameForm = $('#profile-name-form');
    const profileNameInput = $('#profile-display-name');
    const profileNameSave = $('#save-profile-name');
    const workspaceWelcome = $('#workspace-welcome');
    const fileUploadInput = $('#file-upload-input');
    const editorTabstrip = $('#editor-tabstrip');
    const editorPanel = $('#editor-panel');
    const sidebarResizer = $('.sidebar-resizer');
    const sidebar = $('#app-sidebar');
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
        return [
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

    function showHeadline(text) {
        tagline.textContent = text;
        if (!reduceMotion.matches) {
            tagline.animate([{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }],
                { duration: 200, easing: 'ease-out' });
        }
    }

    function setLaunchHeadline() {
        if (!launchHeadlinePending || state.view !== 'home' || homeIntro.hidden) return;
        if (document.hidden) {
            document.addEventListener('visibilitychange', setLaunchHeadline, {once: true});
            return;
        }
        launchHeadlinePending = false;
        const hour = new Date().getHours();
        const period = hour < 5 || hour >= 17 ? 'evening' : hour < 12 ? 'morning' : 'afternoon';
        showHeadline('Good ' + period + (greetingName ? ', ' + greetingName : '') + '.');
    }

    function initHoverLabels() {
        const pill = $('#app-hover-label');
        const selector = '.chat-header-button, .session-options, .prompt-attach, .prompt-voice, .prompt-send, .view-tools > summary[aria-label]';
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
        const expanded = sidebarToggle.getAttribute('aria-expanded') === 'true';
        if (desktopLayout() && compactDesktop.matches) {
            compactSidebarOpen = !expanded;
        } else {
            sidebarCollapsed = expanded;
            localStorage.setItem(sidebarStorageKey, String(sidebarCollapsed));
        }
        updateContextSidebar();
    }

    function updateContextSidebar() {
        const desktop = desktopLayout();
        const stacked = !desktop && narrowLayout.matches;
        const compact = desktop && compactDesktop.matches;
        const collapsed = compact ? !compactSidebarOpen : (sidebarCollapsed ?? stacked);
        const panel = collapsed ? null : contextPanels[state.view];
        const focused = document.activeElement;
        if (collapsed && !appShell.classList.contains('sidebar-collapsed')) closeChatMenu();
        if (contextSidebar.contains(focused) && !panel?.contains(focused)) {
            sidebarToggle.focus({ preventScroll: true });
        }
        document.documentElement.toggleAttribute('data-sidebar-stacked', stacked);
        viewTabs.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
        for (const section of [chatPanel, datasetsPanel, filesPanel]) section.hidden = section !== panel;
        appShell.classList.toggle('sidebar-overlay', compact && compactSidebarOpen);
        appShell.classList.toggle('sidebar-collapsed', collapsed);
        contextSidebar.hidden = !panel;
        contextSidebar.setAttribute('aria-label', panel === datasetsPanel ? 'Datasets' :
            panel === filesPanel ? 'Workspace files' : 'Recent chats');
        sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
        sidebarToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Minimize sidebar');
    }

    function storedTheme() {
        try { return localStorage.getItem(themeStorageKey) || 'dark'; }
        catch (_) { return 'dark'; }
    }
    function applyTheme(theme) {
        preferredTheme = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
        const resolved = preferredTheme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferredTheme;
        document.documentElement.dataset.theme = resolved;
        $('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
        themeOptions.forEach(option => option.setAttribute('aria-pressed', String(option.dataset.themeOption === preferredTheme)));
        if (state.view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
        if (state.view === 'charts') renderCharts();
    }
    function saveTheme(theme) {
        try { localStorage.setItem(themeStorageKey, theme); } catch (_) { /* Storage may be disabled. */ }
        applyTheme(theme);
    }

    function showLoading() { loadingLine.classList.remove('hidden'); }
    function hideLoading() { loadingLine.classList.add('hidden'); }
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
        '#0072b2': ['#FE2E4B', '#FE2E4B'],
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
    function plot(spec, target = mainPlot, expanded = false) {
        if (!spec?.data?.length || !window.Plotly) {
            target.textContent = spec ? 'Chart rendering is unavailable.' : 'No chart was returned for this question.';
            return;
        }
        const { data, layout: storedLayout } = structuredClone(spec);
        const dark = document.documentElement.dataset.theme === 'dark';
        const style = getComputedStyle(document.documentElement);
        const token = name => style.getPropertyValue(name).trim();
        const theme = plotTheme(dark, token);
        const muted = dark ? chartColors['#e69f00'][1] : token('--grey');
        const layout = { ...storedLayout, ...theme, margin: { ...theme.margin, ...storedLayout?.margin }, autosize: true };
        delete layout.width;
        delete layout.height;
        if (layout.title?.font) layout.title.font.color = theme.font.color;
        for (const [key, axis] of Object.entries(layout)) {
            if (!/^[xy]axis\d*$/.test(key)) continue;
            axis.gridcolor = dark ? token('--grey') : chartColors['#c9d1d9'][0];
            axis.linecolor = muted;
            axis.tickfont = { ...axis.tickfont, family: 'Consolas, monospace', color: muted, size: 11 };
            if (axis.title?.font) axis.title.font.color = muted;
            axis.automargin = true;
        }
        for (const trace of data) {
            for (const part of [trace.marker, trace.marker?.line, trace.line, trace.textfont]) {
                if (part?.color != null) part.color = chartColor(part.color, Number(dark));
            }
            if (Array.isArray(trace.colorscale)) {
                trace.colorscale = trace.colorscale.map(([stop, color]) => [stop, chartColor(color, Number(dark))]);
            }
        }
        const isHomeChart = target === mainPlot;
        const draw = () => Plotly.react(target, data, layout, { responsive: !isHomeChart, displayModeBar: expanded, displaylogo: false });
        if (isHomeChart) {
            const answer = state.answer;
            queueHomeChart(() => {
                if (state.answer === answer && target.offsetWidth) return draw();
            });
        } else draw();
    }

    function positionSidebarHighlight(animate = false) {
        const tab = viewTabs.querySelector('[aria-selected="true"]');
        const previous = animate && !reduceMotion.matches && !sidebarHighlight.hidden
            ? sidebarHighlight.getBoundingClientRect() : null;
        sidebarHighlight.getAnimations().forEach(animation => animation.cancel());

        const bounds = viewTabs.getBoundingClientRect();
        const target = tab.getBoundingClientRect();
        sidebarHighlight.style.left = (target.left - bounds.left) + 'px';
        sidebarHighlight.style.top = (target.top - bounds.top) + 'px';
        sidebarHighlight.style.width = target.width + 'px';
        sidebarHighlight.style.height = target.height + 'px';
        sidebarHighlight.hidden = false;
        viewTabs.setAttribute('data-highlight-ready', '');

        if (previous) {
            sidebarHighlight.animate([
                { transform: `translate(${previous.left - target.left}px, ${previous.top - target.top}px)` },
                { transform: 'translate(0, 0)' },
            ], { duration: 240, easing: 'cubic-bezier(.2, .75, .25, 1)' });
        }
    }

    function switchView(view, focus = false, recordHistory = true) {
        const activeTab = sidebarTabButtons.find(button => button.dataset.view === view);
        const changed = view !== state.view;
        if (changed && recordHistory) {
            desktopHistory.splice(desktopHistoryIndex + 1);
            desktopHistory.push(view);
            desktopHistoryIndex++;
        }
        state.view = view;
        updateDesktopNavigation();
        closeMenus();
        closeChatMenu();
        if (attachmentMenu.matches(':popover-open')) attachmentMenu.hidePopover();
        sidebarTabButtons.forEach(button => {
            const selected = button === activeTab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
        });
        updateContextSidebar();
        if (changed) positionSidebarHighlight(true);
        const panel = $('#' + activeTab.getAttribute('aria-controls'));
        appViews.forEach(section => { section.hidden = section !== panel; });
        $$('.view-tools[open]').forEach(menu => { menu.open = false; });
        if (view === 'datasets') {
            openData();
            refreshFolderDatasets();
        }
        if (view === 'pipelines') loadPipeline();
        if (view === 'studio') loadStudio();
        if (view === 'workspace' && workspaceReady) {
            if (state.workspace) renderWorkspaceSidebar();
            else loadWorkspace();
        }
        if (view === 'charts') renderCharts();
        if (view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
        if (focus) panel.focus();
    }

    const chartEdits = new Map();
    function showChartInspector(open) {
        $('#chart-inspector').hidden = !open;
        $('#chart-properties').setAttribute('aria-expanded', String(open));
        const graph = $('#gallery-plot');
        if (graph.data && window.Plotly) Plotly.Plots.resize(graph);
    }
    $('#chart-properties').onclick = () => showChartInspector($('#chart-inspector').hidden);
    $('#gallery-plot').addEventListener('click', event => {
        const axis = event.target.closest('.xtitle, .ytitle, .xtick, .ytick, .legend');
        if (!axis) return;
        showChartInspector(true);
        $(axis.closest('.legend') ? '#chart-legend' : axis.matches('.xtitle, .xtick') ? '#chart-x-title' : '#chart-y-title').focus();
    });
    function renderCharts() {
        const choices = [...state.sessions].reverse().filter(entry => chartFor(entry.result));
        const select = $('#chart-select');
        select.replaceChildren(...choices.map(entry => new Option(entry.subject || entry.question, entry.id)));
        $('#charts-panel').hidden = !choices.length;
        $('#charts-empty').hidden = Boolean(choices.length);
        if (!choices.length) {
            state.chartId = null;
            return;
        }
        const choice = choices.find(entry => entry.id === state.chartId) || choices[0];
        state.chartId = select.value = choice.id;
        const result = choice.result;
        $('#chart-source').textContent = [result.dataset_name, result.table_name, result.snapshot_id].filter(Boolean).join(' · ');
        const spec = structuredClone(chartFor(result));
        spec.layout ||= {};
        const edits = chartEdits.get(choice.id) || {};
        chartEdits.set(choice.id, edits);
        const docs = $('#chart-documents');
        docs.replaceChildren(...choices.map(entry => {
            const tab = document.createElement('button');
            tab.textContent = entry.subject || entry.question;
            tab.setAttribute('aria-pressed', String(entry.id === choice.id));
            tab.onclick = () => { state.chartId = entry.id; renderCharts(); };
            return tab;
        }));
        for (const axis of ['x', 'y']) {
            const config = spec.layout[axis + 'axis'] ||= {};
            const input = $('#chart-' + axis + '-title');
            if (axis in edits) config.title = { ...(typeof config.title === 'object' ? config.title : {}), text: edits[axis] };
            input.value = config.title?.text || (typeof config.title === 'string' ? config.title : '');
            input.onchange = () => { edits[axis] = input.value; renderCharts(); };
        }
        if ('legend' in edits) spec.layout.showlegend = edits.legend;
        const legend = $('#chart-legend');
        legend.checked = spec.layout.showlegend ?? (spec.data.length > 1 || spec.data.some(trace => trace.type === 'pie'));
        legend.onchange = () => { edits.legend = legend.checked; renderCharts(); };
        $('#chart-series').replaceChildren(...spec.data.map((trace, i) => {
            const label = document.createElement('label');
            const check = document.createElement('input');
            check.type = 'checkbox';
            if (i in edits) trace.visible = edits[i] ? true : 'legendonly';
            check.checked = trace.visible !== false && trace.visible !== 'legendonly';
            check.onchange = () => { edits[i] = check.checked; renderCharts(); };
            label.append(check, trace.name || 'Series ' + (i + 1));
            return label;
        }));
        plot(spec, $('#gallery-plot'), true);
    }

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
            add(changes, '', 'Available in Charts', detailButton('Chart generated', () => {
                state.chartId = turn.id;
                switchView('charts', true);
            }));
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

    function webContext(turn) {
        const reply = document.createElement('section');
        reply.className = 'web-reply';
        const provider = document.createElement('p');
        provider.className = 'web-reply-label';
        const sources = chatWebSources(turn);
        provider.textContent = turn.web.provider ? 'Web context · ' + turn.web.provider : 'Web context';
        reply.append(provider);
        const context = turn.web.context || turn.web.error || (!sources.length && 'No matching sources found.');
        if (context) {
            const summary = document.createElement('p');
            summary.className = 'chat-reply';
            summary.textContent = context;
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
        retry.disabled = workInProgress || !turn.question;
        return [copy, read, helpful, unhelpful, retry];
    }

    function renderChat(scroll = false) {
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
                renderAnswer(turn.result);
            } else {
                const summary = document.createElement('p');
                summary.className = 'chat-reply';
                summary.textContent = turn.summary || turn.result?.summary || 'Cipher could not answer this question.';
                row.append(summary);
            }
            if (turn.web) row.append(webContext(turn));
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
        sessionContext.textContent = '';
        sessionContext.hidden = true;
        renderChat();
        renderSessions();
    }

    let noticeTimer;
    let noticeFade;
    function showNotice(message) {
        if (!message) return;
        const notice = $('#workspace-notice');
        clearTimeout(noticeTimer);
        noticeFade?.cancel();
        notice.textContent = message;
        notice.hidden = false;
        noticeTimer = setTimeout(() => {
            if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
                notice.hidden = true;
                return;
            }
            noticeFade = notice.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
            noticeFade.onfinish = () => { notice.hidden = true; };
        }, 4500);
    }

    function selectSession(id, navigate = true) {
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
        sessionContext.hidden = true;
        if (navigate) switchView('home');
        renderChat(true);
        renderSessions();
        if (navigate) {
            homeThread.focus({ preventScroll: true });
            const chat = chatId(selected);
            if (state.chats[chat]?.unread) saveChat(chat, {unread: false}).catch(error => showNotice(error.message));
        }
    }

    function renderAnswer(result) {
        state.answer = result;
        analysisGrid.classList.remove('hidden');
        metricStrip.innerHTML = (result.tiles || []).slice(0, 5).map(tile => `<article class="metric"><span class="metric-label">${esc(tile.label)}</span><strong class="metric-value">${esc(tile.value)}</strong><span class="metric-note">${esc(tile.note || tile.about || '')}</span></article>`).join('');
        if (!metricStrip.children.length) metricStrip.innerHTML = '<article class="metric"><span class="metric-label">RESULT</span><strong class="metric-value">READY</strong></article>';
        answerSummary.textContent = result.summary || 'Cipher completed this analysis.';
        answerModel.textContent = `${result.model || 'Cipher engine'} / ${result.snapshot_id || 'current workspace'}`;
        plotCaption.textContent = result.caption || 'Computed from the active dataset';
        $('#view-answer-chart').hidden = !chartFor(result);
        renderEvidence(result);
        planOutput.textContent = JSON.stringify(result.plan || {}, null, 2);
        planOutput.hidden = true; togglePlan.textContent = 'Query plan'; togglePlan.setAttribute('aria-expanded', 'false');
        const takeaways = result.takeaways || [];
        takeawaysCard.innerHTML = takeaways.length ? `<h2>What to notice</h2><ul>${takeaways.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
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
            const icon = isDirectory ? '<use href="#icon-workspace"/>' :
                '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>';
            const itemState = isDirectory ? `aria-expanded="${isOpen}"` : node.path === state.activeFile ? 'aria-current="true"' : '';
            return `<div class="workspace-tree-node" style="${depthStyle}">
                <button type="button" class="workspace-tree-item ${isDirectory ? 'workspace-tree-folder' : 'workspace-tree-file'}" role="treeitem" ${itemState} data-path="${esc(node.path)}" data-kind="${esc(node.type)}">
                    ${disclosure}<svg class="tree-icon nav-icon" viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span class="workspace-tree-label">${esc(node.name)}</span>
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

    function renderDatasetSidebar() {
        const list = $('#dataset-sidebar-list');
        const workspace = state.workspace;
        if (!workspace) return;
        list.replaceChildren();
        function group(title, files, empty = '') {
            if (!files.length && !empty) return;
            const section = document.createElement('section');
            section.className = 'dataset-file-group';
            const heading = document.createElement('h3');
            heading.textContent = title;
            section.append(heading);
            for (const file of files) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'session-item dataset-file';
                if (file.path === (workspace.folder_source || workspace.active_file)) button.setAttribute('aria-current', 'true');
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
            if (entry.path !== 'documents') group(entry.name, entry.children);
        }
    }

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

    function renderEditor() {
        const activeFile = state.openFiles.find(file => file.path === state.activeFile);
        editorTabstrip.innerHTML = state.openFiles.map((file, index) => {
            const active = file.path === state.activeFile;
            const tabId = `editor-tab-${index}`;
            return `<div class="editor-tab ${active ? 'active' : ''}">
                <button type="button" class="editor-tab-button" id="${tabId}" role="tab" aria-selected="${active}" aria-controls="editor-panel" tabindex="${active ? '0' : '-1'}" data-path="${esc(file.path)}">${esc(file.name || file.path)}</button>
                <button type="button" class="editor-tab-close" aria-label="Close ${esc(file.name || file.path)}" data-path="${esc(file.path)}">×</button>
            </div>`;
        }).join('');
        editorTabstrip.hidden = !state.openFiles.length;

        if (!activeFile) {
            editorPanel.removeAttribute('aria-labelledby');
            editorPanel.innerHTML = '<div class="editor-empty-state"><p>Select a file to open it in a tab.</p></div>';
            return;
        }

        const tabIndex = state.openFiles.indexOf(activeFile);
        const loadable = activeFile.is_tabular;
        const media = apiBase + '/api/workspace/document-content?path=' + encodeURIComponent(activeFile.path);
        const preview = activeFile.media_type === 'application/pdf'
            ? `<iframe class="editor-document" src="${esc(media)}" title="${esc(activeFile.name)}"></iframe>`
            : activeFile.media_type?.startsWith('image/')
                ? `<img class="editor-image" src="${esc(media)}" alt="${esc(activeFile.name)}">`
                : `<pre class="editor-file-content">${esc(activeFile.content)}</pre>`;
        editorPanel.setAttribute('aria-labelledby', `editor-tab-${tabIndex}`);
        editorPanel.innerHTML = `
            <div class="editor-file-view">
                <div class="editor-file-header">
                    <p>${esc(activeFile.path)}</p>
                    <div class="editor-file-meta"><span>${esc(activeFile.extension || 'FILE')}</span><span>${esc(activeFile.size_formatted)}</span>${activeFile.lines_count ? `<span>${esc(activeFile.lines_count)} lines</span>` : ''}</div>
                </div>
                ${preview}
                ${loadable ? '<div class="file-actions"><button type="button" class="file-action-button" id="load-workspace-file">USE AS ACTIVE DATASET</button></div>' : ''}
            </div>`;
        const loadButton = $('#load-workspace-file');
        if (loadButton) loadButton.addEventListener('click', () => loadWorkspaceDataset(activeFile.path));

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
        (editorTabstrip.querySelector('[aria-selected="true"]') || $('#add-workspace-document')).focus();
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
        const score = state.status.quality_score;
        const status = state.status.validation_status || 'unvalidated';
        const scope = state.status.table_name ? state.status.table_name + ' · ' : '';
        setStatus(scope + (score == null ? status : status + ' · ' + score + '% complete'));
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
            <div class="flow-stage" tabindex="0" aria-label="Pipeline canvas">
                <div class="flow-world"></div>
                <div class="flow-tools">
                    <button data-cmd="undo" aria-label="Undo">${icon('undo')}</button>
                    <button data-cmd="redo" aria-label="Redo">${icon('redo')}</button>
                    <button data-cmd="out" aria-label="Zoom out">−</button>
                    <button data-cmd="reset" aria-label="Reset zoom">100%</button>
                    <button data-cmd="in" aria-label="Zoom in">+</button>
                    <button data-cmd="fit" aria-label="Fit pipeline">${icon('fit')}</button>
                    <button data-cmd="arrange" aria-label="Arrange steps">${icon('arrange')}</button>
                </div>
                <div class="flow-message" role="status"></div>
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
        function transform() {
            world.style.transform = 'translate('+offset[0]+'px,'+offset[1]+'px) scale('+scale+')';
            stage.style.backgroundPosition = offset.map(n=>n+'px').join(' ');
            stage.style.backgroundSize = 22*scale+'px '+22*scale+'px';
            find('[data-cmd=reset]').textContent = Math.round(scale*100)+'%';
        }
        function fit() {
            const xs = doc.layout.map(p=>p[0]), ys = doc.layout.map(p=>p[1]);
            const left = Math.min(...xs), top = Math.min(...ys);
            const width = Math.max(...xs)-left+190, height = Math.max(...ys)-top+88;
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
        function draw() {
            const nodes = [{op:'source'},...doc.actions];
            const markup = [], wires = [];
            nodes.forEach((a,i)=>{
                const [x,y] = doc.layout[i];
                const hint = i ? [a.column,a.other,a.name,a.table,a.x,a.y,a.value,a.uri,a.query,a.columns?.join?.(', ')].filter(v=>v!=null && v!=='').join(' · ') : doc.table;
                markup.push('<button class="flow-node" data-index="'+i+'" aria-pressed="'+(selected===i)+'" style="left:'+x+'px;top:'+y+'px">'+
                    '<span>'+glyph(a.op)+(i ? String(i).padStart(2,'0')+' / '+(tools[a.op]?.[1] || 'Studio') : 'Input')+'</span>'+
                    '<b>'+esc(i ? label(a.op) : 'Dataset')+'</b><small>'+esc(hint || (i ? tools[a.op]?.[2].length ? 'Configure step' : 'All columns' : 'Choose table'))+'</small></button>');
                const end = doc.layout[i+1];
                if (end) {
                    const dx = Math.max(50,Math.abs(end[0]-x-190)*.45);
                    wires.push('<path d="M'+(x+190)+' '+(y+44)+' C'+(x+190+dx)+' '+(y+44)+' '+(end[0]-dx)+' '+(end[1]+44)+' '+end[0]+' '+(end[1]+44)+'"/>');
                }
                if (!terminal(a.op)) {
                    const px = end ? (x+190+end[0])/2 : x+220;
                    const py = end ? (y+end[1])/2+44 : y+44;
                    markup.push('<button class="flow-add" aria-label="Insert after step '+i+'" data-after="'+i+'" style="left:'+px+'px;top:'+py+'px">+</button>');
                }
            });
            world.innerHTML = '<svg class="flow-wires" aria-hidden="true">'+wires.join('')+'</svg>'+markup.join('');
            find('[data-cmd=undo]').disabled = !past.length;
            find('[data-cmd=redo]').disabled = !future.length;
            find('#flow-save').textContent = snapshot() === saved && doc.id ? 'Saved' : 'Save';
        }
        function library(show) {
            fields.hidden = show;
            find('.flow-palette').hidden = !show;
            find('#flow-library').setAttribute('aria-pressed',show);
            find('#flow-settings').setAttribute('aria-pressed',!show);
        }
        function palette() {
            const search = find('input[type=search]').value.trim().toLowerCase();
            let html = '', group;
            for (const [op,[name,section]] of Object.entries(tools)) {
                if (!(name+' '+section+' '+op).toLowerCase().includes(search)) continue;
                if (group !== section) html += '<h3>'+(group=section)+'</h3>';
                html += '<button draggable="true" data-tool-op="'+op+'">'+glyph(op)+name+'<span>+</span></button>';
            }
            find('.flow-list').innerHTML = html || 'No matching tools';
        }
        function add(op,position) {
            if (!Object.hasOwn(tools,op)) return;
            if (doc.actions.length>=24) return showNotice('A pipeline can contain up to 24 steps.');
            const last = doc.actions.length, output = terminal(doc.actions.at(-1)?.op);
            if (terminal(op) && output) return showNotice('Remove the current output before adding another.');
            checkpoint();
            const index = terminal(op) ? last : Math.min(selected,last-Number(output));
            const [x,y] = doc.layout[index];
            if (!position) for (const p of doc.layout.slice(index+1)) p[0]+=244;
            doc.layout.splice(index+1,0,position || [x+244,y]);
            const action = {op};
            for (const key of tools[op][2]) action[key] = {strategy:'mean',descending:false,kind:'inner',columns:[],query:'SELECT * FROM active_table'}[key] ?? '';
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
            controls.innerHTML = '<button data-move="-1">Earlier</button><button data-move="1">Later</button><button data-remove>Remove</button><button id="flow-preview">Run to here</button>';
            fields.append(controls);
            for (const button of controls.querySelectorAll('[data-move]')) {
                const target = selected-1+Number(button.dataset.move);
                button.disabled = !doc.actions[target] || terminal(action.op) || terminal(doc.actions[target]?.op);
                button.onclick = ()=>{
                    checkpoint();
                    doc.actions[selected-1] = doc.actions[target];
                    doc.actions[target] = action;
                    selected = target+1;
                    draw(); inspect();
                };
            }
            find('[data-remove]').onclick = ()=>{
                checkpoint();
                doc.actions.splice(selected-1,1);
                doc.layout.splice(selected--,1);
                draw(); library(true);
            };
            find('#flow-preview').onclick = ()=>execute(false,selected);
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
            find('input[type=search]').value=''; palette();
            message.textContent = 'Drag to pan · Scroll to zoom · Add tools from the right';
            library(true); draw(); fit();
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
                    const result = await runWorkspaceJob('/api/jobs/studio-project',{action:'run',table:doc.table,actions});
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
            open.value = doc.id;
            if (snapshot()!==saved && !window.confirm('Discard unsaved pipeline changes?')) return;
            guard(async()=>start(id ? await api('POST',endpoint,{action:'open',id}) : null,doc.table));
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
        find('input[type=search]').oninput = palette;
        find('.flow-list').onclick = e=>add(e.target.closest('[data-tool-op]')?.dataset.toolOp);
        find('.flow-list').ondragstart = e=>e.dataTransfer.setData('application/x-cipher-step',e.target.dataset.toolOp);
        stage.ondragover = e=>e.preventDefault();
        stage.ondrop = e=>{
            e.preventDefault();
            const rect=stage.getBoundingClientRect();
            add(e.dataTransfer.getData('application/x-cipher-step'),[(e.clientX-rect.left-offset[0])/scale-95,(e.clientY-rect.top-offset[1])/scale-44]);
        };
        find('.flow-tools').onclick = e=>{
            const cmd=e.target.closest('button')?.dataset.cmd;
            if (cmd==='fit') fit();
            if (cmd==='arrange') { checkpoint(); arrange(); draw(); fit(); }
            if (cmd==='undo') restore(past,future);
            if (cmd==='redo') restore(future,past);
            if (['in','out','reset'].includes(cmd)) zoom(cmd==='reset'?1:scale*(cmd==='in'?1.2:1/1.2));
        };
        stage.onwheel = e=>{
            e.preventDefault();
            const r=stage.getBoundingClientRect();
            zoom(scale*Math.exp(-e.deltaY*.0015),e.clientX-r.left,e.clientY-r.top);
        };
        stage.onpointerdown = e=>{
            if (!doc || e.button!==0 || e.target.closest('.flow-tools')) return;
            const plus=e.target.closest('[data-after]');
            if (plus) { selected=Number(plus.dataset.after); library(true); draw(); return; }
            const node=e.target.closest('.flow-node');
            const index=node ? Number(node.dataset.index) : null;
            drag={index,x:e.clientX,y:e.clientY,origin:[...(node?doc.layout[index]:offset)]};
            stage.setPointerCapture(e.pointerId);
        };
        stage.onpointermove = e=>{
            if (!drag || !stage.hasPointerCapture(e.pointerId)) return;
            const {x,y,index,origin}=drag, dx=e.clientX-x, dy=e.clientY-y;
            if (!drag.moved && Math.hypot(dx,dy)<4) return;
            if (index===null) { offset=[origin[0]+dx,origin[1]+dy]; transform(); }
            else {
                if (!drag.moved) checkpoint();
                doc.layout[index]=[origin[0]+dx/scale,origin[1]+dy/scale];
                draw();
            }
            drag.moved=true;
        };
        stage.onpointerup = ()=>{
            if (drag && !drag.moved) {
                if (drag.index===null) library(true);
                else {selected=drag.index; draw(); inspect();}
            }
            drag=null;
        };
        stage.onpointercancel = ()=>{drag=null;};
        world.onclick = e=>{
            if (e.detail) return;
            const node=e.target.closest('[data-index],[data-after]');
            if (!node) return;
            selected=Number(node.dataset.index ?? node.dataset.after);
            draw(); node.dataset.index ? inspect() : library(true);
        };
        palette();
        return {sync(overview) {
            tables=overview.tables;
            if (!doc) { start(null,overview.table); root.inert=false; }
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
        pipelines: {preview: 'Preview source', action: 'Run workflow', output: 'Workflow runs',
            prompt: 'Describe the steps you want to run', presets: ['Describe the active dataset using descriptive statistics.', 'Clean the dataset and summarize missing values.']},
        explore: {preview: 'Preview columns', action: 'Explore data', output: 'Exploration reports',
            prompt: 'What would you like to investigate?', presets: ['Call describe_dataset and summarize the descriptive statistics.', 'Show the pattern of missing values.']},
        data: {preview: 'Preview source', action: 'Run analysis', output: 'Analysis results',
            prompt: 'Describe an analysis or enter automl followed by a target column', presets: ['Count the rows and return the count in a table.', 'Summarize the numeric columns in a table.', 'mlflow runs', 'mlflow models']},
        sql: {preview: 'View database schema', action: 'Query database', output: 'Query results',
            prompt: 'Ask a question about these tables', presets: ['Count the rows in the first table and return the count.', 'Return five rows from the first table.']},
    };
    let studioLoaded = false;
    let studioLoading = false;
    const studioChooser = $('#studio-views');
    const studioDashboards = new Map();
    function studioTable(table) {
        const wrap = document.createElement('div');
        wrap.className = 'studio-table-scroll';
        wrap.tabIndex = 0;
        wrap.setAttribute('role', 'region');
        wrap.setAttribute('aria-label', 'Data table');
        wrap.innerHTML = '<table><thead><tr>' + table.columns.map(c => '<th>' + esc(String(c)) + '</th>').join('') +
            '</tr></thead><tbody>' + table.data.map(row => '<tr>' + row.map(v => '<td>' +
                esc(String(v ?? '—')) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        return wrap;
    }

    function renderStudioResult(output, question, result) {
        const article = document.createElement('article');
        article.className = 'studio-result';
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
        panel.querySelector('.studio-request').append(details);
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

    function createStudioDashboard(view, runtime) {
        const design = studioDesign[view.id];
        const panel = document.createElement('section');
        panel.id = 'native-studio-' + view.id;
        panel.className = 'studio-dashboard';
        panel.hidden = true;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', panel.id + '-tab');
        panel.innerHTML = `<form class="studio-request" aria-labelledby="${panel.id}-request">
            <h2 id="${panel.id}-request">${{pipelines: 'Workflow editor', explore: 'Field explorer', data: 'Analysis editor', sql: 'Query editor'}[view.id]}</h2>
            <div class="studio-source">
                <label>Data source<select class="source"><option value="sample">Studio sample</option>
                    <option value="active">Active Cipher table</option></select></label>
                <p class="input-info" role="status"></p>
                <details class="source-preview" hidden><summary>${design.preview}</summary><div class="preview-content"></div></details>
            </div>
            <div class="studio-prompt">
                <label>${view.id === 'sql' ? 'Query instructions' : 'Instructions'}<textarea required maxlength="4000" rows="5" placeholder="${design.prompt}"></textarea></label>
            </div>
            <div class="studio-actions">
                <button class="button primary submit" type="submit">${design.action}</button>
                <p class="run-state" role="status"></p>
            </div>
            <div class="studio-options">
                <details><summary>Example requests</summary><div class="studio-presets"></div></details>
                <details><summary>Model settings</summary>
                    <div class="studio-model">
                        <label>Provider<select class="provider"><option>Ollama</option><option>OpenAI</option><option>NVIDIA</option></select></label>
                        <label>Model<input class="model" required maxlength="128" value="qwen3:4b"></label>
                        <label class="key-label" hidden><span class="key-provider">API key</span><input type="password" class="key" autocomplete="off"></label>
                    </div>
                </details>
            </div>
            </form>
            <section class="studio-output" aria-labelledby="${panel.id}-output">
                <h2 id="${panel.id}-output">${design.output}</h2>
                <p class="studio-empty">Run a request to see results here.</p>
                <div class="results"></div>
            </section>`;
        $('#studio-dashboards').append(panel);
        const find = selector => panel.querySelector(selector);
        const stageWorkflow = view.id === 'pipelines' ? studioProjects(panel, (name, result) => {
            renderStudioResult(find('.results'), name, result);
            find('.studio-empty').hidden = true;
        }) : null;
        if (view.id === 'pipelines') {
            const legacy = document.createElement('details');
            legacy.innerHTML = `<summary>Import legacy project data</summary>
                <label>Manifest in the open folder <input class="legacy-manifest" placeholder="project/manifest.json"></label>
                <button class="button" type="button">Import manifest</button>
                <p role="status"></p>`;
            find('.studio-request').append(legacy);
            const button = legacy.querySelector('button');
            const status = legacy.querySelector('[role=status]');
            button.onclick = async () => {
                const path = legacy.querySelector('input').value.trim().replaceAll('\\', '/').replace(/^folder\//, '');
                if (!path) { status.textContent = 'Enter the manifest path'; return; }
                button.disabled = true;
                try {
                    const result = await runWorkspaceJob('/api/jobs/studio-legacy', {path:'folder/'+path});
                    renderStudioResult(find('.results'), 'Legacy project import', result);
                    find('.studio-empty').hidden = true;
                    find('.source').value = 'active';
                    await preview();
                    status.textContent = result.text;
                } catch (error) { status.textContent = error.message; }
                finally { button.disabled = false; }
            };
        }
        const inputInfo = find('.input-info');
        const disclosure = find('.source-preview');
        disclosure.open = true;
        if (view.id === 'pipelines') {
            const canvas = document.createElement('button');
            canvas.type = 'button';
            canvas.className = 'workflow-link';
            canvas.textContent = 'Open active pipeline canvas →';
            canvas.onclick = () => switchView('pipelines', true);
            find('.studio-source').append(canvas);
        }
        const previewContent = find('.preview-content');
        const submit = find('.submit');
        let revision = 0, hasInput = false, busy = false;
        const updateButton = () => { submit.disabled = !runtime.ready || busy || !hasInput; };
        async function preview() {
            const current = ++revision;
            hasInput = false;
            updateButton();
            inputInfo.textContent = 'Loading input…';
            disclosure.hidden = true;
            previewContent.replaceChildren();
            try {
                const input = await api('GET', '/api/studio/input?view=' + view.id + '&use_active=' + (find('.source').value === 'active'));
                if (revision !== current) return;
                const name = document.createElement('strong');
                name.textContent = input.name;
                inputInfo.replaceChildren(name, ' · ' + fmt(input.rows) + ' rows · ' + fmt(input.columns.length) + ' columns' +
                    (view.id === 'explore' ? ' · ' + fmt(input.missing) + ' missing values' : ''));
                if (view.id === 'sql') {
                    const schema = document.createElement('div');
                    schema.className = 'studio-shortcuts';
                    for (const table of input.tables) {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'workflow-link';
                        button.textContent = table;
                        button.onclick = () => {
                            find('textarea').value = 'Return five rows from the table "' + table + '".';
                            find('textarea').focus();
                        };
                        schema.append(button);
                    }
                    previewContent.append(schema);
                } else if (view.id === 'explore') {
                    previewContent.append(studioTable({columns: ['Field', 'Type', 'Missing'],
                        data: input.fields.map(field => [field.name, field.type, field.missing])}));
                    const field = document.createElement('select');
                    field.setAttribute('aria-label', 'Sample distribution field');
                    field.replaceChildren(...input.preview.columns.map((name, index) => new Option(name, index)));
                    const distribution = document.createElement('div');
                    const draw = () => {
                        const counts = new Map();
                        for (const row of input.preview.data) {
                            const value = String(row[Number(field.value)] ?? 'Missing');
                            counts.set(value, (counts.get(value) || 0) + 1);
                        }
                        distribution.replaceChildren(studioTable({columns: ['Sample value', 'Count'],
                            data: [...counts].sort((a, b) => b[1] - a[1])}));
                    };
                    field.onchange = draw;
                    draw();
                    previewContent.append(field, distribution);
                }
                if (view.id !== 'explore') previewContent.append(studioTable(input.preview));
                disclosure.hidden = false;
                hasInput = true;
            } catch (error) { if (revision === current) inputInfo.textContent = error.message; }
            updateButton();
        }
        find('.source').onchange = preview;
        if (view.id === 'sql') {
            const label = document.createElement('label');
            label.className = 'sql-chart-option';
            label.innerHTML = '<input type="checkbox" class="with-chart"> Include a chart in the answer';
            find('.studio-prompt').append(label);
        }
        if (view.id === 'pipelines') {
            const builder = document.createElement('div');
            builder.className = 'studio-shortcuts';
            builder.setAttribute('role', 'group');
            builder.setAttribute('aria-label', 'Append workflow steps');
            for (const [name, instruction] of Object.entries({
                Profile: 'Profile the active dataset.', Clean: 'Clean missing and duplicate values.',
                Transform: 'Transform the data and summarize the changes.', Chart: 'Visualize the result.'
            })) {
                const step = document.createElement('button');
                step.type = 'button';
                step.className = 'workflow-link';
                step.textContent = '+ ' + name;
                step.onclick = () => {
                    const editor = find('textarea');
                    editor.value = [editor.value.trimEnd(), instruction].filter(Boolean).join('\n');
                    editor.focus();
                };
                builder.append(step);
            }
            find('.studio-prompt').append(builder);
        }
        find('.provider').onchange = () => {
            const provider = find('.provider').value;
            find('.key-label').hidden = provider === 'Ollama';
            find('.key-provider').textContent = provider + ' API key';
            find('.key').value = '';
            find('.model').value = {Ollama: 'qwen3:4b', OpenAI: 'gpt-4o-mini',
                NVIDIA: 'nvidia/nemotron-3-ultra-550b-a55b'}[provider];
        };
        find('.model').addEventListener('invalid', event => { event.target.closest('details').open = true; });
        for (const prompt of design.presets) {
            const chip = document.createElement('button');
            chip.className = 'workflow-link';
            chip.type = 'button';
            chip.textContent = prompt;
            chip.onclick = () => { find('.studio-prompt textarea').value = prompt; find('.studio-prompt textarea').focus(); };
            find('.studio-presets').append(chip);
        }
        find('form').onsubmit = async event => {
            event.preventDefault();
            if (!runtime.ready || !hasInput || busy) return;
            busy = true;
            updateButton();
            const question = find('textarea').value.trim();
            const status = find('.run-state');
            status.textContent = 'Running…';
            try {
                const result = await runWorkspaceJob('/api/jobs/studio', {view: view.id, question,
                    provider: find('.provider').value, model: find('.model').value.trim(),
                    key: find('.provider').value !== 'Ollama' ? find('.key').value || null : null,
                    charts: Boolean(find('.with-chart')?.checked), use_active: find('.source').value === 'active'});
                renderStudioResult(find('.results'), question, result);
                if (find('.source').value === 'active') stageWorkflow?.(result);
                find('.studio-empty').hidden = true;
                status.textContent = 'Complete';
            } catch (error) { status.textContent = error.message; }
            finally { busy = false; updateButton(); }
        };
        studioDashboards.set(view.id, {panel, preview});
    }

    function showStudioDashboard() {
        const tab = studioChooser.querySelector('[aria-selected="true"]');
        if (!tab) return;
        const {panel, preview} = studioDashboards.get(tab.dataset.studio);
        preview();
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
        revision: 0, source: null, table: '', columns: [], rows: [], visible: [], selected: null,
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
        return dataView.layout.widths[col] ?? Math.max(120, Math.min(260, dataView.columns[col].length * 8 + 44));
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
            button.textContent = columnLetter(index) + ' · ' + column;
            const menu = document.createElement('button');
            menu.className = 'column-options';
            menu.textContent = dataView.filters.has(index) ? '●' : '⋯';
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
        applySheetLayout();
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
        const sizes = [scaleSheetSize(58), ...columns.map((_, index) => scaleSheetSize(sheetColumnWidth(index)))];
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
    }

    function updateSheetStatus() {
        const { rows, visible, edits, complete, loading } = dataView;
        $('#data-state').textContent = loading ? 'Loading rows · ' + fmt(rows.length) + ' loaded'
            : fmt(visible.length) + (dataView.search ? ' matching rows' : ' rows')
              + (edits.size ? ' · ' + fmt(edits.size) + (dataView.dirty ? ' edited cells · CSV draft' : ' edited cells · CSV saved') : '');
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
        $('#selection-info').textContent = range ? (range.bottom - range.top + 1) + ' rows × ' + (range.right - range.left + 1) + ' columns' : '';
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
            table: tableName, columns: [], rows: [], visible: [], edits: new Map(), undo: [], redo: [],
            selected: null, anchor: null, layoutKey, layout: readSheetLayout(layoutKey), rowOffsets: null,
            sort: null, search: '', filters: new Map(), dirty: false, loading: !!tableName, complete: false,
        });
        const analyze = $('#analyze-table');
        analyze.disabled = !tableName || tableName === state.status?.table_name;
        analyze.textContent = tableName && analyze.disabled ? 'Active for analysis' : 'Analyze this table';
        $('#data-search').value = '';
        sheet.replaceChildren();
        sheet.removeAttribute('aria-activedescendant');
        sheet.setAttribute('aria-rowcount', '0');
        sheet.setAttribute('aria-colcount', '0');
        syncSheetValue();
        updateSheetStatus();
        if (!tableName) return;
        const params = new URLSearchParams({ table_name: tableName, page_size: 500 });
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
                const text = String(sheetCell(dataView.visible[row], col) ?? '');
                values.push(/[\t\r\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text);
            }
            lines.push(values.join('\t'));
        }
        return lines.join('\r\n');
    }

    function parseSheetClipboard(text) {
        const rows = [[]];
        const field = /"(?:[^"]|"")*"(?=\t|\r|\n|$)|[^\t\r\n]*/y;
        let offset = 0;
        while (offset <= text.length) {
            field.lastIndex = offset;
            const value = field.exec(text)[0];
            rows.at(-1).push(value.startsWith('"') && value.endsWith('"') && value.length > 1
                ? value.slice(1, -1).replaceAll('""', '"') : value);
            offset = field.lastIndex;
            if (offset === text.length) break;
            if (text[offset] === '\t') { offset++; continue; }
            offset += text.startsWith('\r\n', offset) ? 2 : 1;
            if (offset < text.length) rows.push([]);
            else break;
        }
        return rows;
    }

    function pasteSheetSelection(text) {
        const { visible, columns } = dataView;
        const { top, left } = sheetRange();
        const rows = parseSheetClipboard(text);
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
        fields.replaceChildren();
        options.replaceChildren();
        (state.status.profile?.tables || [state.status.table_name]).filter(Boolean).forEach(table => {
            options.add(new Option(table, table));
        });
        const signature = status => JSON.stringify([status?.source_paths, status?.snapshot_id, status?.table_name, status?.profile?.tables]);
        const keepSheet = signature(source) === dataView.signature && [...options.options].some(option => option.value === dataView.table);
        options.value = keepSheet ? dataView.table : state.status.table_name || '';
        dataView.signature = signature(source);
        if (!keepSheet) fetchTable();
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

    function showProfilePage(name) {
        const previous = profilePages.find(page => !page.hidden)?.dataset.profilePage;
        const target = profilePages.find(page => page.dataset.profilePage === name);
        if (!target) return;
        for (const page of profilePages) page.hidden = page !== target;
        const returnButton = name === 'main' && previous !== 'main'
            ? target.querySelector(`[data-profile-open="${previous}"]`) : null;
        (returnButton || target.querySelector('button')).focus({ preventScroll: true });
    }

    function openProfileMenu(page = 'main') {
        profileMenu.hidden = false;
        profileMenu.inert = false;
        profileButton.setAttribute('aria-expanded', 'true');
        showProfilePage(page);
    }

    const quotaMeter = $('#token-meter');
    const quotaPanel = $('#quota-panel');
    const quotaLimit = $('#quota-limit');
    let quotaSnapshot, quotaTimer;

    function updateQuotaLabel({used, limit, day}) {
        clearTimeout(quotaTimer);
        const reset = new Date(day + 'T00:00:00');
        reset.setHours(24, 0, 0, 0);
        const left = reset.getTime() - Date.now();
        const minutes = Math.max(0, Math.ceil(left / 60000));
        const countdown = minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm';
        const remaining = Math.max(0, 100 * (limit - used) / limit);
        const percentLeft = remaining > 0 && remaining < 1 ? '<1' : Math.floor(remaining);
        const label = percentLeft + '% remaining · Resets in ' + countdown;
        quotaMeter.setAttribute('aria-label', label + '. Edit token quota');
        $('#quota-label').textContent = label;
        $('.quota-caption').textContent = 'Chat tokens · ' + percentLeft + '% left';
        quotaTimer = minutes <= 1
            ? setTimeout(refreshQuota, Math.max(1000, left))
            : setTimeout(() => updateQuotaLabel(quotaSnapshot), left % 60000 || 60000);
    }

    function renderQuota(quota) {
        const {used, limit, day} = quota;
        quotaMeter.hidden = false;
        updateQuotaLabel(quota);
        $('#quota-arc').setAttribute('stroke-dashoffset', Math.min(100, 100 * used / limit));
        $('#quota-total').textContent = used.toLocaleString() + ' / ' + limit.toLocaleString() + ' used';
        if (!quotaPanel.matches(':popover-open')) quotaLimit.value = limit;
        if (used >= limit && quotaSnapshot?.day === day && quotaSnapshot.used < quotaSnapshot.limit) {
            showNotice('Daily chat token budget reached. You can keep chatting.');
        }
        quotaSnapshot = quota;
    }

    async function refreshQuota() {
        if (!workspaceReady) return;
        try { renderQuota(await api('GET', '/api/token-quota')); }
        catch {
            quotaMeter.hidden = true;
            clearTimeout(quotaTimer);
            quotaTimer = setTimeout(refreshQuota, 60000);
        }
    }
    window.addEventListener('focus', refreshQuota);
    quotaPanel.addEventListener('beforetoggle', event => {
        if (event.newState === 'open') quotaLimit.value = quotaSnapshot.limit;
    });
    quotaPanel.addEventListener('submit', async event => {
        event.preventDefault();
        try {
            const quota = await api('PUT', '/api/token-quota', {limit: quotaLimit.valueAsNumber});
            quotaPanel.hidePopover();
            renderQuota(quota);
            quotaMeter.focus();
        } catch (error) { showNotice(error.message); }
    });

    function renderProfileName(displayName) {
        const name = typeof displayName === 'string' ? displayName.trim() : '';
        greetingName = firstName(name || currentAccount?.name || '');
        const label = name || 'Workspace owner';
        const initials = label.split('@', 1)[0].split(/[\s._-]+/u)
            .map(part => part.toLocaleUpperCase().match(/[\p{L}\p{N}]\p{M}*/u)?.[0]).filter(Boolean);
        $('#profile-initials').textContent = (initials.length > 1 ? initials[0] + initials.at(-1) : initials[0]) || 'WO';
        $('#profile-menu-name').textContent = label;
        $('#sidebar-account-name').textContent = label;
        profileNameInput.value = name;
    }
    let activeJob = null;

    async function runWorkspaceJob(endpoint, body) {
        if (activeJob) throw new Error('Wait for the current job.');
        const panel = $('#background-job');
        const cancel = $('#cancel-background-job');
        const status = $('#background-job-status');
        activeJob = { id: null };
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

    function webSearchEnabled() { return webButton.getAttribute('aria-pressed') === 'true'; }

    function setWebSearch(enabled) {
        webButton.setAttribute('aria-pressed', String(enabled));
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

    async function submitQuestion(question, retry = null) {
        const value = question.trim();
        if (!value || !workspaceReady || workInProgress) return;
        if (!retry && !conversationId && !state.selectedSession) showRunDetails = true;
        const search = retry ? Boolean(retry.web) : webSearchEnabled();
        stopReading();
        workInProgress = true;
        sendPrompt.disabled = newChatButton.disabled = headerNewChat.disabled = true;
        attachButton.disabled = runDetailsAttach.disabled = webButton.disabled = true;
        if (attachmentMenu.matches(':popover-open')) attachmentMenu.hidePopover();
        renderDraftAttachments();
        state.selectedSession = null;
        pendingQuestion = value;
        pendingRetry = retry;
        sessionContext.textContent = retry ? 'Retrying this answer…' :
            search ? 'Analyzing with web context…' : 'Analyzing dataset…';
        sessionContext.hidden = false;
        renderChat(true);
        showLoading();
        try {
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
                    question: value, conversation_id: conversationId, ...options, web_search: search,
                });
                draftAttachments.length = 0;
            }
            await loadSessions();
            const latest = state.sessions.find(turn => turn.id === result.id);
            if (!latest) throw new Error('Reload Home to recover the saved answer.');
            if (result.ok && latest.result) latest.result = result;
            runDetailsTurn = null;
            selectSession(latest.id, false);
        } catch (error) {
            if (retry) {
                selectSession(retry.id, false);
                showNotice(error.message);
            } else {
                if (!promptInput.value) promptInput.value = value;
                sessionContext.textContent = error.message;
                renderChat(true);
            }
        } finally {
            workInProgress = false;
            refreshQuota();
            sendPrompt.disabled = newChatButton.disabled = headerNewChat.disabled = webButton.disabled = false;
            attachButton.disabled = runDetailsAttach.disabled = false;
            $$('[data-retry-answer]').forEach(button => { button.disabled = false; });
            renderDraftAttachments();
            hideLoading();
        }
    }

    themeOptions.forEach(option => option.addEventListener('click', async () => {
        const theme = option.dataset.themeOption;
        saveTheme(theme);
        if (!workspaceReady) return;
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
    $('#data-save').addEventListener('click', () => {
        if (!dataView.complete) return;
        const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
        const records = [dataView.columns.map(quote).join(',') + '\r\n'];
        const order = dataView.sort && !dataView.search ? dataView.visible : dataView.rows.keys();
        for (const row of order)
            records.push(dataView.columns.map((_, col) => quote(sheetCell(row, col))).join(',') + '\r\n');
        const href = URL.createObjectURL(new Blob(records, { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = href;
        link.download = dataView.table + (dataView.edits.size ? '-edited' : '') + '.csv';
        link.click();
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
    function dismissCompactSidebar() {
        if (!compactSidebarOpen) return;
        compactSidebarOpen = false;
        updateContextSidebar();
    }
    const workbench = $('.workbench');
    workbench.addEventListener('pointerdown', dismissCompactSidebar);
    workbench.addEventListener('focusin', dismissCompactSidebar);
    $('#chart-select').addEventListener('change', event => {
        state.chartId = event.target.value;
        renderCharts();
    });
    $('#view-answer-chart').addEventListener('click', () => {
        state.chartId = state.answer?.id;
        switchView('charts', true);
    });
    $('#open-chart-analysis').addEventListener('click', () => selectSession(state.chartId));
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
        if (event.key !== 'Escape' || $('dialog[open]')) return;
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
            if (profilePages[0].hidden) showProfilePage('main');
            else {
                closeMenus();
                profileButton.focus({ preventScroll: true });
            }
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
        if (compactSidebarOpen) {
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
            setWebSearch(false);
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
    profileMenu.addEventListener('click', event => {
        const button = event.target.closest('[data-profile-open]');
        if (button) showProfilePage(button.dataset.profileOpen);
    });
    profileNameForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (profileNameSave.disabled) return;
        profileNameSave.disabled = profileNameInput.readOnly = true;
        try {
            const preferences = await api('PUT', '/api/preferences', {display_name: profileNameInput.value});
            renderProfileName(preferences.display_name);
            showNotice('Display name saved.');
        } catch (error) {
            showNotice(error.message);
        } finally {
            profileNameSave.disabled = profileNameInput.readOnly = false;
        }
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
        if (!workspaceReady || workInProgress || !promptInput.value.trim()) return;
        const question = promptInput.value;
        promptInput.value = '';
        promptInput.focus({ preventScroll: true });
        submitQuestion(question);
    });
    togglePlan.addEventListener('click', () => { const visible = planOutput.hidden; planOutput.hidden = !visible; togglePlan.textContent = visible ? 'Hide plan' : 'Query plan'; togglePlan.setAttribute('aria-expanded', String(visible)); });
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
        body.append('options', JSON.stringify(options));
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

    async function renderSavedAnalyses() {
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
        }
    }

    let joinFields = [];
    let checkedJoin = null;

    function updateJoinKeys(side) {
        const table = $('#join-' + side).value;
        optionsFor($('#join-' + side + '-key'), joinFields.filter(field => field.table === table)
            .map(field => [field.name, field.name]), 'Select a key');
    }

    async function openAnalysisTool(tool) {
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
                await renderSavedAnalyses();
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
    $('#list-storage').addEventListener('click', showStorage);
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
                run: () => openProfileMenu('settings')},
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
            const {enabled, account, method} = await api('GET', '/api/auth/session');
            accountMode = enabled;
            currentAccount = account;
            passwordOnly = method === 'password';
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
        highlightObserver.observe(viewTabs);
        sidebarTabButtons.forEach(tab => highlightObserver.observe(tab));
        requestAnimationFrame(() => appShell.classList.add('motion-ready'));
        try {
            if (!await prepareAccount()) return;
            await refreshStatus();
            workspaceReady = true;
            refreshQuota();
            if (state.view === 'datasets') openData();
            if (state.view === 'pipelines') loadPipeline();
            if (state.view === 'studio') loadStudio();
            const [preferences] = await Promise.all([api('GET', '/api/preferences'), loadSessions(), loadWorkspace()]);
            if (preferences.theme) saveTheme(preferences.theme);
            renderProfileName(preferences.display_name);
            profileNameInput.disabled = profileNameSave.disabled = false;
            const requestedChat = new URLSearchParams(window.location.search).get('chat');
            // Only an explicit "Open in new window" link should restore a chat.
            if (!requestedChat) return;
            const latest = [...state.sessions].reverse().find(turn => chatId(turn) === requestedChat);
            if (latest) {
                selectSession(latest.id, false);
                if (state.chats[requestedChat]?.unread) {
                    saveChat(requestedChat, {unread: false}).catch(error => showNotice(error.message));
                }
            } else showNotice('This chat is no longer available.');
        }
        catch (error) {
            setStatus('Offline');
            showNotice(`Cipher could not reach the local API: ${error.message}`);
        }
        finally {
            hideLoading();
            setLaunchHeadline();
        }
    }());
});
