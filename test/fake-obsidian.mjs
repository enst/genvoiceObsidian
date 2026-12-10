// 测试用的假 Obsidian：只实现插件用到的那部分接口。
//
// 事件的先后顺序照着真实的 Obsidian（1.15.1）来，是实际测出来的：
//   本机打字：       键盘事件 → editor-change → （约 2 秒后保存）modify，文件修改时间是现在 → changed
//   同步工具改了文件：modify，文件修改时间是对方保存的时间 → 这篇笔记开着的话 editor-change（编辑器内容 = 文件内容）→ changed
//   vault.process：  内容没变就不写、不触发任何事件；变了：modify → 开着的话 editor-change → changed
//   打开一篇笔记：    file-open，没有 editor-change
//   同步工具移动、改名一篇笔记：先 create 新的 → changed，约 0.1 秒后才 delete 旧的；没有 rename
//   Obsidian 关着时改了的笔记：启动时在布局就绪之前重新索引（changed），布局就绪时缓存里已经是新的
import momentLib from 'moment';

export const moment = momentLib;

export const Platform = { isDesktopApp: true, isMobile: false, isMobileApp: false };

// 系统通知（页面里的 Notification）：弹出来的都记在这里。click() 是本人点了它
export const desktopNotifications = [];
export class FakeNotification {
	constructor(title, options = {}) {
		this.title = title;
		this.body = options.body;
		this.onclick = null;
		desktopNotifications.push(this);
	}
	click() {
		if (typeof this.onclick === 'function') this.onclick({});
	}
}

export const notices = [];
export class Notice {
	constructor(message) {
		notices.push(String(message));
	}
}

// 插件发出去的网络请求，和 “网络” 怎么回答（默认：企微说收到了）。回答函数抛错就是断网
export const requests = [];
export const network = { respond: () => ({ status: 200, json: { errcode: 0, errmsg: 'ok' } }) };
export function requestUrl(request) {
	requests.push(request);
	return Promise.resolve().then(() => network.respond(request));
}

export class TAbstractFile {
	constructor(path) {
		this.path = path;
	}
	get name() {
		return this.path.slice(this.path.lastIndexOf('/') + 1);
	}
	get parent() {
		const cut = this.path.lastIndexOf('/');
		return { path: cut === -1 ? '/' : this.path.slice(0, cut) };
	}
}
export class TFile extends TAbstractFile {
	constructor(path) {
		super(path);
		this.stat = { ctime: 0, mtime: 0, size: 0 };
	}
	get extension() {
		const dot = this.name.lastIndexOf('.');
		return dot > 0 ? this.name.slice(dot + 1) : '';
	}
	get basename() {
		const dot = this.name.lastIndexOf('.');
		return dot > 0 ? this.name.slice(0, dot) : this.name;
	}
}
export class TFolder extends TAbstractFile { }

export class MenuItem {
	setTitle(title) {
		this.title = title;
		return this;
	}
	onClick(callback) {
		this.click = callback;
		return this;
	}
	setChecked(checked) {
		this.checked = checked;
		return this;
	}
	setSubmenu() {
		this.submenu = new Menu();
		return this.submenu;
	}
}
export class Menu {
	constructor() {
		this.items = [];
	}
	addSeparator() {
		return this;
	}
	addItem(callback) {
		const item = new MenuItem();
		this.items.push(item);
		callback(item);
		return this;
	}
	setUseNativeMenu(useNativeMenu) {
		this.native = useNativeMenu;
		return this;
	}
	showAtMouseEvent(evt) {
		return this.showAtPosition({ x: evt.clientX, y: evt.clientY });
	}
	showAtPosition(position) {
		this.shownAt = position;
		this.dom = { isConnected: true }; // 真的 Obsidian 里：菜单开着时它的页面元素在页面上
		shownMenus.push(this);
		return this;
	}
	// 收起。Obsidian 自己也会调：选了一项，或者点了别处
	hide() {
		if (this.dom) this.dom.isConnected = false;
		this.hidden = true;
		return this;
	}
	get open() {
		return this.shownAt !== undefined && !this.hidden;
	}
}

// 用 showAtMouseEvent 弹出来的菜单
export const shownMenus = [];

