const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const { outputFiles: [{ text: bundle }] } = buildSync({
    absWorkingDir: root,
    stdin: {
        contents: `export { default as NoteWidthManager } from './src/note/noteWidthManager';
                  export { default as SettingsManager } from './src/settings/settingsManager';
                  export { default as SettingsTab } from './src/settings/settingsTab';`,
        resolveDir: root,
    },
    bundle: true,
    external: ['obsidian'],
    format: 'cjs',
    platform: 'node',
    write: false,
});

function fixture(data = {}) {
    class MarkdownView {
        constructor(path, width) {
            this.file = { path };
            const values = new Map();
            const editor = {
                clientWidth: width,
                ownerDocument: doc,
                style: {
                    setProperty: (key, value) => values.set(key, value),
                    removeProperty: key => values.delete(key),
                },
            };
            const attributes = new Map();
            this.values = values;
            this.editor = editor;
            this.containerEl = {
                clientWidth: width, ownerDocument: doc,
                getAttribute: key => attributes.get(key),
                setAttribute: (key, value) => attributes.set(key, value),
                removeAttribute: key => attributes.delete(key),
                querySelector: () => editor,
                setCssProps: () => {},
            };
        }

        getMode() { return this.mode ?? 'source'; }
        get width() { return this.values.get('--file-line-width'); }
    }

    const observed = new Map();
    class ResizeObserver {
        constructor(callback) { this.callback = callback; }
        observe(el) {
            if (!observed.has(el)) observed.set(el, new Set());
            observed.get(el).add(this.callback);
        }
        disconnect() {
            for (const [el, callbacks] of observed) {
                callbacks.delete(this.callback);
                if (!callbacks.size) observed.delete(el);
            }
        }
    }

    const frames = new Map();
    const applyRecords = [];
    let nextFrame = 0;
    const window = {
        ResizeObserver,
        innerWidth: 1300,
        screen: { availWidth: 1300, width: 1450 },
        getComputedStyle: () => ({ fontSize: '16px', fontFamily: 'sans-serif' }),
        requestAnimationFrame(fn) { frames.set(++nextFrame, fn); return nextFrame; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    window.createEl = () => ({
        getContext: () => ({ measureText: () => ({ width: 10 }) }),
        remove: () => {},
    });
    const doc = { win: window, defaultView: window, body: { toggleClass() {}, removeClass() {} } };
    const rows = [];
    class PluginSettingTab {
        containerEl = { empty: () => { rows.length = 0; }, createDiv: () => ({ setText() {} }) };
    }
    class Setting {
        constructor() { rows.push(this); }
        setName(name) { this.name = name; return this; }
        setDesc(desc) { this.desc = desc; return this; }
        addText(fn) { return this.addControl('text', fn); }
        addToggle(fn) { return this.addControl('toggle', fn); }
        addDropdown(fn) { return this.addControl('dropdown', fn); }
        addButton(fn) { return this.addControl('button', fn); }
        addControl(kind, fn) {
            const control = {
                inputEl: { addEventListener(name, handler) { this[name] = handler; } },
                setValue(value) { this.value = value; return this; },
                onChange(handler) { this.change = handler; return this; },
                addOption() { return this; }, setPlaceholder() { return this; },
                setButtonText() { return this; }, onClick() { return this; },
            };
            fn(control);
            this[kind] = control;
            return this;
        }
    }
    const module = { exports: {} };
    vm.runInNewContext(bundle, {
        module, require: name => {
            assert.equal(name, 'obsidian');
            return { MarkdownView, Modal: class {}, PluginSettingTab, Setting };
        }, window, document: doc, createEl: window.createEl, DOMParser: class {},
    });

    const narrow = new MarkdownView('same.md', 600);
    const wide = new MarkdownView('same.md', 1000);
    const leaves = [{ view: narrow }, { view: wide }];
    const ui = {};
    const widths = new Map();
    let active = narrow;
    const plugin = {
        loadData: async () => data, saveData: async saved => { data = saved; },
        uiManager: {
            updateUI() {},
            updateSliderRange(value) { ui.range = value; },
            setSliderAndTextField(value) { ui.value = value; },
            setUnitSelector(value) { ui.unit = value; },
            updatePillsActiveState() {},
        },
        diagnosticsLog: { recordApply(record) { applyRecords.push(record); } },
    };
    const app = {
        workspace: { getLeavesOfType: () => leaves, getActiveViewOfType: () => active },
        metadataCache: { getFileCache: file => ({ frontmatter: { 'custom-width': widths.get(file.path) } }) },
    };

    const { SettingsManager, NoteWidthManager, SettingsTab } = module.exports;
    const settings = plugin.settingsManager = new SettingsManager(plugin);
    const ready = settings.loadSettings();
    const init = async () => { await ready; return new NoteWidthManager(app, plugin); };
    function resize(view, width, editorWidth = width) {
        view.containerEl.clientWidth = width;
        view.editor.clientWidth = editorWidth;
        observed.get(view.containerEl)?.forEach(callback => callback());
    }
    async function renderSettings() {
        plugin.noteWidthManager = await init();
        plugin.manifest = { version: 'test' };
        const tab = new SettingsTab(app, plugin);
        tab.donationButton = { createDonationButton() {} };
        tab.containerEl.appendChild = () => {};
        tab.display();
        return rows;
    }
    return { init, settings, renderSettings, narrow, wide, leaves, observed, resize, window, ui, widths, frames, applyRecords, focus: pane => { active = pane; } };
}

test('the same note uses independent defaults in a wide and a narrow split', async () => {
    const f = fixture({ enableResponsiveWidth: true, defaultWidth: 70, responsiveThresholdPx: 780 });
    const manager = await f.init();
    manager.refreshPaneWidths();
    assert.equal(f.narrow.width, '570.5px');
    assert.equal(f.wide.width, '703px');
    assert.equal(f.ui.value, 95);
    f.resize(f.wide, 750);
    assert.equal(f.wide.width, '713px');
    assert.equal(f.ui.value, 95);
    f.resize(f.narrow, 800, 760);
    assert.equal(f.narrow.width, '535px');
    assert.equal(f.ui.value, 70);
    f.resize(f.narrow, 0);
    assert.equal(f.narrow.width, '535px');
    f.narrow.mode = 'preview';
    f.resize(f.narrow, 600);
    assert.equal(f.narrow.width, '570.5px');
});

test('responsive defaults can use separate units; intentional note widths still win', async () => {
    const f = fixture({
        enableResponsiveWidth: true, defaultWidth: 700, defaultWidthUnit: 'px',
        narrowWidth: 90, narrowWidthUnit: '%', enablePerNoteWidth: true,
    });
    const manager = await f.init();
    manager.refreshPaneWidths();
    assert.equal(f.wide.width, '700px');
    assert.equal(f.narrow.width, '541px');
    f.widths.set('same.md', '72ch');
    manager.refreshPaneWidths();
    assert.equal(f.wide.width, '72ch');
    assert.equal(f.narrow.width, '72ch');
    assert.equal(f.ui.unit, 'ch');
    f.settings.settings.perNoteMode = 'local';
    await f.settings.setLocalOverride('same.md', { value: 600, unit: 'px' });
    manager.refreshPaneWidths();
    assert.equal(f.narrow.width, '600px');
    f.settings.settings.perNoteMode = 'view-only';
    manager.setViewOnlyWidth('same.md', { value: 65, unit: 'ch' });
    manager.refreshPaneWidths();
    assert.equal(f.wide.width, '65ch');
});

test('default edits affect only the active band; observers are cleaned up on close and disable', async () => {
    const f = fixture({ enableResponsiveWidth: true, enablePerNoteWidth: false, defaultWidth: 70 });
    const manager = await f.init();
    manager.refreshPaneWidths();
    await manager.changeDefaultNoteWidth({ value: 100, unit: '%' });
    assert.equal(f.settings.settings.defaultWidth, 70);
    assert.equal(f.narrow.width, '600px');
    assert.equal(f.wide.width, '703px');
    f.focus(f.wide);
    await manager.changeDefaultNoteWidth({ value: 73, unit: '%' });
    assert.equal(f.settings.settings.narrowWidth, 100);
    assert.ok(Math.abs(parseFloat(f.wide.width) - 732.7) < 1e-6);

    f.leaves.shift();
    manager.refreshPaneWidths();
    assert.equal(f.observed.has(f.narrow.containerEl), false);
    f.settings.settings.enableResponsiveWidth = false;
    manager.refreshPaneWidths();
    assert.equal(f.observed.size, 0);
    assert.equal(f.ui.value, 73);
    manager.destroy();
    assert.equal(f.wide.width, undefined);
    manager.refreshPaneWidths();
    assert.equal(f.wide.width, undefined);
});

test('upgrades keep the old default until enabled and normalize invalid persisted settings', async () => {
    const f = fixture({ defaultWidth: 70, narrowWidthUnit: 'em', narrowWidth: null });
    const manager = await f.init();
    assert.equal(f.settings.settings.enableResponsiveWidth, false);
    assert.equal(f.settings.settings.responsiveThresholdUnit, 'px');
    assert.equal(f.settings.settings.responsiveThresholdPx, 900);
    assert.equal(f.settings.settings.responsiveThresholdPercent, 60);
    assert.equal(f.settings.settings.narrowWidth, 95);
    assert.equal(f.settings.settings.narrowWidthUnit, '%');
    manager.refreshPaneWidths();
    assert.equal(f.narrow.width, '423px');
    assert.equal(f.observed.size, 0);
});

test('a saved percent breakpoint still switches a single pane when its window shrinks', async () => {
    const f = fixture({ enableResponsiveWidth: true, responsiveThresholdPercent: 60, defaultWidth: 70 });
    f.leaves.shift();
    f.focus(f.wide);
    f.window.innerWidth = 1000;
    const manager = await f.init();
    assert.equal(f.settings.settings.responsiveThresholdUnit, '%');
    manager.refreshPaneWidths();
    assert.equal(f.ui.value, 70); // 1000 / 1300 is wide
    f.window.innerWidth = 780;
    f.resize(f.wide, 780);
    assert.equal(f.ui.value, 70); // exactly 60% is wide
    f.window.innerWidth = 700;
    f.resize(f.wide, 700);
    assert.equal(f.ui.value, 95); // 700 / 1300 is narrow, not 700 / 700
    f.window.innerWidth = 1200;
    f.resize(f.wide, 1200);
    assert.equal(f.ui.value, 70);
});

test('px uses the same pane width in main and pop-out windows, while % uses the display', async () => {
    const f = fixture({ enableResponsiveWidth: true, defaultWidth: 70 });
    const mainDocument = f.wide.containerEl.ownerDocument;
    const popoutWindow = { ...f.window, screen: { availWidth: 3440, width: 3440 } };
    const popoutDocument = { ...mainDocument, defaultView: popoutWindow };
    f.wide.containerEl.ownerDocument = popoutDocument;
    f.wide.editor.ownerDocument = popoutDocument;
    f.focus(f.wide);
    const manager = await f.init();
    f.resize(f.wide, 1720); // Half of the ultrawide display.
    f.resize(f.narrow, 1720); // The same pane width on the other display.
    manager.refreshPaneWidths();
    assert.equal(f.wide.width, f.narrow.width);
    assert.equal(f.ui.value, 70);
    f.settings.settings.responsiveThresholdUnit = '%';
    manager.refreshPaneWidths();
    assert.notEqual(f.wide.width, f.narrow.width);
    assert.equal(f.ui.value, 95);
});

test('pixel breakpoint stays stable through small layout changes and reclassifies outside the buffer', async () => {
    const f = fixture({ enableResponsiveWidth: true, defaultWidth: 70, responsiveThresholdPx: 900 });
    f.focus(f.wide);
    const manager = await f.init();
    manager.refreshPaneWidths();
    f.resize(f.wide, 895);
    assert.equal(f.ui.value, 70);
    f.resize(f.wide, 890);
    assert.equal(f.ui.value, 95);
    f.resize(f.wide, 905);
    assert.equal(f.ui.value, 95);
    f.resize(f.wide, 910);
    assert.equal(f.ui.value, 70);
});

test('breakpoint controls are hidden when off and each unit retains its own setting', async () => {
    const f = fixture({ language: 'en' });
    const rows = await f.renderSettings();
    const threshold = () => rows.find(row => row.name === 'Narrow pane threshold');
    const toggle = () => rows.find(row => row.name === 'Responsive note width').toggle;
    const changeThreshold = value => {
        const field = threshold().text;
        field.inputEl.valueAsNumber = value;
        field.inputEl.change();
    };
    assert.equal(toggle().value, false);
    assert.equal(threshold(), undefined);
    await toggle().change(true);
    assert.equal(threshold().dropdown.value, 'px');
    assert.equal(threshold().text.value, '900');
    changeThreshold(840);
    await threshold().dropdown.change('%');
    assert.equal(threshold().text.value, '60');
    changeThreshold(47);
    await threshold().dropdown.change('px');
    assert.equal(threshold().text.value, '840');
    await threshold().dropdown.change('%');
    await toggle().change(false);
    assert.equal(threshold(), undefined);
    await toggle().change(true);
    assert.equal(threshold().dropdown.value, '%');
    assert.equal(threshold().text.value, '47');
});

test('bulk width edits update the wide default without overwriting the narrow value or unit', async () => {
    const f = fixture({ enableResponsiveWidth: true, enablePerNoteWidth: false, defaultWidth: 70, narrowWidth: 95 });
    const manager = await f.init();
    manager.refreshPaneWidths();
    await manager.changeAllNoteWidth({ value: 500, unit: 'px' });
    assert.equal(f.settings.settings.defaultWidth, 500);
    assert.equal(f.settings.settings.defaultWidthUnit, 'px');
    assert.equal(f.settings.settings.narrowWidth, 95);
    assert.equal(f.settings.settings.narrowWidthUnit, '%');
    assert.equal(f.wide.width, '500px');
    assert.equal(f.narrow.width, '570.5px');
});

test('responsive settings show Chinese labels and substitute the threshold range', async () => {
    const f = fixture({ language: 'zh-cn', enableResponsiveWidth: true, responsiveThresholdUnit: '%' });
    const rows = await f.renderSettings();
    const threshold = rows.find(row => row.name === '宽窄分界');
    assert.match(threshold.desc, /1–100%/);
    assert.ok(rows.find(row => row.name === '响应式笔记宽度'));
    assert.ok(rows.find(row => row.name === '窄窗格宽度'));
    assert.ok(rows.find(row => row.name === '宽窗格宽度'));
});

test('workspace resize refreshes once per frame and cancels pending work on unload', async () => {
    const f = fixture();
    const manager = await f.init();
    let refreshes = 0;
    manager.refreshPaneWidths = () => { refreshes++; };
    manager.schedulePaneRefresh();
    manager.schedulePaneRefresh();
    assert.equal(f.frames.size, 1);
    const [id, frame] = f.frames.entries().next().value;
    f.frames.delete(id);
    frame();
    assert.equal(refreshes, 1);
    manager.schedulePaneRefresh();
    assert.equal(f.frames.size, 1);
    manager.destroy();
    assert.equal(f.frames.size, 0);
    manager.schedulePaneRefresh();
    assert.equal(f.frames.size, 0);
});

test('a zero-width editor is distinguished from a missing editor and keeps its styling', async () => {
    const f = fixture({ enableResponsiveWidth: true });
    const manager = await f.init();
    manager.refreshPaneWidths();
    const originalWidth = f.narrow.width;
    f.narrow.editor.clientWidth = 0;
    manager.applyWidthForLeaf(f.leaves[0]);
    assert.equal(f.narrow.width, originalWidth);
    assert.equal(f.applyRecords.at(-1).abortReason, 'zero-width-editor');
});

test('the wide and narrow defaults each show a value input and a unit selector on the same row', async () => {
    const f = fixture({ language: 'en', enableResponsiveWidth: true, defaultWidth: 70, narrowWidth: 100 });
    const rows = await f.renderSettings();
    const wide = rows.find(row => row.name === 'Wide pane width');
    const narrow = rows.find(row => row.name === 'Narrow pane width');
    assert.equal(wide.text.value, '70');
    assert.equal(wide.text.inputEl.type, 'number');
    assert.equal(wide.text.inputEl.type, narrow.text.inputEl.type);
    assert.equal(wide.text.inputEl.min, narrow.text.inputEl.min);
    assert.equal(wide.text.inputEl.max, narrow.text.inputEl.max);
    assert.equal(wide.dropdown.value, '%');
    assert.equal(narrow.text.value, '100');
    assert.equal(narrow.dropdown.value, '%');
    assert.equal(rows.some(row => row.name === 'Wide pane width unit'), false);
    await wide.text.change('75');
    assert.equal(f.settings.settings.defaultWidth, 75);
    await wide.dropdown.change('px');
    const updated = rows.find(row => row.name === 'Wide pane width');
    assert.equal(updated.text.value, '800');
    assert.equal(updated.dropdown.value, 'px');
    assert.equal(f.settings.settings.narrowWidth, 100);
    assert.equal(f.settings.settings.narrowWidthUnit, '%');
});
