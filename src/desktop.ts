// 系统通知：别人的改动同步过来、和本人有关时，在这台电脑上弹一条系统通知（macOS 在屏幕右上角，Windows 在右下角），
// 点它打开那篇笔记。这里是 “什么时候弹、弹什么” 的部分，不依赖 Obsidian；接线在 main.ts，测试见 test/desktop.test.mjs。
//
// 和企微通知（./notify.ts）正好反过来：企微群消息由做出改动的那台电脑发；系统通知只能弹在收的人自己的电脑上，
// 所以由收到改动的那台电脑弹。
//   1. 只弹别处来的改动。这台电脑写下的文件，修改时间就是写的那一刻；同步工具写下的文件带着对方电脑上的修改时间，
//      而同步本身至少要十几秒。所以保存时修改时间不是刚刚的，就是别处来的（main.ts 判断）
//   2. 改之前是什么样，用企微通知记下的那一份（Notifier.indexed 返回的）
//   3. 和本人有关：assignedTo 里新出现了本人；或者本人被指派、本人创建的任务改了状态
//   4. 只弹刚刚的改动：修改时间在 15 分钟以前的，是电脑睡着、Obsidian 关着时攒下的，这一版不弹
//   5. 新出现的笔记等两秒再弹：别人移动、改名一篇笔记，同步过来是先出现新的、再删掉旧的（Obsidian 1.15.1 实测），
//      删掉的那篇和它是同一篇时，它不是新任务
//   6. 一分钟最多弹 3 条，多出来的合成一条

import { INDEX_WAIT_MS, isArchived } from './logic';
import { Fields, NO_FIELDS, titleOf } from './notify';

export const LIVE_MS = 15 * 60_000; // 修改时间离现在超过这么久的改动不弹
export const NEW_NOTE_WAIT_MS = 2_000; // 新出现的笔记等这么久再弹
export const MOVE_WINDOW_MS = 60_000; // 删掉的笔记记住这么久，用来认出移动、改名
export const BURST_LIMIT = 3; // 这么短的时间里（BURST_WINDOW_MS）最多弹这么多条
export const BURST_WINDOW_MS = 60_000;
const MAX_STATUS_CHARS = 40;
const MAX_GONE = 50;
const MAX_TARGETS = 50;
const ARCHIVED = 'archived'; // 改成这个状态不弹：归档是任务的结束，插件随后会把它移走

export type Language = 'zh' | 'en';

// 一次改动里和本人有关的部分
export interface Change {
	assigned: boolean; // assignedTo 里新出现了本人
	status: { from: string; to: string } | null; // 本人被指派、或者本人创建的任务，状态从一个值改成了另一个值
}

export interface DesktopAlert {
	id: number; // 点了哪一条，靠它找回要打开的笔记
	title: string;
	body: string;
}

export interface DesktopDeps {
	now(): number;
	show(alert: DesktopAlert): void;
}

// 这次改动和本人有没有关系。me：本人的用户名（小写）；空的就是不知道本人是谁
export function changeFor(me: string, before: Fields, after: Fields): Change | null {
	if (me === '') return null;
	const assigned = after.assignedTo.includes(me) && !before.assignedTo.includes(me);
	const mine = after.assignedTo.includes(me) || after.createdBy.includes(me);
	// 第一次填上状态不算改了状态，和企微通知一样
	const status = mine && before.status !== null && after.status !== null && before.status !== after.status
		&& after.status.toLowerCase() !== ARCHIVED
		? { from: before.status, to: after.status }
		: null;
	return assigned || status !== null ? { assigned, status } : null;
}

function clip(text: string, max: number): string {
	const chars = Array.from(text);
	return chars.length > max ? chars.slice(0, max).join('') + '…' : text;
}

// 通知的样子：标题是笔记的标题，正文是发生了什么，再加上笔记在哪个文件夹
export function renderAlert(path: string, change: Change, language: Language): { title: string; body: string } {
	const cut = path.lastIndexOf('/');
	const folder = cut === -1 ? '' : path.slice(0, cut);
	const from = change.status ? clip(change.status.from, MAX_STATUS_CHARS) : '';
	const to = change.status ? clip(change.status.to, MAX_STATUS_CHARS) : '';
	let what: string;
	if (language === 'en') {
		if (change.assigned && change.status) what = `Assigned to you; status changed from ${from} to ${to}`;
		else if (change.assigned) what = 'Assigned to you';
		else what = `Status changed from ${from} to ${to}`;
	} else {
		if (change.assigned && change.status) what = `指派给了你，状态从 ${from} 改成了 ${to}`;
		else if (change.assigned) what = '指派给了你';
		else what = `状态从 ${from} 改成了 ${to}`;
	}
	return { title: titleOf(path), body: folder === '' ? what : `${what}\n${folder}` };
}

