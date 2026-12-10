import { Editor, Menu, Notice, Platform, Plugin, TFile, moment, requestUrl } from 'obsidian';
import { TextPluginSettingTab, TextPluginSettings, DEFAULT_SETTINGS } from './src/settings';
import { collaboratorNames, knownNames, openPeopleSuggestionModal, openStatusSuggestionModal, openTemplateSuggestionModal, updateLastEditDate } from './src/assets'
import { generateAutoText } from './src/autotext'
import { editNote, validatePeople, validatePeopleInFolder } from './src/validate';
import { addPersonInText, assignInText, membersInText, pickerEntries, removePersonInText, setCreatedByInText, setStatusInText, unassignInText } from './src/people';
import { PeoplePickerModal, PickerState } from './src/modals';
import { FRESH_WRITE_MS, LocalEdits, archiveTarget, isArchived, numbered, parseOptions, sameText, touchLastEditDate } from './src/logic';
import { Notifier, People, parseLanguage, parseNotifyConfig, parseWecomId, pickFields } from './src/notify';
import { DesktopAlert, DesktopAlerts } from './src/desktop';
import { SyncHubContext } from './src/synchub';

const STATUS_FILE = 'All/status.md'; // 状态词表：一行一个，顺序就是菜单里的顺序
const STATUS_KEY = 'status';
type PeopleField = 'people' | 'assignedTo' | 'createdBy'; // 属性面板里可以点开选人的属性
const DOUBLE_CLICK_MS = 500; // 选人窗口关掉之后这么久以内，双击的第二下也不算数
const NOTIFY_STORE = 'genvoice-notify'; // 这台电脑上还没发出去的企微通知存在哪个键下
const NOTIFY_TICK_MS = 5_000;
const KNOWN_NAMES_TTL_MS = 5_000;
const QUIT_WAIT_MS = 3_000; // 退出 Obsidian 时最多为发通知等这么久；没发完的已经存下，下次打开再发
const KEEP_NOTIFICATIONS = 20; // 最近弹出的这么多条系统通知留着引用

export default class TextPlugin extends Plugin {
	settings: TextPluginSettings;
	private isUpdating: boolean = false; // 防止递归
	private statusOptions: string[] = [];
	private synchub: SyncHubContext; // SyncHub 的个人文件夹和权限；不在 SyncHub 里时没有任何限制
	private local = new LocalEdits(); // 哪些改动是这台电脑上的人做的，说明见 ./src/logic.ts
	private comparing = new Set<string>();
	private archiving = new Set<string>();
	private watchedDocuments = new Set<Document>();
	private statusMenu: { menu: Menu; row: Element } | null = null; // 点 status 弹出来的那个菜单，和它属于哪一行
	private pickerOpen = false; // 选人窗口开着
	private pickerClosedAt = Number.NEGATIVE_INFINITY;
	notifier: Notifier; // 企微通知，说明见 ./src/notify.ts
	desktop: DesktopAlerts; // 系统通知，说明见 ./src/desktop.ts
	private desktopShown: Notification[] = [];
	private knownCache: { at: number; names: Set<string> } | null = null;

	private async loadStatusOptions() {
		const statusFile = this.app.vault.getAbstractFileByPath(STATUS_FILE);
		if (!(statusFile instanceof TFile)) {
			this.statusOptions = [];
			return;
		}

		this.statusOptions = parseOptions(await this.app.vault.read(statusFile));
	}

	private isActive(file: TFile): boolean {
		return this.app.workspace.getActiveFile()?.path === file.path;
	}

	// 记录这个窗口里的键盘、鼠标操作
	// keydown 也要听：回车、退格这些键由编辑器自己处理，不产生 input 事件

	private watchInput(doc: Document) {
		if (this.watchedDocuments.has(doc)) return;
		this.watchedDocuments.add(doc);
		for (const type of ['keydown', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'pointerdown'] as const) {
			this.registerDomEvent(doc, type, () => this.local.input(Date.now()), { capture: true, passive: true });
		}

		// 属性面板里点 status：弹出状态词表，见 statusClick()
		// mousedown 也要拦住，否则输入框会先获得焦点，Obsidian 自己的输入建议就弹出来了
		// 属性面板里点 people、assignedTo、createdBy：弹出选人窗口，见 peopleClick()
		this.registerDomEvent(doc, 'mousedown', (evt) => {
			if (!this.strayDoubleClick(evt) && this.statusClick(evt) === null && this.peopleClick(evt) === null) return;
			evt.preventDefault();
			evt.stopPropagation();
		}, { capture: true });
		this.registerDomEvent(doc, 'click', (evt) => {
			if (this.strayDoubleClick(evt)) {
				evt.preventDefault();
				evt.stopPropagation();
				return;
			}
			const hit = this.statusClick(evt);
			if (hit !== null) {
				evt.preventDefault();
				evt.stopPropagation();
				if (evt.detail > 1) return; // 双击的第二下：菜单在第一下已经弹出来了，不要又收起
				this.toggleStatusMenu(hit.file, hit.row, evt);
				return;
			}
			const person = this.peopleClick(evt);
			if (person === null) return;
			evt.preventDefault();
			evt.stopPropagation();
			void this.openPeoplePicker(person.file, person.field); // 窗口已经开着时（双击的第二下）它什么都不做
		}, { capture: true });
	}