export const openModals = [];
export class SuggestModal {
	constructor(app) {
		this.app = app;
	}
	setPlaceholder(text) {
		this.placeholder = text;
	}
	setInstructions(instructions) {
		this.instructions = instructions;
	}
	open() {
		this.isOpen = true;
		openModals.push(this);
	}
	// 关窗口：Esc、点窗口外面，或者选了一项之后
	close() {
		if (!this.isOpen) return;
		this.isOpen = false;
		if (typeof this.onClose === 'function') this.onClose();
	}
	// 真的 Obsidian 里，点一项或者按回车走到这里：默认先关窗口，再处理选中的那一项
	selectSuggestion(value, evt) {
		this.close();
		this.onChooseSuggestion(value, evt);
	}
}

export class PluginSettingTab {
	constructor(app, plugin) {
		this.app = app;
		this.plugin = plugin;
	}
}
export class Setting { }

export class Plugin {
	constructor(app, manifest) {
		this.app = app;
		this.manifest = manifest;
		this.domHandlers = [];
		this.commands = [];
		this.stored = null;
	}
	registerEvent() { }
	registerDomEvent(el, type, callback) {
		this.domHandlers.push({ el, type, callback });
	}
	addCommand(command) {
		this.commands.push(command);
		return command;
	}
	addSettingTab() { }
	registerInterval(id) {
		return id;
	}
	async loadData() {
		return this.stored;
	}
	async saveData(data) {
		this.stored = data;
	}
}

// ------------------------------------------------------------------ 以下是测试用的 “世界”

