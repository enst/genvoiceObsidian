// 企业微信通知：本人在这台电脑上把任务指派给别人、或者改了任务的状态时，往企微群里发一条消息。
// 这里是 “怎么判断、发什么、什么时候发” 的部分，不依赖 Obsidian；接线在 main.ts，测试见 test/notify.test.mjs。
//
// 没有服务器，每台电脑上的插件各发各的，所以最要紧的一条是：一次改动只由做出改动的那台电脑发。
//   1. 记住每篇笔记上一次索引时的 assignedTo 和 status
//   2. 笔记重新索引时，和记住的比；只有 “这台电脑刚刚写下的那一次保存” 带来的变化才算本人的
//      （main.ts 判断，规则见 ./logic.ts 的 LocalEdits）。别人的改动同步过来时只更新记住的值
//   3. 同一篇笔记安静一会儿才发：连着改几下合成一条，改了又改回去的不发
//   4. 发不出去的留着重试，存在这台电脑上（不随库同步，否则别的电脑会替它再发一遍）
// 第 1 步记住的内容，系统通知（./desktop.ts）也用：别人的改动同步过来时，拿它和改后的比。

import { INDEX_WAIT_MS, asList, cleanNames } from './logic';

export const QUIET_MS = 15_000; // 同一篇笔记这么久没有新的改动才发
export const MAX_AGE_MS = 24 * 3600_000; // 这么久还没发出去的作废：过时的通知不如不发
export const SEND_GAP_MS = 4_000; // 两条之间至少隔这么久。企微的限制是每个地址每分钟 20 条，所有人共用
export const RETRY_MS = 30_000; // 没发出去（断网等）之后，隔这么久再试
export const ERROR_PAUSE_MS = 60_000; // 企微明确拒收之后，歇这么久再试
export const MAX_TRIES = 5; // 同一条被企微拒收这么多次就不再发
export const POST_TIMEOUT_MS = 20_000; // 一次请求最多等这么久：卡住的请求不能把后面的都堵住
const MAX_TITLE_CHARS = 80;
const MAX_CONTENT_BYTES = 2000; // 企微的上限是 2048 字节
const MAX_STORED = 200; // 存在这台电脑上的未发通知最多这么多条

const WEBHOOK = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=';

// ------------------------------------------------------------------ 设置笔记

// 设置笔记（默认 All/wecom.md）的属性区：
//   wecomKey:   群消息推送的 key（必填）
//   notify:     通知哪些情况：assigned（被指派）、status（状态变化）。不写就是两种都通知
//   folders:    只通知这些文件夹里的笔记。不写就是全部
//   exclude:    这些文件夹里的笔记不通知
//   skipStatus: 状态改成这些值时不通知。不写就是 archived
//   language:   消息用中文（zh，默认）还是英文（en）
export interface NotifyConfig {
	key: string;
	assigned: boolean;
	status: boolean;
	folders: string[];
	exclude: string[];
	skipStatus: string[]; // 小写
	language: 'zh' | 'en';
}