	// 功能：点属性面板里 status 的值，弹出状态词表里的选项（实时预览、阅读视图、侧栏的文件属性都一样）
	//	- 返回这次点击要改的笔记和点的是哪一行；不归这个功能管的点击返回 null，Obsidian 照常处理
	//	- 按住 Alt / Ctrl / ⌘ / Shift 再点，或者用键盘进到输入框，仍然可以手动输入
	//	- 没有状态词表、只读的笔记、status 不是文本类型时不拦

	private statusClick(evt: MouseEvent): { file: TFile; row: Element } | null {
		if (evt.button !== 0 || evt.altKey || evt.ctrlKey || evt.metaKey || evt.shiftKey) return null;
		if (this.statusOptions.length === 0) return null;
		// 弹出的独立窗口里的元素不是这个窗口的 Element，所以不用 instanceof 判断
		const target = evt.target as Element | null;
		if (!target || typeof target.closest !== 'function') return null;
		const value = target.closest('.metadata-property-value');
		const row = value?.closest('.metadata-property');
		if (!value || !row || row.getAttribute('data-property-key') !== STATUS_KEY) return null;
		if (value.querySelector('.metadata-input-longtext') === null) return null;
		const file = this.noteOfElement(row);
		if (file === null || !this.synchub.canWrite(file.path) || !this.hasProperty(file, STATUS_KEY)) return null;
		return { file, row };
	}

	// 这篇笔记的属性区里有没有这个属性，大小写也要一样。
	// Obsidian 把属性名转成小写放在页面上，所以页面上的 status 也可能是笔记里的 Status：
	// 那是另一个属性，插件改不了它（它只认 status），就不要拦这次点击。

	private hasProperty(file: TFile, key: string): boolean {
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		return frontmatter !== undefined && frontmatter !== null && Object.prototype.hasOwnProperty.call(frontmatter, key);
	}

	// 功能：点属性面板里 people、assignedTo 或 createdBy 的值，从协作者名单里选人（实时预览、阅读视图、侧栏的文件属性都一样）
	//	- people、assignedTo 可以选好几个人；createdBy 只有一个人，选了就换成他
	//	- 返回这次点击要改的笔记和属性；不归这个功能管的点击返回 null，Obsidian 照常处理
	//	- 点已有的名字、点名字上的 ×，不拦：Obsidian 自己会选中或删掉它
	//	- 按住 Alt / Ctrl / ⌘ / Shift 再点，或者用键盘进到输入框，仍然可以手动输入
	//	- 没有协作者名单、只读的笔记、属性既不是列表也不是文本时不拦
	//	- Obsidian 把属性名转成小写放在页面上（assignedTo 是 assignedto），所以先不分大小写地认出这一行，
	//	  再用 hasProperty() 确认笔记里的属性名确实是 people / assignedTo / createdBy

	private peopleClick(evt: MouseEvent): { file: TFile; field: PeopleField } | null {
		if (evt.button !== 0 || evt.altKey || evt.ctrlKey || evt.metaKey || evt.shiftKey) return null;
		const target = evt.target as Element | null;
		if (!target || typeof target.closest !== 'function') return null;
		const value = target.closest('.metadata-property-value');
		const row = value?.closest('.metadata-property');
		if (!value || !row) return null;
		const key = (row.getAttribute('data-property-key') ?? '').toLowerCase();
		const field: PeopleField | null = key === 'people' ? 'people'
			: key === 'assignedto' ? 'assignedTo'
				: key === 'createdby' ? 'createdBy' : null;
		if (field === null) return null;
		if (value.querySelector('.multi-select-container') === null && value.querySelector('.metadata-input-longtext') === null) return null;
		if (target.closest('.multi-select-pill') !== null) return null;
		const file = this.noteOfElement(row);
		if (file === null || !this.synchub.canWrite(file.path) || !this.hasProperty(file, field)) return null;
		if (collaboratorNames(this.app, this.settings).length === 0) return null;
		return { file, field };
	}

	// 选人窗口开着时、和刚关掉的一小会儿里，双击的第二下不算数：
	//	- 双击属性的值：第一下弹出窗口，第二下落在窗口的背景上，Obsidian 会当成 “点窗口外面” 把它关掉
	//	- 双击窗口里的一个名字：会加进去又拿掉
	//	- createdBy 选了就关窗口：双击名字时，第二下会落在窗口后面的笔记上，可能又点开一个窗口
	// 实测（Obsidian 1.15.1）第一种情况窗口一闪就没了。