// 属性区的最简解析，给假的 metadataCache 用（故意不用插件自己的解析代码）
export function parseFrontmatter(text) {
	if (!text.startsWith('---\n')) return undefined;
	const end = text.indexOf('\n---', 3);
	if (end === -1) return undefined;
	const scalar = (raw) => {
		const v = raw.trim();
		if (v === '' || v === 'null' || v === '~') return null;
		return /^".*"$/.test(v) || /^'.*'$/.test(v) ? v.slice(1, -1) : v;
	};
	const frontmatter = {};
	let key = null;
	for (const line of text.slice(4, end).split('\n')) {
		if (line.trim() === '' || /^\s*#/.test(line)) continue;
		const item = /^\s*-\s*(.*)$/.exec(line);
		if (item && key !== null) {
			if (!Array.isArray(frontmatter[key])) frontmatter[key] = [];
			frontmatter[key].push(scalar(item[1]));
			continue;
		}
		const pair = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
		if (!pair) continue;
		key = pair[1].trim();
		const value = pair[2].trim();
		frontmatter[key] = value.startsWith('[')
			? value.slice(1, -1).split(',').map(scalar).filter((v) => v !== null)
			: scalar(value);
	}
	return frontmatter;
}

// 页面元素的最简替身：只有插件用到的 closest、querySelector、getAttribute、contains，选择器只认 “.类名”
class FakeNode {
	constructor(className, attrs = {}, parent = null) {
		this.className = className;
		this.attrs = attrs;
		this.parent = parent;
		this.children = [];
		if (parent) parent.children.push(this);
	}
	closest(selector) {
		for (let node = this; node; node = node.parent) {
			if (node.className === selector.slice(1)) return node;
		}
		return null;
	}
	querySelector(selector) {
		for (const child of this.children) {
			if (child.className === selector.slice(1)) return child;
			const deeper = child.querySelector(selector);
			if (deeper) return deeper;
		}
		return null;
	}
	getAttribute(name) {
		return name in this.attrs ? this.attrs[name] : null;
	}
	contains(other) {
		for (let node = other; node; node = node.parent) {
			if (node === this) return true;
		}
		return false;
	}
	// 在屏幕上的位置。测试里所有属性值都放在同一个地方
	getBoundingClientRect() {
		return { left: 200, right: 500, top: 100, bottom: 124, width: 300, height: 24 };
	}
	get ownerDocument() {
		return globalThis.document;
	}
}

class Emitter {
	constructor() {
		this.handlers = new Map();
	}
	on(name, callback) {
		if (!this.handlers.has(name)) this.handlers.set(name, []);
		this.handlers.get(name).push(callback);
		return { name, callback };
	}
	async emit(name, ...args) {
		for (const callback of [...(this.handlers.get(name) ?? [])]) await callback(...args);
	}
	emitSync(name, ...args) {
		for (const callback of [...(this.handlers.get(name) ?? [])]) callback(...args);
	}
}

class FakeEditor {
	constructor(world, text) {
		this.world = world;
		this.text = text;
		this.cursor = 0; // 光标在全文里的位置
		this.changes = 0; // replaceRange 被调用的次数
	}
	getValue() {
		return this.text;
	}
	lineCount() {
		return this.text.split('\n').length;
	}
	getLine(n) {
		const lines = this.text.split('\n');
		if (n < 0 || n >= lines.length) throw new RangeError(`getLine(${n}) is outside the document`);
		return lines[n];
	}
	offsetOf(pos) {
		const lines = this.text.split('\n');
		let offset = 0;
		for (let i = 0; i < Math.min(pos.line, lines.length); i++) offset += lines[i].length + 1;
		return Math.min(offset + (pos.line < lines.length ? pos.ch : 0), this.text.length);
	}
	posOf(offset) {
		const before = this.text.slice(0, offset).split('\n');
		return { line: before.length - 1, ch: before[before.length - 1].length };
	}
	getCursor() {
		return this.posOf(this.cursor);
	}
	setCursor(pos) {
		this.cursor = this.offsetOf(pos);
	}
	replaceRange(replacement, from, to = from) {
		const a = this.offsetOf(from);
		const b = this.offsetOf(to);
		this.text = this.text.slice(0, a) + replacement + this.text.slice(b);
		// 光标在改动之后：跟着后移。光标正好在插入点上：留在插入内容的前面。和真的编辑器（CodeMirror）一样
		if (this.cursor > a && this.cursor >= b) this.cursor += replacement.length - (b - a);
		this.changes++;
		this.world.editorChanged();
	}
}

export class World {
	// notes：{ 路径: 内容 }；hidden：只能通过 adapter 读到的文件（.synchub/ 下的）
	constructor(notes = {}, hidden = {}) {
		this.now = Date.UTC(2026, 10, 23, 17, 0, 0);
		this.entries = new Map();
		this.folders = new Set();
		this.hidden = new Map(Object.entries(hidden));
		this.caches = new Map();
		this.active = null;
		this.editor = null;
		this.fileWrites = []; // 通过 vault 写过的路径
		this.renames = [];
		this.queue = [];
		this.timers = [];
		this.intervals = []; // window.setInterval 登记的回调，由 tick() 触发
		this.storage = new Map(); // 这台电脑上的本机存储（不在库里，不会被同步）
		this.opened = []; // 插件让 Obsidian 打开的笔记
		this.appWindow = { minimized: false, calls: [] }; // Obsidian 的窗口：插件对它做了什么
		this.plugin = null;
		this.tabEl = new FakeNode('workspace-leaf-content'); // 当前笔记所在的标签页
		this.sidebarEl = new FakeNode('workspace-leaf-content'); // 侧栏的 “文件属性”，显示的也是当前笔记
		this.vaultEvents = new Emitter();
		this.cacheEvents = new Emitter();
		this.workspaceEvents = new Emitter();
		for (const [path, text] of Object.entries(notes)) this.put(path, text);

		const entry = (file) => {
			const found = this.entries.get(file.path);
			if (!found) throw new Error(`ENOENT: ${file.path}`);
			return found;
		};
		this.app = {
			loadLocalStorage: (key) => this.storage.get(key) ?? null,
			saveLocalStorage: (key, value) => {
				if (value === null || value === undefined) this.storage.delete(key);
				else this.storage.set(key, value);
			},
			vault: {
				on: (name, callback) => this.vaultEvents.on(name, callback),
				getName: () => 'test-vault',
				getAbstractFileByPath: (path) => this.entries.get(path)?.file ?? (this.folders.has(path) ? new TFolder(path) : null),
				getMarkdownFiles: () => [...this.entries.values()].map((e) => e.file).filter((f) => f.extension === 'md'),
				read: async (file) => entry(file).text,
				cachedRead: async (file) => entry(file).text,
				process: async (file, fn) => {
					const e = entry(file);
					const before = e.text;
					const next = fn(before);
					if (next === before) return next;
					this.now += 1;
					e.text = next;
					e.file.stat.mtime = this.now;
					this.fileWrites.push(file.path);
					await this.vaultEvents.emit('modify', e.file);
					this.queue.push(async () => {
						if (this.editor && this.active === e.file) {
							// 编辑器没有未保存的内容：载入新内容；有：合并（这里用同一个改写函数代替）
							this.editor.text = this.editor.text === before ? next : fn(this.editor.text);
							this.editorChanged();
						}
						await this.reindex(e.file.path);
					});
					return next;
				},
				createFolder: async (path) => {
					if (this.folders.has(path)) throw new Error('Folder already exists.');
					this.addFolders(path + '/x');
				},
				adapter: {
					exists: async (path) => this.entries.has(path) || this.folders.has(path) || this.hidden.has(path),
					read: async (path) => {
						if (this.hidden.has(path)) return this.hidden.get(path);
						if (this.entries.has(path)) return this.entries.get(path).text;
						throw new Error(`ENOENT: ${path}`);
					},
				},
			},
			metadataCache: {
				on: (name, callback) => this.cacheEvents.on(name, callback),
				getFileCache: (file) => this.caches.get(file.path) ?? null,
			},
			workspace: {
				on: (name, callback) => this.workspaceEvents.on(name, callback),
				onLayoutReady: (callback) => callback(),
				getActiveFile: () => this.active,
				getLeaf: () => ({
					openFile: async (file) => {
						this.opened.push(file.path);
						this.open(file.path);
					},
				}),
				iterateAllLeaves: (callback) => {
					if (this.active === null) return;
					callback({ view: { containerEl: this.tabEl, file: this.active } });
					callback({ view: { containerEl: this.sidebarEl, file: this.active } });
				},
			},
			fileManager: {
				renameFile: async (file, to) => {
					if (this.entries.has(to)) throw new Error('Destination file already exists!');
					const from = file.path;
					const e = entry(file);
					this.entries.delete(from);
					file.path = to;
					this.entries.set(to, e);
					this.caches.set(to, this.caches.get(from));
					this.caches.delete(from);
					this.addFolders(to);
					this.renames.push([from, to]);
					await this.vaultEvents.emit('rename', file, from);
				},
			},
		};
	}

	// 把假的时钟、document、window 装到全局，并启动插件
	async start(PluginClass, settings = { username: 'mark' }) {
		this.realNow = Date.now;
		Date.now = () => this.now;
		globalThis.document = { fake: 'document' };
		const appWindow = this.appWindow;
		const electronWindow = {
			isMinimized: () => appWindow.minimized,
			restore: () => { appWindow.calls.push('restore'); appWindow.minimized = false; },
			show: () => appWindow.calls.push('show'),
			focus: () => appWindow.calls.push('focus'),
		};
		globalThis.window = {
			setTimeout: (fn) => this.timers.push(fn),
			setInterval: (fn) => this.intervals.push(fn),
			Notification: FakeNotification,
			require: (id) => (id === 'electron' ? { remote: { getCurrentWindow: () => electronWindow } } : undefined),
			focus: () => appWindow.calls.push('window.focus'),
		};
		this.plugin = new PluginClass(this.app, { id: 'obsidian-genvoice-plugin' });
		this.plugin.stored = settings;
		await this.plugin.onload();
		return this.plugin;
	}

	// 退出 Obsidian 再打开：插件是新的一份，库和这台电脑上的本机存储还在
	async restart(PluginClass, settings = this.plugin.stored) {
		this.vaultEvents = new Emitter();
		this.cacheEvents = new Emitter();
		this.workspaceEvents = new Emitter();
		this.queue = [];
		this.timers = [];
		this.intervals = [];
		this.active = null;
		this.editor = null;
		this.plugin = new PluginClass(this.app, { id: 'obsidian-genvoice-plugin' });
		this.plugin.stored = settings;
		await this.plugin.onload();
		return this.plugin;
	}

	// 过了 ms 毫秒：定时器（window.setInterval）各跑一次
	async tick(ms) {
		this.now += ms;
		for (const fn of [...this.intervals]) await fn();
		await this.settle();
	}

	// 退出 Obsidian：插件登记的收尾工作做完才真的退出
	async quit() {
		const jobs = [];
		this.workspaceEvents.emitSync('quit', { add: (job) => jobs.push(job), addPromise: (promise) => jobs.push(() => promise) });
		for (const job of jobs) await job();
		await this.settle();
	}

	stop() {
		Date.now = this.realNow;
		delete globalThis.document;
		delete globalThis.window;
	}

	addFolders(path) {
		const parts = path.split('/');
		for (let i = 1; i < parts.length; i++) this.folders.add(parts.slice(0, i).join('/'));
	}

	put(path, text, mtime = this.now - 3_600_000) {
		let e = this.entries.get(path);
		if (!e) {
			e = { file: new TFile(path), text: '' };
			this.entries.set(path, e);
			this.addFolders(path);
		}
		e.text = text;
		e.file.stat.mtime = mtime;
		this.caches.set(path, { frontmatter: parseFrontmatter(text) });
		return e.file;
	}

	file(path) {
		return this.entries.get(path)?.file ?? null;
	}

	text(path) {
		return this.entries.get(path)?.text;
	}

	paths() {
		return [...this.entries.keys()].sort();
	}

	// 等所有后续动作（插件里不等待结果的异步调用、Obsidian 的重新载入和索引）做完
	async settle() {
		for (let round = 0; round < 100; round++) {
			while (this.queue.length > 0) await this.queue.shift()();
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
			if (this.queue.length === 0) return;
		}
		throw new Error('the world never settles: something keeps rewriting');
	}

	async runTimers() {
		while (this.timers.length > 0) await this.timers.shift()();
		await this.settle();
	}

	editorChanged() {
		this.workspaceEvents.emitSync('editor-change', this.editor, { file: this.active });
	}

	async reindex(path) {
		const e = this.entries.get(path);
		if (!e) return;
		const cache = { frontmatter: parseFrontmatter(e.text) };
		this.caches.set(path, cache);
		await this.cacheEvents.emit('changed', e.file, e.text, cache);
	}

	// ---------------------------------------------------------------- 这台电脑上的人做的事

	// 打开一篇笔记（成为当前笔记）
	open(path) {
		const e = this.entries.get(path);
		this.active = e.file;
		this.editor = new FakeEditor(this, e.text);
		this.workspaceEvents.emitSync('file-open', e.file);
		return this.editor;
	}

	// 键盘或鼠标操作，但没有改内容（方向键、点击）
	touch() {
		this.now += 5;
		for (const handler of this.plugin.domHandlers) {
			if (handler.type === 'keydown') handler.callback({ type: 'keydown' });
		}
	}

	// 在光标处打字（内容和光标一起变，然后才通知插件；editor.changes 只数插件自己的改动）
	async type(text) {
		this.touch();
		const at = this.editor.cursor;
		this.editor.text = this.editor.text.slice(0, at) + text + this.editor.text.slice(at);
		this.editor.cursor = at + text.length;
		this.editorChanged();
		await this.settle();
	}

	// 属性面板里某个属性的值（一个页面元素）。widget 是值的控件：文本属性是 metadata-input-longtext
	// 和真的 Obsidian 一样，属性名在页面上是小写的（assignedTo → assignedto）
	propertyValue(key, { widget = 'metadata-input-longtext', pane = this.tabEl } = {}) {
		const row = new FakeNode('metadata-property', { 'data-property-key': key.toLowerCase() }, new FakeNode('metadata-container', {}, pane));
		return new FakeNode(widget, {}, new FakeNode('metadata-property-value', {}, row));
	}

	// 属性面板里一个列表属性的值：每个名字是一个小方块（带 ×），最后是输入框。
	// 返回里面可以点的几个地方：input 输入框，blank 值区域的空白处，pill(i) 第 i 个名字，remove(i) 它的 ×
	listValue(key, names = [], { pane = this.tabEl } = {}) {
		const row = new FakeNode('metadata-property', { 'data-property-key': key.toLowerCase() }, new FakeNode('metadata-container', {}, pane));
		const container = new FakeNode('multi-select-container', {}, new FakeNode('metadata-property-value', { 'data-property-type': 'multitext' }, row));
		const pills = names.map(() => {
			const pill = new FakeNode('multi-select-pill', {}, container);
			return { content: new FakeNode('multi-select-pill-content', {}, pill), remove: new FakeNode('multi-select-pill-remove-button', {}, pill) };
		});
		return {
			input: new FakeNode('multi-select-input', {}, container),
			blank: container,
			pill: (i) => pills[i].content,
			remove: (i) => pills[i].remove,
		};
	}

	// 弹出的窗口的背景（窗口外面那一层）。点它，Obsidian 会把窗口关掉
	modalBackground() {
		return new FakeNode('modal-bg');
	}

	// 鼠标点一下某个页面元素。返回浏览器的两个事件，可以看它们有没有被插件拦下
	async click(target, { button = 0, altKey = false, ctrlKey = false, metaKey = false, shiftKey = false, detail = 1 } = {}) {
		this.touch();
		const events = {};
		for (const type of ['mousedown', 'click']) {
			const evt = {
				type, target, button, altKey, ctrlKey, metaKey, shiftKey, detail, clientX: 230, clientY: 112, defaultPrevented: false, stopped: false,
				preventDefault() { this.defaultPrevented = true; },
				stopPropagation() { this.stopped = true; },
			};
			for (const handler of this.plugin.domHandlers) {
				if (handler.type === type) handler.callback(evt);
			}
			events[type] = evt;
		}
		await this.settle();
		return events;
	}

	// 把某一行改成别的内容（光标停在那一行）
	async edit(line, text) {
		this.touch();
		const from = this.editor.offsetOf({ line, ch: 0 });
		const to = from + this.editor.getLine(line).length;
		this.editor.text = this.editor.text.slice(0, from) + text + this.editor.text.slice(to);
		this.editor.cursor = from + text.length;
		this.editorChanged();
		await this.settle();
	}

	// 把光标放到以 start 开头的那一行的行首
	cursorTo(start) {
		const line = this.editor.getValue().split('\n').findIndex((l) => l.startsWith(start));
		if (line === -1) throw new Error(`no line starts with ${start}`);
		this.editor.setCursor({ line, ch: 0 });
		return line;
	}

	// Obsidian 的自动保存：两秒后把编辑器内容写进文件，然后重新索引
	async save() {
		this.now += 2000;
		await this.writeEditor(this.active, this.editor);
	}

	// 还没等到自动保存就切到另一篇笔记：Obsidian 会立刻保存刚才那篇
	async switchTo(path) {
		const previous = this.active;
		const editor = this.editor;
		this.touch();
		this.open(path);
		await this.writeEditor(previous, editor);
	}

	async writeEditor(file, editor) {
		const e = this.entries.get(file.path);
		if (e.text !== editor.text) {
			e.text = editor.text;
			e.file.stat.mtime = this.now;
			await this.vaultEvents.emit('modify', e.file);
			await this.reindex(e.file.path);
		}
		await this.settle();
	}

	// 新建一篇空笔记并打开它
	async create(path) {
		this.touch();
		const file = this.put(path, '', this.now);
		this.vaultEvents.emitSync('create', file);
		this.open(path);
		await this.runTimers();
		return file;
	}

	// ---------------------------------------------------------------- 别人做的事

	// 同步工具把别人的改动写到了磁盘上。文件的修改时间是对方保存的时间（默认一分钟前）。
	async remoteWrite(path, text, ageMs = 60_000) {
		this.now += 50;
		const isNew = !this.entries.has(path);
		const file = this.put(path, text, this.now - ageMs);
		if (isNew) {
			this.vaultEvents.emitSync('create', file);
		} else {
			await this.vaultEvents.emit('modify', file);
			if (this.editor && this.active === file) {
				this.editor.text = text; // Obsidian 把新内容载入编辑器
				this.editorChanged();
			}
		}
		await this.reindex(path);
		await this.runTimers();
	}

	// 同步工具删掉了一篇笔记
	async remoteRemove(path) {
		this.now += 50;
		const e = this.entries.get(path);
		this.entries.delete(path);
		this.caches.delete(path);
		if (this.active === e.file) {
			this.active = null;
			this.editor = null;
		}
		await this.vaultEvents.emit('delete', e.file);
		await this.settle();
	}

	// 别人移动或改名了一篇笔记，同步过来：新的先出现（create → changed），旧的随后才删掉。text：新的内容，默认不变
	async remoteMove(from, to, text = this.text(from)) {
		const mtime = this.entries.get(from).file.stat.mtime;
		await this.remoteWrite(to, text, this.now + 50 - mtime);
		this.now += 100;
		await this.remoteRemove(from);
	}
}
