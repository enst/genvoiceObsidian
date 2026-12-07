import { App, SuggestModal, TFile, moment, Notice } from 'obsidian';
import { TextPluginSettings } from './settings';
import { fillTemplate } from './logic';
import { PickerEntry } from './people';

// template 选择弹出窗口

export class TemplateSuggestionModal extends SuggestModal<TFile> {

	private settings: TextPluginSettings;
	private suggestionList: TFile[];
	// 新建的那篇笔记。模板只写进它，不管选的那一刻 “当前打开的是哪篇”：
	// 以前写进的是当前文件，弹窗开着时如果当前文件换了，那篇笔记的内容就被模板盖掉了。
	private target: TFile;
	private beforeInsert: () => void;

	constructor(app: App, settings: TextPluginSettings, suggestionList: TFile[], target: TFile, beforeInsert: () => void) {
		super(app);
		this.settings = settings;
		this.suggestionList = suggestionList;
		this.target = target;
		this.beforeInsert = beforeInsert;
	}

	getSuggestions(query: string): TFile[] {
		return this.suggestionList.filter((item) => item.path.toLowerCase().includes(query.toLowerCase()));
	}
	renderSuggestion(item: TFile, el: HTMLElement) {
		el.createEl("div", { text: item.path.substring(this.settings.templateFolderPath.length, item.path.length - 3) })
	}

	// 选择时触发

	async onChooseSuggestion(item: TFile, evt: MouseEvent | KeyboardEvent) {
		if (!(this.app.vault.getAbstractFileByPath(this.target.path) instanceof TFile)) {
			new Notice('The new note no longer exists, template not inserted');
			return;
		}
		const template: string = await this.app.vault.read(item);
		const today = moment().format(this.settings.dateFormat);
		this.beforeInsert();
		// 模板放在最前面；弹窗开着时如果已经往新笔记里写了内容，留在模板后面
		await this.app.vault.process(this.target, (current) => fillTemplate(template + current, today, this.settings.username));
	}
}

// 从一组词里选一个的弹出窗口（人名、状态）

export class ChoiceSuggestionModal extends SuggestModal<string> {

	private suggestionList: string[];
	private onChoose: (choice: string) => void;
	private sorted: boolean;

	// sorted：按字母排序（人名）；否则保持传进来的顺序（状态词表的顺序是维护人排的）
	constructor(app: App, suggestionList: string[], placeholder: string, onChoose: (choice: string) => void, sorted: boolean) {
		super(app);
		this.suggestionList = suggestionList;
		this.onChoose = onChoose;
		this.sorted = sorted;
		this.setPlaceholder(placeholder);
	}

	getSuggestions(query: string): string[] {
		const matches = this.suggestionList.filter((item) => item.toLowerCase().includes(query.toLowerCase()));
		return this.sorted ? matches.sort() : matches;
	}
	renderSuggestion(item: string, el: HTMLElement) {
		el.createEl("div", { text: item });
	}
	onChooseSuggestion(item: string, evt: MouseEvent | KeyboardEvent) {
		this.onChoose(item);
	}
}

// 属性面板里点 people / assignedTo / createdBy 时弹出的选人窗口。
//	- 列出协作者名单，可以输入几个字母过滤；已经在名单里的打勾
//	- people、assignedTo 可以有好几个人：选一个名字就是加进去或者拿掉，窗口不关，可以接着选；
//	  按 Esc 或者点窗口外面结束
//	- createdBy 只有一个人（single）：选了就换成他，窗口关掉
//	- 用窗口而不是 status 那样的下拉菜单：菜单不能滚动，协作者一多就放不下（30 个名字要 760 像素高）

export interface PickerState {
	entries: PickerEntry[]; // 可选的名字，顺序就是显示的顺序
	members: ReadonlySet<string>; // 已经在名单里的（key）
	locked: ReadonlySet<string>; // 在名单里、但是这里拿不掉的（people 里还被指派着的人）
}

export class PeoplePickerModal extends SuggestModal<PickerEntry> {

	private state: PickerState;
	private load: () => Promise<PickerState | null>;
	private toggle: (entry: PickerEntry, isMember: boolean) => Promise<void>;
	private closed: () => void;
	private single: boolean;
	private rows = new Map<string, HTMLElement>(); // 现在显示着的各行，选了之后直接改它们的勾
	private busy = false;

	// load：重新读这篇笔记现在的名单（笔记不在了返回 null）；toggle：把一个人加进去或者拿掉；closed：窗口关了；
	// single：这个属性只有一个人，选了就关窗口
	constructor(app: App, placeholder: string, initial: PickerState,
		load: () => Promise<PickerState | null>, toggle: (entry: PickerEntry, isMember: boolean) => Promise<void>, closed: () => void,
		single = false) {
		super(app);
		this.state = initial;
		this.load = load;
		this.toggle = toggle;
		this.closed = closed;
		this.single = single;
		this.setPlaceholder(placeholder);
		this.emptyStateText = 'No collaborator matches';
		this.setInstructions(single
			? [{ command: '↵', purpose: 'choose' }, { command: 'esc', purpose: 'cancel' }]
			: [{ command: '↵', purpose: 'add or remove' }, { command: 'esc', purpose: 'done' }]);
	}

	getSuggestions(query: string): PickerEntry[] {
		this.rows.clear();
		const wanted = query.trim().toLowerCase();
		return this.state.entries.filter((entry) => entry.key.includes(wanted));
	}

	// 一行右边的标记：在名单里的打勾；拿不掉的另外说明原因
	markFor(entry: PickerEntry): string {
		if (!this.state.members.has(entry.key)) return '';
		return this.state.locked.has(entry.key) ? '✓ assigned' : '✓';
	}

	renderSuggestion(entry: PickerEntry, el: HTMLElement) {
		el.addClass('genvoice-person');
		el.createSpan({ text: entry.name });
		el.createSpan({ cls: 'genvoice-person-mark', text: this.markFor(entry) });
		el.toggleClass('is-member', this.state.members.has(entry.key));
		this.rows.set(entry.key, el);
	}

	// 选了一个名字：改笔记，窗口留着。（默认的做法是先关窗口再处理。）
	selectSuggestion(entry: PickerEntry, evt: MouseEvent | KeyboardEvent) {
		void this.choose(entry);
	}

	async choose(entry: PickerEntry): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			await this.toggle(entry, this.state.members.has(entry.key));
			if (this.single) {
				this.close();
				return;
			}
			const next = await this.load();
			if (next === null) {
				this.close(); // 笔记已经不在了
				return;
			}
			this.state = next;
			for (const shown of next.entries) {
				const row = this.rows.get(shown.key);
				if (!row) continue;
				row.toggleClass('is-member', next.members.has(shown.key));
				const mark = row.querySelector('.genvoice-person-mark');
				if (mark) mark.textContent = this.markFor(shown);
			}
		} catch (error) {
			console.error('GenVoice: could not update the people of this note:', error);
		} finally {
			this.busy = false;
		}
	}

	onChooseSuggestion(entry: PickerEntry, evt: MouseEvent | KeyboardEvent) {
		// 不会走到这里：selectSuggestion 已经处理了
	}

	onClose() {
		this.closed();
	}
}