	private strayDoubleClick(evt: MouseEvent): boolean {
		return evt.detail > 1 && (this.pickerOpen || Date.now() - this.pickerClosedAt < DOUBLE_CLICK_MS);
	}

	// 这篇笔记的这个属性里现在有谁，以及选人窗口里该列出哪些名字。笔记不在了返回 null

	private async pickerState(file: TFile, field: PeopleField): Promise<PickerState | null> {
		if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return null;
		const now = membersInText(await this.app.vault.read(file), knownNames(this.app, this.settings));
		const members = now[field];
		return {
			entries: pickerEntries(collaboratorNames(this.app, this.settings), members),
			members: new Set(members),
			// people 里还被指派着的人拿不掉：要先取消指派
			locked: new Set(field === 'people' ? now.assignedTo : []),
		};
	}

	private async openPeoplePicker(file: TFile, field: PeopleField) {
		if (this.pickerOpen) return;
		this.pickerOpen = true;
		try {
			const initial = await this.pickerState(file, field);
			if (initial === null) {
				this.pickerOpen = false;
				return;
			}
			const placeholder = field === 'people' ? 'Add or remove people for this note…'
				: field === 'assignedTo' ? 'Assign this task to… (pick someone again to unassign)'
					: 'Who created this note?';
			const modal = new PeoplePickerModal(this.app, placeholder, initial,
				() => this.pickerState(file, field),
				(entry, isMember) => this.togglePerson(file, field, entry.name, isMember),
				() => {
					this.pickerOpen = false;
					this.pickerClosedAt = Date.now();
				},
				field === 'createdBy');
			modal.open();
		} catch (error) {
			this.pickerOpen = false;
			console.error('GenVoice: could not open the people picker:', error);
		}
	}

	// 选人窗口里选了一个名字：不在名单里就加进去，在就拿掉；createdBy 是换成他（已经是他就不动）
	//	- 加进 assignedTo 和右键菜单的 Assign Task To 是同一个改写：他也会在 people 里
	//	- 只改这一个属性（加进 assignedTo 时还有 people），最近更改日期换成今天

	private async togglePerson(file: TFile, field: PeopleField, name: string, isMember: boolean) {
		if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return;
		if (!(await this.canEdit(file))) return;

		const known = knownNames(this.app, this.settings);
		const change = field === 'assignedTo' ? (isMember ? unassignInText : assignInText)
			: field === 'people' ? (isMember ? removePersonInText : addPersonInText)
				: setCreatedByInText;
		const problem = change(await this.app.vault.read(file), name, known).problem;
		if (problem === 'no-properties') {
			new Notice('No properties found in current file');
			return;
		}
		if (problem === 'unreadable') {
			new Notice(`Could not update ${field} automatically. Please edit the properties by hand.`);
			return;
		}
		if (problem === 'assigned') {
			new Notice(`${name} is assigned to this task. Unassign them first (click assignedTo).`, 8000);
			return;
		}
		await editNote(this.app, file,
			this.withLastEditDate((text) => change(text, name, known).text),
			() => this.local.mark(file.path, Date.now()));
	}

	// 页面上的一个元素属于哪篇笔记（它所在的标签页或侧栏视图显示的那一篇）