// 设置笔记里写的 key。企微给出来的是一整条地址，直接贴地址也认，但只认企微自己的地址；
// 发的时候地址也是这里拼的。这样能改设置笔记的人没法把通知转到别的服务器去。
export function parseKey(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	let value = raw.trim();
	const url = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=([^&#\s]+)$/.exec(value);
	if (url) value = url[1];
	return /^[A-Za-z0-9-]{16,64}$/.test(value) ? value : null;
}

function folderList(raw: unknown): string[] {
	return asList(raw).map((entry) => entry.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter((entry) => entry !== '');
}

// 设置笔记里的 language：企微消息和系统通知（./desktop.ts）用中文（zh，默认）还是英文（en）。
// 没有设置笔记、没有 key 时也看它，因为系统通知不需要 key
export function parseLanguage(frontmatter: unknown): 'zh' | 'en' {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return 'zh';
	const raw = (frontmatter as Record<string, unknown>).language;
	return typeof raw === 'string' && raw.trim().toLowerCase() === 'en' ? 'en' : 'zh';
}

// 设置笔记的属性 → 设置。key 没写或者不像 key 时返回 null（不发通知）
export function parseNotifyConfig(frontmatter: unknown): NotifyConfig | null {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return null;
	const fm = frontmatter as Record<string, unknown>;
	const key = parseKey(fm.wecomKey);
	if (key === null) return null;
	const events = asList(fm.notify).map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== '');
	const skip = Object.prototype.hasOwnProperty.call(fm, 'skipStatus') && fm.skipStatus !== null
		? asList(fm.skipStatus).map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== '')
		: ['archived'];
	return {
		key,
		assigned: events.length === 0 || events.includes('assigned'),
		status: events.length === 0 || events.includes('status'),
		folders: folderList(fm.folders),
		exclude: folderList(fm.exclude),
		skipStatus: skip,
		language: parseLanguage(fm),
	};
}

function inFolder(path: string, folder: string): boolean {
	return path === folder || path.startsWith(folder + '/');
}

// 这篇笔记在不在通知的范围里
export function inScope(path: string, config: NotifyConfig): boolean {
	if (config.exclude.some((folder) => inFolder(path, folder))) return false;
	return config.folders.length === 0 || config.folders.some((folder) => inFolder(path, folder));
}

// 协作者笔记里的 wecom 属性：企微的成员账号。写法不对的当成没写（消息里只显示名字，不 @）
export function parseWecomId(raw: unknown): string | null {
	const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
	return /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/.test(value) ? value : null;
}

// ------------------------------------------------------------------ 一篇笔记里和通知有关的内容

export interface Fields {
	assignedTo: string[]; // 整理过的名字（小写、去重），所以插件自己整理人名不算变化
	createdBy: string[];
	status: string | null;
}

export const NO_FIELDS: Fields = Object.freeze({ assignedTo: [], createdBy: [], status: null }) as Fields;

// Obsidian 缓存里的属性 → 和通知有关的那几项
export function pickFields(frontmatter: unknown, known: ReadonlySet<string>): Fields {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return NO_FIELDS;
	const fm = frontmatter as Record<string, unknown>;
	const raw = typeof fm.status === 'string' ? fm.status.trim() : typeof fm.status === 'number' ? String(fm.status) : '';
	const assignedTo = cleanNames(asList(fm.assignedTo), known);
	const createdBy = cleanNames(asList(fm.createdBy), known);
	if (assignedTo.length === 0 && createdBy.length === 0 && raw === '') return NO_FIELDS;
	return { assignedTo, createdBy, status: raw === '' ? null : raw };
}

// ------------------------------------------------------------------ 消息

export interface People {
	names: ReadonlySet<string>; // 协作者名单（小写）
	wecom: ReadonlyMap<string, string>; // 名字 → 企微账号
}

export interface MessageParts {
	actor: string;
	path: string;
	assigned: string[]; // 新指派的人
	status: { from: string; to: string } | null;
	others: string[]; // 状态变化时另外要提醒的人
}

function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

export function titleOf(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const title = name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name;
	const chars = Array.from(title);
	return chars.length > MAX_TITLE_CHARS ? chars.slice(0, MAX_TITLE_CHARS).join('') + '…' : title;
}

// 标题、路径、用户名、状态都是人写的。企微的文档说正文里的 <@xxx> 会被当成 @ 人（<@all> 是 @ 所有人），所以拆开它
function plain(text: string): string {
	return text.replace(/<@/g, '< @');
}

function unique(values: string[]): string[] {
	return Array.from(new Set(values));
}

export interface Message {
	content: string;
	mentions: string[]; // 要提醒的人的企微账号
}

// 群消息：正文，加上要提醒哪些人。
// 发的是 text 消息，提醒用它的 mentioned_list（一组账号）：企微在消息末尾加上 @姓名 并提醒他们，正文里只写名字。
// 试过、没有采用的另外两种写法（2026-12-07，在真实的群里）：
//   text 消息的正文里写 <@账号>（文档说可以）：被原样显示出来，没有提醒到人
//   markdown 消息的正文里写 <@账号>：项目负责人试过后确认不对，还是要用 text 的 mentioned_list
// mentioned_list 里的账号不对时，只是不提醒，消息本身还是干净的。
export function renderMessage(parts: MessageParts, wecom: ReadonlyMap<string, string>, language: 'zh' | 'en'): Message {
	const names = (list: string[]) => list.map(plain).join(language === 'en' ? ', ' : '、');
	const title = plain(titleOf(parts.path));
	const actor = plain(parts.actor);
	// 状态变了要提醒、但没有企微账号的人：提醒不到，把名字写在正文里
	const unreachable = parts.others.filter((name) => !wecom.has(name));
	const tail = unreachable.length > 0 ? ` ${unreachable.map((name) => `@${plain(name)}`).join(' ')}` : '';
	let line: string;
	if (language === 'en') {
		const status = parts.status ? `from ${plain(parts.status.from)} to ${plain(parts.status.to)}` : '';
		if (parts.assigned.length > 0 && parts.status) line = `${actor} assigned "${title}" to ${names(parts.assigned)} and changed its status ${status}${tail}`;
		else if (parts.assigned.length > 0) line = `${actor} assigned "${title}" to ${names(parts.assigned)}`;
		else line = `${actor} changed the status of "${title}" ${status}${tail}`;
	} else {
		const status = parts.status ? `从 ${plain(parts.status.from)} 改成了 ${plain(parts.status.to)}` : '';
		if (parts.assigned.length > 0 && parts.status) line = `${actor} 把《${title}》指派给了 ${names(parts.assigned)}，状态${status}${tail}`;
		else if (parts.assigned.length > 0) line = `${actor} 把《${title}》指派给了 ${names(parts.assigned)}`;
		else line = `${actor} 把《${title}》的状态${status}${tail}`;
	}
	const mentions = unique([...parts.assigned, ...parts.others].map((name) => wecom.get(name)).filter((id): id is string => id !== undefined));
	const full = `${line}\n${plain(parts.path)}`;
	const content = utf8Bytes(full) <= MAX_CONTENT_BYTES ? full : line; // 路径太长就不带路径
	// 企微把 @姓名 接在正文后面：有人要提醒时以换行结尾，让它们另起一行
	return { content: mentions.length > 0 ? content + '\n' : content, mentions };
}

// ------------------------------------------------------------------ 记录、合并、发送

export interface PostResult {
	status: number;
	json: unknown;
}

export interface NotifierDeps {
	now(): number;
	post(url: string, body: string): Promise<PostResult>;
	postTimeoutMs?: number; // 默认 POST_TIMEOUT_MS
	load(): string | null; // 存在这台电脑上的未发通知
	save(data: string): void;
	warn(message: string): void; // 给本人看的提示
	people(): People;
}

interface Pending {
	path: string;
	added: string[]; // 这段时间里新加进 assignedTo 的人（加了又去掉的不在里面）
	statusFrom?: string | null; // 这段时间开始时的状态；undefined：状态没动过
	statusTo: string | null;
	lastAt: number;
}

interface Queued extends Message {
	at: number;
	tries: number;
	nextAt: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('timed out')), ms);
		promise.then(
			(value) => { clearTimeout(timer); resolve(value); },
			(error) => { clearTimeout(timer); reject(error); });
	});
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export class Notifier {
	private config: NotifyConfig | null = null;
	private invalidConfig = false; // 设置笔记在，但是里面的 key 不能用
	private enabled = true;
	private actor = '';
	private snapshots = new Map<string, Fields>(); // 笔记路径 → 上一次索引时的内容
	private created = new Set<string>(); // 刚出现、还没索引过的笔记：它之前什么都没有
	private localSaves = new Map<string, number>(); // 笔记路径 → 这台电脑刚保存、还没索引
	private pending = new Map<string, Pending>(); // 还在等安静下来的改动
	private outbox: Queued[] = []; // 等着发的消息
	private warned = new Set<string>();
	private busy = false;
	private pauseUntil = Number.NEGATIVE_INFINITY;
	private lastSentAt = Number.NEGATIVE_INFINITY;

	constructor(private deps: NotifierDeps) {
		this.restore();
	}

	// ---------------------------------------------------------------- 设置

	// config 为 null：没有设置笔记（invalid 为 false），或者设置笔记里的 key 不能用（invalid 为 true）
	setConfig(config: NotifyConfig | null, invalid = false): void {
		this.config = config;
		this.invalidConfig = config === null && invalid;
		if (config !== null) {
			this.warned.delete('config');
			this.pauseUntil = Number.NEGATIVE_INFINITY; // key 可能换了：马上可以再试
		}
	}

	// 这台电脑要不要发通知。关掉时把还没发的也丢掉
	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled && (this.pending.size > 0 || this.outbox.length > 0)) {
			this.pending.clear();
			this.outbox = [];
			this.persist();
		}
	}

	setActor(username: string): void {
		this.actor = username;
		this.warned.delete('username');
	}

	get waiting(): number {
		return this.pending.size + this.outbox.length;
	}

	// ---------------------------------------------------------------- 笔记的变化

	// 插件启动时、打开一篇笔记时：记下它现在的内容（已经记过的不动）
	seed(path: string, fields: Fields): void {
		if (!this.snapshots.has(path)) this.snapshots.set(path, fields);
	}

	// 库里新出现了一篇笔记
	noteCreated(path: string): void {
		if (!this.snapshots.has(path)) this.created.add(path);
	}

	// 文件保存了。local：是不是这台电脑刚刚写下的
	saved(path: string, local: boolean): void {
		if (local) this.localSaves.set(path, this.deps.now());
		else this.localSaves.delete(path); // 别人的改动落在了本机的保存之后：分不清谁改了什么，就不算本人的
	}

	// Obsidian 重新索引了这篇笔记。known：协作者名单加自己（小写）。
	// 返回这次索引之前记住的内容，系统通知（./desktop.ts）拿它和现在的比；不知道之前是什么样时返回 undefined
	indexed(path: string, fields: Fields, known: ReadonlySet<string>): Fields | undefined {
		const now = this.deps.now();
		const before = this.snapshots.get(path) ?? (this.created.has(path) ? NO_FIELDS : undefined);
		this.created.delete(path);
		this.snapshots.set(path, fields);
		const savedAt = this.localSaves.get(path);
		this.localSaves.delete(path);
		// 不是这台电脑刚保存的；或者不知道之前是什么样，就没法说改了什么
		if (savedAt !== undefined && now - savedAt < INDEX_WAIT_MS && before !== undefined && this.enabled) {
			this.track(path, before, fields, known, now);
		}
		return before;
	}

	// 本人在这台电脑上的一次保存：记下它改了谁、改了什么状态，等安静下来再发
	private track(path: string, before: Fields, fields: Fields, known: ReadonlySet<string>, now: number): void {
		const added = fields.assignedTo.filter((name) => known.has(name) && !before.assignedTo.includes(name));
		const removed = before.assignedTo.filter((name) => !fields.assignedTo.includes(name));
		const statusChanged = before.status !== fields.status;
		let entry = this.pending.get(path);
		if (!entry && added.length === 0 && !statusChanged) return;
		if (this.config === null) {
			if (this.invalidConfig) this.warnOnce('config', 'WeCom notifications are off: the key in the settings note is missing or not valid');
			return;
		}
		if (!entry) {
			entry = { path, added: [], statusTo: fields.status, lastAt: now };
			this.pending.set(path, entry);
		}
		const kept = entry.added.filter((name) => !removed.includes(name));
		entry.added = [...kept, ...added.filter((name) => !kept.includes(name))];
		if (statusChanged) {
			if (entry.statusFrom === undefined) entry.statusFrom = before.status;
			entry.statusTo = fields.status;
		}
		entry.lastAt = now;
		this.persist();
	}

	renamed(from: string, to: string): void {
		const fields = this.snapshots.get(from);
		if (fields !== undefined) {
			this.snapshots.delete(from);
			this.snapshots.set(to, fields);
		}
		if (this.created.delete(from)) this.created.add(to);
		const savedAt = this.localSaves.get(from);
		if (savedAt !== undefined) {
			this.localSaves.delete(from);
			this.localSaves.set(to, savedAt);
		}
		const entry = this.pending.get(from);
		if (entry) {
			this.pending.delete(from);
			entry.path = to;
			this.pending.set(to, entry);
			this.persist();
		}
	}

	// 笔记删掉了。返回它最后的内容（不知道时 undefined）：系统通知用它认出被移动、改名的笔记
	removed(path: string): Fields | undefined {
		const fields = this.snapshots.get(path);
		this.snapshots.delete(path);
		this.created.delete(path);
		this.localSaves.delete(path);
		if (this.pending.delete(path)) this.persist();
		return fields;
	}

	// ---------------------------------------------------------------- 发送

	// 每隔几秒调用一次：安静下来的改动写成消息，再发一条
	async tick(): Promise<void> {
		this.compose(false);
		await this.send(1);
	}

	// 退出 Obsidian 之前：不等了，能发的都发掉；发不出去的已经存下，下次打开时再发
	async flush(): Promise<void> {
		this.compose(true);
		await this.send(15);
	}

	// 发一条测试消息，返回给本人看的结果
	async sendTest(): Promise<string> {
		if (this.config === null) return this.invalidConfig ? 'The key in the settings note is missing or not valid' : 'No settings note found';
		// 测试消息提醒的是发的人自己：这样每个人都能自己确认协作者笔记里的企微账号填对了
		const id = this.deps.people().wecom.get(this.actor.trim().toLowerCase());
		const actor = plain(this.actor.trim() || 'someone');
		const text = this.config.language === 'en'
			? `Test message from ${actor} (GenVoice plugin)`
			: `${actor} 发来一条测试消息（GenVoice 插件）`;
		const message: Message = id === undefined ? { content: text, mentions: [] } : { content: text + '\n', mentions: [id] };
		const outcome = await this.post(this.config.key, message);
		if (outcome === 'failed') return 'Could not reach WeCom';
		if (outcome !== 'ok') return `WeCom did not accept the message: ${outcome.message} (${outcome.code})`;
		return id === undefined
			? 'Test notification sent. Nobody is mentioned: your collaborator note has no WeCom account (wecom)'
			: `Test notification sent. It should mention you (WeCom account ${id}); if it does not, that account is not right`;
	}

	private compose(force: boolean): void {
		const now = this.deps.now();
		let changed = false;
		for (const entry of [...this.pending.values()]) {
			if (!force && now - entry.lastAt < QUIET_MS) continue;
			this.pending.delete(entry.path);
			changed = true;
			const message = this.write(entry);
			if (message !== null) this.outbox.push({ ...message, at: now, tries: 0, nextAt: now });
		}
		if (changed) this.persist();
	}

	// 一篇笔记这段时间的改动 → 消息；不该发时返回 null
	private write(entry: Pending): Message | null {
		const config = this.config;
		if (!this.enabled || config === null || !inScope(entry.path, config)) return null;
		const current = this.snapshots.get(entry.path);
		if (current === undefined) return null; // 笔记已经不在了
		const actor = this.actor.trim();
		const me = actor.toLowerCase();
		if (me === '' || me === 'placeholder') {
			this.warnOnce('username', 'WeCom notification not sent: set your username in the GenVoice plugin settings first');
			return null;
		}
		const people = this.deps.people();
		// 指派：这段时间新加的、现在还在 assignedTo 里的人，自己除外
		const assigned = config.assigned
			? entry.added.filter((name) => name !== me && current.assignedTo.includes(name))
			: [];
		// 状态：确实从一个值变成了另一个值，而且现在还是本人改成的那个值
		let status: MessageParts['status'] = null;
		if (config.status && typeof entry.statusFrom === 'string' && entry.statusTo !== null
			&& entry.statusFrom !== entry.statusTo && current.status === entry.statusTo
			&& !config.skipStatus.includes(entry.statusTo.toLowerCase())) {
			status = { from: entry.statusFrom, to: entry.statusTo };
		}
		// 状态变了要提醒的人：被指派的人和创建人，自己除外
		const others = status
			? unique([...current.assignedTo, ...current.createdBy]).filter((name) => name !== me && !assigned.includes(name) && people.names.has(name))
			: [];
		if (assigned.length === 0 && (status === null || others.length === 0)) return null;
		return renderMessage({ actor, path: entry.path, assigned, status, others }, people.wecom, config.language);
	}

	private async send(limit: number): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			for (let sent = 0; sent < limit; sent++) {
				const now = this.deps.now();
				const fresh = this.outbox.filter((message) => now - message.at < MAX_AGE_MS);
				if (fresh.length !== this.outbox.length) {
					this.outbox = fresh;
					this.persist();
				}
				const config = this.config;
				if (!this.enabled || config === null || now < this.pauseUntil) return;
				if (limit === 1 && now - this.lastSentAt < SEND_GAP_MS) return;
				const next = this.outbox.find((message) => message.nextAt <= now);
				if (!next) return;
				this.lastSentAt = now;
				const outcome = await this.post(config.key, next);
				const after = this.deps.now();
				if (outcome === 'ok') {
					this.outbox = this.outbox.filter((message) => message !== next);
					this.persist();
					continue;
				}
				if (outcome === 'failed') {
					this.pauseUntil = after + RETRY_MS; // 多半是断网：过一会儿再试，不算次数
					return;
				}
				next.tries++;
				next.nextAt = after + ERROR_PAUSE_MS;
				this.pauseUntil = after + ERROR_PAUSE_MS;
				if (next.tries >= MAX_TRIES) this.outbox = this.outbox.filter((message) => message !== next);
				this.persist();
				this.warnOnce('rejected', `WeCom did not accept a notification: ${outcome.message} (${outcome.code})`);
				return;
			}
		} finally {
			this.busy = false;
		}
	}

	private async post(key: string, message: Message): Promise<'ok' | 'failed' | { code: number; message: string }> {
		try {
			const text = message.mentions.length > 0
				? { content: message.content, mentioned_list: message.mentions }
				: { content: message.content };
			const result = await withTimeout(
				this.deps.post(WEBHOOK + encodeURIComponent(key), JSON.stringify({ msgtype: 'text', text })),
				this.deps.postTimeoutMs ?? POST_TIMEOUT_MS);
			if (result.status !== 200) return 'failed';
			const json = result.json as { errcode?: unknown; errmsg?: unknown } | null;
			if (!json || typeof json !== 'object' || typeof json.errcode !== 'number') return 'failed';
			if (json.errcode === 0) return 'ok';
			return { code: json.errcode, message: typeof json.errmsg === 'string' ? json.errmsg : '' };
		} catch (_) {
			return 'failed';
		}
	}

	private warnOnce(kind: string, message: string): void {
		if (this.warned.has(kind)) return;
		this.warned.add(kind);
		this.deps.warn(message);
	}

	// ---------------------------------------------------------------- 存在这台电脑上的未发通知

	private persist(): void {
		try {
			this.deps.save(JSON.stringify({ v: 1, pending: [...this.pending.values()], outbox: this.outbox.slice(-MAX_STORED) }));
		} catch (error) {
			console.error('GenVoice: could not store pending notifications:', error);
		}
	}

	private restore(): void {
		let data: unknown;
		try {
			const raw = this.deps.load();
			if (raw === null || raw === '') return;
			data = JSON.parse(raw);
		} catch (_) {
			return;
		}
		if (!data || typeof data !== 'object') return;
		const { pending, outbox } = data as { pending?: unknown; outbox?: unknown };
		const now = this.deps.now();
		const recent = (at: unknown): at is number => typeof at === 'number' && now - at < MAX_AGE_MS && at <= now + 60_000;
		if (Array.isArray(pending)) {
			for (const item of pending as Partial<Pending>[]) {
				if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !isStringArray(item.added) || !recent(item.lastAt)) continue;
				const statusFrom = typeof item.statusFrom === 'string' || item.statusFrom === null ? item.statusFrom : undefined;
				const statusTo = typeof item.statusTo === 'string' ? item.statusTo : null;
				this.pending.set(item.path, { path: item.path, added: item.added, statusFrom, statusTo, lastAt: item.lastAt });
			}
		}
		if (Array.isArray(outbox)) {
			for (const item of outbox as Partial<Queued>[]) {
				if (!item || typeof item !== 'object' || typeof item.content !== 'string' || !recent(item.at)) continue;
				const tries = typeof item.tries === 'number' && item.tries >= 0 ? item.tries : 0;
				if (tries >= MAX_TRIES) continue;
				const stored: unknown = item.mentions;
				const mentions = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string' && parseWecomId(id) !== null) : [];
				this.outbox.push({ content: item.content, mentions, at: item.at, tries, nextAt: now });
			}
		}
	}
}