// 超过上限、没有一条条弹出来的，合成这一条
export function renderMore(count: number, language: Language): { title: string; body: string } {
	return language === 'en'
		? { title: 'GenVoice', body: `${count} more change${count === 1 ? '' : 's'} to tasks of yours` }
		: { title: 'GenVoice', body: `另外还有 ${count} 条和你有关的任务变化` };
}

export function renderTest(language: Language): { title: string; body: string } {
	return language === 'en'
		? { title: 'GenVoice', body: 'Desktop notifications work on this computer. Clicking one brings you back to Obsidian.' }
		: { title: 'GenVoice', body: '这台电脑可以收到系统通知了。点通知会回到 Obsidian。' };
}

// 不弹的笔记：已经归档的，同步工具留下的冲突副本
export function watched(path: string): boolean {
	return !isArchived(path) && !path.includes('.sync-conflict-');
}

function baseName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((name) => b.includes(name));
}

// 删掉的那篇和新出现的这篇是不是同一篇笔记（被移动、改了名）：文件名一样，或者指派的人和创建人都一样
export function sameNote(oldPath: string, oldFields: Fields, newPath: string, newFields: Fields): boolean {
	if (baseName(oldPath) === baseName(newPath)) return true;
	return sameSet(oldFields.assignedTo, newFields.assignedTo) && sameSet(oldFields.createdBy, newFields.createdBy);
}

interface Waiting {
	path: string;
	after: Fields;
	at: number;
}

interface Gone {
	path: string;
	fields: Fields;
	at: number;
}

export class DesktopAlerts {
	private enabled = true;
	private me = '';
	private language: Language = 'zh';
	private writtenHere = new Map<string, number>(); // 笔记路径 → 这台电脑刚写下它，还没索引
	private arrived = new Map<string, number>(); // 笔记路径 → 同步过来的新笔记，还没索引
	private waiting = new Map<string, Waiting>(); // 新笔记：等一会儿再弹
	private gone: Gone[] = []; // 刚删掉的笔记
	private shownAt: number[] = []; // 最近弹过的时间
	private missed = 0; // 超过上限、没有弹出来的条数
	private targets = new Map<number, string | null>(); // 通知 → 点它打开哪篇笔记
	private nextId = 1;

	constructor(private deps: DesktopDeps) { }

	// ---------------------------------------------------------------- 设置