	private noteOfElement(el: Element): TFile | null {
		const found: TFile[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (found.length > 0 || !leaf.view.containerEl.contains(el)) return;
			const file = (leaf.view as { file?: unknown }).file;
			if (file instanceof TFile) found.push(file);
		});
		return found[0] ?? null;
	}

	// 任何时候最多只有一个状态菜单。
	// 这些点击被上面拦下了，Obsidian 自己 “点别处就收起菜单” 的处理看不到它们，所以要在这里收起：
	// 在同一行上再点一下是收起；点的是另一行（例如侧栏里的），收起原来的，再弹出新的。

	private toggleStatusMenu(file: TFile, row: Element, evt: MouseEvent) {
		const previous = this.statusMenu;
		this.statusMenu = null;
		if (previous !== null) {
			// 菜单还开着时，它的页面元素还在页面上。拿不到这个信息（或者是系统原生菜单）就当它已经关了
			const stillOpen = (previous.menu as unknown as { dom?: { isConnected?: boolean } }).dom?.isConnected === true;
			previous.menu.hide();
			if (stillOpen && previous.row === row) return;
		}
		const menu = this.showStatusMenu(file, row, evt);
		this.statusMenu = { menu, row };
	}

	// 菜单像下拉框一样出现在 status 那一格的正下方，不压在鼠标上：这样再点一下点到的还是那一格（收起），
	// 不会点到菜单里的某一项。macOS 上也用页面里的菜单而不是系统原生菜单，各个系统上的行为才一样。

	private showStatusMenu(file: TFile, row: Element, evt: MouseEvent): Menu {
		const current = this.app.metadataCache.getFileCache(file)?.frontmatter?.[STATUS_KEY];
		const menu = new Menu();
		if (typeof menu.setUseNativeMenu === 'function') menu.setUseNativeMenu(false);
		for (const status of this.statusOptions) {
			menu.addItem((item) => {
				item.setTitle(status)
					.setChecked(status === current)
					.onClick(() => void this.setStatus(file, status));
			});
		}
		const box = row.querySelector('.metadata-property-value')?.getBoundingClientRect();
		if (box) menu.showAtPosition({ x: box.left, y: box.bottom }, row.ownerDocument);
		else menu.showAtMouseEvent(evt);
		return menu;
	}

	// 菜单操作前检查：只读的笔记不改，并告诉本人

	private async canEdit(file: TFile): Promise<boolean> {
		await this.synchub.refresh();
		if (this.synchub.canWrite(file.path)) return true;
		new Notice('This note is read-only for you');
		return false;
	}

	// 菜单对笔记做的改写：确实改了内容时，最近更改日期也在同一次写入里换成今天

	private withLastEditDate(change: (text: string) => string): (text: string) => string {
		const today = moment().format(this.settings.dateFormat);
		return (text) => {
			const next = change(text);
			return next === text ? text : touchLastEditDate(next, this.settings.lastEditDateStr, today);
		};
	}

	// 功能：设置 status（右键菜单 Set Task Status、同名的命令、点属性面板里的 status）
	//	- 只改属性区里的 status 那一行，其余内容原样不动

	private async setStatusInActiveFile(status: string) {
		const file = this.app.workspace.getActiveFile();
		if (file) await this.setStatus(file, status);
	}

	private async setStatus(file: TFile, status: string) {
		if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return;
		if (!(await this.canEdit(file))) return;

		if (setStatusInText(await this.app.vault.read(file), status) === null) {
			new Notice('No status field found in current file');
			return;
		}
		await editNote(this.app, file,
			this.withLastEditDate((text) => setStatusInText(text, status) ?? text),
			() => this.local.mark(file.path, Date.now()));
	}

	// 功能：右键菜单 Assign Task To
	//	- 把选中的人加进 assignedTo；笔记有 people 字段的话，他也会在 people 里

	private async assignTo(file: TFile, name: string) {
		if (!(this.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return;
		if (!(await this.canEdit(file))) return;

		const known = knownNames(this.app, this.settings);
		const problem = assignInText(await this.app.vault.read(file), name, known).problem;
		if (problem === 'no-properties') {
			new Notice('No properties found in current file');
			return;
		}
		if (problem === 'unreadable') {
			new Notice('Could not update assignedTo automatically. Please edit the properties by hand.');
			return;
		}
		await editNote(this.app, file,
			this.withLastEditDate((text) => assignInText(text, name, known).text),
			() => this.local.mark(file.path, Date.now()));
	}

	private fillStatusSubmenu(submenu: Menu) {
		if (this.statusOptions.length === 0) {
			submenu.addItem((subItem) => {
				subItem.setTitle('No status options loaded');
			});
			return;
		}
		for (const status of this.statusOptions) {
			submenu.addItem((subItem) => {
				subItem.setTitle(status)
					.onClick(async () => {
						await this.setStatusInActiveFile(status);
					});
			});
		}
	}

	// 功能：编辑时自动更新最近更改日期、插入更改 header
	//	- updateLastEditDate() 可在 ./src/assets.ts 找到，generateAutoText() 可在 ./src/autotext.ts 找到
	//	- 同步工具改了磁盘上的文件、Obsidian 把新内容载入编辑器时，同样会触发 editor-change。
	//	  所以要先确认两件事：这个人刚刚在操作这篇笔记；编辑器里确实有磁盘上还没有的内容。

	private onEditorChange(editor: Editor, file: TFile) {
		if (this.isUpdating) return; // 防止递归
		if (file.path.startsWith(this.settings.templateFolderPath)) return; // template 文件夹下的文件不自动更新
		const now = Date.now();
		if (!this.local.recentInput(now) || !this.isActive(file)) return;
		if (this.local.isMarked(file.path, now)) {
			this.updateEditor(editor, file); // 已经确认过，保存之前不用再比
			return;
		}
		void this.checkUnsavedChanges(editor, file);
	}

	private async checkUnsavedChanges(editor: Editor, file: TFile) {
		if (this.comparing.has(file.path)) return;
		this.comparing.add(file.path);
		try {
			const onDisk = await this.app.vault.cachedRead(file);
			if (sameText(onDisk, editor.getValue())) return; // 编辑器里就是磁盘上的内容：这是载入，不是编辑
			this.local.mark(file.path, Date.now());
			if (this.isActive(file)) this.updateEditor(editor, file);
		} catch (error) {
			console.error('GenVoice: could not compare the editor with the file:', file.path, error);
		} finally {
			this.comparing.delete(file.path);
		}
	}

	private updateEditor(editor: Editor, file: TFile) {
		void this.synchub.refresh();
		if (!this.synchub.canWrite(file.path)) return; // 只读的笔记不自动改
		this.isUpdating = true;
		try {
			updateLastEditDate(editor, this.settings);
			generateAutoText(this.app, editor, this.settings, file);
		} finally {
			this.isUpdating = false;
		}
	}

	// 功能：整理 people 和 assignedTo
	//	- validatePeople() 可在 ./src/validate.ts 找到

	private async tidyPeople(file: TFile): Promise<boolean> {
		try {
			await this.synchub.refresh();
			if (!this.synchub.canWrite(file.path)) return false; // 只读的笔记不自动改
			return await validatePeople(this.app, file, knownNames(this.app, this.settings),
				() => this.local.mark(file.path, Date.now()));
		} catch (error) {
			console.error('Validate people failed:', file.path, error);
			return false;
		}
	}

	// 功能：status 是 archived 的笔记，移到 <顶层文件夹>/_Archived/年/月/，文件名加时间后缀
	//	- SyncHub 个人文件夹（个人/<名字>）里的笔记，归档到个人文件夹自己的 _Archived 下
	//	- archiveTarget() 可在 ./src/logic.ts 找到

	private async archive(file: TFile) {
		const from = file.path;
		if (this.archiving.has(from)) return;
		this.archiving.add(from);
		try {
			await this.synchub.refresh();
			const now = moment();
			const target = archiveTarget(from,
				{ year: now.format('YYYY'), month: now.format('MM'), stamp: now.format('YYYYMMDDHHmm') },
				this.synchub.personalDir);
			if (target === null) {
				// 库的根目录下的笔记，没有可以归档进去的文件夹
				new Notice('Not archived: move this note into a folder first');
				return;
			}
			const folder = target.slice(0, target.lastIndexOf('/'));
			if (!this.synchub.canWrite(from)) {
				new Notice('Not archived: this note is read-only for you');
				return;
			}
			if (!this.synchub.canWrite(target)) {
				new Notice(`Not archived: you do not have write access to ${folder}`, 10000);
				return;
			}
			if (!await this.app.vault.adapter.exists(folder)) {
				try {
					await this.app.vault.createFolder(folder);
				} catch (error) {
					// 同时归档两篇笔记时，文件夹可能刚被另一篇建好
					if (!await this.app.vault.adapter.exists(folder)) throw error;
				}
			}
			let destination = target;
			for (let n = 2; await this.app.vault.adapter.exists(destination); n++) {
				destination = numbered(target, n);
			}
			// 一步到位移到最终的文件名；指向这篇笔记的链接由 Obsidian 更新
			await this.app.fileManager.renameFile(file, destination);
		} catch (error) {
			console.error('Archive failed:', from, error);
			new Notice(`Archive failed: ${file.name}`);
		} finally {
			this.archiving.delete(from);
		}
	}

	// 功能：企微通知（本人指派了任务、改了任务状态时，往企微群里发一条消息）
	//	- 判断和发送的规则在 ./src/notify.ts；这里只负责把 Obsidian 的事件和库里的两处设置接上去：
	//	  设置笔记（默认 All/wecom.md）里的 key，协作者笔记里的 wecom 属性（企微账号）

	// 通知是后加的功能：它出了错，不能连累日期、人名、归档这些原有的功能
	private notifyStep(step: () => void) {
		try {
			step();
		} catch (error) {
			console.error('GenVoice: notification step failed:', error);
		}
	}

	// 协作者名单加自己。每次索引都要用，所以隔几秒才重新数一遍
	private known(): Set<string> {
		const now = Date.now();
		if (this.knownCache === null || now - this.knownCache.at >= KNOWN_NAMES_TTL_MS || now < this.knownCache.at) {
			this.knownCache = { at: now, names: knownNames(this.app, this.settings) };
		}
		return this.knownCache.names;
	}

	private people(): People {
		const names = new Set<string>();
		const wecom = new Map<string, string>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!file.path.startsWith(this.settings.peopleFolderPath)) continue;
			const name = file.basename.toLowerCase();
			names.add(name);
			const id = parseWecomId(this.app.metadataCache.getFileCache(file)?.frontmatter?.wecom);
			if (id !== null) wecom.set(name, id);
		}
		return { names, wecom };
	}

	// 模板和设置笔记本身的改动不通知
	private skipNotify(path: string): boolean {
		return path.startsWith(this.settings.templateFolderPath) || path === this.settings.notifyConfigPath;
	}

	private loadNotifyConfig() {
		const file = this.app.vault.getAbstractFileByPath(this.settings.notifyConfigPath);
		const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
		this.desktop.setLanguage(parseLanguage(cache?.frontmatter)); // 系统通知不需要 key，语言照样看设置笔记
		if (!(file instanceof TFile)) {
			this.notifier.setConfig(null);
			return;
		}
		if (!cache) {
			this.notifier.setConfig(null); // Obsidian 还没索引到它：索引完会再来一次
			return;
		}
		this.notifier.setConfig(parseNotifyConfig(cache.frontmatter), true);
	}

	// 记下一篇笔记现在的 assignedTo 和 status（已经记过的不动）。Obsidian 还没索引到的笔记先不记
	private seedNotifier(file: TFile, known: ReadonlySet<string>) {
		const cache = this.app.metadataCache.getFileCache(file);
		if (cache) this.notifier.seed(file.path, pickFields(cache.frontmatter, known));
	}

	applyNotifySettings() {
		this.knownCache = null;
		this.notifier.setActor(this.settings.username);
		this.notifier.setEnabled(this.settings.notifyEnabled);
		this.desktop.setMe(this.settings.username);
		this.desktop.setEnabled(this.settings.desktopNotifyEnabled && this.desktopAvailable());
		this.loadNotifyConfig();
	}

	// 功能：系统通知（别人的改动同步过来、和本人有关时，在这台电脑上弹一条，点它打开那篇笔记）
	//	- 什么时候弹、弹什么在 ./src/desktop.ts；这里只负责弹出来、点了之后回到 Obsidian 打开笔记
	//	- 用的是 Obsidian（Electron）页面里的 Notification，macOS、Windows 上就是系统通知；手机上没有

	private desktopAvailable(): boolean {
		return Platform.isDesktopApp && typeof (window as unknown as { Notification?: unknown }).Notification === 'function';
	}

	private showDesktop(alert: DesktopAlert) {
		if (!this.desktopAvailable()) return;
		const Native = (window as unknown as { Notification: typeof Notification }).Notification;
		const notification = new Native(alert.title, { body: alert.body });
		notification.onclick = () => {
			const path = this.desktop.clicked(alert.id);
			this.bringToFront();
			if (path !== null) void this.openNote(path);
		};
		// 留着引用：Electron 里被回收掉的通知，点了没有反应
		this.desktopShown.push(notification);
		if (this.desktopShown.length > KEEP_NOTIFICATIONS) this.desktopShown.shift();
	}

	showDesktopTest() {
		if (!this.desktopAvailable()) {
			new Notice('Desktop notifications are not available here');
			return;
		}
		this.desktop.test();
	}

	// 点了通知：把 Obsidian 的窗口拿到最前面（最小化了就还原）
	private bringToFront() {
		try {
			const electron = (window as unknown as { require?: (id: string) => unknown }).require?.('electron') as
				{ remote?: { getCurrentWindow?: () => { isMinimized(): boolean; restore(): void; show(): void; focus(): void } } } | undefined;
			const win = electron?.remote?.getCurrentWindow?.();
			if (win) {
				if (win.isMinimized()) win.restore();
				win.show();
				win.focus();
				return;
			}
		} catch (error) {
			console.error('GenVoice: could not bring the window to the front:', error);
		}
		window.focus();
	}

	private async openNote(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice(`This note is no longer there: ${path}`);
			return;
		}
		await this.app.workspace.getLeaf(false).openFile(file);
	}

	// 还没发出去的通知存在这台电脑上，不放进库里：放进库里会被同步出去，别的电脑就会替它再发一遍
	private loadNotifyState(): string | null {
		try {
			const app = this.app as unknown as { loadLocalStorage?: (key: string) => unknown };
			if (typeof app.loadLocalStorage === 'function') {
				const value = app.loadLocalStorage(NOTIFY_STORE);
				return typeof value === 'string' ? value : null;
			}
			return window.localStorage.getItem(`${NOTIFY_STORE}:${this.app.vault.getName()}`);
		} catch (_) {
			return null;
		}
	}

	private saveNotifyState(data: string) {
		const app = this.app as unknown as { saveLocalStorage?: (key: string, value: unknown) => void };
		if (typeof app.saveLocalStorage === 'function') app.saveLocalStorage(NOTIFY_STORE, data);
		else window.localStorage.setItem(`${NOTIFY_STORE}:${this.app.vault.getName()}`, data);
	}

	// 功能：创建文件时，自动插入template
	//	- openTemplateSuggestionModal 可在 ./src/assets.ts 找到

	private async offerTemplate(file: TFile) {
		try {
			if (!this.isActive(file)) return; // 只有当前激活文件才触发
			if (await this.app.vault.read(file) !== "") return; // 只处理空文档
		} catch (_) {
			return; // 文件已经不在了
		}
		// 弹出 template 选择窗口，模板写进这篇新笔记
		openTemplateSuggestionModal(this.app, this.settings, file, () => this.local.mark(file.path, Date.now()));
	}

	// obsidian 启动时激活

	async onload() {

		// 加载 settings

		await this.loadSettings();
		this.synchub = new SyncHubContext(this.app);
		await this.synchub.refresh(true);
		await this.loadStatusOptions();
		this.notifier = new Notifier({
			now: () => Date.now(),
			post: async (url, body) => {
				const response = await requestUrl({ url, method: 'POST', contentType: 'application/json', body, throw: false });
				return { status: response.status, json: response.json };
			},
			load: () => this.loadNotifyState(),
			save: (data) => this.saveNotifyState(data),
			warn: (message) => { new Notice(message, 10000); },
			people: () => this.people(),
		});
		this.desktop = new DesktopAlerts({
			now: () => Date.now(),
			show: (alert) => this.notifyStep(() => this.showDesktop(alert)),
		});
		this.applyNotifySettings();
		this.addSettingTab(new TextPluginSettingTab(this.app, this));

		this.watchInput(document);
		this.registerEvent(this.app.workspace.on('window-open', (_, win) => this.watchInput(win.document))); // 弹出的独立窗口

		this.app.workspace.onLayoutReady(() => {
			void this.loadStatusOptions();
			this.app.workspace.iterateAllLeaves((leaf) => this.watchInput(leaf.view.containerEl.ownerDocument));

			// 企微通知：记下每篇笔记现在的 assignedTo 和 status，之后才知道哪一次保存改了它们
			this.notifyStep(() => {
				const known = this.known();
				for (const file of this.app.vault.getMarkdownFiles()) this.seedNotifier(file, known);
				this.loadNotifyConfig();
			});
			this.registerInterval(window.setInterval(() => {
				this.notifier.tick().catch((error) => console.error('GenVoice: could not send notifications:', error));
				this.notifyStep(() => this.desktop.tick());
			}, NOTIFY_TICK_MS));

			// obsidian 启动时，库里已有的每个文件都会触发一次 create，所以等布局就绪后再监听
			this.registerEvent(this.app.vault.on('create', (file) => { // 创建文档时触发
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				this.notifyStep(() => {
					this.notifier.noteCreated(file.path);
					// 系统通知：这台电脑上建的笔记，修改时间是刚刚；同步过来的带着对方电脑上的时间
					this.desktop.created(file.path, Math.abs(Date.now() - file.stat.mtime) < FRESH_WRITE_MS);
				});
				window.setTimeout(() => void this.offerTemplate(file), 500);
			}));
		});

		this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => {
			const file = info?.file ?? this.app.workspace.getActiveFile();
			if (!editor || !file) return;
			this.onEditorChange(editor, file);
		}));

		this.registerEvent(this.app.vault.on('modify', (file) => { // 存盘时触发，同步工具改了文件也会触发
			if (!(file instanceof TFile)) return;
			if (file.extension === 'md') {
				// 这次保存是不是本机做的，记下来，留给下面的 changed 用
				const now = Date.now();
				const age = now - file.stat.mtime;
				const local = this.local.saved(file.path, now, age, this.isActive(file));
				// 通知只认这台电脑刚刚写下的那一次保存：别人的改动落在一篇本人正在改的笔记上时，不能算成本人改的。
				// 只读的笔记也不通知：在 SyncHub 里，对它的改动会被退回
				this.notifyStep(() => this.notifier.saved(file.path, local && Math.abs(age) < FRESH_WRITE_MS
					&& !this.skipNotify(file.path) && this.synchub.canWrite(file.path)));
				// 系统通知只看这次保存是不是这台电脑写的，不管是谁、用什么写的：这台电脑上的改动都不弹
				this.notifyStep(() => this.desktop.written(file.path, Math.abs(age) < FRESH_WRITE_MS));
			}
			if (file.path === STATUS_FILE) void this.loadStatusOptions();
		}));

		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			this.local.renamed(oldPath, file.path);
			this.notifyStep(() => {
				this.notifier.renamed(oldPath, file.path);
				this.desktop.renamed(oldPath, file.path);
				this.knownCache = null;
				if (oldPath === this.settings.notifyConfigPath || file.path === this.settings.notifyConfigPath) this.loadNotifyConfig();
			});
		}));
		this.registerEvent(this.app.vault.on('delete', (file) => {
			this.local.removed(file.path);
			this.notifyStep(() => {
				this.desktop.removed(file.path, this.notifier.removed(file.path));
				this.knownCache = null;
				if (file.path === this.settings.notifyConfigPath) this.loadNotifyConfig();
			});
		}));

		// 打开一篇笔记时补记它现在的内容（启动时 Obsidian 还没索引到的那些）
		this.registerEvent(this.app.workspace.on('file-open', (file) => {
			if (file instanceof TFile && file.extension === 'md') this.notifyStep(() => this.seedNotifier(file, this.known()));
		}));

		// 退出 Obsidian 之前，把还在等的通知发掉
		this.registerEvent(this.app.workspace.on('quit', (tasks) => tasks.add(() => Promise.race([
			this.notifier.flush().catch(() => undefined),
			new Promise((resolve) => window.setTimeout(resolve, QUIT_WAIT_MS)),
		]))));

		// 功能： 监听metadataCache改变
		//	- 只处理本机刚保存的笔记。别人的改动同步过来时，对方电脑上的插件已经处理过了
		//	- 整理 people 和 assignedTo
		//	- cache.frontmatter?.status === 'archived' 时归档

		this.registerEvent(this.app.metadataCache.on("changed", async (file, data, cache) => { // metadataCache有改动时触发
			// 企微通知要看每一次索引：别人的改动也要记下来，下次才知道本人改了什么。
			// 系统通知拿记下的和现在的比，看别人的改动和本人有没有关系
			this.notifyStep(() => {
				const known = this.known();
				const fields = pickFields(cache.frontmatter, known);
				const before = this.notifier.indexed(file.path, fields, known);
				if (file.path === this.settings.notifyConfigPath) this.loadNotifyConfig();
				if (!this.skipNotify(file.path)) this.desktop.indexed(file.path, before, fields, file.stat.mtime);
			});
			if (!this.local.indexed(file.path, Date.now())) return;
			if (file.path.startsWith(this.settings.templateFolderPath)) return; // 不动 template
			if (await this.tidyPeople(file)) return; // 刚改了这篇笔记：它保存后会再来一次，到那时再看要不要归档
			if (cache.frontmatter?.status === 'archived' && !isArchived(file.path)) {
				await this.archive(file);
			}
		}));

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view) => {
				menu.addSeparator();
				menu.addItem((item) => {
					item.setTitle("Set Task Status");
					const itemWithSubmenu = item as unknown as {
						setSubmenu?: ((submenu: Menu) => unknown) & ((cb: (submenu: Menu) => void) => unknown) & (() => Menu | unknown);
					};
					if (!itemWithSubmenu.setSubmenu) return;

					let populated = false;
					try {
						const submenu = (itemWithSubmenu.setSubmenu as () => unknown)();
						if (submenu instanceof Menu) {
							this.fillStatusSubmenu(submenu);
							populated = true;
						}
					} catch (_) {
						// ignore and try callback signature below
					}

					if (!populated) {
						try {
							(itemWithSubmenu.setSubmenu as (cb: (submenu: Menu) => void) => unknown)((submenu: Menu) => {
								this.fillStatusSubmenu(submenu);
							});
							populated = true;
						} catch (_) {
							// submenu API unavailable in this runtime
						}
					}

					if (!populated && this.statusOptions.length > 0) {
						for (const status of this.statusOptions) {
							menu.addItem((flatItem) => {
								flatItem.setTitle(`Set Task Status: ${status}`)
									.onClick(async () => {
										await this.setStatusInActiveFile(status);
									});
							});
						}
					}
				});
				menu.addItem((item) => {
					item.setTitle("Assign Task To")
						.onClick(() => {
							const file = this.app.workspace.getActiveFile();
							if (!file) return;
							// 选中的人加进点菜单时的这篇笔记
							openPeopleSuggestionModal(this.app, this.settings, (name) => void this.assignTo(file, name));
						});
				});
			})
		);

		// 添加命令：从状态词表里给当前笔记选一个 status（可以绑快捷键；阅读视图里也能用）
		this.addCommand({
			id: 'set-task-status',
			name: 'Set Task Status',
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (file === null || file.extension !== 'md' || this.statusOptions.length === 0) return false;
				if (!checking) {
					openStatusSuggestionModal(this.app, this.statusOptions, (status) => void this.setStatus(file, status));
				}
				return true;
			}
		});

		// 添加命令：往企微群里发一条测试消息，用来确认设置笔记里的 key 是对的
		this.addCommand({
			id: 'send-wecom-test',
			name: 'Send a WeCom test notification',
			callback: () => void this.notifier.sendTest().then(
				(result) => new Notice(result, 10000),
				(error) => console.error('GenVoice: test notification failed:', error)),
		});

		// 添加命令：弹一条系统通知试试（Mac 上第一次会问要不要允许 Obsidian 发通知）
		this.addCommand({
			id: 'show-desktop-test',
			name: 'Show a test desktop notification',
			callback: () => this.showDesktopTest(),
		});

		// 添加命令：验证当前文件夹下的所有.md文件的people和assignedTo字段
		this.addCommand({
			id: 'validate-people-in-folder',
			name: 'Validate People in Folder',
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (file === null) return false;

				if (checking) {
					return true;
				}

				const folderPath = file.parent?.path || '/';
				void this.synchub.refresh(true).then(() => validatePeopleInFolder(
					this.app, this.settings, folderPath, knownNames(this.app, this.settings),
					(path) => this.synchub.canWrite(path)));
			}
		});
	}

	onunload() {

	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.applyNotifySettings();
	}
}