	// 这台电脑弹不弹。关掉时把等着的也丢掉
	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.waiting.clear();
			this.missed = 0;
		}
	}

	// 本人的用户名。还是默认的 placeholder 时不知道本人是谁，什么都不弹
	setMe(username: string): void {
		const me = username.trim().toLowerCase();
		this.me = me === 'placeholder' ? '' : me;
	}

	setLanguage(language: Language): void {
		this.language = language;
	}

	// ---------------------------------------------------------------- 笔记的变化

	// 文件保存了。here：是这台电脑刚刚写下的
	written(path: string, here: boolean): void {
		if (here) this.writtenHere.set(path, this.deps.now());
		else this.writtenHere.delete(path); // 别处的改动落在本机的保存之后：索引到的是别处的
	}

	// 库里新出现了一篇笔记。here：是这台电脑上建的
	created(path: string, here: boolean): void {
		this.written(path, here);
		if (here) this.arrived.delete(path);
		else this.arrived.set(path, this.deps.now());
	}

	// Obsidian 重新索引了这篇笔记。before：索引之前记住的内容（不知道时 undefined）；mtime：文件的修改时间
	indexed(path: string, before: Fields | undefined, after: Fields, mtime: number): void {
		const now = this.deps.now();
		const isNew = this.arrived.delete(path);
		const wroteAt = this.writtenHere.get(path);
		this.writtenHere.delete(path);
		if (wroteAt !== undefined && now - wroteAt < INDEX_WAIT_MS) return; // 这台电脑自己的改动
		const waiting = this.waiting.get(path);
		if (waiting) {
			waiting.after = after; // 还在等的新笔记又改了：到时候按最新的内容弹
			return;
		}
		if (!this.enabled || before === undefined || !watched(path)) return;
		if (now - mtime >= LIVE_MS) return; // 很久以前的改动
		if (isNew) {
			const moved = this.takeGone(path, after);
			if (moved === null) {
				if (changeFor(this.me, before, after) !== null) this.waiting.set(path, { path, after, at: now });
				return;
			}
			this.retarget(moved.path, path);
			before = moved.fields; // 别人移动、改名的笔记：和它原来的样子比
		}
		this.alert(path, before, after);
	}

	renamed(from: string, to: string): void {
		for (const map of [this.writtenHere, this.arrived]) {
			const at = map.get(from);
			if (at === undefined) continue;
			map.delete(from);
			map.set(to, at);
		}
		const waiting = this.waiting.get(from);
		if (waiting) {
			this.waiting.delete(from);
			waiting.path = to;
			this.waiting.set(to, waiting);
		}
		this.retarget(from, to);
	}

	// 一篇笔记从库里删掉了。fields：它最后的内容（企微通知记下的那一份）
	removed(path: string, fields: Fields | undefined): void {
		const now = this.deps.now();
		this.writtenHere.delete(path);
		this.arrived.delete(path);
		this.waiting.delete(path);
		if (fields === undefined) return;
		// 等着弹的新笔记，可能就是这一篇移动、改名之后的样子
		for (const entry of this.waiting.values()) {
			if (!sameNote(path, fields, entry.path, entry.after)) continue;
			this.waiting.delete(entry.path);
			this.retarget(path, entry.path);
			this.alert(entry.path, fields, entry.after);
			return;
		}
		this.gone = this.gone.filter((item) => now - item.at < MOVE_WINDOW_MS && item.path !== path);
		this.gone.push({ path, fields, at: now });
		if (this.gone.length > MAX_GONE) this.gone.shift();
	}

	// ---------------------------------------------------------------- 弹出

	// 每隔几秒调用一次：等够了的新笔记弹出来；超过上限没弹的合成一条
	tick(): void {
		const now = this.deps.now();
		for (const entry of [...this.waiting.values()]) {
			if (now - entry.at < NEW_NOTE_WAIT_MS) continue;
			this.waiting.delete(entry.path);
			this.alert(entry.path, NO_FIELDS, entry.after);
		}
		if (this.missed > 0 && this.enabled && this.room(now)) {
			const text = renderMore(this.missed, this.language);
			this.missed = 0;
			this.shownAt.push(now);
			this.show(text.title, text.body, null);
		}
		for (const map of [this.writtenHere, this.arrived]) {
			for (const [path, at] of map) {
				if (now - at >= INDEX_WAIT_MS) map.delete(path);
			}
		}
		this.gone = this.gone.filter((item) => now - item.at < MOVE_WINDOW_MS);
	}

	// 弹一条测试通知（不管开关）
	test(): void {
		const text = renderTest(this.language);
		this.show(text.title, text.body, null);
	}

	// 本人点了这条通知：返回要打开的笔记；null 是只回到 Obsidian
	clicked(id: number): string | null {
		const path = this.targets.get(id) ?? null;
		this.targets.delete(id);
		return path;
	}

	private alert(path: string, before: Fields, after: Fields): void {
		const change = changeFor(this.me, before, after);
		if (change === null) return;
		const now = this.deps.now();
		if (!this.room(now)) {
			this.missed++;
			return;
		}
		this.shownAt.push(now);
		const text = renderAlert(path, change, this.language);
		this.show(text.title, text.body, path);
	}

	// 最近一分钟弹的还没到上限
	private room(now: number): boolean {
		this.shownAt = this.shownAt.filter((at) => now - at < BURST_WINDOW_MS);
		return this.shownAt.length < BURST_LIMIT;
	}

	private show(title: string, body: string, target: string | null): void {
		const id = this.nextId++;
		this.targets.set(id, target);
		if (this.targets.size > MAX_TARGETS) this.targets.delete(this.targets.keys().next().value as number);
		this.deps.show({ id, title, body });
	}

	private takeGone(path: string, after: Fields): Gone | null {
		const now = this.deps.now();
		this.gone = this.gone.filter((item) => now - item.at < MOVE_WINDOW_MS);
		const index = this.gone.findIndex((item) => sameNote(item.path, item.fields, path, after));
		return index === -1 ? null : this.gone.splice(index, 1)[0];
	}

	// 通知指向的笔记移动了：点它时打开新的位置
	private retarget(from: string, to: string): void {
		for (const [id, target] of this.targets) {
			if (target === from) this.targets.set(id, to);
		}
	}
}
